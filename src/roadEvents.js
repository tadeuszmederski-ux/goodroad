// Automatic Roadworks (Utrudnienia) & Roadside Fuel Stations (Stacje paliw) along route via OSM Overpass API

import { haversineMeters } from './routing.js';

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter'
];

async function queryOverpass(query, timeoutMs = 11000) {
  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal
      });
      clearTimeout(timer);
      if (res.ok) {
        return await res.json();
      }
    } catch {
      // Try next Overpass mirror
    }
  }
  return null;
}

function buildRouteSamples(coords, stepMeters = 250) {
  const samples = [];
  let cumDist = 0;
  let lastKeptDist = -stepMeters;

  for (let i = 0; i < coords.length; i++) {
    if (i > 0) {
      cumDist += haversineMeters(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
    }
    if (i === 0 || i === coords.length - 1 || cumDist - lastKeptDist >= stepMeters) {
      samples.push({ lat: coords[i][0], lon: coords[i][1], distM: cumDist });
      lastKeptDist = cumDist;
    }
  }
  return samples;
}

/**
 * Find closest point on route samples, plus left/right side of road relative to driving direction.
 */
function closestRouteMatch(lat, lon, samples) {
  let bestDist = Infinity;
  let bestIdx = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (Math.abs(s.lat - lat) > 0.012 || Math.abs(s.lon - lon) > 0.018) continue;
    const d = haversineMeters(lat, lon, s.lat, s.lon);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }

  const best = samples[bestIdx];
  let side = 'center';
  if (bestDist >= 12 && samples.length >= 2) {
    const prev = samples[Math.max(0, bestIdx - 1)];
    const next = samples[Math.min(samples.length - 1, bestIdx + 1)];
    const cosLat = Math.cos((best.lat * Math.PI) / 180);
    const tx = (next.lon - prev.lon) * cosLat;
    const ty = next.lat - prev.lat;
    const vx = (lon - best.lon) * cosLat;
    const vy = lat - best.lat;
    // 2D cross product: < 0 means right side of driving direction, > 0 means left side
    const cross = tx * vy - ty * vx;
    if (cross < 0) side = 'right';
    else if (cross > 0) side = 'left';
  }

  return {
    offsetM: bestDist,
    routeDistM: best ? best.distM : 0,
    side
  };
}

/**
 * Downsample route polyline to <= maxPoints for fast Overpass (around:radius, ...) corridor queries.
 */
function buildCorridorPolyline(coords, maxPoints = 120) {
  if (coords.length <= maxPoints) return coords;
  const out = [];
  const step = (coords.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    const idx = Math.min(coords.length - 1, Math.round(i * step));
    out.push(coords[idx]);
  }
  return out;
}

function normalizeFuelBrand(tags) {
  const raw = (tags.brand || tags.operator || tags.name || '').trim();
  if (!raw) return 'Stacja paliw';
  if (/orlen/i.test(raw)) return 'Orlen';
  if (/^bp\b/i.test(raw)) return 'BP';
  if (/shell/i.test(raw)) return 'Shell';
  if (/circle\s*k/i.test(raw)) return 'Circle K';
  if (/moya/i.test(raw)) return 'Moya';
  if (/\bmol\b/i.test(raw)) return 'MOL';
  if (/lotos/i.test(raw)) return 'Lotos';
  if (/amic/i.test(raw)) return 'Amic';
  if (/avia/i.test(raw)) return 'Avia';
  if (/total/i.test(raw)) return 'TotalEnergies';
  if (/aral/i.test(raw)) return 'Aral';
  return raw.length > 24 ? `${raw.slice(0, 22)}…` : raw;
}

/**
 * Fetch roadworks / construction disruptions near the route polyline (no speed cameras).
 */
