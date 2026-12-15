// Live Roadworks / Traffic Incidents (TomTom + Google Traffic Bottlenecks + OSM Overpass)
// & Roadside Fuel Stations (Narrow-corridor Nominatim + Overpass, with right-side motorway twin priority)

import { haversineMeters } from './routing.js';

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter'
];

const TOMTOM_CATEGORY_LABELS = {
  1: { icon: '🚨', label: 'Wypadek' },
  2: { icon: '🌫️', label: 'Mgła na drodze' },
  3: { icon: '⚠️', label: 'Niebezpieczne warunki' },
  4: { icon: '🌧️', label: 'Opady / ślisko' },
  5: { icon: '🧊', label: 'Oblodzenie' },
  6: { icon: '⛔', label: 'Korek drogowy' },
  7: { icon: '🚧', label: 'Zwężenie / zamknięty pas' },
  8: { icon: '⛔', label: 'Droga zamknięta' },
  9: { icon: '🚧', label: 'Roboty drogowe' },
  10: { icon: '💨', label: 'Silny wiatr' },
  11: { icon: '🌊', label: 'Podtopienie' },
  14: { icon: '🚗', label: 'Awaria pojazdu' }
};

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
      if (!text || !text.trimStart().startsWith('{')) continue;
      const data = JSON.parse(text);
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

