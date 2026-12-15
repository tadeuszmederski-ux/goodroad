// Official External Weather Warnings: IMGW-PIB (Polish National Meteorological Service, free public API)

const IMGW_METEO_URL = 'https://danepubliczne.imgw.pl/api/data/warningsmeteo';

// Approximate bounding boxes & centers for all 16 Polish voivodeships (TERYT prefix 02..32)
const PL_VOIVODESHIPS = [
  { code: '02', name: 'dolnośląskie', minLat: 50.09, maxLat: 51.80, minLon: 14.81, maxLon: 17.80, cLat: 51.10, cLon: 16.40 },
  { code: '04', name: 'kujawsko-pomorskie', minLat: 52.33, maxLat: 53.78, minLon: 17.24, maxLon: 19.76, cLat: 53.05, cLon: 18.50 },
  { code: '06', name: 'lubelskie', minLat: 50.25, maxLat: 52.29, minLon: 21.61, maxLon: 24.15, cLat: 51.25, cLon: 22.90 },
  { code: '08', name: 'lubuskie', minLat: 51.36, maxLat: 53.12, minLon: 14.53, maxLon: 16.42, cLat: 52.25, cLon: 15.50 },
  { code: '10', name: 'łódzkie', minLat: 50.84, maxLat: 52.39, minLon: 18.07, maxLon: 20.66, cLat: 51.60, cLon: 19.45 },
  { code: '12', name: 'małopolskie', minLat: 49.17, maxLat: 50.52, minLon: 19.08, maxLon: 21.42, cLat: 49.85, cLon: 20.25 },
  { code: '14', name: 'mazowieckie', minLat: 51.01, maxLat: 53.48, minLon: 19.25, maxLon: 23.13, cLat: 52.25, cLon: 21.05 },
  { code: '16', name: 'opolskie', minLat: 49.97, maxLat: 51.19, minLon: 16.90, maxLon: 18.70, cLat: 50.65, cLon: 17.90 },
  { code: '18', name: 'podkarpackie', minLat: 49.00, maxLat: 50.82, minLon: 21.14, maxLon: 23.55, cLat: 49.95, cLon: 22.20 },
  { code: '20', name: 'podlaskie', minLat: 52.28, maxLat: 54.41, minLon: 21.59, maxLon: 23.95, cLat: 53.25, cLon: 22.95 },
  { code: '22', name: 'pomorskie', minLat: 53.49, maxLat: 54.84, minLon: 16.69, maxLon: 19.65, cLat: 54.20, cLon: 18.15 },
  { code: '24', name: 'śląskie', minLat: 49.39, maxLat: 51.10, minLon: 18.03, maxLon: 19.97, cLat: 50.25, cLon: 19.00 },
  { code: '26', name: 'świętokrzyskie', minLat: 50.18, maxLat: 51.34, minLon: 19.70, maxLon: 21.87, cLat: 50.75, cLon: 20.75 },
  { code: '28', name: 'warmińsko-mazurskie', minLat: 53.13, maxLat: 54.45, minLon: 19.12, maxLon: 22.80, cLat: 53.85, cLon: 20.90 },
  { code: '30', name: 'wielkopolskie', minLat: 51.10, maxLat: 53.65, minLon: 15.77, maxLon: 19.10, cLat: 52.35, cLon: 17.35 },
  { code: '32', name: 'zachodniopomorskie', minLat: 52.62, maxLat: 54.57, minLon: 14.12, maxLon: 16.98, cLat: 53.60, cLon: 15.55 }
];

let cachedWarnings = null;
let cachedAtMs = 0;

function pickImgwIcon(name) {
  const n = (name || '').toLowerCase();
  if (n.includes('marzn') || n.includes('oblodz') || n.includes('gołoled')) return '🧊';
  if (n.includes('burz') || n.includes('grad')) return '⛈️';
  if (n.includes('śnieg') || n.includes('zawie') || n.includes('zamiec')) return '❄️';
  if (n.includes('mgł')) return '🌫️';
  if (n.includes('wiatr')) return '💨';
  if (n.includes('deszcz') || n.includes('opad')) return '🌧️';
  if (n.includes('mróz') || n.includes('przymroz')) return '🌡️';
  return '⚠️';
}

