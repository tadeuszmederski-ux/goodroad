// Polish Speech Synthesis Briefings & Live GPS Drive Mode Hazard Monitor

import { haversineMeters } from '../routing.js';
import { formatClock, formatDuration } from '../config.js';

function pickPolishVoice() {
  if (!('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  return (
    voices.find((v) => v.lang.toLowerCase() === 'pl-pl' && v.name.toLowerCase().includes('google')) ||
    voices.find((v) => v.lang.toLowerCase().startsWith('pl')) ||
    null
  );
}

export function speakPolish(text, { onStart, onEnd } = {}) {
  if (!('speechSynthesis' in window)) {
    if (onEnd) onEnd();
    return false;
  }
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'pl-PL';
    utter.rate = 1.05;
    const voice = pickPolishVoice();
    if (voice) utter.voice = voice;

    let ended = false;
    const finish = () => {
      if (ended) return;
      ended = true;
      if (onEnd) onEnd();
    };

    utter.onstart = () => {
      if (onStart) onStart();
    };
    utter.onend = finish;
    utter.onerror = finish;

    window.speechSynthesis.speak(utter);
    return true;
  } catch {
    if (onEnd) onEnd();
    return false;
  }
}

function cleanPlaceForSpeech(placeName) {
  if (!placeName) return '';
  return String(placeName).replace(/^Ok\.\s*/i, 'okolicach ');
}

export function buildRouteBriefingText(route, summary, { launchingApp = null, isDelayedOverlay = false } = {}) {
  const distKm = Math.round(route.totalDistanceM / 1000);
  const durText = formatDuration(route.totalDurationS)
    .replace(' h ', ' godzin ')
    .replace(' h', ' godzin')
    .replace(' min', ' minut');

  let msg = isDelayedOverlay
    ? `Podsumowanie GoodRoad. Trasa ${distKm} kilometrów, ${durText}. `
    : launchingApp
      ? `Trasa ${distKm} kilometrów, ${durText}. `
      : `Podsumowanie trasy GoodRoad. Dystans ${distKm} kilometrów, szacowany czas przejazdu ${durText}. `;

  if (route.trafficDelayS >= 180) {
    msg += `W tym ${Math.round(route.trafficDelayS / 60)} minut w korkach. `;
  }

  if (!launchingApp && !isDelayedOverlay) {
    msg += `Ocena pogody: ${summary.score} na 100. `;
  }

  // Find the NEAREST hazard chronologically along the route (sorted by pointIndex / distance)
  const sortedByDistance = [...(summary.warnings || [])].sort(
    (a, b) => a.pointIndex - b.pointIndex || b.severity - a.severity
  );

  if (sortedByDistance.length === 0) {
    msg += 'Na całej trasie dobra pogoda bez ostrzeżeń. ';
  } else {
    const nearest = sortedByDistance[0];
    const where = cleanPlaceForSpeech(nearest.placeName);
    const distPart =
      nearest.distanceKm <= 5
        ? 'Już na starcie'
        : `Najbliższe zagrożenie za ${nearest.distanceKm} kilometrów`;
    const placePart = where && !where.includes('km trasy') ? `, w ${where}` : '';

    msg += `${distPart}${placePart}, o ${formatClock(nearest.etaMs)}: ${nearest.title}. `;

    // If there is a more severe hazard further ahead, mention it briefly too
    const worst = summary.warnings[0];
    if (worst && worst.pointIndex !== nearest.pointIndex && worst.severity > nearest.severity) {
      const worstWhere = cleanPlaceForSpeech(worst.placeName);
      const worstPlacePart = worstWhere && !worstWhere.includes('km trasy') ? `, w ${worstWhere}` : '';
      msg += `Dalej, za ${worst.distanceKm} kilometrów${worstPlacePart}: ${worst.title}. `;
    }
  }

  if (isDelayedOverlay) {
    msg += 'Szerokiej drogi!';
  } else if (launchingApp) {
    msg += `Uruchamiam ${launchingApp}, szerokiej drogi!`;
  }

  return msg;
}

export function speakRouteBriefing(route, summary, points = [], { launchingApp = null, onStart, onEnd } = {}) {
  const msg = buildRouteBriefingText(route, summary, { launchingApp, isDelayedOverlay: false });
  return speakPolish(msg, { onStart, onEnd });
}

