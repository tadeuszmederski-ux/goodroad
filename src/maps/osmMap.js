// OpenStreetMap / Leaflet Map Renderer with hazard-colored route segments & weather pill markers

import { SEVERITY_COLORS, describeRelativeWind, formatClock, selectAdaptiveMapPointIndices, windDirLabel } from '../config.js';

const OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';

function buildPopupHtml(pt) {
  const w = pt.weather;
  const relWind = describeRelativeWind(w.windDir, pt.bearing);
  const alertsHtml =
    pt.hazard.alerts.length > 0
      ? `<div style="margin-top:6px;display:flex;flex-direction:column;gap:4px;">${pt.hazard.alerts
          .map((a) => `<div style="color:${SEVERITY_COLORS[a.severity]};font-weight:700;">${a.icon} ${a.title}</div>`)
          .join('')}</div>`
      : `<div style="margin-top:6px;color:#4ade80;font-weight:600;">✓ Dobre warunki jazdy</div>`;

  return `
    <div style="min-width:205px;">
      <div style="font-weight:800;font-size:0.9rem;">${pt.placeName || 'Punkt trasy'}</div>
      <div style="color:#94a3b8;font-size:0.75rem;margin-bottom:6px;">
        Godz. ${formatClock(pt.etaMs)} • ${Math.round(pt.distanceM / 1000)} km${pt.stopMinutes ? ` • Postój ${pt.stopMinutes} min` : ''}
      </div>
      <div style="font-size:0.9rem;font-weight:700;">
        ${pt.hazard.wmo.icon} ${Math.round(w.temp)}°C — ${pt.hazard.wmo.text}
      </div>
      <div style="margin-top:4px;font-size:0.77rem;color:#cbd5e1;">
        Opad: <b>${w.precipitation.toFixed(1)} mm/h</b> • Widoczność: <b>${w.visibility >= 1000 ? `${(w.visibility / 1000).toFixed(1)} km` : `${Math.round(w.visibility)} m`}</b><br/>
        Wiatr: <b>${Math.round(w.windSpeed)} km/h</b> (porywy <b>${Math.round(w.windGusts)} km/h</b>, ${relWind.compass}, <b>${relWind.relation}</b>)
      </div>
      ${alertsHtml}
    </div>
  `;
}

function buildMarkerWindHtml(pt, showWind) {
  if (!showWind) return '';
  const w = pt.weather;
  const rel = describeRelativeWind(w.windDir, pt.bearing);
  const gusts = Math.round(w.windGusts || 0);
  const speed = Math.round(w.windSpeed || 0);
  const cls = gusts >= 70 ? 'danger' : gusts >= 50 && rel.isCrosswind ? 'warn' : 'wind';
  return `<span class="gr-marker-wind ${cls}" title="Wiatr ${speed} km/h, porywy ${gusts} km/h (${rel.relation})"><i class="wind-arrow" style="transform:rotate(${rel.blowToDeg}deg)">↑</i>${gusts}</span>`;
}

function buildMarkerDetailHtml(pt) {
  const w = pt.weather;
  const topAlert = pt.hazard.alerts[0];
  if (topAlert && topAlert.severity >= 2) {
    const shortMap = {
      black_ice: 'GOŁOLEDŹ',
      storm: 'BURZA',
      heavy_rain: 'ULEWA',
      rain: `${w.precipitation.toFixed(1)}mm`,
      heavy_snow: 'ŚNIEŻYCA',
      snow: 'ŚNIEG',
      dense_fog: 'MGŁA',
      fog: 'MGŁA',
      wind: `${Math.round(w.windGusts)}km/h`
    };
    const txt = shortMap[topAlert.code] || topAlert.title.split(' ')[0].toUpperCase();
    return `<span class="gr-marker-detail ${topAlert.severity === 3 ? 'danger' : 'warn'}">${txt}</span>`;
  }
  if (w.precipitation >= 0.3) {
    return `<span class="gr-marker-detail">💧${w.precipitation.toFixed(1)}mm</span>`;
  }
  if (w.windGusts >= 45) {
    return `<span class="gr-marker-detail warn">💨${Math.round(w.windGusts)}</span>`;
  }
  return '';
}

