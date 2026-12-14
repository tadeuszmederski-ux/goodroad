// Unified Routing Engine: OpenStreetMap (OSRM) + Google Maps Platform (Routes API v2 / Directions fallback)

const EARTH_R = 6371000;
let googleRoutesBlockedForKey = null;

export function resetGoogleRoutesCache() {
  googleRoutesBlockedForKey = null;
}

export function haversineMeters(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function bearingDegrees(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const toDeg = (r) => (r * 180) / Math.PI;
  const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lon2 - lon1));
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export function decodePolyline(encoded) {
  const coords = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    let b;
    let shift = 0;
    let result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    const dlat = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lat += dlat;

    shift = 0;
    result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    const dlng = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lng += dlng;

    coords.push([lat / 1e5, lng / 1e5]);
  }
  return coords;
}

function extractTrafficBottlenecks(coordinates, intervals) {
  if (!Array.isArray(coordinates) || coordinates.length < 2 || !Array.isArray(intervals) || intervals.length === 0) {
    return [];
  }

  // Precompute cumulative distance along coordinates
  const cum = new Array(coordinates.length).fill(0);
  for (let i = 1; i < coordinates.length; i++) {
    cum[i] =
      cum[i - 1] +
      haversineMeters(coordinates[i - 1][0], coordinates[i - 1][1], coordinates[i][0], coordinates[i][1]);
  }

  const raw = [];
  for (const iv of intervals) {
    const speed = String(iv.speed || '').toUpperCase();
    if (speed !== 'SLOW' && speed !== 'TRAFFIC_JAM') continue;
    const sIdx = Math.max(0, Math.min(coordinates.length - 1, iv.startPolylinePointIndex ?? iv.startIndex ?? 0));
    const eIdx = Math.max(sIdx, Math.min(coordinates.length - 1, iv.endPolylinePointIndex ?? iv.endIndex ?? sIdx));
    const lenM = cum[eIdx] - cum[sIdx];
    if (lenM < 250 && speed !== 'TRAFFIC_JAM') continue;
    raw.push({ speed, sIdx, eIdx, startM: cum[sIdx], endM: cum[eIdx] });
  }

  // Merge adjacent slow/jam intervals within 900 m into single clean roadwork/bottleneck alerts
  const merged = [];
  for (const item of raw) {
    const prev = merged[merged.length - 1];
    if (prev && item.startM - prev.endM <= 900) {
      prev.endM = Math.max(prev.endM, item.endM);
      prev.eIdx = Math.max(prev.eIdx, item.eIdx);
      if (item.speed === 'TRAFFIC_JAM') prev.speed = 'TRAFFIC_JAM';
    } else {
      merged.push({ ...item });
    }
  }

  return merged.map((seg, idx) => {
    const midIdx = Math.min(coordinates.length - 1, Math.floor((seg.sIdx + seg.eIdx) / 2));
    const [lat, lon] = coordinates[midIdx];
    const isJam = seg.speed === 'TRAFFIC_JAM';
    const lenKm = Math.max(0.3, (seg.endM - seg.startM) / 1000);
    const distKm = Math.round(seg.startM / 1000);
    return {
      id: `gtraffic-${idx}-${distKm}`,
      kind: 'roadwork',
      source: 'google-traffic',
      icon: isJam ? '⛔' : '🚧',
      lat,
      lon,
      routeDistM: Math.round(seg.startM),
      distanceKm: distKm,
      title: isJam ? 'Korek / zwężenie (Google Live)' : 'Spowolnienie / możliwe roboty (Google)',
      detail: `Odcinek ok. ${lenKm.toFixed(1)} km na żywo (${distKm}–${Math.round(seg.endM / 1000)} km trasy)`
    };
  });
}

function parseGoogleDurationSeconds(durStr) {
  if (!durStr) return 0;
  const match = String(durStr).match(/^([\d.]+)s$/);
  return match ? Math.round(parseFloat(match[1])) : 0;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function withTimeout(promise, timeoutMs, label = 'Timeout') {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(label)), timeoutMs))
  ]);
}

/**
 * Fetch driving route via free OSRM server (OpenStreetMap road network).
 */