export function speakChangedRouteWeather(route, summary, points = []) {
  if (!route || !summary) return false;
  const distKm = Math.round((route.totalDistanceM || 0) / 1000);
  const aheadPt =
    points.find((p) => (p.distanceM || 0) >= 18_000) ||
    points[Math.min(1, points.length - 1)] ||
    points[0];
  let msg = `Zmieniono trasę. Nowy dystans ${distKm} kilometrów. `;
  const sorted = [...(summary.warnings || [])].sort(
    (a, b) => a.pointIndex - b.pointIndex || b.severity - a.severity
  );
  if (sorted.length > 0) {
    const nearest = sorted[0];
    const where = cleanPlaceForSpeech(nearest.placeName);
    const placePart = where && !where.includes('km trasy') ? ` w ${where}` : '';
    msg += `Na zmienionej trasie za ${nearest.distanceKm} kilometrów${placePart}: ${nearest.title}. `;
  } else if (aheadPt) {
    msg += `Przed Tobą ${Math.round(aheadPt.weather.temp)} stopni, ${aheadPt.hazard.wmo.text}. Bez ostrzeżeń. `;
  } else {
    msg += 'Na zmienionej trasie dobra pogoda bez ostrzeżeń.';
  }
  return speakPolish(msg);
}

export function isSpeechRecognitionSupported() {
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

/**
 * Dictate a Polish destination (e.g. "IKEA Kraków", "Lotnisko Chopina Warszawa") using Web Speech API.
 */
export function startVoiceDictation({ onStart, onResult, onEnd, onError }) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    if (onError) onError('Twoja przeglądarka nie obsługuje dyktowania głosowego. W Chrome (komputer / Pixel 9 Pro) działa natywnie.');
    return null;
  }

  const recognition = new SR();
  recognition.lang = 'pl-PL';
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;

  recognition.onstart = () => {
    if (onStart) onStart();
  };
  recognition.onresult = (event) => {
    const transcript = event?.results?.[0]?.[0]?.transcript?.trim();
    if (transcript && onResult) onResult(transcript);
  };
  recognition.onerror = (event) => {
    const code = event?.error;
    if (code === 'not-allowed') {
      if (onError) onError('Brak zgody na mikrofon. Zezwól przeglądarce na dostęp do mikrofonu.');
    } else if (code !== 'no-speech' && code !== 'aborted') {
      if (onError) onError('Nie udało się rozpoznać głosu. Spróbuj powiedzieć wyraźnie nazwę i miasto.');
    }
  };
  recognition.onend = () => {
    if (onEnd) onEnd();
  };

  try {
    recognition.start();
    return recognition;
  } catch {
    if (onEnd) onEnd();
    return null;
  }
}

export class LiveDriveController {
  constructor({ onPosition, onHudUpdate, onOffRoute, onError }) {
    this.onPosition = onPosition;
    this.onHudUpdate = onHudUpdate;
    this.onOffRoute = onOffRoute;
    this.onError = onError;
    this.watchId = null;
    this.active = false;
    this.voiceEnabled = true;
    this.announcedKeys = new Set();
    this.evaluatedPoints = [];
    this.roadEvents = [];
    this.routeSamples = [];
    this.lastPos = null;
    this.lastRerouteMs = 0;
    this.rerouting = false;
    this.recentSpeeds = [];
    this.lastAdaptiveVoice = null;
  }

  /**
   * Detect dense urban / city driving so GoodRoad skips noisy off-route weather announcements
   * when maneuvering through city streets, roundabouts, or short detours near start/destination.
   */
  isDenseUrbanDriving(lat, lon, speedKmh) {
    if (typeof speedKmh === 'number' && speedKmh >= 0) {
      this.recentSpeeds.push(speedKmh);
      if (this.recentSpeeds.length > 10) this.recentSpeeds.shift();
    }

    const avgSpeed =
      this.recentSpeeds.length >= 3
        ? this.recentSpeeds.reduce((s, v) => s + v, 0) / this.recentSpeeds.length
        : speedKmh;

    // Clearly on a highway / expressway / fast intercity road
    if (typeof speedKmh === 'number' && speedKmh >= 62) return false;
    if (typeof avgSpeed === 'number' && avgSpeed >= 56) return false;

    // Near origin or destination (< 5.5 km) at city speeds -> dense urban maneuvering
    const first = this.evaluatedPoints[0];
    const last = this.evaluatedPoints[this.evaluatedPoints.length - 1];
    const nearStart = first && haversineMeters(lat, lon, first.lat, first.lon) < 5500;
    const nearEnd = last && haversineMeters(lat, lon, last.lat, last.lon) < 5500;
    if ((nearStart || nearEnd) && (speedKmh == null || speedKmh < 55)) {
      return true;
    }

    // Sustained low city speeds (< 46 km/h average) -> dense urban traffic
    if (typeof avgSpeed === 'number' && avgSpeed < 46) {
      return true;
    }
    return false;
  }

