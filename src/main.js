// Goodroad — Main Application Controller

import {
  APP_VERSION,
  PRESET_ROUTES,
  SEVERITY_LABELS,
  addPlaceToHistory,
  clearPlaceHistory,
  describeRelativeWind,
  formatClock,
  formatDayClock,
  formatDistance,
  formatDuration,
  loadLastRoute,
  loadPlaceHistory,
  loadSettings,
  removePlaceFromHistory,
  saveLastRoute,
  saveSettings,
  toDatetimeLocalValue,
  windDirLabel
} from './config.js';
import { enrichCheckpointNames, geocodeSingle, reverseGeocode, searchPlaces } from './geocoding.js';
import { buildNavigationLinks, calculateRoute, haversineMeters, resetGoogleRoutesCache, sampleRouteCheckpoints } from './routing.js';
import { fetchRoadAndFuelAlongRoute } from './roadEvents.js';
import { fetchImgwWarnings, matchImgwWarningsForRoute } from './externalWarnings.js';
import { computeDepartureOptions, evaluateRouteAtDeparture, fetchBatchWeather } from './weather.js';
import { MapManager } from './maps/mapManager.js';
import { RadarController } from './maps/radar.js';
import { renderWeatherChart } from './ui/chart.js';
import {
  LiveDriveController,
  buildRouteBriefingText,
  isSpeechRecognitionSupported,
  speakChangedRouteWeather,
  speakRouteBriefing,
  startVoiceDictation
} from './ui/voice.js';

// Register PWA Service Worker
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// Application State
const state = {
  settings: loadSettings(),
  origin: null,      // { label, lat, lon }
  destination: null, // { label, lat, lon }
  waypoints: [],     // [{ id, label, lat, lon, stopMinutes }]
  departureMs: Date.now(),
  route: null,
  checkpoints: null,
  weatherSeries: null,
  imgwWarnings: [],
  lastWeatherFetchedMs: 0,
  evaluation: null,
  departureOptions: null,
  fuelStations: [],
  roadEvents: [],
  selectedPointIndex: 0
};

let lastKnownCarPos = null;

// DOM References
const el = {
  appShell: document.getElementById('app'),
  providerBadgeBtn: document.getElementById('providerBadgeBtn'),
  providerBadgeText: document.getElementById('providerBadgeText'),
  providerDot: document.getElementById('providerDot'),
  phoneModalBtn: document.getElementById('phoneModalBtn'),
  driveModeBtn: document.getElementById('driveModeBtn'),
  tabRouteBtn: document.getElementById('tabRouteBtn'),
  tabMapBtn: document.getElementById('tabMapBtn'),
  tabDriveBtn: document.getElementById('tabDriveBtn'),
  themeToggleBtn: document.getElementById('themeToggleBtn'),
  themeIcon: document.getElementById('themeIcon'),
  settingsBtn: document.getElementById('settingsBtn'),

  sidebar: document.getElementById('sidebar'),
  sidebarScroll: document.getElementById('sidebarScroll'),
  pullRefreshBar: document.getElementById('pullRefreshBar'),
  pullRefreshText: document.getElementById('pullRefreshText'),
  apkUpdateBanner: document.getElementById('apkUpdateBanner'),
  apkUpdateSub: document.getElementById('apkUpdateSub'),
  apkUpdateLink: document.getElementById('apkUpdateLink'),
  apkUpdateDismissBtn: document.getElementById('apkUpdateDismissBtn'),
  mobileSheetHandle: document.getElementById('mobileSheetHandle'),

  originInput: document.getElementById('originInput'),
  originDropdown: document.getElementById('originDropdown'),
  originVoiceBtn: document.getElementById('originVoiceBtn'),
  myLocationBtn: document.getElementById('myLocationBtn'),
  waypointsContainer: document.getElementById('waypointsContainer'),
  destInput: document.getElementById('destInput'),
  destDropdown: document.getElementById('destDropdown'),
  destVoiceBtn: document.getElementById('destVoiceBtn'),
  swapBtn: document.getElementById('swapBtn'),
  addWaypointBtn: document.getElementById('addWaypointBtn'),

  departureReadout: document.getElementById('departureReadout'),
  dayPills: document.getElementById('dayPills'),
  customDateBtn: document.getElementById('customDateBtn'),
  customDateLabel: document.getElementById('customDateLabel'),
  extraDaysRow: document.getElementById('extraDaysRow'),
  timeMinusBtn: document.getElementById('timeMinusBtn'),
  departureTimeInput: document.getElementById('departureTimeInput'),
  timePlusBtn: document.getElementById('timePlusBtn'),
  timeSlider: document.getElementById('timeSlider'),
  planRouteBtn: document.getElementById('planRouteBtn'),
  planRouteBtnText: document.getElementById('planRouteBtnText'),
  planSpinner: document.getElementById('planSpinner'),
  fromHomeBtn: document.getElementById('fromHomeBtn'),
  toHomeBtn: document.getElementById('toHomeBtn'),
  statusBanner: document.getElementById('statusBanner'),

  emptyState: document.getElementById('emptyState'),
  resultsContainer: document.getElementById('resultsContainer'),
  summaryDuration: document.getElementById('summaryDuration'),
  summaryMeta: document.getElementById('summaryMeta'),
  safetyGauge: document.getElementById('safetyGauge'),
  safetyScore: document.getElementById('safetyScore'),
  safetyLabel: document.getElementById('safetyLabel'),
  summaryHeadline: document.getElementById('summaryHeadline'),
  summaryWindBar: document.getElementById('summaryWindBar'),
  trafficNote: document.getElementById('trafficNote'),

  openGoogleMapsLink: document.getElementById('openGoogleMapsLink'),
  openWazeLink: document.getElementById('openWazeLink'),
  speakBriefingBtn: document.getElementById('speakBriefingBtn'),
  nativeOverlayPermBtn: document.getElementById('nativeOverlayPermBtn'),
  navLaunchBanner: document.getElementById('navLaunchBanner'),
  navLaunchText: document.getElementById('navLaunchText'),
  navLaunchNowBtn: document.getElementById('navLaunchNowBtn'),

  warningsCard: document.getElementById('warningsCard'),
  warningsCount: document.getElementById('warningsCount'),
  warningsList: document.getElementById('warningsList'),

  roadEventsCard: document.getElementById('roadEventsCard'),
  roadEventsStatus: document.getElementById('roadEventsStatus'),
  roadEventsList: document.getElementById('roadEventsList'),

  fuelStationsCard: document.getElementById('fuelStationsCard'),
  fuelStationsStatus: document.getElementById('fuelStationsStatus'),
  fuelStationsList: document.getElementById('fuelStationsList'),

  optimizerCallout: document.getElementById('optimizerCallout'),
  optimizerStrip: document.getElementById('optimizerStrip'),
  weatherChart: document.getElementById('weatherChart'),
  timelineList: document.getElementById('timelineList'),

  osmMapEl: document.getElementById('osmMapEl'),
  googleMapEl: document.getElementById('googleMapEl'),
  mapToast: document.getElementById('mapToast'),
  radarClockBadge: document.getElementById('radarClockBadge'),
  altitudeBadge: document.getElementById('altitudeBadge'),
  trafficToggleBtn: document.getElementById('trafficToggleBtn'),
  windToggleBtn: document.getElementById('windToggleBtn'),
  eventsToggleBtn: document.getElementById('eventsToggleBtn'),
  fuelToggleBtn: document.getElementById('fuelToggleBtn'),
  radarToggleBtn: document.getElementById('radarToggleBtn'),
  radarAnimBtn: document.getElementById('radarAnimBtn'),
  radarAnimIcon: document.getElementById('radarAnimIcon'),
  overlayModeBtn: document.getElementById('overlayModeBtn'),
  zoomInBtn: document.getElementById('zoomInBtn'),
  zoomOutBtn: document.getElementById('zoomOutBtn'),
  centerMeBtn: document.getElementById('centerMeBtn'),
  fitRouteBtn: document.getElementById('fitRouteBtn'),

  liveHud: document.getElementById('liveHud'),
  liveHudTitle: document.getElementById('liveHudTitle'),
  liveHudSub: document.getElementById('liveHudSub'),
  liveRerouteBtn: document.getElementById('liveRerouteBtn'),
  liveVoiceToggle: document.getElementById('liveVoiceToggle'),
  liveStopBtn: document.getElementById('liveStopBtn'),

  phoneModal: document.getElementById('phoneModal'),
  closePhoneModalBtn: document.getElementById('closePhoneModalBtn'),
  phoneQrImg: document.getElementById('phoneQrImg'),
  qrIncludeKeyWrap: document.getElementById('qrIncludeKeyWrap'),
  qrIncludeKeyCheckbox: document.getElementById('qrIncludeKeyCheckbox'),
  phoneWifiUrlInput: document.getElementById('phoneWifiUrlInput'),
  copyWifiUrlBtn: document.getElementById('copyWifiUrlBtn'),

  settingsModal: document.getElementById('settingsModal'),
  closeSettingsBtn: document.getElementById('closeSettingsBtn'),
  homeAddressInput: document.getElementById('homeAddressInput'),
  homeAddressDropdown: document.getElementById('homeAddressDropdown'),
  googleApiKeyInput: document.getElementById('googleApiKeyInput'),
  toggleKeyVisibilityBtn: document.getElementById('toggleKeyVisibilityBtn'),
  copyKeyBtn: document.getElementById('copyKeyBtn'),
  tomtomApiKeyInput: document.getElementById('tomtomApiKeyInput'),
  toggleTomtomKeyBtn: document.getElementById('toggleTomtomKeyBtn'),
  settingShowTraffic: document.getElementById('settingShowTraffic'),
  settingAutoVoice: document.getElementById('settingAutoVoice'),
  clearKeyBtn: document.getElementById('clearKeyBtn'),
  saveSettingsBtn: document.getElementById('saveSettingsBtn'),
  nativeUpdateBlock: document.getElementById('nativeUpdateBlock')
};

// Map Manager & Live Drive Controller
const mapManager = new MapManager(el.osmMapEl, el.googleMapEl, (idx) => {
  selectCheckpoint(idx, false);
});

function updateAltitudeBadge(altM) {
  if (!el.altitudeBadge) return;
  if (typeof altM === 'number' && !Number.isNaN(altM)) {
    el.altitudeBadge.textContent = `⛰️ ${Math.round(altM)} m n.p.m.`;
    el.altitudeBadge.classList.remove('hidden');
  }
}

const liveDrive = new LiveDriveController({
  onPosition: (lat, lon, altM) => {
    lastKnownCarPos = { lat, lon };
    mapManager.setCarPosition(lat, lon);
    if (altM != null) updateAltitudeBadge(altM);
  },
  onHudUpdate: (title, sub, severity) => {
    el.liveHudTitle.textContent = title;
    el.liveHudSub.textContent = sub;
    const borderColors = ['#22c55e', '#eab308', '#f97316', '#ef4444'];
    el.liveHud.style.borderColor = borderColors[severity] || '#38bdf8';
  },
  onOffRoute: async (lat, lon, { inDenseCity = false } = {}) => {
    if (!state.destination) {
      liveDrive.setRerouting(false);
      return;
    }
    try {
      const name = (await reverseGeocode(lat, lon)) || 'Bieżąca pozycja GPS';
      state.origin = { label: name, lat, lon };
      el.originInput.value = name;
      setDepartureDate(new Date(), false);
      // Keep pin/follow-car view if active; otherwise re-frame updated route!
      await planTrip({ fitBounds: !mapManager.isFollowingCar(), preserveVoiceHistory: true });
      // In city: update route silently, NEVER announce weather change.
      // Outside city: announce ONLY if weather on the new route actually changed!
      if (
        !inDenseCity &&
        liveDrive.voiceEnabled &&
        state.route &&
        state.evaluation &&
        liveDrive.didAheadWeatherChange(state.evaluation.points)
      ) {
        speakChangedRouteWeather(state.route, state.evaluation.summary, state.evaluation.points);
      }
    } finally {
      liveDrive.setRerouting(false);
    }
  },
  onError: (msg) => showBanner(msg, 'error')
});