function parseImgwDate(str) {
  if (!str) return null;
  const iso = String(str).trim().replace(' ', 'T');
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Determine which Polish voivodeship TERYT code (02..32) contains (lat, lon).
 * Returns null if outside Poland.
 */
export function resolvePolishVoivodeship(lat, lon) {
  if (lat < 48.95 || lat > 54.90 || lon < 14.05 || lon > 24.20) return null;
  const candidates = PL_VOIVODESHIPS.filter(
    (v) => lat >= v.minLat && lat <= v.maxLat && lon >= v.minLon && lon <= v.maxLon
  );
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];

  // If boxes overlap slightly near border, pick closest voivodeship centroid
  let best = candidates[0];
  let bestD = Infinity;
  for (const c of candidates) {
    const d = (lat - c.cLat) ** 2 + ((lon - c.cLon) * 0.65) ** 2;
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

/**
 * Fetch active official IMGW-PIB weather warnings (cached 10 minutes).
 */
export async function fetchImgwWarnings(forceRefresh = false) {
  if (!forceRefresh && cachedWarnings && Date.now() - cachedAtMs < 10 * 60_000) {
    return cachedWarnings;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6500);
    const res = await fetch(IMGW_METEO_URL, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return cachedWarnings || [];
    const raw = await res.json();
    if (!Array.isArray(raw)) return [];

    const parsed = raw
      .map((item) => {
        const degree = Math.max(1, Math.min(3, parseInt(item.stopien, 10) || 1));
        const voivCodes = new Set(
          (Array.isArray(item.teryt) ? item.teryt : [])
            .map((t) => String(t).slice(0, 2))
            .filter((c) => c.length === 2)
        );
        return {
          id: item.id || `${item.nazwa_zdarzenia}-${item.obowiazuje_od}`,
          source: 'IMGW-PIB',
          name: (item.nazwa_zdarzenia || 'Ostrzeżenie IMGW').trim(),
          degree,
          severity: degree, // 1=Uwaga, 2=Trudne, 3=Groźne
          probability: parseInt(item.prawdopodobienstwo, 10) || null,
          icon: pickImgwIcon(item.nazwa_zdarzenia),
          fromMs: parseImgwDate(item.obowiazuje_od),
          toMs: parseImgwDate(item.obowiazuje_do),
          text: String(item.tresc || '').replace(/\s+/g, ' ').trim(),
          voivCodes
        };
      })
      .filter((w) => w.voivCodes.size > 0);

    cachedWarnings = parsed;
    cachedAtMs = Date.now();
    return parsed;
  } catch {
    return cachedWarnings || [];
  }
}

/**
 * Match official IMGW-PIB warnings against the exact voivodeships and passage times (etaMs) of a route.
 */
export function matchImgwWarningsForRoute(evaluatedPoints, imgwWarnings) {
  if (!Array.isArray(evaluatedPoints) || evaluatedPoints.length === 0 || !Array.isArray(imgwWarnings) || imgwWarnings.length === 0) {
    return [];
  }

  const matched = [];
  for (const w of imgwWarnings) {
    let firstPt = null;
    let lastPt = null;
    const hitRegions = new Set();

    for (let i = 0; i < evaluatedPoints.length; i++) {
      const pt = evaluatedPoints[i];
      const voiv = resolvePolishVoivodeship(pt.lat, pt.lon);
      if (!voiv || !w.voivCodes.has(voiv.code)) continue;

      // Check time overlap (with ±30 min buffer around passage ETA)
      const eta = pt.etaMs;
      if (w.fromMs && eta < w.fromMs - 30 * 60_000) continue;
      if (w.toMs && eta > w.toMs + 30 * 60_000) continue;

      if (!firstPt) firstPt = { pt, idx: i };
      lastPt = { pt, idx: i };
      hitRegions.add(voiv.name);
    }

    if (firstPt) {
      const regionsText = [...hitRegions].join(', ');
      const probText = w.probability ? ` (prawdop. ${w.probability}%)` : '';
      matched.push({
        code: `imgw_${w.id}`,
        source: 'IMGW-PIB',
        severity: w.severity,
        icon: w.icon,
        title: `IMGW st. ${w.degree}: ${w.name}`,
        detail: `${w.text || w.name}${probText} [woj. ${regionsText}]`,
        pointIndex: firstPt.idx,
        placeName: firstPt.pt.placeName || `woj. ${regionsText}`,
        endPlace: lastPt?.pt?.placeName || firstPt.pt.placeName,
        etaMs: firstPt.pt.etaMs,
        distanceKm: Math.round((firstPt.pt.distanceM || 0) / 1000)
      });
    }
  }

  // Deduplicate identical IMGW event names overlapping on the same route (keep highest degree)
  const byName = new Map();
  for (const m of matched) {
    const key = m.title.toLowerCase();
    const prev = byName.get(key);
    if (!prev || m.severity > prev.severity || m.pointIndex < prev.pointIndex) {
      byName.set(key, m);
    }
  }

  return [...byName.values()].sort((a, b) => b.severity - a.severity || a.pointIndex - b.pointIndex);
}