  setRoutePoints(points, routeCoords = null) {
    this.evaluatedPoints = points || [];
    this.announcedKeys.clear();
    this.lastAdaptiveVoice = null;
    if (Array.isArray(routeCoords) && routeCoords.length >= 2) {
      // Downsample route polyline (~every 8th point) for fast off-route distance check
      const step = Math.max(1, Math.floor(routeCoords.length / 260));
      this.routeSamples = routeCoords.filter((_, i) => i % step === 0 || i === routeCoords.length - 1);
    } else {
      this.routeSamples = this.evaluatedPoints.map((p) => [p.lat, p.lon]);
    }
  }

  setRoadEvents(events) {
    this.roadEvents = events || [];
  }

  setRerouting(flag) {
    this.rerouting = flag;
  }

  getLastPosition() {
    return this.lastPos;
  }

  distanceToRouteMeters(lat, lon) {
    if (!this.routeSamples || this.routeSamples.length === 0) return 0;
    let minD = Infinity;
    for (const [rLat, rLon] of this.routeSamples) {
      const d = haversineMeters(lat, lon, rLat, rLon);
      if (d < minD) minD = d;
    }
    return minD;
  }

  setVoiceEnabled(enabled) {
    this.voiceEnabled = enabled;
  }

  start() {
    if (!('geolocation' in navigator)) {
      if (this.onError) this.onError('Twoja przeglądarka nie obsługuje lokalizacji GPS.');
      return false;
    }
    this.stop();
    this.active = true;
    this.announcedKeys.clear();

    if (this.onHudUpdate) {
      this.onHudUpdate('Tryb jazdy GPS aktywny', 'Oczekiwanie na sygnał lokalizacji…', 0);
    }

    this.watchId = navigator.geolocation.watchPosition(
      (pos) => this.handlePosition(pos.coords.latitude, pos.coords.longitude, pos.coords.speed),
      (err) => {
        const msg =
          err.code === 1
            ? 'Brak zgody na lokalizację GPS. Zezwól przeglądarce na dostęp do lokalizacji.'
            : 'Chwilowy brak sygnału GPS…';
        if (this.onHudUpdate) this.onHudUpdate('Tryb jazdy — problem z GPS', msg, 1);
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
    );

    if (this.voiceEnabled) {
      speakPolish('Włączono tryb jazdy Goodroad. Będę informować o zbliżających się zmianach pogody na trasie.');
    }
    return true;
  }

  handlePosition(lat, lon, speedMs) {
    this.lastPos = { lat, lon };
    if (this.onPosition) this.onPosition(lat, lon);
    const speedKmh = typeof speedMs === 'number' && speedMs >= 0 ? Math.round(speedMs * 3.6) : null;

    if (!this.evaluatedPoints || this.evaluatedPoints.length === 0) {
      if (this.onHudUpdate) {
        this.onHudUpdate(
          `GPS aktywny${speedKmh != null ? ` • ${speedKmh} km/h` : ''}`,
          'Wyznacz trasę, aby monitorować nadchodzącą pogodę przed autem.',
          0
        );
      }
      return;
    }

    // Off-route detection (> 2500 m from planned route, 90s cooldown) -> automatic recalculation!
    // Skip off-route weather alerts during dense urban/city driving (unless diverged > 6 km).
    const distOffRouteM = this.distanceToRouteMeters(lat, lon);
    const nowMs = Date.now();
    const inDenseCity = this.isDenseUrbanDriving(lat, lon, speedKmh);
    const shouldReroute = distOffRouteM > 2500 && (!inDenseCity || distOffRouteM > 6000);
    if (shouldReroute && !this.rerouting && nowMs - this.lastRerouteMs > 90_000 && this.onOffRoute) {
      this.lastRerouteMs = nowMs;
      this.rerouting = true;
      if (this.onHudUpdate) {
        this.onHudUpdate(
          '🔄 Zmieniono trasę — przeliczam pogodę…',
          `Odchylenie ${(distOffRouteM / 1000).toFixed(1)} km. Sprawdzam warunki na nowej drodze.`,
          1
        );
      }
      this.onOffRoute(lat, lon, { inDenseCity });
      return;
    }

    // Find closest checkpoint to current car position
    let closestIdx = 0;
    let minD = Infinity;
    for (let i = 0; i < this.evaluatedPoints.length; i++) {
      const d = haversineMeters(lat, lon, this.evaluatedPoints[i].lat, this.evaluatedPoints[i].lon);
      if (d < minD) {
        minD = d;
        closestIdx = i;
      }
    }

    // Search ahead for upcoming point (~18+ km ahead) for dynamic-adaptive voice updates
    const curDistM = this.evaluatedPoints[closestIdx]?.distanceM || 0;
    const aheadPt =
      this.evaluatedPoints.find((p, i) => i >= closestIdx && (p.distanceM || 0) >= curDistM + 18_000) ||
      this.evaluatedPoints[Math.min(this.evaluatedPoints.length - 1, closestIdx + 1)];

    if (this.voiceEnabled && aheadPt) {
      const tNow = Math.round(aheadPt.weather.temp);
      const iconNow = aheadPt.hazard.wmo.icon;
      const sevNow = aheadPt.hazard.severity;
      const pNow = aheadPt.weather.precipitation || 0;
      const nowMs = Date.now();

      if (!this.lastAdaptiveVoice) {
        this.lastAdaptiveVoice = { t: tNow, icon: iconNow, sev: sevNow, p: pNow, distM: curDistM, ms: nowMs };
      } else {
        const prev = this.lastAdaptiveVoice;
        const distSinceKm = Math.abs(curDistM - prev.distM) / 1000;
        const minSince = (nowMs - prev.ms) / 60_000;
        const tempDiff = Math.abs(tNow - prev.t);
        const crossedFreeze = (prev.t > 1 && tNow <= 1) || (prev.t <= 1 && tNow >= 3);
        const precipChanged = (prev.p < 0.3 && pNow >= 0.6) || (prev.p >= 0.6 && pNow < 0.15);
        const isDynamic = sevNow !== prev.sev || crossedFreeze || precipChanged || iconNow !== prev.icon || tempDiff >= 3;
        const isMild = tempDiff >= 2;
        const aheadKm = Math.max(5, Math.round(haversineMeters(lat, lon, aheadPt.lat, aheadPt.lon) / 1000));

        if (isDynamic && distSinceKm >= 20 && minSince >= 10) {
          this.lastAdaptiveVoice = { t: tNow, icon: iconNow, sev: sevNow, p: pNow, distM: curDistM, ms: nowMs };
          const desc = aheadPt.hazard.alerts[0]?.title || aheadPt.hazard.wmo.text;
          speakPolish(`Zmiana pogody przed Tobą. Za około ${aheadKm} kilometrów: ${desc}, ${tNow} stopni.`);
        } else if (isMild && distSinceKm >= 70 && minSince >= 35) {
          this.lastAdaptiveVoice = { t: tNow, icon: iconNow, sev: sevNow, p: pNow, distM: curDistM, ms: nowMs };
          speakPolish(`Aktualizacja pogody przed Tobą. Za około ${aheadKm} kilometrów ${tNow} stopni, ${aheadPt.hazard.wmo.text}.`);
        }
      }
    }

    // Search ahead for the next checkpoint with hazard severity >= 1
    let upcomingHazardPt = null;
    for (let i = closestIdx; i < this.evaluatedPoints.length; i++) {
      if (this.evaluatedPoints[i].hazard.severity >= 1) {
        upcomingHazardPt = this.evaluatedPoints[i];
        break;
      }
    }

    if (!upcomingHazardPt) {
      const dest = this.evaluatedPoints[this.evaluatedPoints.length - 1];
      const remKm = Math.max(1, Math.round(haversineMeters(lat, lon, dest.lat, dest.lon) / 1000));
      if (this.onHudUpdate) {
        this.onHudUpdate(
          `Dobra pogoda do celu (${remKm} km)${speedKmh != null ? ` • ${speedKmh} km/h` : ''}`,
          'Brak zapowiadanych zagrożeń pogodowych przed Tobą.',
          0
        );
      }
      return;
    }

    const distToHazardKm = Math.max(1, Math.round(haversineMeters(lat, lon, upcomingHazardPt.lat, upcomingHazardPt.lon) / 1000));
    const topAlert = upcomingHazardPt.hazard.alerts[0];
    const title = `${topAlert.icon} Za ok. ${distToHazardKm} km: ${topAlert.title}`;
    const sub = `${upcomingHazardPt.placeName} • ${Math.round(upcomingHazardPt.weather.temp)}°C • ${topAlert.detail}`;

    if (this.onHudUpdate) {
      this.onHudUpdate(title, sub, upcomingHazardPt.hazard.severity);
    }

    // Announce automatically once when within 30 km of a warning/danger checkpoint
    const announceKey = `${upcomingHazardPt.index}-${topAlert.code}`;
    if (this.voiceEnabled && distToHazardKm <= 30 && !this.announcedKeys.has(announceKey)) {
      this.announcedKeys.add(announceKey);
      speakPolish(
        `Uwaga kierowco. Za około ${distToHazardKm} kilometrów, w okolicach ${upcomingHazardPt.placeName}, ${topAlert.title}. ${topAlert.detail}`
      );
    }
  }

  stop() {
    if (this.watchId != null) {
      navigator.geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
    this.active = false;
  }
}