// Helpers
function showBanner(message, type = 'info') {
  el.statusBanner.textContent = message;
  el.statusBanner.className = `status-banner ${type}`;
}

function clearBanner() {
  el.statusBanner.className = 'status-banner hidden';
  el.statusBanner.textContent = '';
}

function setLoading(isLoading, label = 'Sprawdź pogodę na trasie') {
  el.planRouteBtn.disabled = isLoading;
  el.planRouteBtnText.textContent = label;
  el.planSpinner.classList.toggle('hidden', !isLoading);
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  el.themeIcon.textContent = theme === 'dark' ? '☀️' : '🌙';
  mapManager.setTheme(theme);
}

let mapToastTimer = null;
function showMapToast(text) {
  el.mapToast.textContent = text;
  el.mapToast.classList.remove('hidden');
  clearTimeout(mapToastTimer);
  mapToastTimer = setTimeout(() => {
    el.mapToast.classList.add('hidden');
  }, 1900);
}

function updateProviderBadge() {
  const isGoogle = mapManager.activeProvider === 'google';
  el.providerDot.classList.toggle('google', isGoogle);
  el.providerBadgeText.textContent = isGoogle ? 'Google Maps • Korki' : 'OpenStreetMap (Darmowy)';

  if (isGoogle) {
    const on = state.settings.showTraffic;
    el.trafficToggleBtn.classList.toggle('active', on);
  } else {
    el.trafficToggleBtn.classList.remove('active');
  }
}

function dateKeyLocal(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function setDepartureDate(date, reevaluate = false) {
  const minMs = Date.now() - 5 * 60_000;
  const maxMs = Date.now() + 6 * 24 * 3600_000;
  const clamped = new Date(Math.max(minMs, Math.min(maxMs, date.getTime())));
  state.departureMs = clamped.getTime();

  const pad = (n) => String(n).padStart(2, '0');
  const hhmm = `${pad(clamped.getHours())}:${pad(clamped.getMinutes())}`;
  const minsOfDay = clamped.getHours() * 60 + clamped.getMinutes();

  el.departureTimeInput.value = hhmm;
  el.timeSlider.value = String(Math.min(1410, Math.round(minsOfDay / 30) * 30));

  // Highlight active day pill
  const today = new Date();
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const startOfTarget = new Date(clamped.getFullYear(), clamped.getMonth(), clamped.getDate());
  const dayDiff = Math.round((startOfTarget - startOfToday) / 86_400_000);

  el.dayPills?.querySelectorAll('.day-pill').forEach((p) => p.classList.remove('active'));
  el.extraDaysRow?.querySelectorAll('.day-pill').forEach((p) => p.classList.remove('active'));
  if (dayDiff >= 0 && dayDiff <= 2) {
    const pill = el.dayPills?.querySelector(`.day-pill[data-day-offset="${dayDiff}"]`);
    if (pill) pill.classList.add('active');
    if (el.customDateLabel) el.customDateLabel.textContent = 'Inna';
  } else {
    el.customDateBtn?.classList.add('active');
    if (el.customDateLabel) el.customDateLabel.textContent = clamped.toLocaleDateString('pl-PL', { day: 'numeric', month: 'short' });
    const extraPill = el.extraDaysRow?.querySelector(`.day-pill[data-day-offset="${dayDiff}"]`);
    if (extraPill) extraPill.classList.add('active');
  }

  const dayName =
    dayDiff === 0
      ? 'Dziś'
      : dayDiff === 1
      ? 'Jutro'
      : dayDiff === 2
      ? 'Pojutrze'
      : clamped.toLocaleDateString('pl-PL', { weekday: 'short', day: 'numeric', month: 'short' });
  el.departureReadout.textContent = `${dayName}, ${hhmm}`;

  if (reevaluate && state.checkpoints && state.weatherSeries) {
    applyDepartureEvaluation(state.departureMs);
  }
}

// Autocomplete + Location History Dropdown wiring
function attachAutocomplete(inputEl, dropdownEl, onPick) {
  let timer = null;

  const showHistoryDropdown = () => {
    const home = state.settings.homeAddress;
    const history = loadPlaceHistory();
    if (!home && history.length === 0) {
      dropdownEl.classList.add('hidden');
      return;
    }
    const homeRowHtml = home
      ? `
        <div class="autocomplete-item autocomplete-history-row" data-pick-home="1">
          <span class="autocomplete-main">🏠 Dom — ${escapeHtml(home.label)}</span>
        </div>
      `
      : '';

    dropdownEl.innerHTML = `
      <div class="autocomplete-header">
        <span>🕒 Zapisane i ostatnie</span>
        ${history.length > 0 ? '<button type="button" class="autocomplete-clear-btn">Wyczyść</button>' : ''}
      </div>
      ${homeRowHtml}
      ${history
        .map(
          (h, i) => `
            <div class="autocomplete-item autocomplete-history-row" data-hidx="${i}">
              <span class="autocomplete-main">🕒 ${escapeHtml(h.label)}</span>
              <button type="button" class="autocomplete-del-btn" data-del-label="${escapeHtml(h.label)}" title="Usuń z historii">✕</button>
            </div>
          `
        )
        .join('')}
    `;
    dropdownEl.classList.remove('hidden');

    const homeRow = dropdownEl.querySelector('[data-pick-home="1"]');
    if (homeRow && home) {
      homeRow.addEventListener('mousedown', (e) => {
        e.preventDefault();
        inputEl.value = home.label;
        dropdownEl.classList.add('hidden');
        onPick({ ...home });
      });
    }

    const clearBtn = dropdownEl.querySelector('.autocomplete-clear-btn');
    if (clearBtn) {
      clearBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        clearPlaceHistory();
        dropdownEl.classList.add('hidden');
      });
    }

    dropdownEl.querySelectorAll('.autocomplete-del-btn').forEach((delBtn) => {
      delBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        removePlaceFromHistory(delBtn.dataset.delLabel);
        showHistoryDropdown();
      });
    });

    dropdownEl.querySelectorAll('.autocomplete-item[data-hidx]').forEach((itemEl) => {
      itemEl.addEventListener('mousedown', (e) => {
        if (e.target.closest('.autocomplete-del-btn')) return;
        e.preventDefault();
        const chosen = history[parseInt(itemEl.dataset.hidx, 10)];
        if (!chosen) return;
        inputEl.value = chosen.label;
        dropdownEl.classList.add('hidden');
        onPick(chosen);
      });
    });
  };

  inputEl.addEventListener('focus', () => {
    showHistoryDropdown();
  });

  inputEl.addEventListener('click', () => {
    if (dropdownEl.classList.contains('hidden')) {
      showHistoryDropdown();
    }
  });

  inputEl.addEventListener('input', () => {
    clearTimeout(timer);
    const q = inputEl.value.trim();
    if (q.length < 2) {
      showHistoryDropdown();
      return;
    }
    timer = setTimeout(async () => {
      const results = await searchPlaces(q, { useGoogle: mapManager.activeProvider === 'google' });
      if (results.length === 0) {
        dropdownEl.classList.add('hidden');
        return;
      }
      dropdownEl.innerHTML = results
        .map(
          (r, i) => `
            <div class="autocomplete-item" data-idx="${i}">
              <span class="autocomplete-main">${escapeHtml(r.main)}</span>
              ${r.sub ? `<span class="autocomplete-sub">${escapeHtml(r.sub)}</span>` : ''}
            </div>
          `
        )
        .join('');
      dropdownEl.classList.remove('hidden');

      dropdownEl.querySelectorAll('.autocomplete-item').forEach((itemEl) => {
        itemEl.addEventListener('mousedown', (e) => {
          e.preventDefault();
          const chosen = results[parseInt(itemEl.dataset.idx, 10)];
          inputEl.value = chosen.label;
          dropdownEl.classList.add('hidden');
          addPlaceToHistory(chosen);
          onPick(chosen);
        });
      });
    }, 260);
  });

  inputEl.addEventListener('blur', () => {
    setTimeout(() => dropdownEl.classList.add('hidden'), 180);
  });
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Waypoints UI
let waypointSeq = 1;

function renderWaypoints() {
  el.waypointsContainer.innerHTML = state.waypoints
    .map(
      (wp, idx) => `
      <div class="waypoint-row" data-wp-id="${wp.id}">
        <div class="input-group">
          <span class="point-marker marker-mid">${idx + 1}</span>
          <div class="autocomplete-wrap">
            <input type="text" class="wp-input" value="${escapeHtml(wp.label)}" placeholder="Przystanek po drodze (np. Łódź)" autocomplete="off" />
            <div class="autocomplete-list hidden wp-dropdown"></div>
          </div>
          <button class="mini-btn wp-remove" title="Usuń przystanek">✕</button>
        </div>
        <div class="stop-duration-row">
          <span>Planowany postój (przesuwa prognozę dalej):</span>
          <input type="number" class="wp-stop-min" min="0" max="480" step="5" value="${wp.stopMinutes}" />
          <span>min</span>
          ${
            wp.lat != null && wp.lon != null
              ? `<a class="fuel-add-btn" href="https://waze.com/ul?ll=${wp.lat.toFixed(5)},${wp.lon.toFixed(5)}&navigate=yes" target="_blank" rel="noopener noreferrer" title="Nawiguj w Waze bezpośrednio do tego przystanku" style="text-decoration:none;margin-left:auto;">🚙 Waze tu</a>`
              : ''
          }
        </div>
      </div>
    `
    )
    .join('');

  el.waypointsContainer.querySelectorAll('.waypoint-row').forEach((row) => {
    const id = parseInt(row.dataset.wpId, 10);
    const wp = state.waypoints.find((w) => w.id === id);
    const input = row.querySelector('.wp-input');
    const dropdown = row.querySelector('.wp-dropdown');
    const stopInput = row.querySelector('.wp-stop-min');
    const removeBtn = row.querySelector('.wp-remove');

    attachAutocomplete(input, dropdown, (place) => {
      wp.label = place.label;
      wp.lat = place.lat;
      wp.lon = place.lon;
    });

    input.addEventListener('change', () => {
      if (input.value.trim() !== wp.label) {
        wp.label = input.value.trim();
        wp.lat = null;
        wp.lon = null;
      }
    });

    stopInput.addEventListener('change', () => {
      wp.stopMinutes = Math.max(0, parseInt(stopInput.value, 10) || 0);
    });

    removeBtn.addEventListener('click', () => {
      state.waypoints = state.waypoints.filter((w) => w.id !== id);
      renderWaypoints();
    });
  });
}

