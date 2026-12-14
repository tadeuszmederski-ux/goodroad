// GoodRoad by eko-info — configuration, presets, WMO weather codes (PL), and settings persistence

export const APP_VERSION = '1.4.2';
const STORAGE_KEY = 'goodroad_settings_v1';
const HISTORY_KEY = 'goodroad_place_history_v1';
const LAST_ROUTE_KEY = 'goodroad_last_route_v1';

export function loadPlaceHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function addPlaceToHistory(place) {
  if (!place || !place.label || typeof place.lat !== 'number' || typeof place.lon !== 'number') return;
  try {
    const labelClean = place.label.trim();
    if (!labelClean || labelClean === 'Bieżąca pozycja GPS') return;
    const list = loadPlaceHistory().filter(
      (p) =>
        p.label.toLowerCase() !== labelClean.toLowerCase() &&
        !(Math.abs(p.lat - place.lat) < 0.005 && Math.abs(p.lon - place.lon) < 0.005)
    );
    list.unshift({ label: labelClean, lat: place.lat, lon: place.lon, usedAt: Date.now() });
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 10)));
  } catch {
    // ignore storage errors
  }
}

export function removePlaceFromHistory(label) {
  try {
    const list = loadPlaceHistory().filter((p) => p.label !== label);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

export function clearPlaceHistory() {
  try {
    localStorage.removeItem(HISTORY_KEY);
  } catch {
    // ignore
  }
}

export function saveLastRoute(origin, destination, waypoints = []) {
  if (!origin || !destination) return;
  try {
    const payload = {
      origin: { label: origin.label, lat: origin.lat, lon: origin.lon },
      destination: { label: destination.label, lat: destination.lat, lon: destination.lon },
      waypoints: (waypoints || [])
        .filter((w) => w && w.label && typeof w.lat === 'number')
        .map((w) => ({ label: w.label, lat: w.lat, lon: w.lon, stopMinutes: w.stopMinutes || 0 }))
    };
    localStorage.setItem(LAST_ROUTE_KEY, JSON.stringify(payload));
  } catch {
    // ignore
  }
}

export function loadLastRoute() {
  try {
    const raw = localStorage.getItem(LAST_ROUTE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.origin?.label && parsed?.destination?.label) return parsed;
    return null;
  } catch {
    return null;
  }
}

export const DEFAULT_SETTINGS = {
  provider: 'osm', // 'osm' | 'google'
  googleApiKey: '',
  tomtomApiKey: '',
  homeAddress: null, // { label, lat, lon } stored privately in localStorage only
  showTraffic: true,
  autoVoice: true,
  theme: 'dark' // 'dark' | 'light'
};

export function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_SETTINGS, ...parsed };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota errors
  }
}

export const SEVERITY_COLORS = {
  0: '#22c55e', // Dobre
  1: '#eab308', // Uwaga
  2: '#f97316', // Trudne
  3: '#ef4444'  // Niebezpiecznie
};

export const SEVERITY_LABELS = {
  0: 'Dobre',
  1: 'Uwaga',
  2: 'Trudne',
  3: 'Groźne'
};

export const PRESET_ROUTES = {
  'waw-zak': {
    origin: { label: 'Warszawa', lat: 52.2297, lon: 21.0122 },
    destination: { label: 'Zakopane', lat: 49.2992, lon: 19.9496 }
  },
  'gda-kra': {
    origin: { label: 'Gdańsk', lat: 54.3520, lon: 18.6466 },
    destination: { label: 'Kraków', lat: 50.0647, lon: 19.9450 }
  },
  'wro-swi': {
    origin: { label: 'Wrocław', lat: 51.1079, lon: 17.0385 },
    destination: { label: 'Świnoujście', lat: 53.9105, lon: 14.2471 }
  }
};

export function describeWmoCode(code, isDay = 1) {
  const map = {
    0: { text: isDay ? 'Bezchmurnie' : 'Pogodna noc', icon: isDay ? '☀️' : '🌙' },
    1: { text: 'Przeważnie bezchmurnie', icon: isDay ? '🌤️' : '🌙' },
    2: { text: 'Częściowe zachmurzenie', icon: isDay ? '⛅' : '☁️' },
    3: { text: 'Pochmurno', icon: '☁️' },
    45: { text: 'Mgła', icon: '🌫️' },
    48: { text: 'Mgła osadzająca szadź', icon: '🌫️' },
    51: { text: 'Lekka mżawka', icon: '🌦️' },
    53: { text: 'Umiarkowana mżawka', icon: '🌦️' },
    55: { text: 'Gęsta mżawka', icon: '🌧️' },
    56: { text: 'Marznąca mżawka (gołoledź!)', icon: '🧊' },
    57: { text: 'Silna marznąca mżawka', icon: '🧊' },
    61: { text: 'Słaby deszcz', icon: '🌦️' },
    63: { text: 'Umiarkowany deszcz', icon: '🌧️' },
    65: { text: 'Silny deszcz', icon: '⛈️' },
    66: { text: 'Marznący deszcz (gołoledź!)', icon: '🧊' },
    67: { text: 'Silny marznący deszcz', icon: '🧊' },
    71: { text: 'Słabe opady śniegu', icon: '🌨️' },
    73: { text: 'Umiarkowane opady śniegu', icon: '🌨️' },
    75: { text: 'Intensywne opady śniegu', icon: '❄️' },
    77: { text: 'Ziarna śnieżne', icon: '🌨️' },
    80: { text: 'Przelotny deszcz', icon: '🌦️' },
    81: { text: 'Silny przelotny deszcz', icon: '🌧️' },
    82: { text: 'Ulewny deszcz', icon: '⛈️' },
    85: { text: 'Przelotny śnieg', icon: '🌨️' },
    86: { text: 'Śnieżyca', icon: '❄️' },
    95: { text: 'Burza', icon: '⛈️' },
    96: { text: 'Burza z drobnym gradem', icon: '⛈️' },
    99: { text: 'Gwałtowna burza z gradem', icon: '⛈️' }
  };
  return map[code] || { text: 'Zmienne warunki', icon: '🌥️' };
}

