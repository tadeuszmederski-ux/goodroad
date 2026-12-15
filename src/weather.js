// Open-Meteo Batch Weather Engine (ECMWF + DWD ICON models, 100% free, no API key)

import { evaluatePointHazards, summarizeRouteEvaluation } from './hazards.js';
import { formatClock, formatDayClock } from './config.js';

const HOURLY_FIELDS = [
  'temperature_2m',
  'apparent_temperature',
  'soil_temperature_0cm',
  'dew_point_2m',
  'precipitation',
  'rain',
  'snowfall',
  'weather_code',
  'wind_speed_10m',
  'wind_gusts_10m',
  'wind_direction_10m',
  'visibility',
  'cloud_cover',
  'relative_humidity_2m',
  'is_day'
].join(',');

/**
 * Fetch 7-day hourly weather for all checkpoints in a single fast batch request.
 * Uses unixtime + UTC so cross-timezone / DST trips match exact timestamps with zero drift.
 */
export async function fetchBatchWeather(checkpoints) {
  const lats = checkpoints.map((c) => c.lat.toFixed(4)).join(',');
  const lons = checkpoints.map((c) => c.lon.toFixed(4)).join(',');

  const url =
    `https://api.open-meteo.com/v1/forecast` +
    `?latitude=${lats}&longitude=${lons}` +
    `&hourly=${HOURLY_FIELDS}` +
    `&wind_speed_unit=kmh` +
    `&timeformat=unixtime` +
    `&timezone=UTC` +
    `&forecast_days=7`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  let res;
  try {
    res = await fetch(url, { signal: controller.signal });
  } catch {
    throw new Error('Serwer pogodowy Open-Meteo wolno odpowiada. Spróbuj ponownie.');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    throw new Error('Nie udało się pobrać prognozy pogody z Open-Meteo. Spróbuj ponownie.');
  }
  const raw = await res.json();
  const list = Array.isArray(raw) ? raw : [raw];
  if (list.length !== checkpoints.length) {
    throw new Error('Niepełna odpowiedź pogodowa z Open-Meteo.');
  }
  return list;
}

/**
 * Extract (and lightly interpolate) weather at an exact Unix timestamp (seconds) for one point's hourly series.
 */
function sampleHourlyAt(hourly, targetUnixS) {
  const times = hourly.time;
  if (!times || times.length === 0) {
    throw new Error('Brak danych godzinowych dla punktu trasy.');
  }

  // Clamp within forecast range
  if (targetUnixS <= times[0]) {
    return readAtIndex(hourly, 0);
  }
  const last = times.length - 1;
  if (targetUnixS >= times[last]) {
    return readAtIndex(hourly, last);
  }

  // Binary search / linear scan for bracketing hour
  let idx = 0;
  for (let i = 0; i < last; i++) {
    if (times[i] <= targetUnixS && times[i + 1] >= targetUnixS) {
      idx = i;
      break;
    }
  }

  const t0 = times[idx];
  const t1 = times[idx + 1];
  const frac = t1 > t0 ? (targetUnixS - t0) / (t1 - t0) : 0;
  const a = readAtIndex(hourly, idx);
  const b = readAtIndex(hourly, idx + 1);

  const lerp = (x, y) => (x != null && y != null ? x + (y - x) * frac : (x ?? y ?? 0));
  const nearest = frac < 0.5 ? a : b;

  return {
    temp: lerp(a.temp, b.temp),
    apparentTemp: lerp(a.apparentTemp, b.apparentTemp),
    surfaceTemp: lerp(a.surfaceTemp, b.surfaceTemp),
    dewPoint: lerp(a.dewPoint, b.dewPoint),
    precipitation: lerp(a.precipitation, b.precipitation),
    rain: lerp(a.rain, b.rain),
    snowfall: lerp(a.snowfall, b.snowfall),
    // Keep the more severe weather code between bracketing hours if rain/storm/fog is imminent
    weatherCode: Math.max(a.weatherCode, b.weatherCode) >= 45 && frac >= 0.25 && frac <= 0.75
      ? Math.max(a.weatherCode, b.weatherCode)
      : nearest.weatherCode,
    windSpeed: lerp(a.windSpeed, b.windSpeed),
    windGusts: lerp(a.windGusts, b.windGusts),
    windDir: nearest.windDir,
    visibility: Math.min(a.visibility ?? 20000, b.visibility ?? 20000),
    cloudCover: lerp(a.cloudCover, b.cloudCover),
    humidity: lerp(a.humidity, b.humidity),
    isDay: nearest.isDay
  };
}

