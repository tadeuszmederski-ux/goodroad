// Passenger-car weather hazard analysis & safety scoring (Polish driver focus)

import { describeWmoCode, formatClock } from './config.js';

/**
 * Compute perpendicular (crosswind) factor between wind direction and car travel bearing.
 * Returns 0..1 where 1 = pure 90-degree crosswind.
 */
function crosswindFactor(windDirDeg, travelBearingDeg) {
  if (typeof windDirDeg !== 'number' || typeof travelBearingDeg !== 'number') return 0.5;
  const diff = Math.abs((((windDirDeg - travelBearingDeg) % 360) + 540) % 360 - 180);
  return Math.abs(Math.sin((diff * Math.PI) / 180));
}

/**
 * Evaluate hazards at a single checkpoint for a passenger car.
 */
export function evaluatePointHazards(weather, bearingDeg = 0) {
  const alerts = [];
  let maxSeverity = 0;

  const pushAlert = (severity, code, icon, title, detail) => {
    alerts.push({ severity, code, icon, title, detail });
    if (severity > maxSeverity) maxSeverity = severity;
  };

  const {
    temp,
    surfaceTemp,
    dewPoint,
    precipitation,
    rain,
    snowfall,
    weatherCode,
    windSpeed,
    windGusts,
    windDir,
    visibility,
    humidity,
    isDay
  } = weather;

  // 1. Freezing rain / Black ice (Gołoledź — checks BOTH air temp AND actual road/surface temperature!)
  const isFreezingCode = [56, 57, 66, 67].includes(weatherCode);
  const surfT = typeof surfaceTemp === 'number' ? surfaceTemp : temp;
  const nearDewPoint = typeof dewPoint === 'number' && temp - dewPoint <= 1.3;
  if (isFreezingCode) {
    pushAlert(
      3,
      'black_ice',
      '🧊',
      'Marznący deszcz — gołoledź!',
      `Bardzo śliska nawierzchnia (powietrze ${temp.toFixed(1)}°C, grunt ${surfT.toFixed(1)}°C). Zmniejsz prędkość.`
    );
  } else if (temp <= 1.5 && temp >= -4 && (precipitation >= 0.1 || (humidity >= 92 && temp <= 0.5))) {
    const sev = temp <= 0.5 && precipitation >= 0.2 ? 3 : 2;
    pushAlert(
      sev,
      'black_ice',
      '🧊',
      'Ryzyko gołoledzi (czarny lód)',
      `Powietrze ${temp.toFixed(1)}°C, nawierzchnia ${surfT.toFixed(1)}°C — uważaj na mostach i wiaduktach.`
    );
  } else if (surfT <= 0.0 && temp <= 3.0 && (precipitation >= 0.05 || humidity >= 90 || nearDewPoint)) {
    pushAlert(
      2,
      'black_ice',
      '🧊',
      'Przymrozek przy gruncie — ślisko',
      `Temp. przy gruncie ${surfT.toFixed(1)}°C (powietrze ${temp.toFixed(1)}°C) — możliwe oblodzenie jezdni.`
    );
  }

  // 2. Thunderstorm / Hail
  if ([95, 96, 99].includes(weatherCode)) {
    const sev = weatherCode >= 96 ? 3 : 2;
    pushAlert(
      sev,
      'storm',
      '⛈️',
      weatherCode >= 96 ? 'Burza z gradem!' : 'Burza na trasie',
      'Możliwe nagłe ulewy, silne szkwały i gwałtowny spadek widoczności.'
    );
  }

  // 3. Heavy Rain / Aquaplaning
  if (rain >= 10 || [65, 82].includes(weatherCode)) {
    pushAlert(
      3,
      'heavy_rain',
      '🌊',
      'Ulewa — ryzyko aquaplaningu',
      `Opad ${rain.toFixed(1)} mm/h. Zwiększ odstęp i unikaj kolein z wodą.`
    );
  } else if (rain >= 4 || [63, 81].includes(weatherCode)) {
    pushAlert(
      2,
      'rain',
      '🌧️',
      'Intensywny deszcz',
      `Opad ${rain.toFixed(1)} mm/h. Wydłużona droga hamowania.`
    );
  } else if (rain >= 1.2) {
    pushAlert(
      1,
      'light_rain',
      '🌦️',
      'Mokra nawierzchnia',
      `Opad deszczu ${rain.toFixed(1)} mm/h.`
    );
  }

  // 4. Snow / Slush
  if (snowfall >= 2.0 || [75, 86].includes(weatherCode)) {
    pushAlert(
      3,
      'heavy_snow',
      '❄️',
      'Śnieżyca / trudne warunki zimowe',
      `Opad śniegu ${snowfall.toFixed(1)} cm/h. Możliwe zaspy i błoto pośniegowe.`
    );
  } else if (snowfall >= 0.4 || [73, 85].includes(weatherCode)) {
    pushAlert(
      2,
      'snow',
      '🌨️',
      'Opady śniegu — ślisko',
      `Opad śniegu ${snowfall.toFixed(1)} cm/h (${temp.toFixed(1)}°C).`
    );
  } else if (snowfall > 0.05 || [71, 77].includes(weatherCode)) {
    pushAlert(
      1,
      'light_snow',
      '🌨️',
      'Przelotny śnieg',
      `Możliwa śliska nawierzchnia (${temp.toFixed(1)}°C).`
    );
  }

  // 5. Fog & Low Visibility
  if (visibility != null && visibility < 250) {
    pushAlert(
      3,
      'dense_fog',
      '🌫️',
      'Bardzo gęsta mgła',
      `Widoczność ok. ${Math.round(visibility)} m. Włącz światła przeciwmgłowe.`
    );
  } else if ((visibility != null && visibility < 600) || [45, 48].includes(weatherCode)) {
    pushAlert(
      2,
      'fog',
      '🌫️',
      weatherCode === 48 ? 'Mgła osadzająca szadź' : 'Gęsta mgła',
      `Ograniczona widoczność${visibility != null ? ` (~${Math.round(visibility)} m)` : ''}.`
    );
  } else if (visibility != null && visibility < 1500) {
    pushAlert(
      1,
      'haze',
      '🌫️',
      'Ograniczona widoczność',
      `Widoczność ok. ${(visibility / 1000).toFixed(1)} km.`
    );
  }

  // 6. Strong Wind & Crosswind
  const cw = crosswindFactor(windDir, bearingDeg);
  const isCrosswind = cw >= 0.65;
  if (windGusts >= 85) {
    pushAlert(
      3,
      'wind',
      '💨',
      isCrosswind ? 'Bardzo silny wiatr boczny!' : 'Wichura na trasie!',
      `Porywy do ${Math.round(windGusts)} km/h (wiatr ${Math.round(windSpeed)} km/h). Uwaga przy wyprzedzaniu TIR-ów i na otwartych odcinkach.`
    );
  } else if (windGusts >= 65) {
    pushAlert(
      2,
      'wind',
      '💨',
      isCrosswind ? 'Silny wiatr boczny' : 'Silne porywy wiatru',
      `Porywy do ${Math.round(windGusts)} km/h. Trzymaj pewnie kierownicę na wiaduktach.`
    );
  } else if (windGusts >= 50 && isCrosswind) {
    pushAlert(
      1,
      'wind',
      '💨',
      'Odczuwalny wiatr boczny',
      `Porywy ${Math.round(windGusts)} km/h na odcinku.`
    );
  }

  // 7. Night + Precipitation note (mild elevation if already raining at night)
  if (isDay === 0 && (rain >= 1.5 || snowfall >= 0.3)) {
    pushAlert(
      1,
      'night_precip',
      '🌙',
      'Opady po zmroku',
      'Odbicia świateł na mokrym asfalcie obniżają widoczność pieszych i pasów.'
    );
  }

  const wmo = describeWmoCode(weatherCode, isDay);
  return {
    severity: maxSeverity,
    alerts,
    wmo
  };
}