// Core Route + Weather Planning Flow
async function planTrip({ fitBounds = true, preserveVoiceHistory = false } = {}) {
  clearBanner();
  const originText = el.originInput.value.trim();
  const destText = el.destInput.value.trim();

  if (!originText || !destText) {
    showBanner('Wpisz miejsce wyjazdu oraz cel podróży.', 'error');
    return;
  }

  // Ensure departure time isn't stale if user didn't touch it
  if (!state.departureMs || Number.isNaN(state.departureMs)) {
    setDepartureDate(new Date(), false);
  }

  setLoading(true, 'Wyznaczam trasę…');

  try {
    // 1. Resolve coordinates for origin, waypoints, and destination
    const geoOpts = { useGoogle: mapManager.activeProvider === 'google' };
    if (!state.origin || state.origin.label !== originText) {
      state.origin = await geocodeSingle(originText, geoOpts);
      el.originInput.value = state.origin.label;
    }

    const resolvedWaypoints = [];
    for (const wp of state.waypoints) {
      if (!wp.label.trim()) continue;
      if (wp.lat == null || wp.lon == null) {
        const g = await geocodeSingle(wp.label, geoOpts);
        wp.label = g.label;
        wp.lat = g.lat;
        wp.lon = g.lon;
      }
      resolvedWaypoints.push(wp);
    }

    if (!state.destination || state.destination.label !== destText) {
      state.destination = await geocodeSingle(destText, geoOpts);
      el.destInput.value = state.destination.label;
    }

    const stops = [
      { ...state.origin, stopMinutes: 0 },
      ...resolvedWaypoints,
      { ...state.destination, stopMinutes: 0 }
    ];

    // Remember locations in history & persist as last route for instant auto-resume
    addPlaceToHistory(state.origin);
    addPlaceToHistory(state.destination);
    resolvedWaypoints.forEach((wp) => addPlaceToHistory(wp));
    saveLastRoute(state.origin, state.destination, resolvedWaypoints);

    // 2. Calculate driving route (Google Routes API with traffic OR free OSRM)
    const route = await calculateRoute(stops, state.departureMs, state.settings);
    state.route = route;

    // 3. Sample route checkpoints + fetch Open-Meteo batch forecast immediately (don't block on town names!)
    setLoading(true, 'Pobieram prognozę na trasie…');
    const checkpoints = sampleRouteCheckpoints(route);
    checkpoints.forEach((cp) => {
      if (!cp.placeName) cp.placeName = `${Math.round(cp.distanceM / 1000)} km trasy`;
    });

    const [weatherSeries, imgwWarnings] = await Promise.all([
      fetchBatchWeather(checkpoints),
      fetchImgwWarnings(false)
    ]);

    state.checkpoints = checkpoints;
    state.weatherSeries = weatherSeries;
    state.imgwWarnings = imgwWarnings || [];
    state.lastWeatherFetchedMs = Date.now();

    // 4. Evaluate and render IMMEDIATELY (< 1s total!)
    applyDepartureEvaluation(state.departureMs, fitBounds, { preserveVoiceHistory });
    el.fitRouteBtn.classList.remove('hidden');
    if (state.evaluation?.points?.[0]?.elevationM != null && !lastKnownCarPos) {
      updateAltitudeBadge(state.evaluation.points[0].elevationM);
    }

    // 5. Enrich intermediate town names & roadworks asynchronously in background
    const activeCheckpoints = checkpoints;
    enrichCheckpointNames(activeCheckpoints).then(() => {
      if (state.checkpoints === activeCheckpoints && state.evaluation) {
        applyDepartureEvaluation(state.departureMs, false, { preserveVoiceHistory: true });
      }
    });

    loadRoadAndFuelForRoute(route);
  } catch (err) {
    console.error(err);
    showBanner(err.message || 'Wystąpił błąd podczas wyznaczania trasy.', 'error');
  } finally {
    setLoading(false);
  }
}

let roadEventsReqSeq = 0;

function isStationAlreadyInWaypoints(st) {
  return state.waypoints.some(
    (wp) => wp.lat != null && wp.lon != null && haversineMeters(wp.lat, wp.lon, st.lat, st.lon) < 260
  );
}

function addFuelStationToRoute(st) {
  if (!st) return;
  if (isStationAlreadyInWaypoints(st)) {
    showBanner(`Stacja ⛽ ${st.brand} jest już dodana do Twojej trasy.`, 'info');
    return;
  }
  if (state.waypoints.length >= 4) {
    showBanner('Możesz dodać maksymalnie 4 przystanki pośrednie.', 'info');
    return;
  }

  const label = `⛽ ${st.brand}${st.extraName ? ` (${st.extraName})` : ''}`;
  state.waypoints.push({
    id: waypointSeq++,
    label,
    lat: st.lat,
    lon: st.lon,
    stopMinutes: 15
  });

  // Keep intermediate stops ordered along the trip from origin so the route never zigzags backward
  if (state.origin && state.waypoints.length > 1) {
    state.waypoints.sort((a, b) => {
      const da = a.lat != null ? haversineMeters(state.origin.lat, state.origin.lon, a.lat, a.lon) : Infinity;
      const db = b.lat != null ? haversineMeters(state.origin.lat, state.origin.lon, b.lat, b.lon) : Infinity;
      return da - db;
    });
  }

  renderWaypoints();
  showMapToast(`⛽ Dodano do trasy: ${st.brand} (+15 min)`);
  showBanner(`Dodano stację ${label} jako przystanek (+15 min postoju). Przeliczam trasę…`, 'info');
  planTrip();
}

async function loadRoadAndFuelForRoute(route) {
  const seq = ++roadEventsReqSeq;
  state.fuelStations = [];
  mapManager.renderRoadEvents([]);
  mapManager.renderFuelStations([]);
  liveDrive.setRoadEvents([]);

  el.roadEventsCard.classList.remove('hidden');
  el.roadEventsStatus.textContent = 'Szukam utrudnień…';
  el.roadEventsList.innerHTML = '';

  if (el.fuelStationsCard) el.fuelStationsCard.classList.remove('hidden');
  if (el.fuelStationsStatus) el.fuelStationsStatus.textContent = 'Szukam stacji…';
  if (el.fuelStationsList) el.fuelStationsList.innerHTML = '';

  const renderFuelUi = (stations, stillLoading = false) => {
    state.fuelStations = stations;
    liveDrive.setFuelStations(stations);
    mapManager.renderFuelStations(stations);

    // Push fuel stations to native Android floating pill immediately
    try {
      window.GoodRoadAndroid?.syncRoute?.(buildNativeRoutePayload());
    } catch {
      // ignore
    }

    if (el.fuelStationsStatus) {
      el.fuelStationsStatus.textContent = stillLoading
        ? `${stations.length} stacji (szukam dalej…)`
        : `${stations.length} przy drodze (≤280 m)`;
    }

    if (!el.fuelStationsList) return;
    if (stations.length === 0 && !stillLoading) {
      el.fuelStationsList.innerHTML = `<div style="font-size:0.77rem;color:var(--text-muted);padding:4px 2px;">Nie znaleziono stacji paliw bezpośrednio przy tej trasie.</div>`;
      return;
    }

    el.fuelStationsList.innerHTML = stations
      .map((st, idx) => {
        const subBits = [
          st.extraName ? `<span>${escapeHtml(st.extraName)}</span>` : '',
          st.is24h ? '<span class="fuel-tag fuel-tag-24">24/7</span>' : '',
          `<span class="fuel-tag fuel-tag-side">${st.sideIcon} ${escapeHtml(st.sideLabel)}</span>`,
          st.hasLpg ? '<span class="fuel-tag">LPG</span>' : ''
        ]
          .filter(Boolean)
          .join('');
        const already = isStationAlreadyInWaypoints(st);
        return `
          <div class="road-event-row" data-fuel-idx="${idx}">
            <div class="road-event-left">
              <span>⛽</span>
              <div style="min-width:0;">
                <div class="road-event-title">${escapeHtml(st.brand)}</div>
                <div class="fuel-row-sub">${subBits}</div>
              </div>
            </div>
            <div class="fuel-row-right">
              <span class="road-event-km">${st.distanceKm} km</span>
              <button type="button" class="fuel-add-btn ${already ? 'added' : ''}" data-add-fuel-id="${escapeHtml(st.id)}" title="Dodaj stację jako przystanek na trasie (+15 min)">
                ${already ? '✓ Na trasie' : '+ Do trasy'}
              </button>
            </div>
          </div>
        `;
      })
      .join('');

    el.fuelStationsList.querySelectorAll('.road-event-row').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('[data-add-fuel-id]')) return;
        const st = stations[parseInt(row.dataset.fuelIdx, 10)];
        if (st) {
          setMobileTab('map');
          setTimeout(() => mapManager.focusLatLon(st.lat, st.lon, 13), 100);
        }
      });
    });
  };

  try {
    const res = await fetchRoadAndFuelAlongRoute(route, {
      tomtomApiKey: state.settings.tomtomApiKey || '',
      onFuelProgress: (partialStations, moreComing) => {
        if (seq !== roadEventsReqSeq) return;
        renderFuelUi(partialStations, moreComing);
      }
    });
    if (seq !== roadEventsReqSeq) return; // outdated route

    // 1. Roadworks & Live Traffic Incidents
    state.roadEvents = res.all || [];
    const srcLabel = res.roadSources && res.roadSources.length > 0 ? res.roadSources.join(' + ') : 'OSM';
    if (!res.roadworksOk) {
      el.roadEventsStatus.textContent = 'Serwer OSM chwilowo zajęty';
      el.roadEventsList.innerHTML = `<div style="font-size:0.77rem;color:var(--text-muted);padding:4px 2px;">Publiczny serwer OSM chwilowo nie odpowiada. Dodaj w ⚙️ darmowy klucz TomTom (bez karty), aby mieć dokładne roboty na A4 na żywo.</div>`;
    } else {
      mapManager.renderRoadEvents(res.all);
      liveDrive.setRoadEvents(res.all);
      el.roadEventsStatus.textContent = `${res.roadworks.length} utr. (${srcLabel})`;

      if (res.all.length === 0) {
        el.roadEventsList.innerHTML = `<div style="font-size:0.77rem;color:var(--text-muted);padding:4px 2px;">Brak wykrytych utrudnień na trasie (${escapeHtml(srcLabel)}). ${!state.settings.tomtomApiKey ? 'Wskazówka: w ⚙️ możesz dodać darmowy klucz TomTom dla bieżących robót drogowych na A4.' : ''}</div>`;
      } else {
        el.roadEventsList.innerHTML = res.all
          .map(
            (ev, idx) => `
              <div class="road-event-row" data-ev-idx="${idx}">
                <div class="road-event-left">
                  <span>${ev.icon}</span>
                  <span class="road-event-title">${escapeHtml(ev.title)}</span>
                </div>
                <span class="road-event-km">${ev.distanceKm} km</span>
              </div>
            `
          )
          .join('');

        el.roadEventsList.querySelectorAll('.road-event-row').forEach((row) => {
          row.addEventListener('click', () => {
            const ev = res.all[parseInt(row.dataset.evIdx, 10)];
            if (ev) {
              setMobileTab('map');
              setTimeout(() => mapManager.focusLatLon(ev.lat, ev.lon), 100);
            }
          });
        });
      }
    }

    // 2. Roadside Fuel Stations (Overpass or Nominatim fallback)
    if (!res.fuelOk && (!res.fuelStations || res.fuelStations.length === 0)) {
      if (el.fuelStationsStatus) el.fuelStationsStatus.textContent = 'Chwilowo niedostępne';
    } else {
      renderFuelUi(res.fuelStations || [], false);
    }
  } catch {
    if (seq !== roadEventsReqSeq) return;
    el.roadEventsStatus.textContent = 'Chwilowo niedostępne';
    if (el.fuelStationsStatus) el.fuelStationsStatus.textContent = 'Chwilowo niedostępne';
  }
}

function shortHazardTag(code, title) {
  switch (code) {
    case 'black_ice':
    case 'freezing_rain':
      return 'GOŁOLEDŹ';
    case 'thunderstorm':
      return 'BURZA';
    case 'heavy_rain':
    case 'aquaplaning':
      return 'ULEWA';
    case 'snow':
      return 'ŚNIEG';
    case 'fog':
      return 'MGŁA';
    case 'crosswind':
    case 'strong_wind':
      return 'WIATR';
    default:
      return (title || 'UWAGA').split(' ')[0].toUpperCase();
  }
}