function readAtIndex(h, i) {
  const t = h.temperature_2m?.[i] ?? 0;
  return {
    temp: t,
    apparentTemp: h.apparent_temperature?.[i] ?? t,
    surfaceTemp: h.soil_temperature_0cm?.[i] ?? t,
    dewPoint: h.dew_point_2m?.[i] ?? (t - 4),
    precipitation: h.precipitation?.[i] ?? 0,
    rain: h.rain?.[i] ?? 0,
    snowfall: h.snowfall?.[i] ?? 0,
    weatherCode: h.weather_code?.[i] ?? 0,
    windSpeed: h.wind_speed_10m?.[i] ?? 0,
    windGusts: h.wind_gusts_10m?.[i] ?? 0,
    windDir: h.wind_direction_10m?.[i] ?? 0,
    visibility: h.visibility?.[i] ?? 20000,
    cloudCover: h.cloud_cover?.[i] ?? 0,
    humidity: h.relative_humidity_2m?.[i] ?? 50,
    isDay: h.is_day?.[i] ?? 1
  };
}

/**
 * Evaluate the entire route at a given departure timestamp (ms) using cached weather series.
 */
export function evaluateRouteAtDeparture(checkpoints, weatherSeries, departureMs, imgwWarnings = []) {
  const evaluatedPoints = checkpoints.map((cp, idx) => {
    const etaMs = departureMs + cp.offsetS * 1000;
    const series = weatherSeries[idx];
    const weather = sampleHourlyAt(series.hourly, Math.floor(etaMs / 1000));
    const hazard = evaluatePointHazards(weather, cp.bearing);
    const elevationM = typeof series.elevation === 'number' ? Math.round(series.elevation) : null;
    return {
      ...cp,
      etaMs,
      elevationM,
      weather,
      hazard
    };
  });

  const summary = summarizeRouteEvaluation(evaluatedPoints);

  // Merge official external IMGW-PIB warnings matching route voivodeships & passage ETA
  if (Array.isArray(imgwWarnings) && imgwWarnings.length > 0) {
    for (const iw of imgwWarnings) {
      summary.warnings.unshift(iw);
      if (iw.severity > summary.maxSeverity) {
        summary.maxSeverity = iw.severity;
      }
      // Adjust safety score gently to reflect official IMGW-PIB alert level
      const cap = iw.severity >= 3 ? 25 : iw.severity === 2 ? 50 : 75;
      if (summary.score > cap) summary.score = cap;
      // Also attach to the affected route checkpoint so map & floating pill reflect it!
      const targetPt = evaluatedPoints[iw.pointIndex];
      if (targetPt && iw.severity > targetPt.hazard.severity) {
        targetPt.hazard.severity = iw.severity;
        targetPt.hazard.alerts.unshift({
          severity: iw.severity,
          code: 'imgw_alert',
          icon: iw.icon,
          title: iw.title,
          detail: iw.detail
        });
      }
    }
    if (summary.warnings.length > 0 && summary.headline.includes('Dobre warunki')) {
      summary.headline = `${summary.warnings[0].icon} ${summary.warnings[0].title}`;
    }
  }

  return { departureMs, points: evaluatedPoints, summary };
}

function formatOffsetLabel(offsetMin) {
  if (offsetMin === 0) return 'Wybrany';
  const sign = offsetMin > 0 ? '+' : '−';
  const abs = Math.abs(offsetMin);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  if (h > 0 && m > 0) return `${sign}${h}h ${m}m`;
  if (h > 0) return `${sign}${h}h`;
  return `${sign}${m}m`;
}

function scoreSlotComparison(candidate, current) {
  // Higher score is better; tie-break by lower maxSeverity, fewer warnings, lower precipitation, smaller shift
  if (candidate.score !== current.score) return candidate.score - current.score;
  if (candidate.maxSeverity !== current.maxSeverity) return current.maxSeverity - candidate.maxSeverity;
  if (candidate.warningsCount !== current.warningsCount) return current.warningsCount - candidate.warningsCount;
  if (Math.abs(candidate.totalPrecip - current.totalPrecip) > 0.15) return current.totalPrecip - candidate.totalPrecip;
  return Math.abs(current.offsetMin) - Math.abs(candidate.offsetMin);
}

/**
 * Scan every 30 minutes within ±3 hours around selectedDepartureMs (zero extra API calls!)
 * to propose the best departure time with better weather conditions.
 */
