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
    this.announcedCodeTimes = new Map();
    this.evaluatedPoints = [];
    this.roadEvents = [];
    this.fuelStations = [];
    this.routeSamples = []; // [{ lat, lon, distM }]
    this.totalRouteDistM = 0;
    this.lastPos = null;
    this.lastAltM = null;
    this.lastRerouteMs = 0;
    this.rerouting = false;
    this.offRouteStreak = 0;
    this.offRouteStartMs = 0;
    this.offRouteStartPos = null;
    this.recentSpeeds = [];
    this.lastAdaptiveVoice = null;
  }

  resetOffRouteTracker() {
    this.offRouteStreak = 0;
    this.offRouteStartMs = 0;
    this.offRouteStartPos = null;
  }

  /**
   * Check whether the new route's ahead weather meaningfully changed vs. the last spoken weather
   * so rerouting never repeats identical weather forecasts.
   */
  didAheadWeatherChange(points) {
    if (!Array.isArray(points) || points.length === 0) return false;
    const aheadPt =
      points.find((p) => (p.distanceM || 0) >= 15_000) ||
      points[Math.min(1, points.length - 1)] ||
      points[0];
    if (!aheadPt) return false;

    const tNow = Math.round(aheadPt.weather?.temp ?? 0);
    const iconNow = aheadPt.hazard?.wmo?.icon || '';
    const sevNow = aheadPt.hazard?.severity ?? 0;
    const pNow = aheadPt.weather?.precipitation || 0;
    const codeNow = aheadPt.hazard?.alerts?.[0]?.code || '';

    const prev = this.lastAdaptiveVoice;
    if (!prev) {
      this.lastAdaptiveVoice = { t: tNow, icon: iconNow, sev: sevNow, p: pNow, code: codeNow, distM: 0, ms: Date.now() };
      return sevNow >= 1;
    }

    const tempDiff = Math.abs(tNow - prev.t);
    const crossedFreeze = (prev.t > 1 && tNow <= 1) || (prev.t <= 1 && tNow >= 3);
    const precipChanged = (prev.p < 0.3 && pNow >= 0.6) || (prev.p >= 0.6 && pNow < 0.15);
    const changed =
      sevNow !== prev.sev ||
      (sevNow >= 1 && codeNow && codeNow !== prev.code) ||
      crossedFreeze ||
      precipChanged ||
      iconNow !== prev.icon ||
      tempDiff >= 2;

    if (changed) {
      this.lastAdaptiveVoice = { t: tNow, icon: iconNow, sev: sevNow, p: pNow, code: codeNow, distM: 0, ms: Date.now() };
    }
    return changed;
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

  setRoutePoints(points, routeCoords = null, totalDistanceM = null, { preserveVoiceHistory = false } = {}) {
    this.evaluatedPoints = points || [];
    this.announcedKeys.clear();
    this.resetOffRouteTracker();
    if (!preserveVoiceHistory) {
      this.lastAdaptiveVoice = null;
      this.announcedCodeTimes.clear();
    }

    if (Array.isArray(routeCoords) && routeCoords.length >= 2) {
      // Build dense samples with exact cumulative road distance along routeCoords
      const step = Math.max(1, Math.floor(routeCoords.length / 300));
      const samples = [];
      let cum = 0;
      for (let i = 0; i < routeCoords.length; i++) {
        if (i > 0) {
          cum += haversineMeters(routeCoords[i - 1][0], routeCoords[i - 1][1], routeCoords[i][0], routeCoords[i][1]);
        }
        if (i === 0 || i === routeCoords.length - 1 || i % step === 0) {
          samples.push({ lat: routeCoords[i][0], lon: routeCoords[i][1], distM: cum });
        }
      }
      const scale = totalDistanceM && cum > 0 ? totalDistanceM / cum : 1;
      this.routeSamples = samples.map((s) => ({ lat: s.lat, lon: s.lon, distM: Math.round(s.distM * scale) }));
      this.totalRouteDistM = Math.round(totalDistanceM || cum);
    } else {
      this.routeSamples = this.evaluatedPoints.map((p) => ({ lat: p.lat, lon: p.lon, distM: p.distanceM || 0 }));
      const lastPt = this.evaluatedPoints[this.evaluatedPoints.length - 1];
      this.totalRouteDistM = Math.round(totalDistanceM || lastPt?.distanceM || 0);
    }
  }

  setFuelStations(stations) {
    this.fuelStations = stations || [];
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

  projectOntoRoute(lat, lon) {
    if (!this.routeSamples || this.routeSamples.length === 0) {
      return { offRouteM: 0, carRouteDistM: 0 };
    }
    if (this.routeSamples.length === 1) {
      const s = this.routeSamples[0];
      return { offRouteM: haversineMeters(lat, lon, s.lat, s.lon), carRouteDistM: s.distM };
    }

    let bestIdx = 0;
    let minD = Infinity;
    for (let i = 0; i < this.routeSamples.length; i++) {
      const s = this.routeSamples[i];
      const d = haversineMeters(lat, lon, s.lat, s.lon);
      if (d < minD) {
        minD = d;
        bestIdx = i;
      }
    }

    // Project orthogonally onto nearby polyline segments so curves never inflate offRouteM!
    let bestOffM = minD;
    let bestDistM = this.routeSamples[bestIdx].distM;
    const segStart = Math.max(0, bestIdx - 4);
    const segEnd = Math.min(this.routeSamples.length - 2, bestIdx + 3);
    for (let i = segStart; i <= segEnd; i++) {
      const a = this.routeSamples[i];
      const b = this.routeSamples[i + 1];
      const cosLat = Math.cos((a.lat * Math.PI) / 180);
      const ax = a.lon * cosLat;
      const ay = a.lat;
      const bx = b.lon * cosLat;
      const by = b.lat;
      const px = lon * cosLat;
      const py = lat;
      const dx = bx - ax;
      const dy = by - ay;
      const lenSq = dx * dx + dy * dy;
      if (lenSq <= 1e-12) continue;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
      const projLat = a.lat + t * (b.lat - a.lat);
      const projLon = a.lon + t * (b.lon - a.lon);
      const offM = haversineMeters(lat, lon, projLat, projLon);
      if (offM < bestOffM) {
        bestOffM = offM;
        bestDistM = Math.round(a.distM + t * (b.distM - a.distM));
      }
    }

    return { offRouteM: bestOffM, carRouteDistM: bestDistM };
  }

  pickNextFuelStation(carRouteDistM) {
    const ahead = (this.fuelStations || []).filter((st) => st.routeDistM >= carRouteDistM - 200);
    if (ahead.length === 0) return null;
    const first = ahead[0];
    if (first.sideShort === 'L' && first.isMotorway) {
      const rightTwin = ahead.find(
        (st) => st.sideShort === 'P' && Math.abs(st.routeDistM - first.routeDistM) <= 1400
      );
      if (rightTwin) return rightTwin;
    }
    return first;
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
      this.onHudUpdate('Tryb jazdy GPS', 'Szukam sygnału GPS…', 0);
    }

    this.watchId = navigator.geolocation.watchPosition(
      (pos) =>
        this.handlePosition(
          pos.coords.latitude,
          pos.coords.longitude,
          pos.coords.speed,
          pos.coords.altitude,
          pos.coords.accuracy
        ),
      (err) => {
        const msg =
          err.code === 1
            ? 'Brak zgody na GPS'
            : 'Brak sygnału GPS…';
        if (this.onHudUpdate) this.onHudUpdate('Problem z GPS', msg, 1);
      },
      { enableHighAccuracy: true, maximumAge: 4000, timeout: 15000 }
    );

    if (this.voiceEnabled) {
      speakPolish('Włączono tryb jazdy Goodroad.');
    }
    return true;
  }

  handlePosition(lat, lon, speedMs, rawAltitudeM = null, accuracyM = null) {
    this.lastPos = { lat, lon };
    // Convert WGS84 ellipsoidal GPS altitude to approx Poland MSL (-38 m) if available
    const gpsAltM = typeof rawAltitudeM === 'number' && !Number.isNaN(rawAltitudeM)
      ? Math.max(0, Math.round(rawAltitudeM - 38))
      : null;

    const speedKmh = typeof speedMs === 'number' && speedMs >= 0 ? Math.round(speedMs * 3.6) : null;

    if (!this.evaluatedPoints || this.evaluatedPoints.length === 0) {
      this.lastAltM = gpsAltM;
      if (this.onPosition) this.onPosition(lat, lon, gpsAltM);
      if (this.onHudUpdate) {
        const altBit = gpsAltM != null ? ` • ⛰️ ${gpsAltM} m` : '';
        this.onHudUpdate(
          `GPS aktywny${speedKmh != null ? ` • ${speedKmh} km/h` : ''}${altBit}`,
          'Wyznacz trasę',
          0
        );
      }
      return;
    }

    // Exact road-distance projection along the dense polyline (matches Google Maps km!)
    const { offRouteM, carRouteDistM } = this.projectOntoRoute(lat, lon);

    // Find closest checkpoint (for elevation fallback & ahead scan)
    let closestIdx = 0;
    let minD = Infinity;
    for (let i = 0; i < this.evaluatedPoints.length; i++) {
      const d = haversineMeters(lat, lon, this.evaluatedPoints[i].lat, this.evaluatedPoints[i].lon);
      if (d < minD) {
        minD = d;
        closestIdx = i;
      }
    }

    const altM = gpsAltM ?? this.evaluatedPoints[closestIdx]?.elevationM ?? null;
    this.lastAltM = altM;
    if (this.onPosition) this.onPosition(lat, lon, altM);

    // Relaxed, hysteresis-confirmed off-route detection (no false triggers on junctions/GPS jitter!):
    // - Ignore inaccurate fixes (> 120 m) for off-route detection.
    // - City: confirm >= 1.5 km off-route across >= 3 accurate fixes (>= 20s, >= 350 m moved) -> SILENT route update (no weather speech).
    // - Intercity: confirm >= 3.5 km off-route across >= 3 accurate fixes (>= 25s, >= 500 m moved) -> route update (speak only if weather changed).
    const nowMs = Date.now();
    const inDenseCity = this.isDenseUrbanDriving(lat, lon, speedKmh);
    const isAccurateFix = accuracyM == null || (!Number.isNaN(accuracyM) && accuracyM <= 120);
    const offThresholdM = inDenseCity ? 1500 : 3500;
    const resetThresholdM = inDenseCity ? 900 : 2200;
    const requiredDurationMs = inDenseCity ? 20_000 : 25_000;
    const requiredMovedM = inDenseCity ? 350 : 500;

    if (isAccurateFix) {
      if (offRouteM > offThresholdM) {
        if (this.offRouteStreak === 0) {
          this.offRouteStartMs = nowMs;
          this.offRouteStartPos = { lat, lon };
        }
        this.offRouteStreak += 1;
      } else if (offRouteM < resetThresholdM) {
        this.resetOffRouteTracker();
      }
    }

    const movedSinceOffStartM = this.offRouteStartPos
      ? haversineMeters(this.offRouteStartPos.lat, this.offRouteStartPos.lon, lat, lon)
      : 0;
    const sustainedOffRoute =
      this.offRouteStreak >= 3 &&
      nowMs - this.offRouteStartMs >= requiredDurationMs &&
      movedSinceOffStartM >= requiredMovedM;
    const cooldownOk = nowMs - this.lastRerouteMs > 180_000 || (offRouteM > 8000 && nowMs - this.lastRerouteMs > 60_000);

    if (sustainedOffRoute && !this.rerouting && cooldownOk && this.onOffRoute) {
      this.lastRerouteMs = nowMs;
      this.resetOffRouteTracker();
      this.rerouting = true;
      if (this.onHudUpdate) {
        this.onHudUpdate('🔄 Aktualizuję trasę…', `Odchylenie ${(offRouteM / 1000).toFixed(1)} km`, 0);
      }
      this.onOffRoute(lat, lon, { inDenseCity });
      return;
    }

    // Upcoming point (~15+ km ahead along actual road) for pill-style HUD & dynamic voice updates
    const aheadPt =
      this.evaluatedPoints.find((p) => (p.distanceM || 0) >= carRouteDistM + 15_000) ||
      this.evaluatedPoints[Math.min(this.evaluatedPoints.length - 1, closestIdx + 1)] ||
      this.evaluatedPoints[this.evaluatedPoints.length - 1];

    const remRoadKm = Math.max(1, Math.round((this.totalRouteDistM - carRouteDistM) / 1000));
    const aheadRoadKm = Math.max(1, Math.round(((aheadPt?.distanceM || this.totalRouteDistM) - carRouteDistM) / 1000));

    if (this.voiceEnabled && aheadPt) {
      const tNow = Math.round(aheadPt.weather.temp);
      const iconNow = aheadPt.hazard.wmo.icon;
      const sevNow = aheadPt.hazard.severity;
      const pNow = aheadPt.weather.precipitation || 0;

      if (!this.lastAdaptiveVoice) {
        this.lastAdaptiveVoice = { t: tNow, icon: iconNow, sev: sevNow, p: pNow, distM: carRouteDistM, ms: nowMs };
      } else {
        const prev = this.lastAdaptiveVoice;
        const distSinceKm = Math.abs(carRouteDistM - prev.distM) / 1000;
        const minSince = (nowMs - prev.ms) / 60_000;
        const tempDiff = Math.abs(tNow - prev.t);
        const crossedFreeze = (prev.t > 1 && tNow <= 1) || (prev.t <= 1 && tNow >= 3);
        const precipChanged = (prev.p < 0.3 && pNow >= 0.6) || (prev.p >= 0.6 && pNow < 0.15);
        const isDynamic = sevNow !== prev.sev || crossedFreeze || precipChanged || iconNow !== prev.icon || tempDiff >= 3;
        const isMild = tempDiff >= 2;

        if (isDynamic && distSinceKm >= 20 && minSince >= 10) {
          this.lastAdaptiveVoice = { t: tNow, icon: iconNow, sev: sevNow, p: pNow, distM: carRouteDistM, ms: nowMs };
          const desc = aheadPt.hazard.alerts[0]?.title || aheadPt.hazard.wmo.text;
          speakPolish(`Zmiana pogody przed Tobą. Za około ${aheadRoadKm} kilometrów: ${desc}, ${tNow} stopni.`);
        } else if (isMild && distSinceKm >= 70 && minSince >= 35) {
          this.lastAdaptiveVoice = { t: tNow, icon: iconNow, sev: sevNow, p: pNow, distM: carRouteDistM, ms: nowMs };
          speakPolish(`Aktualizacja pogody przed Tobą. Za około ${aheadRoadKm} kilometrów ${tNow} stopni, ${aheadPt.hazard.wmo.text}.`);
        }
      }
    }

    // Nearest upcoming fuel station along the road + altitude snippet
    const nextFuel = this.pickNextFuelStation(carRouteDistM);
    const fuelRoadKm = nextFuel ? Math.max(1, Math.round((nextFuel.routeDistM - carRouteDistM) / 1000)) : null;
    const fuelBit = nextFuel
      ? ` • ⛽ ${nextFuel.brand} ${fuelRoadKm} km${nextFuel.sideShort ? ` ${nextFuel.sideShort}` : ''}`
      : '';
    const altBit = altM != null ? ` • ⛰️ ${altM} m` : '';

    // Search ahead for the next checkpoint with hazard severity >= 1
    const upcomingHazardPt = this.evaluatedPoints.find(
      (p) => (p.distanceM || 0) >= carRouteDistM + 2000 && p.hazard.severity >= 1
    );

    if (!upcomingHazardPt) {
      const aheadIcon = aheadPt?.hazard?.wmo?.icon || '⛅';
      const aheadTemp = aheadPt ? `${Math.round(aheadPt.weather.temp)}°C` : '';
      if (this.onHudUpdate) {
        this.onHudUpdate(
          `✅ Dobra droga • ${remRoadKm} km • ${aheadIcon} ${aheadTemp}`,
          `Brak zagrożeń${fuelBit}${altBit}`,
          0
        );
      }
      return;
    }

    const distToHazardKm = Math.max(1, Math.round(((upcomingHazardPt.distanceM || carRouteDistM) - carRouteDistM) / 1000));
    const topAlert = upcomingHazardPt.hazard.alerts[0];
    const title = `${topAlert.icon} ${distToHazardKm} km • ${Math.round(upcomingHazardPt.weather.temp)}°C • ${topAlert.title}`;
    const sub = `${remRoadKm} km${fuelBit}${altBit}`;

    if (this.onHudUpdate) {
      this.onHudUpdate(title, sub, upcomingHazardPt.hazard.severity);
    }

    // Announce automatically once when within 25 km of a warning/danger checkpoint (avoid repeating same code within 25 min!)
    const announceKey = `${upcomingHazardPt.index}-${topAlert.code}`;
    const lastCodeMs = this.announcedCodeTimes.get(topAlert.code) || 0;
    if (
      this.voiceEnabled &&
      distToHazardKm <= 25 &&
      !this.announcedKeys.has(announceKey) &&
      nowMs - lastCodeMs > 25 * 60_000
    ) {
      this.announcedKeys.add(announceKey);
      this.announcedCodeTimes.set(topAlert.code, nowMs);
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
