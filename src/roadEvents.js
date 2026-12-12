// Automatic Speed Cameras (Fotoradary / OPP) & Roadworks (Utrudnienia) along route via OSM Overpass API

import { haversineMeters } from './routing.js';

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter'
];

/**
 * Downsample route coordinates to ~1 point per 400m for fast distance-to-route filtering.
 */
function buildRouteSamples(coords) {
  const samples = [];
  let cumDist = 0;
  let lastKeptDist = -1000;

  for (let i = 0; i < coords.length; i++) {
    if (i > 0) {
      cumDist += haversineMeters(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
    }
    if (i === 0 || i === coords.length - 1 || cumDist - lastKeptDist >= 350) {
      samples.push({ lat: coords[i][0], lon: coords[i][1], distM: cumDist });
      lastKeptDist = cumDist;
    }
  }
  return samples;
}

function closestRoutePoint(lat, lon, samples) {
  let bestDist = Infinity;
  let bestRouteDistM = 0;
  for (const s of samples) {
    // Quick bounding pre-check (~0.01 deg ~ 1.1 km)
    if (Math.abs(s.lat - lat) > 0.012 || Math.abs(s.lon - lon) > 0.018) continue;
    const d = haversineMeters(lat, lon, s.lat, s.lon);
    if (d < bestDist) {
      bestDist = d;
      bestRouteDistM = s.distM;
    }
  }
  return { offsetM: bestDist, routeDistM: bestRouteDistM };
}

/**
 * Fetch speed cameras, average-speed zones (OPP), and roadworks near the route polyline.
 */
export async function fetchRoadEventsAlongRoute(route) {
  const coords = route?.coordinates;
  if (!coords || coords.length < 2) return { cameras: [], roadworks: [], all: [] };

  // Compute route bounding box with tiny margin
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
[out:json][timeout:14];
(
  node["highway"="speed_camera"](${bbox});
  node["enforcement"="average_speed"](${bbox});
  relation["enforcement"="average_speed"](${bbox});
  way["highway"="construction"]["construction"~"motorway|trunk|primary|secondary"](${bbox});
  node["highway"="roadworks"](${bbox});
);
out center tags;
  `.trim();

  let data = null;
  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 13000);
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal
      });
      clearTimeout(timer);
      if (res.ok) {
        data = await res.json();
        break;
      }
    } catch {
      // Try next mirror
    }
  }

  if (!data || !Array.isArray(data.elements)) {
    return { cameras: [], roadworks: [], all: [] };
  }

  const samples = buildRouteSamples(coords);
  const cameras = [];
  const roadworks = [];

  for (const el of data.elements) {
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;

    const tags = el.tags || {};
    const isOpp = tags.enforcement === 'average_speed';
    const isCamera = tags.highway === 'speed_camera' || isOpp;
    const isRoadwork = tags.highway === 'construction' || tags.highway === 'roadworks';

    const maxOffset = isCamera ? 260 : 340;
    const match = closestRoutePoint(lat, lon, samples);
    if (match.offsetM > maxOffset) continue;

    const maxspeed = tags.maxspeed ? String(tags.maxspeed).replace(/\s*km\/h/i, '').trim() : null;
    const name = tags.name || tags.ref || tags.description || null;

    if (isCamera) {
      cameras.push({
        id: `cam-${el.type}-${el.id}`,
        kind: isOpp ? 'opp' : 'camera',
        icon: isOpp ? '📏' : '📷',
        lat,
        lon,
        routeDistM: Math.round(match.routeDistM),
        distanceKm: Math.round(match.routeDistM / 1000),
        maxspeed,
        title: isOpp
          ? `Odcinkowy pomiar prędkości${maxspeed ? ` (${maxspeed} km/h)` : ''}`
          : `Fotoradar${maxspeed ? ` (${maxspeed} km/h)` : ''}`,
        detail: name || (maxspeed ? `Ograniczenie ${maxspeed} km/h` : 'Fotoradar stacjonarny przy trasie')
      });
    } else if (isRoadwork) {
      roadworks.push({
        id: `work-${el.type}-${el.id}`,
        kind: 'roadwork',
        icon: '🚧',
        lat,
        lon,
        routeDistM: Math.round(match.routeDistM),
        distanceKm: Math.round(match.routeDistM / 1000),
        maxspeed,
        title: `Roboty / utrudnienia${tags.ref ? ` (${tags.ref})` : ''}`,
        detail: name || 'Odcinek w budowie lub remoncie (dane OSM)'
      });
    }
  }

  // Deduplicate events within 500m of same kind so multi-way roadworks don't spam the map
  const dedupe = (list, minGapM) => {
    list.sort((a, b) => a.routeDistM - b.routeDistM);
    const out = [];
    for (const item of list) {
      const prev = out[out.length - 1];
      if (!prev || item.routeDistM - prev.routeDistM >= minGapM) {
        out.push(item);
      }
    }
    return out;
  };

  const cleanCameras = dedupe(cameras, 450);
  const cleanRoadworks = dedupe(roadworks, 1800);
  const all = [...cleanCameras, ...cleanRoadworks].sort((a, b) => a.routeDistM - b.routeDistM);

  return { cameras: cleanCameras, roadworks: cleanRoadworks, all };
}
