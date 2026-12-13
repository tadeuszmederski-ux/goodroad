// Automatic Roadworks (Utrudnienia) & Roadside Fuel Stations (Stacje paliw) along route
// Combined into ONE single fast OSM Overpass request so VPN / rate-limited IPs never hit 429!

import { haversineMeters } from './routing.js';

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter'
];

async function queryOverpass(query, timeoutMs = 13000) {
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

function buildRouteSamples(coords, stepMeters = 200) {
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
    if (Math.abs(s.lat - lat) > 0.015 || Math.abs(s.lon - lon) > 0.022) continue;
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
function buildCorridorPolyline(coords, maxPoints = 75) {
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
 * Single combined Overpass request fetching BOTH roadworks (🚧) and roadside fuel stations (⛽ ≤ 260 m).
 * Avoids 429 rate-limits caused by concurrent Overpass calls (especially on shared VPN IPs).
 */
export async function fetchRoadAndFuelAlongRoute(route) {
  const coords = route?.coordinates;
  if (!coords || coords.length < 2) {
    return { roadworks: [], all: [], fuelStations: [], ok: true };
  }

  let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
  for (const [lat, lon] of coords) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }
  const pad = 0.03;
  const bbox = `${(minLat - pad).toFixed(4)},${(minLon - pad).toFixed(4)},${(maxLat + pad).toFixed(4)},${(maxLon + pad).toFixed(4)}`;

  const corridorPts = buildCorridorPolyline(coords, 75);
  const polyArg = corridorPts.map(([lat, lon]) => `${lat.toFixed(4)},${lon.toFixed(4)}`).join(',');

  // Wide 650 m buffer catches highway curves on the simplified polyline; strictly filtered to <= 260 m locally!
  const query = `
[out:json][timeout:14];
(
  way["highway"="construction"]["construction"~"motorway|trunk|primary|secondary"](${bbox});
  node["highway"="roadworks"](${bbox});
  nwr["amenity"="fuel"](around:650,${polyArg});
);
out center tags;
  `.trim();

  const data = await queryOverpass(query, 14000);
  if (!data || !Array.isArray(data.elements)) {
    return { roadworks: [], all: [], fuelStations: [], ok: false };
  }

  const samples = buildRouteSamples(coords, 180);
  const roadworks = [];
  const rawStations = [];

  for (const el of data.elements) {
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;

    const tags = el.tags || {};
    const match = closestRouteMatch(lat, lon, samples);

    if (tags.amenity === 'fuel') {
      if (match.offsetM > 260) continue;

      const brand = normalizeFuelBrand(tags);
      const rawName = (tags.name || '').trim();
      const extraName = rawName && rawName.toLowerCase() !== brand.toLowerCase() ? rawName : '';
      const is24h = /24\/7/i.test(tags.opening_hours || '');
      const hasLpg = tags['fuel:lpg'] === 'yes';
      const sideLabel = match.side === 'right' ? 'Prawa str.' : match.side === 'left' ? 'Lewa str.' : 'Przy drodze';
      const sideIcon = match.side === 'right' ? '➡️' : match.side === 'left' ? '⬅️' : '🛣️';
      const sideShort = match.side === 'right' ? 'Prawa' : match.side === 'left' ? 'Lewa' : '';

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
    } else {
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
  }

  // Deduplicate roadworks
  roadworks.sort((a, b) => a.routeDistM - b.routeDistM);
  const dedupedWorks = [];
  for (const item of roadworks) {
    const prev = dedupedWorks[dedupedWorks.length - 1];
    if (!prev || item.routeDistM - prev.routeDistM >= 1800) {
      dedupedWorks.push(item);
    }
  }

  // Deduplicate OSM node+way pairs at the same fuel station
  rawStations.sort((a, b) => a.routeDistM - b.routeDistM || b.richness - a.richness);
  const dedupedFuel = [];
  for (const st of rawStations) {
    const duplicateIdx = dedupedFuel.findIndex(
      (prev) =>
        Math.abs(prev.routeDistM - st.routeDistM) < 260 &&
        (prev.side === st.side || prev.brand === st.brand || haversineMeters(prev.lat, prev.lon, st.lat, st.lon) < 180)
    );
    if (duplicateIdx >= 0) {
      if (st.richness > dedupedFuel[duplicateIdx].richness) {
        dedupedFuel[duplicateIdx] = st;
      }
    } else {
      dedupedFuel.push(st);
    }
  }

  return {
    roadworks: dedupedWorks,
    all: dedupedWorks,
    fuelStations: dedupedFuel,
    ok: true
  };
}

// Legacy exports kept for backwards compatibility
export async function fetchRoadEventsAlongRoute(route) {
  const res = await fetchRoadAndFuelAlongRoute(route);
  return { roadworks: res.roadworks, all: res.all };
}

export async function fetchFuelStationsAlongRoute(route) {
  const res = await fetchRoadAndFuelAlongRoute(route);
  return res.fuelStations;
}