function buildCompactRoutePath(route) {
  const coords = route?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return [];
  const step = Math.max(1, Math.floor(coords.length / 260));
  const raw = [];
  let cum = 0;
  for (let i = 0; i < coords.length; i++) {
    if (i > 0) {
      cum += haversineMeters(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
    }
    if (i === 0 || i === coords.length - 1 || i % step === 0) {
      raw.push([coords[i][0], coords[i][1], cum]);
    }
  }
  const scale = route.totalDistanceM && cum > 0 ? route.totalDistanceM / cum : 1;
  return raw.map(([lat, lon, d]) => [Number(lat.toFixed(5)), Number(lon.toFixed(5)), Math.round(d * scale)]);
}

function buildNativeRoutePayload() {
  if (!state.evaluation) return '';
  const { points, summary } = state.evaluation;
  const payload = {
    summaryHeadline: summary?.headline || 'Dobra pogoda na trasie',
    score: summary?.score ?? 100,
    maxSeverity: summary?.maxSeverity ?? 0,
    voiceEnabled: state.settings.autoVoice !== false,
    totalDistanceM: Math.round(state.route?.totalDistanceM || points[points.length - 1]?.distanceM || 0),
    destinationLat: state.destination?.lat ?? points[points.length - 1]?.lat ?? 0,
    destinationLon: state.destination?.lon ?? points[points.length - 1]?.lon ?? 0,
    destinationLabel: state.destination?.label || '',
    routePath: buildCompactRoutePath(state.route),
    checkpoints: (points || []).map((pt, idx) => {
      const top = pt.hazard?.alerts?.[0] || null;
      return {
        index: idx,
        lat: pt.lat,
        lon: pt.lon,
        distanceM: Math.round(pt.distanceM || 0),
        distanceKm: Math.round((pt.distanceM || 0) / 1000),
        elevationM: pt.elevationM ?? null,
        placeName: pt.placeName || `${Math.round((pt.distanceM || 0) / 1000)} km trasy`,
        etaText: formatClock(pt.etaMs),
        temp: Math.round(pt.weather?.temp ?? 0),
        weatherIcon: pt.hazard?.wmo?.icon || '⛅',
        weatherText: pt.hazard?.wmo?.text || 'Dobre warunki',
        precipMm: Number((pt.weather?.precipitation ?? 0).toFixed(1)),
        severity: pt.hazard?.severity ?? 0,
        icon: top?.icon || pt.hazard?.wmo?.icon || '✅',
        alertCode: top?.code || '',
        alertTitle: top?.title || '',
        alertShort: top ? shortHazardTag(top.code, top.title) : '',
        alertDetail: top?.detail || ''
      };
    }),
    fuelStations: (state.fuelStations || []).map((st) => ({
      lat: st.lat,
      lon: st.lon,
      routeDistM: st.routeDistM,
      distanceKm: st.distanceKm,
      brand: st.brand,
      is24h: Boolean(st.is24h),
      isMotorway: Boolean(st.isMotorway),
      sideShort: st.sideShort || ''
    })),
    roadworks: (state.roadEvents || []).map((ev) => ({
      lat: ev.lat,
      lon: ev.lon,
      routeDistM: ev.routeDistM || 0,
      distanceKm: ev.distanceKm || 0,
      icon: ev.icon || '🚧',
      title: ev.title || 'Utrudnienie'
    }))
  };
  return JSON.stringify(payload);
}

function refreshNativeOverlayPermissionUi() {
  const bridge = window.GoodRoadAndroid;
  if (!el.nativeOverlayPermBtn) return;
  if (bridge && typeof bridge.canDrawOverlays === 'function' && !bridge.canDrawOverlays()) {
    el.nativeOverlayPermBtn.classList.remove('hidden');
  } else {
    el.nativeOverlayPermBtn.classList.add('hidden');
  }
}

function applyDepartureEvaluation(departureMs, fitBounds = false, { preserveVoiceHistory = false } = {}) {
  setDepartureDate(new Date(departureMs), false);

  const baseEval = evaluateRouteAtDeparture(state.checkpoints, state.weatherSeries, state.departureMs);
  const matchedImgw = matchImgwWarningsForRoute(baseEval.points, state.imgwWarnings || []);
  const evaluation =
    matchedImgw.length > 0
      ? evaluateRouteAtDeparture(state.checkpoints, state.weatherSeries, state.departureMs, matchedImgw)
      : baseEval;
  const departureOptions = computeDepartureOptions(state.checkpoints, state.weatherSeries, state.departureMs);

  state.evaluation = evaluation;
  state.departureOptions = departureOptions;
  state.selectedPointIndex = 0;

  liveDrive.setRoutePoints(evaluation.points, state.route?.coordinates, state.route?.totalDistanceM, {
    preserveVoiceHistory
  });
  try {
    window.GoodRoadAndroid?.syncRoute?.(buildNativeRoutePayload());
  } catch {
    // ignore native bridge errors
  }

  renderResults();
  refreshNativeOverlayPermissionUi();
  mapManager.renderRoute(state.route, evaluation.points, { fitBounds });
}

let weatherRefreshBusy = false;
async function refreshRouteWeatherLive(force = false) {
  if (weatherRefreshBusy || !state.checkpoints || !state.route) return;
  const ageMs = Date.now() - (state.lastWeatherFetchedMs || 0);
  if (!force && ageMs < 10 * 60_000) return;

  weatherRefreshBusy = true;
  try {
    const [freshSeries, freshImgw] = await Promise.all([
      fetchBatchWeather(state.checkpoints),
      fetchImgwWarnings(true)
    ]);
    state.weatherSeries = freshSeries;
    state.imgwWarnings = freshImgw || [];
    state.lastWeatherFetchedMs = Date.now();

    // If departure was "Teraz" (within past 20 min) or in Live Drive, advance clock to real current time!
    const nowMs = Date.now();
    const isNearNow = Math.abs(state.departureMs - nowMs) < 25 * 60_000 || liveDrive.active;
    applyDepartureEvaluation(isNearNow ? nowMs : state.departureMs, false, { preserveVoiceHistory: true });
  } catch {
    // keep cached forecast on transient network error
  } finally {
    weatherRefreshBusy = false;
  }
}

function renderResults() {
  const { route, evaluation, departureOptions } = state;
  const { points, summary } = evaluation;

  el.emptyState.classList.add('hidden');
  el.resultsContainer.classList.remove('hidden');

  // 1. Summary Card
  const arrivalMs = evaluation.departureMs + route.totalDurationS * 1000;
  el.summaryDuration.textContent = formatDuration(route.totalDurationS);
  const stopsTxt = route.stopDurationS > 0 ? ` (w tym ${Math.round(route.stopDurationS / 60)} min postojów)` : '';
  el.summaryMeta.textContent = `${formatDistance(route.totalDistanceM)} • Przyjazd ok. ${formatClock(arrivalMs)}${stopsTxt}`;

  el.safetyGauge.className = `safety-gauge sev-${summary.maxSeverity}`;
  el.safetyScore.textContent = `${summary.score}/100`;
  el.safetyLabel.textContent = SEVERITY_LABELS[summary.maxSeverity];
  el.summaryHeadline.textContent = summary.headline;

  // Wind Summary Bar (max wind & gusts along route)
  const windiest = points.reduce((best, p) => (p.weather.windGusts > best.weather.windGusts ? p : best), points[0]);
  const maxWind = Math.round(Math.max(...points.map((p) => p.weather.windSpeed || 0)));
  const maxGusts = Math.round(windiest.weather.windGusts || 0);
  const relW = describeRelativeWind(windiest.weather.windDir, windiest.bearing);
  el.summaryWindBar.innerHTML = `
    <span>💨 Wiatr maks.: <strong>${maxWind} km/h</strong> (porywy <strong>${maxGusts} km/h</strong>)</span>
    <span class="wind-rel-tag ${relW.isCrosswind && maxGusts >= 45 ? 'cross' : ''}">
      <i class="wind-arrow" style="transform:rotate(${relW.blowToDeg}deg)">↑</i>${relW.compass} • ${relW.relation}
    </span>
  `;

  if (route.hasLiveTraffic) {
    el.trafficNote.classList.remove('hidden');
    if (route.trafficDelayS >= 120) {
      el.trafficNote.textContent = `🚦 Korki Google uwzględnione w prognozie: +${Math.round(route.trafficDelayS / 60)} min opóźnienia`;
      el.trafficNote.style.color = 'var(--warning)';
    } else {
      el.trafficNote.textContent = `🚦 Korki Google uwzględnione — ruch płynny na trasie`;
      el.trafficNote.style.color = 'var(--ok)';
    }
  } else if (route.googleMapWithOsrmRoute) {
    el.trafficNote.classList.remove('hidden');
    el.trafficNote.textContent = `🚦 Korki Google widoczne na żywo na mapie`;
    el.trafficNote.style.color = 'var(--accent)';
  } else {
    el.trafficNote.classList.add('hidden');
  }

  // Deep Links (Google Maps + Waze, with native Android Intent URLs to avoid Custom Tab web prompt!)
  const links = buildNavigationLinks(route.stops);
  el.openGoogleMapsLink.href = links.googleMapsUrl;
  el.openGoogleMapsLink.dataset.androidIntent = links.androidGoogleMapsUrl;
  el.openWazeLink.href = links.wazeUrl;
  el.openWazeLink.dataset.androidIntent = links.androidWazeUrl;

  // 2. Active Warnings
  if (summary.warnings.length > 0) {
    el.warningsCard.classList.remove('hidden');
    el.warningsCount.textContent = String(summary.warnings.length);
    el.warningsList.innerHTML = summary.warnings
      .map(
        (w) => `
          <div class="warning-item sev-${w.severity}" data-pt-idx="${w.pointIndex}">
            <div class="warning-icon">${w.icon}</div>
            <div class="warning-body">
              <div class="warning-title">${escapeHtml(w.title)}</div>
              <div class="warning-meta">
                ${escapeHtml(w.placeName)}${w.endPlace && w.endPlace !== w.placeName ? ` → ${escapeHtml(w.endPlace)}` : ''}
                • ok. ${formatClock(w.etaMs)} (${w.distanceKm} km)
                <br/>${escapeHtml(w.detail)}
              </div>
            </div>
          </div>
        `
      )
      .join('');

    el.warningsList.querySelectorAll('.warning-item').forEach((item) => {
      item.addEventListener('click', () => {
        const idx = parseInt(item.dataset.ptIdx, 10);
        selectCheckpoint(idx, true);
      });
    });
  } else {
    el.warningsCard.classList.add('hidden');
  }

  // 3. Departure Optimizer (±3h)
  const sug = departureOptions.suggestedSlot;
  el.optimizerCallout.className = `optimizer-callout ${departureOptions.hasBetterInWindow ? 'better' : 'optimal'}`;
  el.optimizerCallout.innerHTML = `
    <div class="optimizer-callout-text">
      <div><strong>${escapeHtml(departureOptions.headline)}</strong></div>
      <div class="optimizer-callout-sub">${escapeHtml(departureOptions.subtext)}</div>
    </div>
    ${
      sug
        ? `<button type="button" id="applySuggestedBtn" class="apply-opt-btn">Wybierz ${formatClock(sug.departureMs)}</button>`
        : ''
    }
  `;

  const applyBtn = document.getElementById('applySuggestedBtn');
  if (applyBtn && sug) {
    applyBtn.addEventListener('click', () => {
      applyDepartureEvaluation(sug.departureMs);
    });
  }

  el.optimizerStrip.innerHTML = departureOptions.slots
    .map(
      (slot, i) => `
        <button class="opt-slot ${slot.isSelected ? 'selected' : ''}" data-slot-idx="${i}">
          ${slot.isBest ? '<span class="opt-best-tag">Najlepszy</span>' : ''}
          <div class="opt-offset">${escapeHtml(slot.offsetLabel)}</div>
          <div class="opt-time">${formatClock(slot.departureMs)}</div>
          <div class="opt-icon">${slot.icon}</div>
          <div class="opt-score sev-${slot.maxSeverity}">${slot.score}/100</div>
          <div class="opt-rain">${slot.totalPrecip > 0.2 ? `${slot.totalPrecip.toFixed(1)} mm` : 'Sucho'}</div>
        </button>
      `
    )
    .join('');

  el.optimizerStrip.querySelectorAll('.opt-slot').forEach((btn) => {
    btn.addEventListener('click', () => {
      const slot = departureOptions.slots[parseInt(btn.dataset.slotIdx, 10)];
      if (slot) {
        applyDepartureEvaluation(slot.departureMs);
      }
    });
  });

  // 4. Weather Profile Chart
  renderWeatherChart(el.weatherChart, points, state.selectedPointIndex, (idx) => {
    selectCheckpoint(idx, true);
  });

  // 5. Checkpoint Timeline
  el.timelineList.innerHTML = points
    .map((pt, idx) => {
      const w = pt.weather;
      const rel = describeRelativeWind(w.windDir, pt.bearing);
      const visText = w.visibility >= 1000 ? `${(w.visibility / 1000).toFixed(0)} km` : `${Math.round(w.visibility)} m`;
      const stopTag = pt.stopMinutes ? ` • Postój ${pt.stopMinutes} min` : '';
      const pills = pt.hazard.alerts
        .slice(0, 2)
        .map((a) => `<span class="hazard-pill sev-${a.severity}">${a.icon} ${escapeHtml(a.title)}</span>`)
        .join('');

      return `
        <div class="timeline-item sev-${pt.hazard.severity} ${idx === state.selectedPointIndex ? 'active' : ''}" data-tl-idx="${idx}">
          <div class="tl-time-col">
            <span class="tl-eta">${formatClock(pt.etaMs)}</span>
            <span class="tl-km">${Math.round(pt.distanceM / 1000)} km</span>
          </div>
          <div class="tl-main">
            <div class="tl-place">${escapeHtml(pt.placeName || 'Punkt trasy')}${stopTag}</div>
            <div class="tl-desc">${escapeHtml(pt.hazard.wmo.text)}</div>
            <div class="tl-stats">
              <span>💧 ${w.precipitation.toFixed(1)} mm/h</span>
              <span>
                <i class="wind-arrow" style="transform:rotate(${rel.blowToDeg}deg)">↑</i>${Math.round(w.windSpeed)}/${Math.round(w.windGusts)} km/h
                <span class="wind-rel-tag ${rel.isCrosswind && w.windGusts >= 45 ? 'cross' : ''}">${rel.relation}</span>
              </span>
              <span>👁️ ${visText}</span>
            </div>
            ${pills ? `<div class="tl-badges">${pills}</div>` : ''}
          </div>
          <div class="tl-weather-col">
            <span class="tl-icon">${pt.hazard.wmo.icon}</span>
            <span class="tl-temp">${Math.round(w.temp)}°C</span>
          </div>
        </div>
      `;
    })
    .join('');

  el.timelineList.querySelectorAll('.timeline-item').forEach((item) => {
    item.addEventListener('click', () => {
      const idx = parseInt(item.dataset.tlIdx, 10);
      selectCheckpoint(idx, true);
    });
  });
}

function selectCheckpoint(index, focusOnMap = true) {
  if (!state.evaluation) return;
  state.selectedPointIndex = index;

  // Highlight timeline row
  el.timelineList.querySelectorAll('.timeline-item').forEach((row, i) => {
    row.classList.toggle('active', i === index);
    if (i === index && !focusOnMap) {
      row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  });

  // Update chart selection indicator
  renderWeatherChart(el.weatherChart, state.evaluation.points, index, (idx) => {
    selectCheckpoint(idx, true);
  });

  if (focusOnMap) {
    setMobileTab('map');
    setTimeout(() => mapManager.focusPoint(index), 80);
  }
}

function setMobileTab(tab) {
  const isMap = tab === 'map';
  el.appShell.classList.toggle('mobile-tab-map', isMap);
  el.tabRouteBtn.classList.toggle('active', !isMap);
  el.tabMapBtn.classList.toggle('active', isMap);

  if (isMap) {
    // Ensure Google Maps / Leaflet redraws cleanly after container becomes visible
    setTimeout(() => {
      mapManager.active.resize();
      if (state.route && state.evaluation) {
        mapManager.renderRoute(state.route, state.evaluation.points, { fitBounds: true });
      }
    }, 60);
  }
}

// Settings Modal
let pendingHomePlace = null;

function openSettingsModal() {
  const s = state.settings;
  const radio = document.querySelector(`input[name="mapProvider"][value="${s.provider}"]`);
  if (radio) radio.checked = true;
  el.googleApiKeyInput.value = s.googleApiKey || '';
  if (el.tomtomApiKeyInput) el.tomtomApiKeyInput.value = s.tomtomApiKey || '';
  el.homeAddressInput.value = s.homeAddress?.label || '';
  pendingHomePlace = s.homeAddress ? { ...s.homeAddress } : null;
  el.settingShowTraffic.checked = s.showTraffic !== false;
  el.settingAutoVoice.checked = s.autoVoice !== false;
  if (el.nativeUpdateBlock) {
    const showApkBlock = Boolean(window.GoodRoadAndroid) || /Android/i.test(navigator.userAgent);
    el.nativeUpdateBlock.classList.toggle('hidden', !showApkBlock);
  }
  el.settingsModal.classList.remove('hidden');
}

function closeSettingsModal() {
  el.settingsModal.classList.add('hidden');
}

async function handleSaveSettings() {
  const selectedProvider = document.querySelector('input[name="mapProvider"]:checked')?.value || 'osm';
  const apiKey = el.googleApiKeyInput.value.trim();

  if (selectedProvider === 'google' && !apiKey) {
    showBanner('Aby użyć Google Maps Platform, wklej swój klucz API albo wybierz OpenStreetMap.', 'error');
    el.googleApiKeyInput.focus();
    return;
  }

  // Resolve home address if typed manually
  const homeText = el.homeAddressInput.value.trim();
  if (!homeText) {
    state.settings.homeAddress = null;
  } else if (pendingHomePlace && pendingHomePlace.label === homeText) {
    state.settings.homeAddress = { ...pendingHomePlace };
  } else {
    el.saveSettingsBtn.disabled = true;
    try {
      const geo = await geocodeSingle(homeText, { useGoogle: selectedProvider === 'google' });
      state.settings.homeAddress = { label: homeText, lat: geo.lat, lon: geo.lon };
    } catch (err) {
      el.saveSettingsBtn.disabled = false;
      showBanner(`Adres domowy: ${err.message}`, 'error');
      return;
    }
    el.saveSettingsBtn.disabled = false;
  }

  const keyChanged = (state.settings.googleApiKey || '') !== apiKey;
  state.settings.provider = selectedProvider;
  state.settings.googleApiKey = apiKey;
  state.settings.tomtomApiKey = el.tomtomApiKeyInput ? el.tomtomApiKeyInput.value.trim() : (state.settings.tomtomApiKey || '');
  state.settings.showTraffic = el.settingShowTraffic.checked;
  state.settings.autoVoice = el.settingAutoVoice.checked;
  resetGoogleRoutesCache();
  saveSettings(state.settings);
  liveDrive.setVoiceEnabled(state.settings.autoVoice);
  closeSettingsModal();

  // Google Maps JS SDK cannot cleanly swap API keys in-place without a fresh reload
  if (keyChanged && selectedProvider === 'google' && window.google?.maps) {
    window.location.reload();
    return;
  }

  try {
    await mapManager.configure(state.settings);
    updateProviderBadge();
    if (state.origin && state.destination) {
      // Recalculate route with newly selected provider (e.g., to pull live Google traffic!)
      planTrip();
    }
  } catch (err) {
    showBanner(err.message, 'error');
    updateProviderBadge();
  }
}

// Event Bindings
function bindEvents() {
  attachAutocomplete(el.originInput, el.originDropdown, (place) => {
    state.origin = place;
  });
  attachAutocomplete(el.destInput, el.destDropdown, (place) => {
    state.destination = place;
  });
  if (el.homeAddressInput && el.homeAddressDropdown) {
    attachAutocomplete(el.homeAddressInput, el.homeAddressDropdown, (place) => {
      pendingHomePlace = { label: place.label, lat: place.lat, lon: place.lon };
    });
  }

  // Quick Home Shortcuts ("🏠 Z domu" & "🏠 Do domu")
  el.fromHomeBtn?.addEventListener('click', () => {
    const home = state.settings.homeAddress;
    if (!home) {
      openSettingsModal();
      setTimeout(() => el.homeAddressInput.focus(), 80);
      showBanner('Wpisz raz swój adres domowy w Ustawieniach — zapisze się prywatnie na tym urządzeniu.', 'info');
      return;
    }
    state.origin = { ...home };
    el.originInput.value = home.label;
    if (el.destInput.value.trim()) {
      planTrip();
    } else {
      el.destInput.focus();
    }
  });

  el.toHomeBtn?.addEventListener('click', () => {
    const home = state.settings.homeAddress;
    if (!home) {
      openSettingsModal();
      setTimeout(() => el.homeAddressInput.focus(), 80);
      showBanner('Wpisz raz swój adres domowy w Ustawieniach — zapisze się prywatnie na tym urządzeniu.', 'info');
      return;
    }
    state.destination = { ...home };
    el.destInput.value = home.label;
    const known = liveDrive.getLastPosition();
    if (known) {
      state.origin = { label: 'Moja lokalizacja', lat: known.lat, lon: known.lon };
      el.originInput.value = 'Moja lokalizacja';
      planTrip();
      return;
    }
    if ('geolocation' in navigator) {
      el.toHomeBtn.textContent = '🏠 Szukam GPS…';
      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          const lat = pos.coords.latitude;
          const lon = pos.coords.longitude;
          const name = (await reverseGeocode(lat, lon)) || 'Moja lokalizacja';
          state.origin = { label: name, lat, lon };
          el.originInput.value = name;
          el.toHomeBtn.textContent = '🏠 Do domu';
          planTrip();
        },
        () => {
          el.toHomeBtn.textContent = '🏠 Do domu';
          if (el.originInput.value.trim()) planTrip();
          else el.originInput.focus();
        },
        { enableHighAccuracy: true, timeout: 8000 }
      );
    } else if (el.originInput.value.trim()) {
      planTrip();
    }
  });

  // Polish Voice Dictation for Origin & Destination (e.g. "IKEA Kraków", "Orlen Piotrków")
  const handleDictatedPlace = async (transcript, inputEl, targetKey) => {
    inputEl.value = transcript;
    state[targetKey] = null;
    try {
      const found = await geocodeSingle(transcript, { useGoogle: mapManager.activeProvider === 'google' });
      state[targetKey] = found;
      inputEl.value = found.label;
      // If both origin & destination are now filled, automatically calculate the route!
      if (el.originInput.value.trim() && el.destInput.value.trim()) {
        planTrip();
      }
    } catch (err) {
      showBanner(err.message, 'error');
    }
  };

  window.addEventListener('goodroad-voice-result', (ev) => {
    const detail = ev?.detail;
    if (!detail?.text) return;
    if (detail.target === 'origin') {
      handleDictatedPlace(detail.text, el.originInput, 'origin');
    } else if (detail.target === 'destination') {
      handleDictatedPlace(detail.text, el.destInput, 'destination');
    }
  });

  const bindVoiceButton = (btn, inputEl, targetKey) => {
    let activeRec = null;
    btn.addEventListener('click', () => {
      if (window.GoodRoadAndroid?.startNativeDictation && !isSpeechRecognitionSupported()) {
        clearBanner();
        window.GoodRoadAndroid.startNativeDictation(targetKey);
        return;
      }
      if (activeRec) {
        activeRec.stop();
        activeRec = null;
        return;
      }
      clearBanner();
      activeRec = startVoiceDictation({
        onStart: () => {
          btn.classList.add('listening');
          btn.textContent = '⏹';
          inputEl.placeholder = 'Słucham… powiedz nazwę firmy, adres lub miasto';
        },
        onResult: (transcript) => handleDictatedPlace(transcript, inputEl, targetKey),
        onError: (msg) => showBanner(msg, 'error'),
        onEnd: () => {
          activeRec = null;
          btn.classList.remove('listening');
          btn.textContent = '🎤';
          inputEl.placeholder =
            targetKey === 'origin'
              ? 'Skąd? (miasto, adres lub firma)'
              : 'Dokąd? (np. IKEA Kraków, adres, firma)';
        }
      });
    });
  };

  bindVoiceButton(el.originVoiceBtn, el.originInput, 'origin');
  bindVoiceButton(el.destVoiceBtn, el.destInput, 'destination');

  el.myLocationBtn.addEventListener('click', () => {
    if (!('geolocation' in navigator)) {
      showBanner('Przeglądarka nie obsługuje GPS.', 'error');
      return;
    }
    el.myLocationBtn.textContent = '⏳';
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = pos.coords.latitude;
        const lon = pos.coords.longitude;
        const name = (await reverseGeocode(lat, lon)) || 'Moja lokalizacja';
        state.origin = { label: name, lat, lon };
        el.originInput.value = name;
        el.myLocationBtn.textContent = '📍';
      },
      () => {
        el.myLocationBtn.textContent = '📍';
        showBanner('Nie udało się pobrać lokalizacji GPS.', 'error');
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });

  el.swapBtn.addEventListener('click', () => {
    const tmp = state.origin;
    state.origin = state.destination;
    state.destination = tmp;
    const tmpVal = el.originInput.value;
    el.originInput.value = el.destInput.value;
    el.destInput.value = tmpVal;
  });

  el.addWaypointBtn.addEventListener('click', () => {
    if (state.waypoints.length >= 4) {
      showBanner('Możesz dodać maksymalnie 4 przystanki pośrednie.', 'info');
      return;
    }
    state.waypoints.push({ id: waypointSeq++, label: '', lat: null, lon: null, stopMinutes: 20 });
    renderWaypoints();
  });

  // Delegated handler for "+ Do trasy" / "➕ Dodaj stację do trasy" (both sidebar list & Google/OSM map popups!)
  document.addEventListener('click', (e) => {
    const btn = e.target.closest?.('[data-add-fuel-id]');
    if (!btn) return;
    e.stopPropagation();
    const id = btn.dataset.addFuelId;
    const st = (state.fuelStations || []).find((s) => s.id === id);
    if (st) {
      addFuelStationToRoute(st);
    }
  });

  // Tactile Departure Picker: Day pills (+0, +1, +2) and expandable Extra Days (+3..+6)
  const applyDayOffset = (offsetDays) => {
    const cur = new Date(state.departureMs);
    const target = new Date();
    target.setDate(target.getDate() + offsetDays);
    target.setHours(cur.getHours(), cur.getMinutes(), 0, 0);
    if (offsetDays === 0 && target.getTime() < Date.now()) {
      setDepartureDate(new Date(), true);
    } else {
      setDepartureDate(target, true);
    }
  };

  el.dayPills?.querySelectorAll('.day-pill[data-day-offset]').forEach((pill) => {
    pill.addEventListener('click', () => {
      el.extraDaysRow?.classList.add('hidden');
      applyDayOffset(parseInt(pill.dataset.dayOffset, 10) || 0);
    });
  });

  // Render +3..+6 forecast day pills when clicking "📅 Inna"
  const renderExtraDays = () => {
    if (!el.extraDaysRow) return;
    const today = new Date();
    el.extraDaysRow.innerHTML = [3, 4, 5, 6]
      .map((offset) => {
        const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset);
        const label = d.toLocaleDateString('pl-PL', { weekday: 'short', day: 'numeric', month: 'numeric' });
        return `<button type="button" class="day-pill" data-day-offset="${offset}">${escapeHtml(label)}</button>`;
      })
      .join('');

    el.extraDaysRow.querySelectorAll('.day-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        const off = parseInt(btn.dataset.dayOffset, 10) || 3;
        applyDayOffset(off);
        el.extraDaysRow.classList.add('hidden');
      });
    });
  };
  renderExtraDays();

  el.customDateBtn?.addEventListener('click', () => {
    renderExtraDays();
    el.extraDaysRow?.classList.toggle('hidden');
    // Re-sync active highlight
    setDepartureDate(new Date(state.departureMs), false);
  });

  // -30m / +30m stepper buttons
  el.timeMinusBtn.addEventListener('click', () => {
    setDepartureDate(new Date(state.departureMs - 30 * 60_000), true);
  });
  el.timePlusBtn.addEventListener('click', () => {
    setDepartureDate(new Date(state.departureMs + 30 * 60_000), true);
  });

  // Direct time input
  el.departureTimeInput.addEventListener('change', () => {
    if (!el.departureTimeInput.value) return;
    const [hh, mm] = el.departureTimeInput.value.split(':').map(Number);
    const target = new Date(state.departureMs);
    target.setHours(hh, mm, 0, 0);
    setDepartureDate(target, true);
  });

  // Smooth Time Slider (updates readout + route live!)
  el.timeSlider.addEventListener('input', () => {
    const mins = parseInt(el.timeSlider.value, 10) || 0;
    const target = new Date(state.departureMs);
    target.setHours(Math.floor(mins / 60), mins % 60, 0, 0);
    setDepartureDate(target, true);
  });

  // Quick time-of-day chips
  document.querySelectorAll('.chip-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.chip-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      if (btn.dataset.quick === 'now') {
        setDepartureDate(new Date(), true);
        return;
      }
      const hour = parseInt(btn.dataset.quickHour, 10);
      if (!Number.isNaN(hour)) {
        const target = new Date(state.departureMs);
        target.setHours(hour, 0, 0, 0);
        // If that hour today has already passed, automatically jump to tomorrow at that hour!
        if (target.getTime() < Date.now() - 60_000) {
          target.setDate(target.getDate() + 1);
        }
        setDepartureDate(target, true);
      }
    });
  });

  // Preset test routes
  document.querySelectorAll('.preset-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = PRESET_ROUTES[btn.dataset.preset];
      if (!preset) return;
      state.origin = { ...preset.origin };
      state.destination = { ...preset.destination };
      state.waypoints = [];
      renderWaypoints();
      el.originInput.value = preset.origin.label;
      el.destInput.value = preset.destination.label;
      planTrip();
    });
  });

  el.planRouteBtn.addEventListener('click', planTrip);

  // Enter key submits route
  [el.originInput, el.destInput].forEach((inp) => {
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        planTrip();
      }
    });
  });

  // Voice Briefing (manual button + automatic when launching Google Maps or Waze!)
  el.speakBriefingBtn.addEventListener('click', () => {
    if (state.route && state.evaluation) {
      speakRouteBriefing(state.route, state.evaluation.summary, state.evaluation.points, {
        launchingApp: null
      });
    }
  });

  let pendingNavLaunch = null;
  el.navLaunchNowBtn?.addEventListener('click', () => {
    if (pendingNavLaunch) pendingNavLaunch();
  });

  // Native Android overlay permission button (hidden in normal browsers/PWA)
  el.nativeOverlayPermBtn?.addEventListener('click', () => {
    window.GoodRoadAndroid?.requestOverlayPermission?.();
  });
  window.addEventListener('goodroad-android-resume', refreshNativeOverlayPermissionUi);

  const bindNavLaunch = (linkEl, appName) => {
    linkEl.addEventListener('click', (e) => {
      if (!state.route || !state.evaluation) return;
      const targetUrl = linkEl.href;
      if (!targetUrl) return;

      // Native GoodRoad Android APK: open Google Maps/Waze immediately, show floating weather pill
      // over the map, and speak the Polish route briefing in background 30 seconds after launch!
      if (window.GoodRoadAndroid?.launchNavigationWithOverlay) {
        e.preventDefault();
        const delayedBriefing = buildRouteBriefingText(state.route, state.evaluation.summary, {
          launchingApp: appName,
          isDelayedOverlay: true
        });
        window.GoodRoadAndroid.launchNavigationWithOverlay(
          appName,
          targetUrl,
          delayedBriefing,
          buildNativeRoutePayload(),
          30
        );
        return;
      }

      const isAndroid = /Android/i.test(navigator.userAgent);
      const isMobile =
        window.matchMedia('(max-width: 860px)').matches || isAndroid || /iPhone|iPad/i.test(navigator.userAgent);
      const mobileTargetUrl = isAndroid && linkEl.dataset.androidIntent ? linkEl.dataset.androidIntent : targetUrl;

      if (!isMobile) {
        speakRouteBriefing(state.route, state.evaluation.summary, state.evaluation.points, {
          launchingApp: appName
        });
        return;
      }

      // Mobile (Pixel / Android): finish speaking BEFORE switching to native Google Maps / Waze app
      // via Android Intent so GoodRoad stays open in background and never opens web google.com Custom Tab!
      e.preventDefault();
      let launched = false;
      let safetyTimer = null;

      const launchNow = () => {
        if (launched) return;
        launched = true;
        clearTimeout(safetyTimer);
        pendingNavLaunch = null;
        el.navLaunchBanner.classList.add('hidden');
        try {
          window.speechSynthesis?.cancel();
        } catch {
          // ignore
        }
        window.location.href = mobileTargetUrl;
      };

      pendingNavLaunch = launchNow;
      el.navLaunchText.textContent = `🔊 Czytam podsumowanie przed startem ${appName}…`;
      el.navLaunchBanner.classList.remove('hidden');

      safetyTimer = setTimeout(launchNow, 14000);

      const started = speakRouteBriefing(state.route, state.evaluation.summary, state.evaluation.points, {
        launchingApp: appName,
        onEnd: () => {
          setTimeout(launchNow, 250);
        }
      });

      if (!started) {
        launchNow();
      }
    });
  };

  bindNavLaunch(el.openGoogleMapsLink, 'Google Maps');
  bindNavLaunch(el.openWazeLink, 'Waze');

  // Live Drive Mode toggle helper (desktop topbar + mobile bottom bar)
  const toggleLiveDriveMode = () => {
    if (liveDrive.active) {
      stopLiveMode();
    } else {
      liveDrive.setVoiceEnabled(state.settings.autoVoice);
      if (liveDrive.start()) {
        el.liveHud.classList.remove('hidden');
        el.driveModeBtn.classList.add('active');
        el.tabDriveBtn.classList.add('drive-on');
        el.liveVoiceToggle.classList.toggle('active', state.settings.autoVoice);
        el.liveVoiceToggle.textContent = state.settings.autoVoice ? '🔊 Głos WŁ.' : '🔇 Głos WYŁ.';
        setMobileTab('map');
        if (window.GoodRoadAndroid?.startFloatingOverlayOnly && state.evaluation) {
          window.GoodRoadAndroid.startFloatingOverlayOnly(buildNativeRoutePayload());
        }
      }
    }
  };

  el.driveModeBtn.addEventListener('click', toggleLiveDriveMode);
  el.tabDriveBtn.addEventListener('click', toggleLiveDriveMode);
  el.tabRouteBtn.addEventListener('click', () => setMobileTab('route'));
  el.tabMapBtn.addEventListener('click', () => setMobileTab('map'));

  el.liveRerouteBtn.addEventListener('click', async () => {
    const pos = liveDrive.getLastPosition();
    if (!pos) {
      showBanner('Czekam na aktualny sygnał GPS, aby przeliczyć trasę.', 'info');
      return;
    }
    if (!state.destination) {
      showBanner('Najpierw wpisz lub podyktuj cel podróży.', 'info');
      return;
    }
    liveDrive.setRerouting(true);
    try {
      const name = (await reverseGeocode(pos.lat, pos.lon)) || 'Bieżąca pozycja GPS';
      state.origin = { label: name, lat: pos.lat, lon: pos.lon };
      el.originInput.value = name;
      setDepartureDate(new Date(), false);
      await planTrip();
    } finally {
      liveDrive.setRerouting(false);
    }
  });

  el.liveVoiceToggle.addEventListener('click', () => {
    const next = !liveDrive.voiceEnabled;
    liveDrive.setVoiceEnabled(next);
    el.liveVoiceToggle.classList.toggle('active', next);
    el.liveVoiceToggle.textContent = next ? '🔊 Głos WŁ.' : '🔇 Głos WYŁ.';
  });

  el.liveStopBtn.addEventListener('click', stopLiveMode);

  // Theme Toggle
  el.themeToggleBtn.addEventListener('click', () => {
    state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
    saveSettings(state.settings);
    applyTheme(state.settings.theme);
  });

  // Floating Icon-Only Map Controls
  el.trafficToggleBtn.addEventListener('click', () => {
    if (mapManager.activeProvider !== 'google') {
      openSettingsModal();
      return;
    }
    state.settings.showTraffic = !state.settings.showTraffic;
    saveSettings(state.settings);
    mapManager.setTrafficVisible(state.settings.showTraffic);
    updateProviderBadge();
    showMapToast(state.settings.showTraffic ? '🚦 Korki Google: Włączone' : '🚦 Korki Google: Wyłączone');
  });

  let windOn = true;
  el.windToggleBtn.addEventListener('click', () => {
    windOn = !windOn;
    el.windToggleBtn.classList.toggle('active', windOn);
    mapManager.setWindVisible(windOn);
    showMapToast(windOn ? '💨 Wiatr na trasie: Włączony' : '💨 Wiatr na trasie: Ukryty');
  });

  let eventsOn = true;
  el.eventsToggleBtn.addEventListener('click', () => {
    eventsOn = !eventsOn;
    el.eventsToggleBtn.classList.toggle('active', eventsOn);
    mapManager.setRoadEventsVisible(eventsOn);
    showMapToast(eventsOn ? '🚧 Utrudnienia: Włączone' : '🚧 Utrudnienia: Ukryte');
  });

  let fuelOn = true;
  el.fuelToggleBtn?.addEventListener('click', () => {
    fuelOn = !fuelOn;
    el.fuelToggleBtn.classList.toggle('active', fuelOn);
    mapManager.setFuelStationsVisible(fuelOn);
    showMapToast(fuelOn ? '⛽ Stacje paliw przy drodze: Włączone' : '⛽ Stacje paliw: Ukryte');
  });

  // Live Radar (auto-refresh every 5 min + 2h cloud movement animation)
  const radarCtrl = new RadarController(({ active, playing, host, frame, isLatest }) => {
    if (!active || !frame) {
      mapManager.setRadarFrame(null, null);
      el.radarToggleBtn.classList.remove('active', 'loading');
      el.radarAnimBtn.classList.remove('active', 'loading');
      el.radarAnimIcon.textContent = '▶';
      el.radarClockBadge.classList.add('hidden');
      return;
    }

    mapManager.setRadarFrame(host, frame.path);
    const frameTime = formatClock(frame.time * 1000);
    el.radarToggleBtn.classList.remove('loading');
    el.radarToggleBtn.classList.add('active');
    el.radarAnimBtn.classList.remove('loading');
    el.radarAnimBtn.classList.toggle('active', playing);
    el.radarAnimIcon.textContent = playing ? '⏸' : '▶';

    el.radarClockBadge.classList.remove('hidden');
    el.radarClockBadge.textContent = playing
      ? `🌧️ Ruch chmur: ${frameTime}`
      : `🌧️ Radar: ${frameTime}${isLatest ? ' (na żywo)' : ''}`;
  });

  el.radarToggleBtn.addEventListener('click', async () => {
    if (radarCtrl.active) {
      radarCtrl.disable();
      showMapToast('🌧️ Radar opadów: Wyłączony');
    } else {
      el.radarToggleBtn.classList.add('loading');
      showMapToast('🌧️ Ładuję radar opadów…');
      await radarCtrl.enable();
    }
  });

  el.radarAnimBtn.addEventListener('click', async () => {
    if (radarCtrl.playing) {
      radarCtrl.stopAnimation(true);
      showMapToast('⏸ Zatrzymano animację chmur');
    } else {
      el.radarAnimBtn.classList.add('loading');
      showMapToast('▶ Animacja ruchu chmur (2 h)');
      await radarCtrl.startAnimation();
    }
  });

  const overlayModes = [
    { id: 'both', label: 'Pogoda + Korki' },
    { id: 'weather', label: 'Pełna pogoda' },
    { id: 'traffic', label: 'Same korki' }
  ];
  let overlayModeIdx = 0;
  el.overlayModeBtn.addEventListener('click', () => {
    overlayModeIdx = (overlayModeIdx + 1) % overlayModes.length;
    const mode = overlayModes[overlayModeIdx];
    mapManager.setOverlayMode(mode.id);
    showMapToast(`🛣️ Trasa: ${mode.label}`);
  });

  // Keep vehicle dead-center while zoomed in (map scrolls underneath!)
  let followWatchId = null;
  const stopFollowWatch = () => {
    if (followWatchId != null) {
      navigator.geolocation.clearWatch(followWatchId);
      followWatchId = null;
    }
  };
  const startFollowWatch = () => {
    if (!('geolocation' in navigator) || followWatchId != null || liveDrive.active) return;
    followWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        const lat = pos.coords.latitude;
        const lon = pos.coords.longitude;
        lastKnownCarPos = { lat, lon };
        mapManager.setCarPosition(lat, lon);
        if (typeof pos.coords.altitude === 'number' && !Number.isNaN(pos.coords.altitude)) {
          updateAltitudeBadge(Math.max(0, Math.round(pos.coords.altitude - 38)));
        }
      },
      () => {},
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 15000 }
    );
  };

  mapManager.setOnFollowCarChange((locked) => {
    el.centerMeBtn.classList.toggle('active', locked);
    if (!locked && !liveDrive.active) {
      stopFollowWatch();
    }
  });

  el.zoomInBtn?.addEventListener('click', () => {
    mapManager.zoomBy(1);
  });

  el.zoomOutBtn?.addEventListener('click', () => {
    mapManager.zoomBy(-1);
  });

  el.centerMeBtn.addEventListener('click', () => {
    const known = liveDrive.getLastPosition();
    if (known) {
      mapManager.setCarPosition(known.lat, known.lon);
      mapManager.centerOn(known.lat, known.lon, 14);
      startFollowWatch();
      showMapToast('🛣️ Śledzenie auta w środku mapy');
      return;
    }
    if (!('geolocation' in navigator)) {
      showBanner('Przeglądarka nie obsługuje GPS.', 'error');
      return;
    }
    el.centerMeBtn.classList.add('loading');
    showMapToast('🛣️ Szukam pozycji GPS…');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude;
        const lon = pos.coords.longitude;
        lastKnownCarPos = { lat, lon };
        mapManager.setCarPosition(lat, lon);
        if (typeof pos.coords.altitude === 'number' && !Number.isNaN(pos.coords.altitude)) {
          updateAltitudeBadge(Math.max(0, Math.round(pos.coords.altitude - 38)));
        }
        mapManager.centerOn(lat, lon, 14);
        startFollowWatch();
        el.centerMeBtn.classList.remove('loading');
        showMapToast('📍 Śledzenie auta w środku mapy');
      },
      () => {
        el.centerMeBtn.classList.remove('loading');
        showMapToast('⚠️ Brak dostępu do GPS');
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });

  el.fitRouteBtn.addEventListener('click', () => {
    stopFollowWatch();
    const carPos = liveDrive.getLastPosition() || lastKnownCarPos;
    mapManager.fitRoute(carPos);
    showMapToast(carPos ? '🛣️ Pozostała trasa do celu' : '🛣️ Widok całej trasy');
  });

  // Periodic 10-minute live weather + IMGW forecast refresh (and immediate refresh on resume after >10 min!)
  setInterval(() => {
    refreshRouteWeatherLive(false);
  }, 10 * 60_000);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      refreshRouteWeatherLive(false);
    }
  });

  // When native Android background service detects an off-route change, sync the new route into GoodRoad map too!
  window.addEventListener('goodroad-reroute-from', async (ev) => {
    const detail = ev?.detail;
    if (!detail || typeof detail.lat !== 'number' || !state.destination) return;
    lastKnownCarPos = { lat: detail.lat, lon: detail.lon };
    const name = (await reverseGeocode(detail.lat, detail.lon)) || 'Bieżąca pozycja GPS';
    state.origin = { label: name, lat: detail.lat, lon: detail.lon };
    el.originInput.value = name;
    setDepartureDate(new Date(), false);
    await planTrip({ fitBounds: !mapManager.isFollowingCar(), preserveVoiceHistory: true });
  });

  // Phone Wi-Fi & QR Modal (with optional client-side #gkey= transfer so user never retypes API key on phone!)
  let phoneBaseUrl = window.location.href.split('#')[0].split('?')[0];

  const updatePhoneQr = () => {
    const hasKey = Boolean(state.settings.googleApiKey?.trim());
    const hasHome = Boolean(state.settings.homeAddress?.label);
    el.qrIncludeKeyWrap.classList.toggle('hidden', !hasKey && !hasHome);
    const includePrivate = (hasKey || hasHome) && el.qrIncludeKeyCheckbox.checked;
    const hashParts = [];
    if (includePrivate && hasKey) {
      hashParts.push(`gkey=${encodeURIComponent(state.settings.googleApiKey.trim())}`);
    }
    if (includePrivate && hasHome) {
      hashParts.push(`home=${encodeURIComponent(JSON.stringify(state.settings.homeAddress))}`);
    }
    const finalUrl = hashParts.length > 0 ? `${phoneBaseUrl}#${hashParts.join('&')}` : phoneBaseUrl;
    el.phoneWifiUrlInput.value =
      hashParts.length > 0 ? `${phoneBaseUrl} (+ prywatne ustawienia)` : phoneBaseUrl;
    el.phoneWifiUrlInput.dataset.rawUrl = finalUrl;
    el.phoneQrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&margin=6&data=${encodeURIComponent(finalUrl)}`;
  };

  el.phoneModalBtn.addEventListener('click', async () => {
    phoneBaseUrl = window.location.href.split('#')[0].split('?')[0];
    try {
      const res = await fetch('./api/info');
      if (res.ok) {
        const info = await res.json();
        if (info.lanUrl) phoneBaseUrl = info.lanUrl;
      }
    } catch {
      // static host (e.g. GitHub Pages): keep full HTTPS URL
    }
    updatePhoneQr();
    el.phoneModal.classList.remove('hidden');
  });

  el.qrIncludeKeyCheckbox.addEventListener('change', updatePhoneQr);

  el.closePhoneModalBtn.addEventListener('click', () => el.phoneModal.classList.add('hidden'));
  el.phoneModal.addEventListener('click', (e) => {
    if (e.target === el.phoneModal) el.phoneModal.classList.add('hidden');
  });
  el.copyWifiUrlBtn.addEventListener('click', async () => {
    const raw = el.phoneWifiUrlInput.dataset.rawUrl || el.phoneWifiUrlInput.value;
    try {
      await navigator.clipboard.writeText(raw);
      el.copyWifiUrlBtn.textContent = 'Skopiowano ✓';
      setTimeout(() => (el.copyWifiUrlBtn.textContent = 'Kopiuj'), 1800);
    } catch {
      el.phoneWifiUrlInput.select();
    }
  });

  // Settings Modal controls
  el.settingsBtn.addEventListener('click', openSettingsModal);
  el.providerBadgeBtn.addEventListener('click', openSettingsModal);
  el.closeSettingsBtn.addEventListener('click', closeSettingsModal);
  el.settingsModal.addEventListener('click', (e) => {
    if (e.target === el.settingsModal) closeSettingsModal();
  });
  el.toggleKeyVisibilityBtn.addEventListener('click', () => {
    el.googleApiKeyInput.type = el.googleApiKeyInput.type === 'password' ? 'text' : 'password';
  });
  el.toggleTomtomKeyBtn?.addEventListener('click', () => {
    if (el.tomtomApiKeyInput) {
      el.tomtomApiKeyInput.type = el.tomtomApiKeyInput.type === 'password' ? 'text' : 'password';
    }
  });
  el.copyKeyBtn?.addEventListener('click', async () => {
    const val = el.googleApiKeyInput.value.trim();
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
    } catch {
      const prevType = el.googleApiKeyInput.type;
      el.googleApiKeyInput.type = 'text';
      el.googleApiKeyInput.select();
      try {
        document.execCommand('copy');
      } catch {
        // ignore
      }
      el.googleApiKeyInput.type = prevType;
    }
    el.copyKeyBtn.textContent = '✓';
    setTimeout(() => {
      el.copyKeyBtn.textContent = '📋';
    }, 1500);
  });

  // Pull-to-refresh on Start / Route screen: pulls down to snap departure time to "Teraz" & refresh weather/traffic
  if (el.sidebarScroll && el.pullRefreshBar && el.pullRefreshText) {
    const THRESHOLD = 54;
    let startY = 0;
    let startX = 0;
    let pulling = false;
    let currentPull = 0;
    let refreshBusy = false;

    const resetBar = () => {
      el.pullRefreshBar.classList.remove('pulling', 'ready', 'refreshing');
      el.pullRefreshBar.style.height = '';
      el.pullRefreshBar.style.opacity = '';
      currentPull = 0;
      pulling = false;
    };

    el.sidebarScroll.addEventListener(
      'touchstart',
      (e) => {
        if (refreshBusy || e.touches.length !== 1) return;
        const target = e.target;
        if (target && target.closest && target.closest('input[type="range"], select')) return;
        if (el.sidebarScroll.scrollTop <= 0) {
          startY = e.touches[0].clientY;
          startX = e.touches[0].clientX;
          pulling = true;
          currentPull = 0;
        }
      },
      { passive: true }
    );

    el.sidebarScroll.addEventListener(
      'touchmove',
      (e) => {
        if (!pulling || refreshBusy || e.touches.length !== 1) return;
        const dy = e.touches[0].clientY - startY;
        const dx = e.touches[0].clientX - startX;
        if (dy <= 0 || el.sidebarScroll.scrollTop > 0) {
          if (currentPull > 0) resetBar();
          return;
        }
        if (currentPull === 0 && Math.abs(dx) > dy) {
          pulling = false;
          return;
        }
        currentPull = Math.min(92, dy * 0.55);
        if (currentPull > 6) {
          e.preventDefault();
          el.pullRefreshBar.classList.add('pulling');
          const visualH = Math.min(44, Math.round(currentPull * 0.72));
          el.pullRefreshBar.style.height = `${visualH}px`;
          el.pullRefreshBar.style.opacity = String(Math.min(1, currentPull / THRESHOLD));
          const isReady = currentPull >= THRESHOLD;
          el.pullRefreshBar.classList.toggle('ready', isReady);
          el.pullRefreshText.textContent = isReady
            ? '↻ Puść, aby odświeżyć godzinę (Teraz)'
            : '↓ Pociągnij, aby odświeżyć godzinę';
        }
      },
      { passive: false }
    );

    const finishPull = async () => {
      if (!pulling) return;
      const triggered = currentPull >= THRESHOLD;
      pulling = false;
      if (!triggered) {
        resetBar();
        return;
      }

      refreshBusy = true;
      const now = new Date();
      setDepartureDate(now, false);
      document.querySelectorAll('.chip-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.quick === 'now');
      });

      el.pullRefreshBar.classList.remove('pulling', 'ready');
      el.pullRefreshBar.style.height = '';
      el.pullRefreshBar.style.opacity = '';
      el.pullRefreshBar.classList.add('refreshing');
      el.pullRefreshText.textContent = `✓ Zaktualizowano: Dziś, ${formatClock(now.getTime())}`;

      if (state.origin && state.destination) {
        try {
          await planTrip();
        } catch {
          // planTrip handles its own error banner
        }
      }

      setTimeout(() => {
        resetBar();
        refreshBusy = false;
      }, 950);
    };

    el.sidebarScroll.addEventListener('touchend', finishPull, { passive: true });
    el.sidebarScroll.addEventListener('touchcancel', resetBar, { passive: true });
  }
  el.clearKeyBtn.addEventListener('click', () => {
    el.googleApiKeyInput.value = '';
    const osmRadio = document.querySelector('input[name="mapProvider"][value="osm"]');
    if (osmRadio) osmRadio.checked = true;
  });
  el.saveSettingsBtn.addEventListener('click', handleSaveSettings);
}

function stopLiveMode() {
  liveDrive.stop();
  try {
    window.GoodRoadAndroid?.stopDriveOverlay?.();
  } catch {
    // ignore
  }
  mapManager.clearCarPosition();
  el.liveHud.classList.add('hidden');
  el.driveModeBtn.classList.remove('active');
  el.tabDriveBtn.classList.remove('drive-on');
}

// Import Google API key & private home address cleanly if scanned via QR #hash (client-side only)
function importKeyFromHashIfPresent() {
  const hash = window.location.hash || '';
  if (!hash || (!hash.includes('gkey=') && !hash.includes('home='))) return false;
  let imported = false;
  try {
    const keyMatch = hash.match(/gkey=([^&]+)/);
    if (keyMatch) {
      const key = decodeURIComponent(keyMatch[1]).trim();
      if (key.length >= 20) {
        state.settings.googleApiKey = key;
        state.settings.provider = 'google';
        imported = true;
      }
    }
    const homeMatch = hash.match(/home=([^&]+)/);
    if (homeMatch) {
      const parsedHome = JSON.parse(decodeURIComponent(homeMatch[1]));
      if (parsedHome?.label && typeof parsedHome.lat === 'number' && typeof parsedHome.lon === 'number') {
        state.settings.homeAddress = parsedHome;
        imported = true;
      }
    }
    if (imported) {
      saveSettings(state.settings);
      history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  } catch {
    // ignore malformed hash
  }
  return imported;
}

// Bootstrap
async function init() {
  const importedKey = importKeyFromHashIfPresent();
  setDepartureDate(new Date());
  applyTheme(state.settings.theme);
  bindEvents();

  // If Google Maps rejects the API key / referrer ("Ups! Coś poszło nie tak"), auto-fallback cleanly to OSM
  window.gm_authFailure = () => {
    showBanner(
      'Google Maps odrzuciło klucz na tym adresie — przełączam tymczasowo na OpenStreetMap. Sprawdź w Google Cloud, czy klucz ma dostęp do tego adresu i brak literówek.',
      'error'
    );
    mapManager.configure({ ...state.settings, provider: 'osm' }).then(() => updateProviderBadge());
  };

  try {
    await mapManager.configure(state.settings);
    if (importedKey) {
      showBanner('🔑 Klucz Google Maps został automatycznie zapisany na tym urządzeniu!', 'info');
    }
  } catch (err) {
    showBanner(err.message, 'error');
  }
  updateProviderBadge();

  // Auto-resume last route with fresh weather & traffic!
  const last = loadLastRoute();
  if (last) {
    state.origin = { ...last.origin };
    state.destination = { ...last.destination };
    state.waypoints = (last.waypoints || []).map((w) => ({
      id: waypointSeq++,
      label: w.label,
      lat: w.lat,
      lon: w.lon,
      stopMinutes: w.stopMinutes || 0
    }));
    el.originInput.value = state.origin.label;
    el.destInput.value = state.destination.label;
    renderWaypoints();
    planTrip();
  }

  // Silently check if a newer Android APK Release is available on GitHub (for native app users)
  checkForApkReleaseUpdate();
}

const APK_SEEN_KEY = 'goodroad_seen_apk_updated_at';
const APK_LAST_CHECK_KEY = 'goodroad_apk_last_check_ms';
const APK_LATEST_CACHED_KEY = 'goodroad_apk_latest_ts';

async function checkForApkReleaseUpdate() {
  if (!window.GoodRoadAndroid || !el.apkUpdateBanner) return;
  try {
    // 1. Direct version check: older installed APKs (v1.2 / v1.3 without getAppVersionName or older versionName)
    // immediately get notified about v1.4 native improvements!
    const installedVer =
      typeof window.GoodRoadAndroid.getAppVersionName === 'function'
        ? window.GoodRoadAndroid.getAppVersionName()
        : '1.3';
    // Compare major.minor (e.g. 1.5 vs 1.5) so pure WWW patches (1.5.1) don't nag for a new APK
    const majorMinor = (v) => String(v || '').split('.').slice(0, 2).join('.');
    const isOlderInstalledApk = majorMinor(installedVer) !== majorMinor(APP_VERSION);

    let latestTs = localStorage.getItem(APK_LATEST_CACHED_KEY) || '';
    const lastCheck = parseInt(localStorage.getItem(APK_LAST_CHECK_KEY) || '0', 10);

    // Query GitHub Releases metadata at most once every 30 minutes
    if (!latestTs || Date.now() - lastCheck > 30 * 60_000) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch('https://api.github.com/repos/tadeuszmederski-ux/goodroad/releases/latest', {
        signal: controller.signal
      });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        const apkAsset = (data.assets || []).find((a) => String(a.name || '').endsWith('.apk'));
        latestTs = apkAsset?.updated_at || data.published_at || '';
        if (latestTs) {
          localStorage.setItem(APK_LATEST_CACHED_KEY, latestTs);
          localStorage.setItem(APK_LAST_CHECK_KEY, String(Date.now()));
        }
      }
    }

    const seenTs = localStorage.getItem(APK_SEEN_KEY);
    const hasNewerReleaseTs = Boolean(latestTs && seenTs && latestTs !== seenTs);

    if (!seenTs && latestTs && !isOlderInstalledApk) {
      localStorage.setItem(APK_SEEN_KEY, latestTs);
      return;
    }

    if (isOlderInstalledApk || hasNewerReleaseTs) {
      const dt = latestTs ? new Date(latestTs) : null;
      const dateStr =
        dt && !Number.isNaN(dt.getTime())
          ? ` (${dt.toLocaleDateString('pl-PL', { day: 'numeric', month: 'short' })}, ${formatClock(dt.getTime())})`
          : '';
      if (el.apkUpdateSub) {
        el.apkUpdateSub.textContent = `Dostępna wersja v${APP_VERSION}${dateStr} — kliknij, aby zaktualizować bez utraty danych`;
      }
      el.apkUpdateBanner.classList.remove('hidden');

      const markSeen = () => {
        if (latestTs) localStorage.setItem(APK_SEEN_KEY, latestTs);
        el.apkUpdateBanner.classList.add('hidden');
      };
      el.apkUpdateDismissBtn?.addEventListener('click', markSeen, { once: true });
      el.apkUpdateLink?.addEventListener('click', markSeen, { once: true });
    }
  } catch {
    // offline or rate-limited — fail silently
  }
}

init();
