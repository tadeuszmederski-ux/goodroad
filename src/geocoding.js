// Geocoding & Autocomplete (Google Places when available + Photon by Komoot + Nominatim fallback)

const reverseCache = new Map();
let googlePlacesFailed = false;

async function searchGooglePlaces(query) {
  if (googlePlacesFailed || !window.google?.maps?.importLibrary) return null;
  try {
    const placesLib = await window.google.maps.importLibrary('places');
    if (placesLib?.Place?.searchByText) {
      const { places } = await placesLib.Place.searchByText({
        textQuery: query,
        fields: ['displayName', 'formattedAddress', 'location'],
        language: 'pl',
        region: 'PL',
        maxResultCount: 5
      });
      if (places && places.length > 0) {
        return places.map((p) => {
          const lat = typeof p.location.lat === 'function' ? p.location.lat() : p.location.lat;
          const lon = typeof p.location.lng === 'function' ? p.location.lng() : p.location.lng;
          const main = p.displayName || query;
          const sub = p.formattedAddress || '';
          const shortAddr = sub.split(',').slice(0, 2).join(', ');
          return {
            main,
            sub,
            label: shortAddr && !shortAddr.toLowerCase().includes(main.toLowerCase()) ? `${main}, ${shortAddr}` : (shortAddr || main),
            lat,
            lon
          };
        });
      }
    }
  } catch {
    // Places API (New) might not be enabled on user's key; fall back cleanly to Photon/OSM without nagging
    googlePlacesFailed = true;
  }
  return null;
}

export async function searchPlaces(query, { useGoogle = false } = {}) {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  // Optional Google Places (New) — best for specific company names & local POIs
  if (useGoogle) {
    const gResults = await searchGooglePlaces(trimmed);
    if (gResults && gResults.length > 0) return gResults;
  }

  // Primary Free: Photon (fast, OSM-based, covers cities, streets, airports, gas stations & major POIs)
  try {
    const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(trimmed)}&limit=6&lat=52.0&lon=19.4`;
    const res = await fetch(url);
    if (res.ok) {
      const data = await res.json();
      if (data && Array.isArray(data.features) && data.features.length > 0) {
        return data.features.map((f) => {
          const p = f.properties || {};
          const [lon, lat] = f.geometry.coordinates;
          const main = p.name || p.city || p.town || p.village || p.street || trimmed;
          const subParts = [p.street && p.street !== main ? p.street : null, p.city && p.city !== main ? p.city : null, p.state, p.country].filter(Boolean);
          const sub = subParts.join(', ');
          const label = sub ? `${main}, ${p.city && p.city !== main ? p.city : (p.country || '')}`.replace(/,\s*$/, '') : main;
          return { main, sub, label, lat, lon };
        });
      }
    }
  } catch {
    // Fallback to Nominatim below
  }

  // Fallback: Nominatim (also searches OSM POIs & businesses)
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=5&accept-language=pl&q=${encodeURIComponent(trimmed)}`;
    const res = await fetch(url);
    if (res.ok) {
      const items = await res.json();
      return items.map((item) => {
        const parts = item.display_name.split(',').map((s) => s.trim());
        const main = parts[0] || trimmed;
        const sub = parts.slice(1, 4).join(', ');
        return {
          main,
          sub,
          label: parts.slice(0, 2).join(', '),
          lat: parseFloat(item.lat),
          lon: parseFloat(item.lon)
        };
      });
    }
  } catch {
    // ignore
  }

  return [];
}

export async function geocodeSingle(query, opts = {}) {
  const results = await searchPlaces(query, opts);
  if (results.length === 0) {
    throw new Error(`Nie znaleziono lokalizacji: "${query}". Spróbuj podać nazwę z miastem lub wybierz z podpowiedzi.`);
  }
  return results[0];
}

export async function reverseGeocode(lat, lon) {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  if (reverseCache.has(key)) return reverseCache.get(key);

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const url = `https://photon.komoot.io/reverse?lat=${lat}&lon=${lon}`;
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      const p = data?.features?.[0]?.properties;
      if (p) {
        const name = p.city || p.town || p.village || p.county || p.name || null;
        if (name) {
          reverseCache.set(key, name);
          return name;
        }
      }
    }
  } catch {
    // ignore timeout / network error
  }
  return null;
}

export async function enrichCheckpointNames(checkpoints) {
  // Name intermediate checkpoints cleanly in parallel without blanking existing fallback labels
  const tasks = checkpoints.map(async (cp) => {
    if (cp.kind !== 'route' && cp.placeName) return cp;
    const name = await reverseGeocode(cp.lat, cp.lon);
    if (name) {
      cp.placeName = `Ok. ${name}`;
    } else if (!cp.placeName) {
      cp.placeName = `${Math.round(cp.distanceM / 1000)} km trasy`;
    }
    return cp;
  });
  await Promise.all(tasks);
  return checkpoints;
}