export class OsmMapRenderer {
  constructor(containerEl, onSelectPoint) {
    this.containerEl = containerEl;
    this.onSelectPoint = onSelectPoint;
    this.map = null;
    this.tileLayer = null;
    this.radarLayer = null;
    this.radarVisible = false;
    this.showWind = true;
    this.showRoadEvents = true;
    this.showFuelStations = true;
    this.overlayMode = 'both';
    this.routeGroup = null;
    this.eventsGroup = null;
    this.fuelGroup = null;
    this.markers = [];
    this.lastRoadEvents = [];
    this.lastFuelStations = [];
    this.carMarker = null;
    this.lastCarLatLng = null;
    this.followCar = false;
    this.userDraggedMap = false;
    this.multiTouchActive = false;
    this.lastMultiTouchMs = 0;
    this.dragStartZoom = null;
    this.dragWasMultiTouch = false;
    this.onFollowCarChange = null;
    this.routeBounds = null;
    this.theme = 'dark';
    this.lastRoute = null;
    this.lastPoints = null;
  }

  init(theme = 'dark') {
    this.theme = theme;
    if (this.map) {
      this.setTheme(theme);
      setTimeout(() => this.map.invalidateSize(), 60);
      return;
    }

    this.map = L.map(this.containerEl, {
      center: [52.0, 19.3],
      zoom: 6,
      zoomControl: false
    });

    this.routeGroup = L.layerGroup().addTo(this.map);
    this.eventsGroup = L.layerGroup().addTo(this.map);
    this.fuelGroup = L.layerGroup().addTo(this.map);
    this.setTheme(theme);

    // Track multi-touch pinch-zoom so zooming IN/OUT keeps pin/follow-car mode active!
    this.containerEl.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches && e.touches.length >= 2) {
          this.multiTouchActive = true;
          this.lastMultiTouchMs = Date.now();
          this.dragWasMultiTouch = true;
        }
      },
      { passive: true, capture: true }
    );
    this.containerEl.addEventListener(
      'touchmove',
      (e) => {
        if (e.touches && e.touches.length >= 2) {
          this.multiTouchActive = true;
          this.lastMultiTouchMs = Date.now();
          this.dragWasMultiTouch = true;
        }
      },
      { passive: true, capture: true }
    );
    const endTouch = (e) => {
      if (!e.touches || e.touches.length < 2) {
        this.multiTouchActive = false;
      }
    };
    this.containerEl.addEventListener('touchend', endTouch, { passive: true, capture: true });
    this.containerEl.addEventListener('touchcancel', endTouch, { passive: true, capture: true });

    this.map.on('dragstart', () => {
      this.dragStartZoom = this.map.getZoom();
      this.dragWasMultiTouch = this.multiTouchActive || Date.now() - this.lastMultiTouchMs < 700;
    });

    this.map.on('zoomstart', () => {
      this.dragWasMultiTouch = true;
    });

    this.map.on('zoomend', () => {
      // In pin/follow-car mode, preserve lock and keep vehicle dead-center at the new zoom level (in OR out)!
      // In whole-route view (followCar === false), keep whole-route rules untouched.
      if (this.followCar && this.lastCarLatLng) {
        this.map.setView(this.lastCarLatLng, this.map.getZoom(), { animate: false });
      }
    });

    this.map.on('dragend', () => {
      const currentZoom = this.map.getZoom();
      const wasZoomOrPinch =
        this.dragWasMultiTouch ||
        this.multiTouchActive ||
        Date.now() - this.lastMultiTouchMs < 700 ||
        (this.dragStartZoom != null && currentZoom !== this.dragStartZoom);
      this.dragStartZoom = null;
      this.dragWasMultiTouch = false;

      if (wasZoomOrPinch) {
        if (this.followCar && this.lastCarLatLng) {
          this.map.setView(this.lastCarLatLng, this.map.getZoom(), { animate: false });
        }
        return;
      }

      // Genuine single-finger pan away from vehicle -> exit pin/follow-car mode
      this.userDraggedMap = true;
      if (this.followCar) {
        this.setFollowCar(false);
      }
    });

    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => {
        if (this.map) this.map.invalidateSize();
      }).observe(this.containerEl);
    }
    setTimeout(() => this.map && this.map.invalidateSize(), 250);
  }

  setTheme(theme) {
    this.theme = theme;
    if (!this.map) return;
    this.containerEl.classList.toggle('osm-dark-tiles', theme === 'dark');
    if (!this.tileLayer) {
      this.tileLayer = L.tileLayer(OSM_TILE_URL, {
        attribution: OSM_ATTRIBUTION,
        maxZoom: 19
      }).addTo(this.map);
    }
    if (this.radarLayer) {
      this.radarLayer.bringToFront();
    }
  }

  setOverlayMode(mode) {
    this.overlayMode = mode;
    if (this.lastRoute && this.lastPoints) {
      this.renderRoute(this.lastRoute, this.lastPoints, { fitBounds: false });
    }
  }

  setWindVisible(visible) {
    this.showWind = visible;
    if (this.lastRoute && this.lastPoints) {
      this.renderRoute(this.lastRoute, this.lastPoints, { fitBounds: false });
    }
  }

  setRoadEventsVisible(visible) {
    this.showRoadEvents = visible;
    this.renderRoadEvents(this.lastRoadEvents);
  }

  renderRoadEvents(events) {
    this.lastRoadEvents = events || [];
    if (!this.eventsGroup) return;
    this.eventsGroup.clearLayers();
    if (!this.showRoadEvents) return;

    for (const ev of this.lastRoadEvents) {
      const cls = ev.kind === 'roadwork' ? 'gr-event-work' : 'gr-event-cam';
      const label = ev.maxspeed ? `${ev.icon}${ev.maxspeed}` : ev.icon;
      const icon = L.divIcon({
        html: `<div class="gr-event-pin ${cls}">${label}</div>`,
        className: '',
        iconSize: [0, 0]
      });
      L.marker([ev.lat, ev.lon], { icon, zIndexOffset: 220 })
        .bindPopup(
          `<div style="min-width:165px;"><strong>${ev.icon} ${ev.title}</strong><br/><span style="color:#94a3b8;font-size:0.75rem;">${ev.distanceKm} km trasy</span><div style="margin-top:4px;font-size:0.78rem;">${ev.detail}</div></div>`,
          { offset: [0, -10] }
        )
        .addTo(this.eventsGroup);
    }
  }

  setFuelStationsVisible(visible) {
    this.showFuelStations = visible;
    this.renderFuelStations(this.lastFuelStations);
  }

  renderFuelStations(stations) {
    this.lastFuelStations = stations || [];
    if (!this.fuelGroup) return;
    this.fuelGroup.clearLayers();
    if (!this.showFuelStations) return;

    const esc = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    for (const st of this.lastFuelStations) {
      const icon = L.divIcon({
        html: `<div class="gr-event-pin gr-event-fuel">⛽</div>`,
        className: '',
        iconSize: [0, 0]
      });
      const badges = [
        st.is24h ? '<strong>24/7</strong>' : '',
        `${st.sideIcon} ${esc(st.sideLabel)}`,
        st.hasLpg ? 'LPG' : ''
      ]
        .filter(Boolean)
        .join(' • ');
      L.marker([st.lat, st.lon], { icon, zIndexOffset: 205 })
        .bindPopup(
          `<div style="min-width:175px;"><strong>⛽ ${esc(st.brand)}</strong>${st.extraName ? `<div style="font-size:0.76rem;color:#cbd5e1;">${esc(st.extraName)}</div>` : ''}<div style="color:#94a3b8;font-size:0.75rem;margin-top:2px;">${st.distanceKm} km trasy (~${st.offsetM} m od drogi)</div><div style="margin-top:4px;font-size:0.75rem;">${badges}</div><button type="button" data-add-fuel-id="${esc(st.id)}" style="margin-top:8px;width:100%;padding:6px 10px;border:none;border-radius:8px;background:#0284c7;color:#ffffff;font-weight:700;font-size:12px;cursor:pointer;">➕ Dodaj stację do trasy</button></div>`,
          { offset: [0, -10] }
        )
        .addTo(this.fuelGroup);
    }
  }

  focusLatLon(lat, lon, zoom = 11) {
    if (!this.map) return;
    this.map.flyTo([lat, lon], Math.max(this.map.getZoom(), zoom), { duration: 0.5 });
  }

  setFollowCar(enabled) {
    this.followCar = Boolean(enabled);
    if (this.followCar) this.userDraggedMap = false;
    if (this.onFollowCarChange) this.onFollowCarChange(this.followCar);
  }

  centerOn(lat, lon, zoom = 14) {
    if (!this.map) return;
    const wasFollowing = this.followCar;
    this.lastCarLatLng = [lat, lon];
    this.setFollowCar(true);
    const curZoom = this.map.getZoom() || 6;
    const targetZoom = wasFollowing ? curZoom : Math.max(curZoom, zoom);
    this.map.setView([lat, lon], targetZoom, { animate: true });
  }

  zoomBy(delta) {
    if (!this.map) return;
    const cur = this.map.getZoom() || 10;
    const next = Math.max(5, Math.min(18, cur + delta));
    if (this.followCar && this.lastCarLatLng) {
      this.map.setView(this.lastCarLatLng, next, { animate: true });
    } else {
      this.map.setZoom(next);
    }
  }

  setRadarFrame(host, path) {
    if (!this.map) return;
    if (!path) {
      this.radarVisible = false;
      if (this.radarLayer) {
        this.map.removeLayer(this.radarLayer);
        this.radarLayer = null;
      }
      return;
    }

    this.radarVisible = true;
    const oldLayer = this.radarLayer;
    const nextLayer = L.tileLayer(`${host}${path}/256/{z}/{x}/{y}/2/1_1.png`, {
      opacity: 0.58,
      maxNativeZoom: 7,
      maxZoom: 18,
      attribution: 'Radar: RainViewer'
    }).addTo(this.map);
    this.radarLayer = nextLayer;

    if (oldLayer) {
      setTimeout(() => {
        if (this.map && this.map.hasLayer(oldLayer)) {
          this.map.removeLayer(oldLayer);
        }
      }, 140);
    }
  }

  renderRoute(route, evaluatedPoints, { fitBounds = true } = {}) {
    if (!this.map) this.init(this.theme);
    this.lastRoute = route;
    this.lastPoints = evaluatedPoints;
    this.clearRoute();

    const coords = route.coordinates;
    if (!coords || coords.length < 2) return;

    // Subtle dark casing line underneath for contrast
    L.polyline(coords, {
      color: '#020617',
      weight: 9,
      opacity: 0.7,
      lineCap: 'round',
      lineJoin: 'round'
    }).addTo(this.routeGroup);

    // Colored segments between consecutive checkpoints
    for (let i = 0; i < evaluatedPoints.length - 1; i++) {
      const a = evaluatedPoints[i];
      const b = evaluatedPoints[i + 1];
      const slice = coords.slice(a.polyIdx, b.polyIdx + 1);
      if (slice.length < 2) continue;

      const segSeverity = Math.max(a.hazard.severity, b.hazard.severity);
      L.polyline(slice, {
        color: SEVERITY_COLORS[segSeverity],
        weight: 5.5,
        opacity: 0.95,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(this.routeGroup);
    }

    // Adaptive weather pill markers (clean on short/steady trips, detailed when weather is dynamic!)
    const visibleIndices = selectAdaptiveMapPointIndices(evaluatedPoints);
    this.markers = visibleIndices.map((idx) => {
      const pt = evaluatedPoints[idx];
      const detailHtml = buildMarkerDetailHtml(pt);
      const windHtml = buildMarkerWindHtml(pt, this.showWind);
      const html = `
        <div class="gr-marker sev-${pt.hazard.severity}" data-idx="${idx}">
          <span>${pt.hazard.wmo.icon}</span>
          <span class="gr-marker-temp">${Math.round(pt.weather.temp)}°</span>
          ${detailHtml}
          ${windHtml}
          <span class="gr-marker-time">${formatClock(pt.etaMs)}</span>
        </div>
      `;
      const icon = L.divIcon({
        html,
        className: '',
        iconSize: [0, 0]
      });

      const marker = L.marker([pt.lat, pt.lon], {
        icon,
        zIndexOffset: pt.hazard.severity * 100 + (pt.kind !== 'route' ? 50 : 0)
      })
        .bindPopup(buildPopupHtml(pt), { offset: [0, -14] })
        .addTo(this.routeGroup);

      marker._pointIdx = idx;
      marker.on('click', () => {
        this.highlightMarker(idx);
        if (this.onSelectPoint) this.onSelectPoint(idx);
      });

      return marker;
    });

    this.routeBounds = L.latLngBounds(coords);
    if (fitBounds) this.fitRoute();
  }

  highlightMarker(index) {
    this.markers.forEach((m) => {
      const el = m.getElement()?.querySelector('.gr-marker');
      if (el) el.classList.toggle('selected', m._pointIdx === index);
    });
  }

  focusPoint(index) {
    if (!this.map) return;
    const pt = this.lastPoints?.[index];
    if (!pt) return;
    this.highlightMarker(index);
    const marker = this.markers.find((m) => m._pointIdx === index);
    this.map.flyTo([pt.lat, pt.lon], Math.max(this.map.getZoom(), 9), { duration: 0.55 });
    if (marker) {
      marker.openPopup();
    } else {
      L.popup({ offset: [0, -10] }).setLatLng([pt.lat, pt.lon]).setContent(buildPopupHtml(pt)).openOn(this.map);
    }
  }

  fitRoute(carPos = null) {
    this.userDraggedMap = true;
    this.setFollowCar(false);
    if (!this.map) return;

    // When driving, frame strictly the REMAINING route from current vehicle position to destination!
    const coords = this.lastRoute?.coordinates;
    if (carPos && typeof carPos.lat === 'number' && Array.isArray(coords) && coords.length >= 2) {
      let bestIdx = 0;
      let bestD2 = Infinity;
      for (let i = 0; i < coords.length; i++) {
        const dLat = coords[i][0] - carPos.lat;
        const dLon = (coords[i][1] - carPos.lon) * 0.65;
        const d2 = dLat * dLat + dLon * dLon;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestIdx = i;
        }
      }
      if (bestD2 < 0.04 && bestIdx < coords.length - 1) {
        const remCoords = [[carPos.lat, carPos.lon], ...coords.slice(bestIdx)];
        this.map.fitBounds(L.latLngBounds(remCoords), { padding: [46, 46] });
        return;
      }
    }

    if (this.routeBounds) {
      this.map.fitBounds(this.routeBounds, { padding: [46, 46] });
    }
  }

  setCarPosition(lat, lon) {
    if (!this.map) return;
    this.lastCarLatLng = [lat, lon];
    if (!this.carMarker) {
      const icon = L.divIcon({
        html: '<div class="gr-car-marker"></div>',
        className: '',
        iconSize: [24, 24],
        iconAnchor: [12, 12]
      });
      this.carMarker = L.marker([lat, lon], { icon, zIndexOffset: 1000 }).addTo(this.map);
    } else {
      this.carMarker.setLatLng([lat, lon]);
    }

    // In pin/follow-car mode: keep vehicle dead-center at ANY zoom level (zoomed in OR zoomed out!).
    // In whole-route mode (followCar === false): never hijack the map view.
    if (this.followCar) {
      this.map.panTo([lat, lon], { animate: true, duration: 0.35 });
    }
  }

  clearCarPosition() {
    if (this.carMarker && this.map) {
      this.map.removeLayer(this.carMarker);
      this.carMarker = null;
    }
  }

  clearRoute() {
    if (this.routeGroup) this.routeGroup.clearLayers();
    this.markers = [];
    this.routeBounds = null;
  }

  resize() {
    if (this.map) {
      setTimeout(() => {
        this.map.invalidateSize(true);
        if (this.followCar && this.lastCarLatLng) {
          this.map.panTo(this.lastCarLatLng, { animate: false });
        } else if (this.routeBounds && !this.userDraggedMap) {
          this.fitRoute();
        }
      }, 60);
    }
  }
}