async function fetchOsrmRoute(stops) {
  const coordStr = stops.map((s) => `${s.lon.toFixed(6)},${s.lat.toFixed(6)}`).join(';');
  const url = `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=full&geometries=geojson&steps=false`;
  const res = await fetchWithTimeout(url, {}, 9000);
  if (!res.ok) {
    throw new Error('Serwer trasowania OSRM chwilowo nie odpowiada. Spróbuj ponownie za chwilę.');
  }
  const data = await res.json();
  if (data.code !== 'Ok' || !data.routes || data.routes.length === 0) {
    throw new Error('Nie udało się wyznaczyć trasy samochodowej między podanymi punktami.');
  }

  const r = data.routes[0];
  const coordinates = r.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
  const legs = (r.legs || []).map((leg) => ({
    distanceM: leg.distance,
    durationS: leg.duration
  }));

  const stopDurationS = stops.slice(1, -1).reduce((sum, s) => sum + (s.stopMinutes || 0) * 60, 0);
  const drivingDurationS = Math.round(r.duration);

  return {
    provider: 'osm',
    coordinates,
    totalDistanceM: Math.round(r.distance),
    drivingDurationS,
    stopDurationS,
    totalDurationS: drivingDurationS + stopDurationS,
    trafficDelayS: 0,
    hasLiveTraffic: false,
    legs,
    stops
  };
}

/**
 * Fetch driving route via Google Maps Platform:
 * 1) Official Maps JS SDK Routes Library (google.maps.importLibrary('routes') -> Route.computeRoutes)
 * 2) Direct Routes API v2 REST endpoint
 * 3) Legacy google.maps.DirectionsService fallback
 */