function buildRouteSamples(coords, stepMeters = 180) {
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

function buildCorridorPolyline(coords, maxPoints = 70) {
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

function detectMotorwayContext(text) {
  return /\b(A[12468]|A18|S[1-9]\d?|MOP|Autostrada|Droga ekspresowa|Autobahn)\b/i.test(text || '');
}

function buildFuelStationObj({ id, lat, lon, match, brandRaw, nameRaw, openingHours, hasLpg, isMotorway = false }) {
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
  // Compact single-letter code for floating pill ("P" / "L")
  const sideShort = match.side === 'right' ? 'P' : match.side === 'left' ? 'L' : '';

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
    isMotorway: Boolean(isMotorway),
    openingHours: openingHours || '',
    side: match.side,
    sideLabel,
    sideIcon,
    sideShort,
    richness
  };
}

/**
 * Deduplicate same-side OSM node+way duplicates AND apply right-side priority ONLY on motorways/expressways:
 * - On motorways / expressways (A/S/MOP): if BOTH a RIGHT (P) and LEFT (L) station sit within ±1.4 km,
 *   prefer the RIGHT-side station and hide the opposite-side motorway twin.
 * - On ordinary roads (DK, DW, local roads): keep BOTH P and L stations visible!
 */
function dedupeAndPrioritizeFuelStations(rawStations) {
  const sorted = [...rawStations].sort((a, b) => a.routeDistM - b.routeDistM || b.richness - a.richness);
  const deduped = [];

  for (const st of sorted) {
    const dupIdx = deduped.findIndex(
      (prev) =>
        Math.abs(prev.routeDistM - st.routeDistM) < 240 &&
        (prev.side === st.side || haversineMeters(prev.lat, prev.lon, st.lat, st.lon) < 160)
    );
    if (dupIdx >= 0) {
      const prev = deduped[dupIdx];
      if ((st.side === 'right' && prev.side !== 'right') || (st.side === prev.side && st.richness > prev.richness)) {
        deduped[dupIdx] = st;
      }
    } else {
      deduped.push(st);
    }
  }

  const rightMotorwayStations = deduped.filter((s) => s.side === 'right' && s.isMotorway);
  return deduped.filter((st) => {
    if (st.side !== 'left') return true;
    // On ordinary roads (non-motorway), show BOTH left & right stations!
    if (!st.isMotorway && !rightMotorwayStations.some((rs) => Math.abs(rs.routeDistM - st.routeDistM) <= 1400)) {
      return true;
    }
    const hasRightTwin = rightMotorwayStations.some((rs) => Math.abs(rs.routeDistM - st.routeDistM) <= 1400);
    return !hasRightTwin;
  });
}

/**
 * Fetch real-time roadworks, lane closures, and accidents via TomTom Traffic Incidents API v5
 * (free tier: 2,500 req/day, no credit card required).
 */
async function fetchTomTomIncidents(route, samples, tomtomApiKey) {
  const key = (tomtomApiKey || '').trim();
  if (!key) return { events: [], used: false, errorCode: null };

  // TomTom strictly enforces max bbox area <= 10,000 km².
  // Chunk route into compact ~55 km segments (and guarantee area < 7,500 km² per request).
  const totalDistM = route.totalDistanceM || samples[samples.length - 1]?.distM || 0;
  const numChunks = Math.max(1, Math.min(10, Math.ceil(totalDistM / 55_000)));
  const chunkSize = Math.max(1, Math.floor(samples.length / numChunks));
  const events = [];
  let anyOk = false;
  let lastErrorCode = null;

  const fields = encodeURIComponent(
    '{incidents{type,geometry{type,coordinates},properties{iconCategory,magnitudeOfDelay,events{description},from,to,roadNumbers,delay,length}}}'
  );

  for (let c = 0; c < numChunks; c++) {
    const startIdx = c * chunkSize;
    const endIdx = c === numChunks - 1 ? samples.length : Math.min(samples.length, (c + 1) * chunkSize + 1);
    const chunk = samples.slice(startIdx, endIdx);
    if (chunk.length === 0) continue;

    let cMinLat = 90, cMaxLat = -90, cMinLon = 180, cMaxLon = -180;
    for (const p of chunk) {
      if (p.lat < cMinLat) cMinLat = p.lat;
      if (p.lat > cMaxLat) cMaxLat = p.lat;
      if (p.lon < cMinLon) cMinLon = p.lon;
      if (p.lon > cMaxLon) cMaxLon = p.lon;
    }

    const minLon = cMinLon - 0.015;
    const minLat = cMinLat - 0.015;
    const maxLon = cMaxLon + 0.015;
    const maxLat = cMaxLat + 0.015;

    // Guard against huge diagonal bbox (> 8,000 km²) by splitting in half if needed
    const approxH = (maxLat - minLat) * 111;
    const approxW = (maxLon - minLon) * 72;
    const boxes =
      approxH * approxW > 7500 && chunk.length >= 4
        ? [chunk.slice(0, Math.floor(chunk.length / 2) + 1), chunk.slice(Math.floor(chunk.length / 2))].map((sub) => {
            const sMinLat = Math.min(...sub.map((p) => p.lat)) - 0.015;
            const sMaxLat = Math.max(...sub.map((p) => p.lat)) + 0.015;
            const sMinLon = Math.min(...sub.map((p) => p.lon)) - 0.015;
            const sMaxLon = Math.max(...sub.map((p) => p.lon)) + 0.015;
            return `${sMinLon.toFixed(4)},${sMinLat.toFixed(4)},${sMaxLon.toFixed(4)},${sMaxLat.toFixed(4)}`;
          })
        : [`${minLon.toFixed(4)},${minLat.toFixed(4)},${maxLon.toFixed(4)},${maxLat.toFixed(4)}`];

    for (const bbox of boxes) {
      const url =
        `https://api.tomtom.com/traffic/services/5/incidentDetails` +
        `?key=${encodeURIComponent(key)}` +
        `&bbox=${bbox}` +
        `&fields=${fields}` +
        `&language=pl-PL` +
        `&timeValidityFilter=present`;

      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 7000);
        const res = await fetch(url, { signal: controller.signal });
        clearTimeout(timer);
        if (!res.ok) {
          lastErrorCode = res.status;
          continue;
        }
        anyOk = true;
        const data = await res.json();
        const list = Array.isArray(data?.incidents) ? data.incidents : [];

        for (let i = 0; i < list.length; i++) {
          const inc = list[i];
          const geom = inc?.geometry;
          let lat = null, lon = null;
          if (geom?.type === 'Point' && Array.isArray(geom.coordinates)) {
            [lon, lat] = geom.coordinates;
          } else if (geom?.type === 'LineString' && Array.isArray(geom.coordinates) && geom.coordinates.length > 0) {
            const mid = geom.coordinates[Math.floor(geom.coordinates.length / 2)];
            [lon, lat] = mid;
          }
          if (typeof lat !== 'number' || typeof lon !== 'number') continue;

          const match = closestRouteMatch(lat, lon, samples);
          if (match.offsetM > 350) continue;

          const props = inc.properties || {};
          const cat = TOMTOM_CATEGORY_LABELS[props.iconCategory] || { icon: '🚧', label: 'Utrudnienie drogowe' };
          const roadRef = Array.isArray(props.roadNumbers) && props.roadNumbers.length > 0 ? ` (${props.roadNumbers[0]})` : '';
          const desc = props.events?.[0]?.description || '';
          const delayMin = props.delay ? Math.round(props.delay / 60) : 0;
          const fromTo = props.from && props.to ? `${props.from} → ${props.to}` : props.from || '';
          const detailParts = [desc, fromTo, delayMin >= 2 ? `opóźnienie +${delayMin} min` : ''].filter(Boolean);

          events.push({
            id: `tt-${c}-${i}-${Math.round(match.routeDistM)}`,
            kind: 'roadwork',
            source: 'tomtom',
            icon: cat.icon,
            lat,
            lon,
            routeDistM: Math.round(match.routeDistM),
            distanceKm: Math.round(match.routeDistM / 1000),
            title: `${cat.label}${roadRef}`,
            detail: detailParts.join(' • ') || 'Zdarzenie na żywo (TomTom Traffic)'
          });
        }
      } catch {
        // ignore transient network error
      }
    }
  }

  return { events, used: anyOk, errorCode: anyOk ? null : lastErrorCode };
}