export function computeDepartureOptions(checkpoints, weatherSeries, selectedDepartureMs) {
  const nowMs = Date.now();
  const halfHourOffsetsMin = [-180, -150, -120, -90, -60, -30, 0, 30, 60, 90, 120, 150, 180];

  const evalSlot = (offsetMin) => {
    const candidateMs = selectedDepartureMs + offsetMin * 60_000;
    const evalRes = evaluateRouteAtDeparture(checkpoints, weatherSeries, candidateMs);
    const worstIcon = evalRes.summary.worstPoint?.hazard?.wmo?.icon || '☀️';
    const maxGusts = Math.max(...evalRes.points.map((p) => p.weather.windGusts || 0));
    const minTemp = Math.min(...evalRes.points.map((p) => p.weather.temp));
    return {
      departureMs: candidateMs,
      offsetMin,
      offsetLabel: formatOffsetLabel(offsetMin),
      isSelected: offsetMin === 0,
      isBest: false,
      score: evalRes.summary.score,
      maxSeverity: evalRes.summary.maxSeverity,
      totalPrecip: evalRes.summary.totalPrecip,
      maxGusts,
      minTemp,
      icon: worstIcon,
      warningsCount: evalRes.summary.warnings.length
    };
  };

  // Evaluate all valid ±3h candidates (skip past times except offset 0)
  const fineSlots = [];
  for (const m of halfHourOffsetsMin) {
    const candidateMs = selectedDepartureMs + m * 60_000;
    if (m < 0 && candidateMs < nowMs - 5 * 60_000) continue;
    fineSlots.push(evalSlot(m));
  }

  const selectedSlot = fineSlots.find((s) => s.isSelected) || fineSlots[0];

  // Find absolute best slot in ±3h window
  let best = selectedSlot;
  for (const s of fineSlots) {
    if (scoreSlotComparison(s, best) > 0) {
      best = s;
    }
  }
  best.isBest = true;

  // Build visible strip: hourly slots in ±3h (-180,-120,-60,0,+60,+120,+180)
  // plus include `best` if it landed on a 30-min slot (e.g. +1h 30m)
  const displaySlots = fineSlots.filter((s) => s.offsetMin % 60 === 0 || s === best);
  displaySlots.sort((a, b) => a.offsetMin - b.offsetMin);

  // Build clear Polish reason why the suggested departure is better
  const hasBetterInWindow =
    !best.isSelected &&
    (best.score >= selectedSlot.score + 3 ||
      best.maxSeverity < selectedSlot.maxSeverity ||
      best.totalPrecip <= selectedSlot.totalPrecip - 0.8 ||
      best.warningsCount < selectedSlot.warningsCount);

  const reasons = [];
  if (hasBetterInWindow) {
    if (best.score > selectedSlot.score) {
      reasons.push(`ocena ${best.score}/100 zamiast ${selectedSlot.score}/100`);
    }
    if (best.warningsCount < selectedSlot.warningsCount) {
      reasons.push(
        best.warningsCount === 0
          ? 'brak ostrzeżeń pogodowych'
          : `mniej ostrzeżeń (${best.warningsCount} zamiast ${selectedSlot.warningsCount})`
      );
    }
    const rainSaved = selectedSlot.totalPrecip - best.totalPrecip;
    if (rainSaved >= 0.5) {
      reasons.push(best.totalPrecip < 0.2 ? 'sucha trasa' : `mniej opadów o ${rainSaved.toFixed(1)} mm`);
    }
    if (selectedSlot.maxGusts - best.maxGusts >= 10) {
      reasons.push(`słabszy wiatr (${Math.round(best.maxGusts)} zamiast ${Math.round(selectedSlot.maxGusts)} km/h)`);
    }
  }

  let headline = '';
  let subtext = '';
  let suggestedSlot = null;

  if (hasBetterInWindow) {
    suggestedSlot = best;
    headline = `✨ Propozycja w oknie ±3 h: wyjedź o ${formatDayClock(best.departureMs)} (${best.offsetLabel})`;
    subtext = reasons.length > 0 ? `Dlaczego lepiej: ${reasons.join(' • ')}.` : 'Bezpieczniejsze warunki na trasie.';
  } else {
    // Check if weather in ±3h is rough and a much better window exists later (+4h..+12h)
    let laterBest = null;
    if (selectedSlot.score < 78) {
      for (const extraMin of [240, 360, 480, 600, 720]) {
        const cand = evalSlot(extraMin);
        if (!laterBest || scoreSlotComparison(cand, laterBest) > 0) {
          laterBest = cand;
        }
      }
    }

    if (laterBest && laterBest.score >= selectedSlot.score + 12) {
      suggestedSlot = laterBest;
      headline = `✅ ${formatClock(selectedSlot.departureMs)} to najlepsza godzina w oknie ±3 h`;
      subtext = `Jeśli możesz przełożyć wyjazd dalej: o ${formatDayClock(laterBest.departureMs)} (${laterBest.offsetLabel}) warunki poprawią się do ${laterBest.score}/100.`;
    } else {
      headline = `✅ ${formatClock(selectedSlot.departureMs)} to najlepszy wybór w oknie ±3 h`;
      subtext =
        selectedSlot.score >= 88
          ? 'Spokojna pogoda na całej trasie — nie ma potrzeby przesuwać wyjazdu.'
          : 'W przedziale ±3 h warunki pogodowe są bardzo zbliżone.';
    }
  }

  return {
    slots: displaySlots,
    best,
    selectedSlot,
    suggestedSlot,
    hasBetterInWindow,
    headline,
    subtext
  };
}