async function fetchGoogleRoute(stops, departureMs, apiKey) {
  const origin = stops[0];
  const destination = stops[stops.length - 1];
  const intermediates = stops.slice(1, -1);
  const stopDurationS = intermediates.reduce((sum, s) => sum + (s.stopMinutes || 0) * 60, 0);
  const nowMs = Date.now();
  const errors = [];

  // 1) Official Maps JS SDK Routes Library (works seamlessly with Website / HTTP referrer restricted keys!)
  if (window.google?.maps?.importLibrary) {
    try {
      const routesLib = await window.google.maps.importLibrary('routes');
      const Route = routesLib?.Route;
      if (Route?.computeRoutes) {
        const req = {
          origin: { lat: origin.lat, lng: origin.lon },
          destination: { lat: destination.lat, lng: destination.lon },
          travelMode: window.google.maps.TravelMode?.DRIVING || 'DRIVING',
          routingPreference: routesLib?.RoutingPreference?.TRAFFIC_AWARE || 'TRAFFIC_AWARE',
          fields: ['path', 'durationMillis', 'staticDurationMillis', 'distanceMeters', 'legs', 'speedReadingIntervals'],
          language: 'pl',
          units: window.google.maps.UnitSystem?.METRIC
        };
        if (req.units === undefined) delete req.units;

        if (intermediates.length > 0) {
          req.intermediates = intermediates.map((wp) => ({
            location: { lat: wp.lat, lng: wp.lon }
          }));
        }
        if (departureMs > nowMs + 90_000) {
          req.departureTime = new Date(departureMs);
        }

        const resp = await withTimeout(Route.computeRoutes(req), 7000, 'JS Routes timeout');
        const r = resp?.routes?.[0];
        const rawPath =
          r?.path && r.path.length >= 2
            ? r.path
            : (r?.legs || []).flatMap((l) => l.path || []);

        if (r && rawPath && rawPath.length >= 2) {
          const coordinates = rawPath.map((p) => [
            typeof p.lat === 'function' ? p.lat() : p.lat,
            typeof p.lng === 'function' ? p.lng() : p.lng
          ]);
          const drivingDurationS = Math.round((r.durationMillis || 0) / 1000);
          const staticDurationS = Math.round((r.staticDurationMillis || 0) / 1000) || drivingDurationS;
          const trafficDelayS = Math.max(0, drivingDurationS - staticDurationS);
          const legs = (r.legs || []).map((leg) => ({
            distanceM: leg.distanceMeters || 0,
            durationS: Math.round((leg.durationMillis || 0) / 1000)
          }));
          const rawIntervals = r.speedReadingIntervals || (r.legs || []).flatMap((l) => l.speedReadingIntervals || []);
          const trafficBottlenecks = extractTrafficBottlenecks(coordinates, rawIntervals);

          return {
            provider: 'google',
            coordinates,
            totalDistanceM: r.distanceMeters || 0,
            drivingDurationS,
            stopDurationS,
            totalDurationS: drivingDurationS + stopDurationS,
            trafficDelayS,
            hasLiveTraffic: true,
            trafficBottlenecks,
            legs,
            stops
          };
        }
      }
    } catch (e) {
      errors.push(`JS Routes: ${e?.message || e}`);
    }
  }

  // 2) Direct Routes API v2 REST endpoint
  const body = {
    origin: { location: { latLng: { latitude: origin.lat, longitude: origin.lon } } },
    destination: { location: { latLng: { latitude: destination.lat, longitude: destination.lon } } },
    travelMode: 'DRIVE',
    routingPreference: 'TRAFFIC_AWARE',
    computeAlternativeRoutes: false,
    languageCode: 'pl',
    units: 'METRIC'
  };

  if (intermediates.length > 0) {
    body.intermediates = intermediates.map((wp) => ({
      location: { latLng: { latitude: wp.lat, longitude: wp.lon } }
    }));
  }

  if (departureMs > nowMs + 90_000) {
    body.departureTime = new Date(departureMs).toISOString();
  }

  const res = await fetchWithTimeout(
    'https://routes.googleapis.com/directions/v2:computeRoutes',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask':
          'routes.duration,routes.staticDuration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.travelAdvisory.speedReadingIntervals,routes.legs.duration,routes.legs.staticDuration,routes.legs.distanceMeters'
      },
      body: JSON.stringify(body)
    },
    7000
  );

  if (res.ok) {
    const data = await res.json();
    if (!data.routes || data.routes.length === 0) {
      throw new Error('Google Routes API nie znalazło trasy samochodowej dla tych punktów.');
    }
    const r = data.routes[0];
    const coordinates = decodePolyline(r.polyline.encodedPolyline);
    const drivingDurationS = parseGoogleDurationSeconds(r.duration);
    const staticDurationS = parseGoogleDurationSeconds(r.staticDuration) || drivingDurationS;
    const trafficDelayS = Math.max(0, drivingDurationS - staticDurationS);

    const legs = (r.legs || []).map((leg) => ({
      distanceM: leg.distanceMeters || 0,
      durationS: parseGoogleDurationSeconds(leg.duration)
    }));
    const trafficBottlenecks = extractTrafficBottlenecks(
      coordinates,
      r.travelAdvisory?.speedReadingIntervals || []
    );

    return {
      provider: 'google',
      coordinates,
      totalDistanceM: r.distanceMeters || 0,
      drivingDurationS,
      stopDurationS,
      totalDurationS: drivingDurationS + stopDurationS,
      trafficDelayS,
      hasLiveTraffic: true,
      trafficBottlenecks,
      legs,
      stops
    };
  }

  // 3) Fallback to legacy google.maps.DirectionsService if JS SDK is loaded
  if (window.google?.maps?.DirectionsService) {
    try {
      const ds = new window.google.maps.DirectionsService();
      const result = await new Promise((resolve, reject) => {
        ds.route(
          {
            origin: { lat: origin.lat, lng: origin.lon },
            destination: { lat: destination.lat, lng: destination.lon },
            waypoints: intermediates.map((wp) => ({
              location: { lat: wp.lat, lng: wp.lon },
              stopover: true
            })),
            travelMode: window.google.maps.TravelMode.DRIVING,
            drivingOptions: {
              departureTime: new Date(Math.max(departureMs, Date.now() + 60_000)),
              trafficModel: window.google.maps.TrafficModel.BEST_GUESS
            }
          },
          (resp, status) => {
            if (status === 'OK' && resp?.routes?.[0]) resolve(resp.routes[0]);
            else reject(new Error(`DirectionsService: ${status}`));
          }
        );
      });

      const coordinates = result.overview_path.map((p) => [p.lat(), p.lng()]);
      let totalDistanceM = 0;
      let drivingDurationS = 0;
      let staticDurationS = 0;
      const legs = result.legs.map((leg) => {
        const dist = leg.distance?.value || 0;
        const baseDur = leg.duration?.value || 0;
        const trafDur = leg.duration_in_traffic?.value || baseDur;
        totalDistanceM += dist;
        staticDurationS += baseDur;
        drivingDurationS += trafDur;
        return { distanceM: dist, durationS: trafDur };
      });

      return {
        provider: 'google',
        coordinates,
        totalDistanceM,
        drivingDurationS,
        stopDurationS,
        totalDurationS: drivingDurationS + stopDurationS,
        trafficDelayS: Math.max(0, drivingDurationS - staticDurationS),
        hasLiveTraffic: true,
        legs,
        stops
      };
    } catch (e) {
      errors.push(e?.message || String(e));
    }
  }

  let errMsg = `Błąd Google Routes API (HTTP ${res.status}).`;
  try {
    const errJson = await res.json();
    if (errJson?.error?.message) {
      errMsg += ` ${errJson.error.message}`;
    }
    if (errJson?.error?.details?.[0]?.reason) {
      errMsg += ` [${errJson.error.details[0].reason}]`;
    }
  } catch {
    // ignore
  }
  if (errors.length > 0) {
    errMsg += ` (${errors.join('; ')})`;
  }
  throw new Error(errMsg);
}