export async function fetchRoadEventsAlongRoute(route) {
  const coords = route?.coordinates;
  if (!coords || coords.length < 2) return { roadworks: [], all: [] };

  let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
  for (const [lat, lon] of coords) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }
  const pad = 0.03;
  const bbox = `${(minLat - pad).toFixed(4)},${(minLon - pad).toFixed(4)},${(maxLat + pad).toFixed(4)},${(maxLon + pad).toFixed(4)}`;

  const query = `
[out:json][timeout:12];
(
  way["highway"="construction"]["construction"~"motorway|trunk|primary|secondary"](${bbox});
  node["highway"="roadworks"](${bbox});
);
out center tags;
  `.trim();

  const data = await queryOverpass(query, 10000);
  if (!data || !Array.isArray(data.elements)) {
    return { roadworks: [], all: [] };
  }

  const samples = buildRouteSamples(coords, 350);
  const roadworks = [];

  for (const el of data.elements) {
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;

    const tags = el.tags || {};
    const match = closestRouteMatch(lat, lon, samples);
    if (match.offsetM > 350) continue;

    const name = tags.name || tags.ref || tags.description || null;
    roadworks.push({
      id: `work-${el.type}-${el.id}`,
      kind: 'roadwork',
      icon: '🚧',
      lat,
      lon,
      routeDistM: Math.round(match.routeDistM),
      distanceKm: Math.round(match.routeDistM / 1000),
      title: `Roboty / utrudnienia${tags.ref ? ` (${tags.ref})` : ''}`,
      detail: name || 'Odcinek w budowie lub remoncie (dane OSM)'
    });
  }

  roadworks.sort((a, b) => a.routeDistM - b.routeDistM);
  const deduped = [];
  for (const item of roadworks) {
    const prev = deduped[deduped.length - 1];
    if (!prev || item.routeDistM - prev.routeDistM >= 1800) {
      deduped.push(item);
    }
  }

  return { roadworks: deduped, all: deduped };
}

/**
 * Fetch fuel stations directly alongside the route (within ~250 m of the road)
 * using a fast Overpass corridor query. Includes brand, 24/7 flag, and left/right road side.
 */
export async function fetchFuelStationsAlongRoute(route) {
  const coords = route?.coordinates;
  if (!coords || coords.length < 2) return [];

  const corridorPts = buildCorridorPolyline(coords, 115);
  const polyArg = corridorPts.map(([lat, lon]) => `${lat.toFixed(4)},${lon.toFixed(4)}`).join(',');

  // Slight extra buffer (320 m) on the downsampled corridor, then strictly filtered to <= 250 m against dense samples!
  const query = `
[out:json][timeout:14];
(
  node["amenity"="fuel"](around:320,${polyArg});
  way["amenity"="fuel"](around:320,${polyArg});
);
out center tags;
  `.trim();

  const data = await queryOverpass(query, 13000);
  if (!data || !Array.isArray(data.elements)) {
    return [];
  }

  const samples = buildRouteSamples(coords, 180);
  const rawStations = [];

  for (const el of data.elements) {
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;

    const match = closestRouteMatch(lat, lon, samples);
    if (match.offsetM > 255) continue;

    const tags = el.tags || {};
    const brand = normalizeFuelBrand(tags);
    const rawName = (tags.name || '').trim();
    const extraName = rawName && rawName.toLowerCase() !== brand.toLowerCase() ? rawName : '';
    const is24h = /24\/7/i.test(tags.opening_hours || '');
    const hasLpg = tags['fuel:lpg'] === 'yes';
    const sideLabel = match.side === 'right' ? 'Prawa str.' : match.side === 'left' ? 'Lewa str.' : 'Przy drodze';
    const sideIcon = match.side === 'right' ? '➡️' : match.side === 'left' ? '⬅️' : '🛣️';
    const sideShort = match.side === 'right' ? 'Prawa' : match.side === 'left' ? 'Lewa' : '';

    // Richness score helps pick the best OSM object when both node & canopy way exist for the same station
    const richness =
      (tags.brand ? 3 : 0) +
      (tags.name ? 2 : 0) +
      (is24h ? 2 : 0) +
      (tags.opening_hours ? 1 : 0) +
      (hasLpg ? 1 : 0);

    rawStations.push({
      id: `fuel-${el.type}-${el.id}`,
      kind: 'fuel',
      icon: '⛽',
      lat,
      lon,
      offsetM: Math.round(match.offsetM),
      routeDistM: Math.round(match.routeDistM),
      distanceKm: Math.max(1, Math.round(match.routeDistM / 1000)),
      brand,
      extraName,
      is24h,
      hasLpg,
      openingHours: tags.opening_hours || '',
      side: match.side,
      sideLabel,
      sideIcon,
      sideShort,
      richness
    });
  }

  rawStations.sort((a, b) => a.routeDistM - b.routeDistM || b.richness - a.richness);

  // Deduplicate OSM node+way pairs at the same station (~260 m apart on the same side)
  const deduped = [];
  for (const st of rawStations) {
    const duplicateIdx = deduped.findIndex(
      (prev) =>
        Math.abs(prev.routeDistM - st.routeDistM) < 260 &&
        (prev.side === st.side || prev.brand === st.brand || haversineMeters(prev.lat, prev.lon, st.lat, st.lon) < 180)
    );
    if (duplicateIdx >= 0) {
      if (st.richness > deduped[duplicateIdx].richness) {
        deduped[duplicateIdx] = st;
      }
    } else {
      deduped.push(st);
    }
  }

  return deduped;
}
