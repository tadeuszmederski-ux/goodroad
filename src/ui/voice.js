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

export function speakPolish(text) {
  if (!('speechSynthesis' in window)) return false;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'pl-PL';
    utter.rate = 1.02;
    const voice = pickPolishVoice();
    if (voice) utter.voice = voice;
    window.speechSynthesis.speak(utter);
    return true;
  } catch {
    return false;
  }
}

export function speakRouteBriefing(route, summary) {
  const distKm = Math.round(route.totalDistanceM / 1000);
  const durText = formatDuration(route.totalDurationS).replace(' h ', ' godzin ').replace(' h', ' godzin').replace(' min', ' minut');
  let msg = `Podsumowanie trasy GoodRoad. Dystans ${distKm} kilometrów, szacowany czas przejazdu ${durText}. `;

  if (route.trafficDelayS >= 180) {
    msg += `W tym opóźnienie w korkach około ${Math.round(route.trafficDelayS / 60)} minut. `;
  }

  msg += `Ocena warunków pogodowych: ${summary.score} na 100. `;

  if (summary.warnings.length === 0) {
    msg += 'Na całej trasie przewidywane są dobre warunki do jazdy, bez istotnych ostrzeżeń.';
  } else {
    const top = summary.warnings.slice(0, 2);
    msg += `Uwaga na utrudnienia pogodowe: `;
    for (const w of top) {
      msg += `${w.title}, w okolicach ${w.placeName}, około godziny ${formatClock(w.etaMs)}. `;
    }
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
  }

  setRoutePoints(points, routeCoords = null) {
    this.evaluatedPoints = points || [];
    this.announcedKeys.clear();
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

    // Off-route detection (> 3000 m from planned route, 90s cooldown) -> automatic recalculation!
    const distOffRouteM = this.distanceToRouteMeters(lat, lon);
    const nowMs = Date.now();
    if (distOffRouteM > 3000 && !this.rerouting && nowMs - this.lastRerouteMs > 90_000 && this.onOffRoute) {
      this.lastRerouteMs = nowMs;
      this.rerouting = true;
      if (this.onHudUpdate) {
        this.onHudUpdate(
          '🔄 Zjechano z trasy — przeliczam…',
          `Odchylenie ${(distOffRouteM / 1000).toFixed(1)} km. Wyznaczam nową drogę i pogodę do celu.`,
          1
        );
      }
      if (this.voiceEnabled) {
        speakPolish('Zjechano z zaplanowanej trasy. Przeliczam nową drogę i prognozę pogody z bieżącej pozycji.');
      }
      this.onOffRoute(lat, lon);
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

    // Check for nearby speed camera within 1.1 km
    if (this.voiceEnabled && this.roadEvents.length > 0) {
      for (const ev of this.roadEvents) {
        if (ev.kind !== 'camera' && ev.kind !== 'opp') continue;
        const dCam = haversineMeters(lat, lon, ev.lat, ev.lon);
        if (dCam <= 1100 && !this.announcedKeys.has(ev.id)) {
          this.announcedKeys.add(ev.id);
          const distM = Math.max(100, Math.round(dCam / 100) * 100);
          speakPolish(`Uwaga, za około ${distM} metrów ${ev.title}.`);
          break;
        }
      }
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
