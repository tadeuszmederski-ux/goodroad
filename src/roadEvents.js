// Automatic Roadworks (Utrudnienia) & Roadside Fuel Stations (Stacje paliw) along route
// Hybrid engine: fast Overpass corridor query + rock-solid Nominatim OSM segmented fallback (100% free, zero API key!)

import { haversineMeters } from './routing.js';

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter'
];

async function queryOverpass(query, timeoutMs = 4500) {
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
      if (!res.ok) continue;
      const text = await res.text();
      if (!text || !text.trimStart().startsWith('{')) continue; // skip XHTML error pages
      const data = JSON.parse(text);
      // Reject Overpass runtime errors / timeouts or empty broken stubs (missing osm3s timestamp)
      if (data.remark || !Array.isArray(data.elements) || !data.osm3s?.timestamp_osm_base) {
        continue;
      }
      return data;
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

function normalizeFuelBrand(rawBrand, rawName = '') {
  const raw = (rawBrand || rawName || '').trim();
  if (!raw) return 'Stacja paliw';
  if (/orlen/i.test(raw)) return 'Orlen';
  if (/\bbp\b/i.test(raw)) return 'BP';
  if (/shell/i.test(raw)) return 'Shell';
  if (/circle\s*k/i.test(raw)) return 'Circle K';
  if (/moya/i.test(raw)) return 'Moya';
  if (/\bmol\b/i.test(raw)) return 'MOL';
  if (/lotos/i.test(raw)) return 'Lotos';
  if (/amic/i.test(raw)) return 'Amic';
  if (/avia/i.test(raw)) return 'Avia';
  if (/total/i.test(raw)) return 'TotalEnergies';
  if (/aral/i.test(raw)) return 'Aral';
  if (/arge/i.test(raw)) return 'Arge';
  return raw.length > 24 ? `${raw.slice(0, 22)}…` : raw;
}

function buildFuelStationObj({ id, lat, lon, match, brandRaw, nameRaw, openingHours, hasLpg }) {
  const brand = normalizeFuelBrand(brandRaw, nameRaw);
  const cleanName = (nameRaw || '').trim();
  const extraName =
    cleanName &&
    cleanName.toLowerCase() !== brand.toLowerCase() &&
    !/^stacja\s*(paliw|benzynowa)?$/i.test(cleanName)
      ? cleanName
      : '';
  const is24h = /24\/7/i.test(openingHours || '');
  const sideLabel = match.side === 'right' ? 'Prawa str.' : match.side === 'left' ? 'Lewa str.' : 'Przy drodze';
  const sideIcon = match.side === 'right' ? '➡️' : match.side === 'left' ? '⬅️' : '🛣️';
  const sideShort = match.side === 'right' ? 'Prawa' : match.side === 'left' ? 'Lewa' : '';

  const richness =
    (brandRaw ? 3 : 0) +
    (cleanName ? 2 : 0) +
    (is24h ? 2 : 0) +
    (openingHours ? 1 : 0) +
    (hasLpg ? 1 : 0);

  return {
    id,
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
    hasLpg: Boolean(hasLpg),
    openingHours: openingHours || '',
    side: match.side,
    sideLabel,
    sideIcon,
    sideShort,
    richness
  };
}

function dedupeFuelStations(rawStations) {
  const sorted = [...rawStations].sort((a, b) => a.routeDistM - b.routeDistM || b.richness - a.richness);
  const deduped = [];
  for (const st of sorted) {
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

/**
 * Rock-solid Nominatim segmented corridor search for roadside fuel stations (<= 280 m).
 * Streams results via onFuelProgress so the first stations appear within ~1 second!
 */
async function fetchFuelViaNominatim(samples, totalDistM, onFuelProgress) {
  const numSegs = Math.max(1, Math.min(5, Math.ceil(totalDistM / 55_000)));
  const segSize = Math.max(1, Math.floor(samples.length / numSegs));
  const collected = [];
  let anySuccess = false;

  for (let s = 0; s < numSegs; s++) {
    const startIdx = s * segSize;
    const endIdx = s === numSegs - 1 ? samples.length : Math.min(samples.length, (s + 1) * segSize + 1);
    const chunk = samples.slice(startIdx, endIdx);
    if (chunk.length === 0) continue;

    let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
    for (const p of chunk) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lon < minLon) minLon = p.lon;
      if (p.lon > maxLon) maxLon = p.lon;
    }

    const vb = `${(minLon - 0.02).toFixed(4)},${(maxLat + 0.015).toFixed(4)},${(maxLon + 0.02).toFixed(4)},${(minLat - 0.015).toFixed(4)}`;
    const url =
      `https://nominatim.openstreetmap.org/search?format=jsonv2&q=fuel&viewbox=${vb}&bounded=1&limit=40&extratags=1&accept-language=pl`;

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);

      if (res.ok) {
        anySuccess = true;
        const items = await res.json();
        if (Array.isArray(items)) {
          for (const it of items) {
            const lat = parseFloat(it.lat);
            const lon = parseFloat(it.lon);
            if (Number.isNaN(lat) || Number.isNaN(lon)) continue;
            const match = closestRouteMatch(lat, lon, samples);
            if (match.offsetM > 280) continue;

            const et = it.extratags || {};
            const fallbackName = (it.name || (it.display_name || '').split(',')[0] || '').trim();
            collected.push(
              buildFuelStationObj({
                id: `nom-fuel-${it.osm_type || 'n'}-${it.osm_id || `${lat}-${lon}`}`,
                lat,
                lon,
                match,
                brandRaw: et.brand || et.operator || '',
                nameRaw: fallbackName,
                openingHours: et.opening_hours || '',
                hasLpg: et['fuel:lpg'] === 'yes'
              })
            );
          }

          if (onFuelProgress) {
            onFuelProgress(dedupeFuelStations(collected), s + 1 < numSegs);
          }
        }
      }
    } catch {
      // continue to next segment
    }

    // Polite pacing between Nominatim segments (respects 1 req/s OSM policy)
    if (s < numSegs - 1) {
      await new Promise((r) => setTimeout(r, 750));
    }
  }

  return {
    fuelStations: dedupeFuelStations(collected),
    ok: anySuccess
  };
}