export function formatDuration(seconds) {
  const totalMin = Math.max(1, Math.round(seconds / 60));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} h`;
  return `${h} h ${m} min`;
}

export function formatDistance(meters) {
  const km = meters / 1000;
  if (km < 10) return `${km.toFixed(1)} km`;
  return `${Math.round(km)} km`;
}

export function formatClock(ms) {
  const d = new Date(ms);
  return d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
}

/**
 * Adaptively pick which evaluated checkpoints should display weather pills on the map:
 * - Short trips (<= 25 km): minimal (Start + End, or just End if ultra-short with identical weather)
 * - Long trips:
 *   * Dynamic / changing weather (hazard, precip, WMO icon, >=3°C temp or >=15 km/h wind shift) -> every ~22 km (12 km for danger)
 *   * Mildly changing weather (2°C or >=10 km/h gust shift) -> every ~65 km
 *   * Nearly constant weather (<=1°C, same conditions) -> every ~135 km
 */
export function selectAdaptiveMapPointIndices(points) {
  if (!Array.isArray(points) || points.length === 0) return [];
  if (points.length <= 2) {
    // Even on ultra-short (< 10 km) trips with virtually identical weather, avoid overlapping start+end pills
    if (points.length === 2) {
      const a = points[0];
      const b = points[1];
      const distKm = ((b.distanceM || 0) - (a.distanceM || 0)) / 1000;
      const sameWeather =
        Math.abs(Math.round(a.weather.temp) - Math.round(b.weather.temp)) <= 1 &&
        a.hazard.severity === b.hazard.severity &&
        a.hazard.wmo.icon === b.hazard.wmo.icon;
      if (distKm < 10 && sameWeather) {
        return [1]; // single crisp pill at destination (upcoming condition)
      }
    }
    return points.map((_, i) => i);
  }

  const lastIdx = points.length - 1;
  const totalKm = (points[lastIdx].distanceM || 0) / 1000;
  const kept = [0];
  let lastKept = points[0];

  for (let i = 1; i < lastIdx; i++) {
    const pt = points[i];
    const distFromPrevKm = ((pt.distanceM || 0) - (lastKept.distanceM || 0)) / 1000;
    const distToEndKm = ((points[lastIdx].distanceM || 0) - (pt.distanceM || 0)) / 1000;

    // Always keep explicit user waypoints (e.g. added gas stations / stops)
    if (pt.kind === 'waypoint') {
      kept.push(i);
      lastKept = pt;
      continue;
    }

    // Never crowd right next to the destination pin
    if (distToEndKm < Math.min(18, totalKm * 0.16)) {
      continue;
    }

    const sevChanged =
      pt.hazard.severity !== lastKept.hazard.severity ||
      (pt.hazard.alerts[0]?.code || '') !== (lastKept.hazard.alerts[0]?.code || '');
    const precipChanged =
      (pt.weather.precipitation >= 0.4) !== (lastKept.weather.precipitation >= 0.4) ||
      Math.abs((pt.weather.precipitation || 0) - (lastKept.weather.precipitation || 0)) >= 1.2;
    const wmoChanged = pt.hazard.wmo.icon !== lastKept.hazard.wmo.icon;
    const tempDiff = Math.abs(Math.round(pt.weather.temp) - Math.round(lastKept.weather.temp));
    const gustDiff = Math.abs(Math.round(pt.weather.windGusts || 0) - Math.round(lastKept.weather.windGusts || 0));

    let minSpacingKm;
    if (pt.hazard.severity >= 2 && sevChanged) {
      minSpacingKm = 12; // dangerous weather transition
    } else if (sevChanged || precipChanged || wmoChanged || tempDiff >= 3 || gustDiff >= 15) {
      minSpacingKm = 22; // dynamic / changing weather
    } else if (tempDiff >= 2 || gustDiff >= 10) {
      minSpacingKm = 65; // mildly changing weather
    } else {
      minSpacingKm = 135; // nearly unchanging weather -> very clean map
    }

    if (distFromPrevKm >= minSpacingKm) {
      kept.push(i);
      lastKept = pt;
    }
  }

  kept.push(lastIdx);
  return kept;
}

export function formatDayClock(ms) {
  const d = new Date(ms);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const time = formatClock(ms);
  if (sameDay) return time;
  const day = d.toLocaleDateString('pl-PL', { weekday: 'short', day: 'numeric', month: 'short' });
  return `${day}, ${time}`;
}

export function toDatetimeLocalValue(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function windDirLabel(deg) {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return dirs[idx];
}

/**
 * Meteorology windDirDeg = direction wind blows FROM (0 = North).
 * Returns CSS arrow rotation (pointing where wind blows TO) and relation to car heading.
 */
export function describeRelativeWind(windDirDeg, bearingDeg = 0) {
  const blowToDeg = (((windDirDeg || 0) + 180) % 360 + 360) % 360;
  const diff = Math.abs(((((windDirDeg || 0) - (bearingDeg || 0)) % 360) + 540) % 360 - 180);
  let relation = 'boczny';
  if (diff <= 40) relation = 'czołowy';
  else if (diff >= 140) relation = 'w plecy';
  return {
    blowToDeg: Math.round(blowToDeg),
    relation,
    isCrosswind: relation === 'boczny',
    compass: windDirLabel(windDirDeg || 0)
  };
}