export async function calculateRoute(stops, departureMs, settings) {
  const key = settings.googleApiKey?.trim();
  if (settings.provider === 'google' && key && googleRoutesBlockedForKey !== key) {
    try {
      return await fetchGoogleRoute(stops, departureMs, key);
    } catch (googleErr) {
      // Cache permission denial for this key so subsequent routes calculate in <1s without 4s retry lag
      if (/403|PERMISSION_DENIED|ACCESS_DENIED|REQUEST_DENIED/i.test(googleErr.message || '')) {
        googleRoutesBlockedForKey = key;
      }
      console.info('[GoodRoad] Google Routes API niedostępne, używam szybkiego OSRM:', googleErr.message);
      const fallbackRoute = await fetchOsrmRoute(stops);
      fallbackRoute.googleMapWithOsrmRoute = true;
      return fallbackRoute;
    }
  }
  const route = await fetchOsrmRoute(stops);
  if (settings.provider === 'google' && key) {
    route.googleMapWithOsrmRoute = true;
  }
  return route;
}

/**
 * Sample evenly spaced weather checkpoints along the route polyline,
 * preserving exact distance, cumulative driving + stopover time, polylineIndex, and travel bearing.
 */
export function sampleRouteCheckpoints(route) {
  const coords = route.coordinates;
  if (!coords || coords.length < 2) {
    throw new Error('Zbyt krótka geometria trasy.');
  }

  // Cumulative distance along polyline
  const cumDist = [0];
  for (let i = 1; i < coords.length; i++) {
    cumDist.push(cumDist[i - 1] + haversineMeters(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]));
  }
  const polyTotalDist = cumDist[cumDist.length - 1] || route.totalDistanceM || 1;

  // Map each intermediate waypoint to its closest polyline index & calculate cumulative stop delays
  const stopMarkers = route.stops.map((stop, idx) => {
    if (idx === 0) return { ...stop, polyIdx: 0, kind: 'start' };
    if (idx === route.stops.length - 1) return { ...stop, polyIdx: coords.length - 1, kind: 'end' };

    let bestIdx = 0;
    let bestD = Infinity;
    for (let i = 0; i < coords.length; i++) {
      const d = haversineMeters(coords[i][0], coords[i][1], stop.lat, stop.lon);
      if (d < bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
    return { ...stop, polyIdx: bestIdx, kind: 'waypoint' };
  });

  // Helper: map a polyline index to driving time + prior stopover time
  const getTimeAtPolyIndex = (polyIdx) => {
    const distAtIdx = cumDist[polyIdx];
    const ratio = distAtIdx / polyTotalDist;
    const drivingS = ratio * route.drivingDurationS;

    // Add stopover durations for waypoints strictly before this point
    let stopS = 0;
    for (const sm of stopMarkers) {
      if (sm.kind === 'waypoint' && sm.polyIdx < polyIdx) {
        stopS += (sm.stopMinutes || 0) * 60;
      }
    }
    return Math.round(drivingS + stopS);
  };

  // Decide target number of checkpoints based on trip distance & duration (avoid clutter on short trips!)
  const totalKm = (route.totalDistanceM || polyTotalDist) / 1000;
  let targetSegments;
  if (totalKm <= 25) {
    // Very short trip: Start + Destination only (plus any explicit user waypoints)
    targetSegments = 1;
  } else if (totalKm <= 65) {
    // Short trip: Start + Midpoint + Destination
    targetSegments = 2;
  } else {
    const durationMin = route.drivingDurationS / 60;
    targetSegments = Math.round(durationMin / 32);
    targetSegments = Math.max(4, Math.min(13, targetSegments));
  }
  const stepDist = polyTotalDist / targetSegments;

  const pickedIndices = new Set([0, coords.length - 1]);
  for (const sm of stopMarkers) {
    pickedIndices.add(sm.polyIdx);
  }

  let nextTargetDist = stepDist;
  for (let i = 1; i < coords.length - 1; i++) {
    if (cumDist[i] >= nextTargetDist) {
      // Avoid placing a sample right on top of a waypoint or end (< 10 km away)
      const tooClose = [...pickedIndices].some((pIdx) => Math.abs(cumDist[pIdx] - cumDist[i]) < Math.min(10000, stepDist * 0.45));
      if (!tooClose) {
        pickedIndices.add(i);
      }
      nextTargetDist += stepDist;
    }
  }

  const sortedIndices = [...pickedIndices].sort((a, b) => a - b);

  return sortedIndices.map((polyIdx, idx) => {
    const [lat, lon] = coords[polyIdx];
    const stopMatch = stopMarkers.find((sm) => sm.polyIdx === polyIdx);

    // Compute local bearing for crosswind detection
    const aheadIdx = Math.min(coords.length - 1, polyIdx + Math.max(1, Math.floor(coords.length / 60)));
    const behindIdx = Math.max(0, polyIdx - Math.max(1, Math.floor(coords.length / 60)));
    const bearing = bearingDegrees(coords[behindIdx][0], coords[behindIdx][1], coords[aheadIdx][0], coords[aheadIdx][1]);

    return {
      index: idx,
      polyIdx,
      lat,
      lon,
      distanceM: Math.round((cumDist[polyIdx] / polyTotalDist) * route.totalDistanceM),
      offsetS: getTimeAtPolyIndex(polyIdx),
      bearing,
      kind: stopMatch ? stopMatch.kind : 'route',
      placeName: stopMatch ? stopMatch.label : null,
      stopMinutes: stopMatch?.stopMinutes || 0
    };
  });
}

/**
 * Build deep links to Google Maps (works seamlessly with Android Auto!) and Waze.
 */
export function buildNavigationLinks(stops) {
  const origin = stops[0];
  const dest = stops[stops.length - 1];
  const waypoints = stops.slice(1, -1);

  const gmParams = new URLSearchParams({
    api: '1',
    origin: `${origin.lat.toFixed(5)},${origin.lon.toFixed(5)}`,
    destination: `${dest.lat.toFixed(5)},${dest.lon.toFixed(5)}`,
    travelmode: 'driving'
  });
  if (waypoints.length > 0) {
    gmParams.set('waypoints', waypoints.map((w) => `${w.lat.toFixed(5)},${w.lon.toFixed(5)}`).join('|'));
  }

  const googleMapsUrl = `https://www.google.com/maps/dir/?${gmParams.toString()}`;
  const androidGoogleMapsUrl =
    `intent://www.google.com/maps/dir/?${gmParams.toString()}` +
    `#Intent;scheme=https;package=com.google.android.apps.maps;S.browser_fallback_url=${encodeURIComponent(googleMapsUrl)};end`;

  const wazeUrl = `https://waze.com/ul?ll=${dest.lat.toFixed(5)},${dest.lon.toFixed(5)}&navigate=yes`;
  const androidWazeUrl =
    `intent://waze.com/ul?ll=${dest.lat.toFixed(5)},${dest.lon.toFixed(5)}&navigate=yes` +
    `#Intent;scheme=https;package=com.waze;S.browser_fallback_url=${encodeURIComponent(wazeUrl)};end`;

  return { googleMapsUrl, androidGoogleMapsUrl, wazeUrl, androidWazeUrl };
}