/**
 * Narrow-corridor Nominatim segmented search (~24 km chunks, ±0.008° width, 420 m MOP offset)
 * so dense cities along A4 never push motorway MOP stations out of the top-40 results!
 */
async function fetchFuelViaNominatim(samples, totalDistM, onFuelProgress) {
  const numSegs = Math.max(1, Math.min(9, Math.ceil(totalDistM / 25_000)));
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

    // Tight ~900 m corridor padding focuses Nominatim strictly on the highway / MOPs instead of side towns!
    const vb = `${(minLon - 0.012).toFixed(4)},${(maxLat + 0.008).toFixed(4)},${(maxLon + 0.012).toFixed(4)},${(minLat - 0.008).toFixed(4)}`;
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
            // 420 m captures motorway MOP service-area ramps & canopies set back from the main A4/A1/S7 lanes
            if (match.offsetM > 420) continue;

            const et = it.extratags || {};
            const fallbackName = (it.name || (it.display_name || '').split(',')[0] || '').trim();
            const isMotorway = detectMotorwayContext(`${it.display_name || ''} ${fallbackName} ${et.ref || ''}`);
            collected.push(
              buildFuelStationObj({
                id: `nom-fuel-${it.osm_type || 'n'}-${it.osm_id || `${lat}-${lon}`}`,
                lat,
                lon,
                match,
                brandRaw: et.brand || et.operator || '',
                nameRaw: fallbackName,
                openingHours: et.opening_hours || '',
                hasLpg: et['fuel:lpg'] === 'yes',
                isMotorway
              })
            );
          }

          if (onFuelProgress) {
            onFuelProgress(dedupeAndPrioritizeFuelStations(collected), s + 1 < numSegs);
          }
        }
      }
    } catch {
      // continue to next segment
    }

    if (s < numSegs - 1) {
      await new Promise((r) => setTimeout(r, 600));
    }
  }

  return {
    fuelStations: dedupeAndPrioritizeFuelStations(collected),
    ok: anySuccess
  };
}

function dedupeRoadEvents(list) {
  const sorted = [...list].sort((a, b) => a.routeDistM - b.routeDistM);
  const out = [];
  for (const item of sorted) {
    const prev = out[out.length - 1];
    if (!prev || item.routeDistM - prev.routeDistM >= 1400) {
      out.push(item);
    } else if (item.source === 'tomtom' && prev.source !== 'tomtom') {
      // Prefer explicit TomTom roadwork/accident description over generic slowdown
      out[out.length - 1] = item;
    }
  }
  return out;
}