/**
 * Fetch BOTH roadworks (🚧) and roadside fuel stations (⛽ ≤ 260–280 m).
 * Tries Overpass first (fast 4.5s timeout); if Overpass is down or overloaded, seamlessly
 * falls back to Nominatim segmented corridor search so fuel stations ALWAYS load!
 */
export async function fetchRoadAndFuelAlongRoute(route, { onFuelProgress } = {}) {
  const coords = route?.coordinates;
  if (!coords || coords.length < 2) {
    return { roadworks: [], all: [], fuelStations: [], roadworksOk: true, fuelOk: true };
  }

  const samples = buildRouteSamples(coords, 180);
  const totalDistM = route.totalDistanceM || samples[samples.length - 1]?.distM || 0;

  let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
  for (const [lat, lon] of coords) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }
  const pad = 0.03;
  const bbox = `${(minLat - pad).toFixed(4)},${(minLon - pad).toFixed(4)},${(maxLat + pad).toFixed(4)},${(maxLon + pad).toFixed(4)}`;

  const corridorPts = buildCorridorPolyline(coords, 70);
  const polyArg = corridorPts.map(([lat, lon]) => `${lat.toFixed(4)},${lon.toFixed(4)}`).join(',');

  const query = `
[out:json][timeout:10];
(
  way["highway"="construction"]["construction"~"motorway|trunk|primary|secondary"](${bbox});
  node["highway"="roadworks"](${bbox});
  nwr["amenity"="fuel"](around:650,${polyArg});
);
out center tags;
  `.trim();

  const data = await queryOverpass(query, 4500);
  if (data) {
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
        rawStations.push(
          buildFuelStationObj({
            id: `fuel-${el.type}-${el.id}`,
            lat,
            lon,
            match,
            brandRaw: tags.brand || tags.operator || '',
            nameRaw: tags.name || '',
            openingHours: tags.opening_hours || '',
            hasLpg: tags['fuel:lpg'] === 'yes'
          })
        );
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

    roadworks.sort((a, b) => a.routeDistM - b.routeDistM);
    const dedupedWorks = [];
    for (const item of roadworks) {
      const prev = dedupedWorks[dedupedWorks.length - 1];
      if (!prev || item.routeDistM - prev.routeDistM >= 1800) {
        dedupedWorks.push(item);
      }
    }

    const dedupedFuel = dedupeFuelStations(rawStations);
    if (dedupedFuel.length > 0) {
      return {
        roadworks: dedupedWorks,
        all: dedupedWorks,
        fuelStations: dedupedFuel,
        roadworksOk: true,
        fuelOk: true
      };
    }

    // Overpass responded for roadworks but returned 0 fuel stations -> supplement fuel via Nominatim!
    const nom = await fetchFuelViaNominatim(samples, totalDistM, onFuelProgress);
    return {
      roadworks: dedupedWorks,
      all: dedupedWorks,
      fuelStations: nom.fuelStations,
      roadworksOk: true,
      fuelOk: nom.ok
    };
  }

  // Overpass servers are down/overloaded -> seamlessly load fuel stations via Nominatim!
  const nom = await fetchFuelViaNominatim(samples, totalDistM, onFuelProgress);
  return {
    roadworks: [],
    all: [],
    fuelStations: nom.fuelStations,
    roadworksOk: false,
    fuelOk: nom.ok
  };
}

export async function fetchRoadEventsAlongRoute(route) {
  const res = await fetchRoadAndFuelAlongRoute(route);
  return { roadworks: res.roadworks, all: res.all };
}

export async function fetchFuelStationsAlongRoute(route) {
  const res = await fetchRoadAndFuelAlongRoute(route);
  return res.fuelStations;
}