/**
 * Compute overall trip safety score (0..100), worst severity, active warnings list, and Polish headline.
 */
export function summarizeRouteEvaluation(evaluatedPoints) {
  let maxSeverity = 0;
  let penalty = 0;
  let totalPrecip = 0;
  let worstPoint = evaluatedPoints[0] || null;
  const activeWarnings = [];

  for (const pt of evaluatedPoints) {
    const sev = pt.hazard.severity;
    totalPrecip += pt.weather.precipitation || 0;

    if (sev > maxSeverity) {
      maxSeverity = sev;
      worstPoint = pt;
    }

    if (sev === 3) penalty += 26;
    else if (sev === 2) penalty += 13;
    else if (sev === 1) penalty += 5;

    for (const alert of pt.hazard.alerts) {
      if (alert.severity >= 1) {
        activeWarnings.push({
          ...alert,
          pointIndex: pt.index,
          placeName: pt.placeName,
          etaMs: pt.etaMs,
          distanceKm: Math.round(pt.distanceM / 1000)
        });
      }
    }
  }

  // Deduplicate consecutive identical warnings to keep list crisp while keeping worst severity
  const groupedWarnings = [];
  for (const w of activeWarnings) {
    const prev = groupedWarnings[groupedWarnings.length - 1];
    if (prev && prev.code === w.code && Math.abs(prev.pointIndex - w.pointIndex) <= 1) {
      if (w.severity > prev.severity) {
        prev.severity = w.severity;
        prev.title = w.title;
        prev.detail = w.detail;
      }
      prev.endPlace = w.placeName;
      prev.endEtaMs = w.etaMs;
    } else {
      groupedWarnings.push({ ...w });
    }
  }

  // Sort warnings by severity descending, then route order
  groupedWarnings.sort((a, b) => b.severity - a.severity || a.pointIndex - b.pointIndex);

  const score = Math.max(5, Math.min(100, Math.round(100 - penalty)));

  let headline = 'Świetne warunki na całej trasie — brak istotnych zagrożeń pogodowych.';
  if (maxSeverity === 3 && groupedWarnings[0]) {
    const top = groupedWarnings[0];
    headline = `Niebezpieczne warunki: ${top.title} (${top.placeName}, ok. ${formatClock(top.etaMs)}). Sprawdź poniżej, czy inna godzina wyjazdu będzie bezpieczniejsza.`;
  } else if (maxSeverity === 2 && groupedWarnings[0]) {
    const top = groupedWarnings[0];
    headline = `Trudniejsze warunki po drodze: ${top.title} w rejonie ${top.placeName} ok. ${formatClock(top.etaMs)}.`;
  } else if (maxSeverity === 1 && groupedWarnings[0]) {
    const top = groupedWarnings[0];
    headline = `Warunki ogólnie dobre, drobne utrudnienia: ${top.title.toLowerCase()} (${top.placeName}, ${formatClock(top.etaMs)}).`;
  }

  return {
    score,
    maxSeverity,
    totalPrecip,
    worstPoint,
    warnings: groupedWarnings,
    headline
  };
}
