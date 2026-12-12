// Automatic Roadworks & Road Disruptions (Utrudnienia) along route via OSM Overpass API

import { haversineMeters } from './routing.js';

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter'
];

function buildRouteSamples(coords) {
  const samples = [];
  let cumDist = 0;
  let lastKeptDist = -1000;

  for (let i = 0; i < coords.length; i++) {
    if (i > 0) {
      cumDist += haversineMeters(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
    }
    if (i === 0 || i === coords.length - 1 || cumDist - lastKeptDist >= 400) {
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

  let data = null;
  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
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
    return { roadworks: [], all: [] };
  }

  const samples = buildRouteSamples(coords);
  const roadworks = [];

  for (const el of data.elements) {
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;

    const tags = el.tags || {};
    const match = closestRoutePoint(lat, lon, samples);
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