/**
 * Fetch BOTH live roadworks/incidents (TomTom + Google Traffic Bottlenecks + OSM Overpass)
 * and roadside fuel stations (≤ 420 m MOP-ready corridor with right-side twin priority).
 */
export async function fetchRoadAndFuelAlongRoute(route, { tomtomApiKey = '', onFuelProgress } = {}) {
  const coords = route?.coordinates;
  if (!coords || coords.length < 2) {
    return { roadworks: [], all: [], fuelStations: [], roadworksOk: true, fuelOk: true, roadSources: [] };
  }

  const samples = buildRouteSamples(coords, 180);
  const totalDistM = route.totalDistanceM || samples[samples.length - 1]?.distM || 0;

  // 1. Always include live Google Routes traffic bottlenecks (SLOW / TRAFFIC_JAM) immediately (0 extra API cost!)
  const googleBottlenecks = Array.isArray(route.trafficBottlenecks) ? route.trafficBottlenecks : [];
  const roadSources = [];
  if (route.hasLiveTraffic) roadSources.push('Google');

  // 2. Fetch TomTom Live Incidents (if user provided optional free TomTom key) in parallel with Overpass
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

  const overpassQuery = `
[out:json][timeout:10];
(
  way["highway"="construction"]["construction"~"motorway|trunk|primary|secondary"](${bbox});
  node["highway"="roadworks"](${bbox});
  nwr["amenity"="fuel"](around:650,${polyArg});
);
out center tags;
  `.trim();

  const [ttRes, overpassData] = await Promise.all([
    fetchTomTomIncidents(route, samples, tomtomApiKey),
    queryOverpass(overpassQuery, 4500)
  ]);

  if (ttRes.used) roadSources.push('TomTom');
  else if (ttRes.errorCode) roadSources.push(`TomTom błąd ${ttRes.errorCode}`);

  const osmRoadworks = [];
  const overpassFuel = [];

  if (overpassData) {
    roadSources.push('OSM');
    for (const el of overpassData.elements) {
      const lat = el.lat ?? el.center?.lat;
      const lon = el.lon ?? el.center?.lon;
      if (typeof lat !== 'number' || typeof lon !== 'number') continue;

      const tags = el.tags || {};
      const match = closestRouteMatch(lat, lon, samples);

      if (tags.amenity === 'fuel') {
        if (match.offsetM > 420) continue;
        const isMotorway =
          tags.highway === 'services' ||
          detectMotorwayContext(`${tags.name || ''} ${tags['addr:street'] || ''} ${tags.ref || ''}`);
        overpassFuel.push(
          buildFuelStationObj({
            id: `fuel-${el.type}-${el.id}`,
            lat,
            lon,
            match,
            brandRaw: tags.brand || tags.operator || '',
            nameRaw: tags.name || '',
            openingHours: tags.opening_hours || '',
            hasLpg: tags['fuel:lpg'] === 'yes',
            isMotorway
          })
        );
      } else {
        if (match.offsetM > 380) continue;
        const name = tags.name || tags.ref || tags.description || null;
        osmRoadworks.push({
          id: `work-${el.type}-${el.id}`,
          kind: 'roadwork',
          source: 'osm',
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
  }

  const combinedWorks = dedupeRoadEvents([...ttRes.events, ...googleBottlenecks, ...osmRoadworks]);
  const roadworksOk = ttRes.used || Boolean(overpassData) || Boolean(route.hasLiveTraffic);

  const dedupedOverpassFuel = dedupeAndPrioritizeFuelStations(overpassFuel);
  if (dedupedOverpassFuel.length > 0) {
    return {
      roadworks: combinedWorks,
      all: combinedWorks,
      fuelStations: dedupedOverpassFuel,
      roadworksOk,
      fuelOk: true,
      roadSources
    };
  }

  // Fallback to narrow-corridor Nominatim (reliable even when Overpass is down!)
  const nom = await fetchFuelViaNominatim(samples, totalDistM, onFuelProgress);
  return {
    roadworks: combinedWorks,
    all: combinedWorks,
    fuelStations: nom.fuelStations,
    roadworksOk,
    fuelOk: nom.ok,
    roadSources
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
