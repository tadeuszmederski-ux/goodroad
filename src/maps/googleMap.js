// Google Maps Platform Renderer with Native Live TrafficLayer + Hazard-Colored Route & Weather Markers

import { SEVERITY_COLORS, describeRelativeWind, formatClock, selectAdaptiveMapPointIndices, windDirLabel } from '../config.js';

const DARK_MAP_STYLES = [
  { elementType: 'geometry', stylers: [{ color: '#111827' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#0f172a' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#94a3b8' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#1e293b' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#334155' }] },
  { featureType: 'road.highway', elementType: 'geometry.stroke', stylers: [{ color: '#0f172a' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#0b1529' }] },
  { featureType: 'poi', stylers: [{ visibility: 'off' }] }
];

let loadedApiKey = null;
let loadPromise = null;

export function loadGoogleMapsSdk(apiKey) {
  if (!apiKey) return Promise.reject(new Error('Brak klucza Google Maps API.'));
  if (window.google?.maps?.Map && loadedApiKey === apiKey) {
    return Promise.resolve(window.google.maps);
  }
  if (loadPromise && loadedApiKey === apiKey) {
    return loadPromise;
  }

  loadedApiKey = apiKey;
  loadPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-goodroad-gmaps="1"]');
    if (existing) existing.remove();

    const prevAuthFailure = window.gm_authFailure;
    window.gm_authFailure = () => {
      reject(new Error('Google Maps odrzuciło klucz API. Sprawdź klucz i włączone usługi w Google Cloud Console.'));
      if (typeof prevAuthFailure === 'function') prevAuthFailure();
    };

    const script = document.createElement('script');
    script.dataset.goodroadGmaps = '1';
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&language=pl&region=PL&v=weekly`;
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if (window.google?.maps?.Map) resolve(window.google.maps);
      else reject(new Error('Nie udało się zainicjalizować Google Maps JS SDK.'));
    };
    script.onerror = () => reject(new Error('Błąd ładowania skryptu Google Maps. Sprawdź połączenie lub klucz API.'));
    document.head.appendChild(script);
  });

  return loadPromise;
}

function buildInfoHtml(pt) {
  const w = pt.weather;
  const relWind = describeRelativeWind(w.windDir, pt.bearing);
  const alertsHtml =
    pt.hazard.alerts.length > 0
      ? `<div style="margin-top:6px;">${pt.hazard.alerts
          .map((a) => `<div style="color:${SEVERITY_COLORS[a.severity]};font-weight:700;">${a.icon} ${a.title}</div>`)
          .join('')}</div>`
      : `<div style="margin-top:6px;color:#16a34a;font-weight:600;">✓ Dobre warunki jazdy</div>`;

  return `
    <div style="color:#0f172a;font-family:Inter,sans-serif;min-width:205px;font-size:13px;line-height:1.4;">
      <div style="font-weight:800;font-size:14px;">${pt.placeName || 'Punkt trasy'}</div>
      <div style="color:#475569;font-size:12px;margin-bottom:5px;">
        Godz. ${formatClock(pt.etaMs)} • ${Math.round(pt.distanceM / 1000)} km${pt.stopMinutes ? ` • Postój ${pt.stopMinutes} min` : ''}
      </div>
      <div style="font-weight:700;">${pt.hazard.wmo.icon} ${Math.round(w.temp)}°C — ${pt.hazard.wmo.text}</div>
      <div style="margin-top:4px;font-size:12px;color:#334155;">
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

export class GoogleMapRenderer {
  constructor(containerEl, onSelectPoint) {
    this.containerEl = containerEl;
    this.onSelectPoint = onSelectPoint;
    this.map = null;
    this.trafficLayer = null;
    this.radarLayer = null;
    this.radarVisible = false;
    this.showWind = true;
    this.showRoadEvents = true;
    this.showFuelStations = true;
    this.overlayMode = 'both'; // 'both' | 'weather' | 'traffic'
    this.infoWindow = null;
    this.polylines = [];
    this.overlays = [];
    this.eventOverlays = [];
    this.fuelOverlays = [];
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
    this.pendingZoomRecenter = false;
    this.zoomRecenterTimer = null;
    this.onFollowCarChange = null;
    this.routeBounds = null;
    this.theme = 'dark';
    this.showTraffic = true;
    this.lastRoute = null;
    this.lastPoints = null;
  }

  async init(apiKey, theme = 'dark', showTraffic = true) {
    this.theme = theme;
    this.showTraffic = showTraffic;
    const gmaps = await loadGoogleMapsSdk(apiKey);

    if (!this.map) {
      this.map = new gmaps.Map(this.containerEl, {
        center: { lat: 52.0, lng: 19.3 },
        zoom: 6,
        styles: theme === 'dark' ? DARK_MAP_STYLES : [],
        disableDefaultUI: true
      });
      this.trafficLayer = new gmaps.TrafficLayer();
      this.infoWindow = new gmaps.InfoWindow();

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

      this.map.addListener('dragstart', () => {
        this.dragStartZoom = this.map.getZoom();
        this.dragWasMultiTouch = this.multiTouchActive || Date.now() - this.lastMultiTouchMs < 700;
      });

      this.map.addListener('zoom_changed', () => {
        this.dragWasMultiTouch = true;
        // In pin/follow-car mode, preserve follow-car lock and keep vehicle dead-center at the new zoom level (in OR out)!
        // In whole-route view (followCar === false), keep whole-route rules untouched.
        if (this.followCar && this.lastCarLatLng) {
          this.pendingZoomRecenter = true;
          if (this.zoomRecenterTimer) clearTimeout(this.zoomRecenterTimer);
          this.zoomRecenterTimer = setTimeout(() => {
            if (this.followCar && this.lastCarLatLng && this.map) {
              this.map.setCenter(this.lastCarLatLng);
            }
          }, 70);
        }
      });

      this.map.addListener('idle', () => {
        if (this.pendingZoomRecenter) {
          this.pendingZoomRecenter = false;
          if (this.followCar && this.lastCarLatLng && this.map) {
            this.map.setCenter(this.lastCarLatLng);
          }
        }
      });

      this.map.addListener('dragend', () => {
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
            this.pendingZoomRecenter = true;
            this.map.setCenter(this.lastCarLatLng);
          }
          return;
        }

        // Genuine single-finger pan away from vehicle -> exit pin/follow-car mode
        this.userDraggedMap = true;
        if (this.followCar) {
          this.setFollowCar(false);
        }
      });
    }

    this.setTheme(theme);
    this.setTrafficVisible(showTraffic);
  }

  setTheme(theme) {
    this.theme = theme;
    if (!this.map) return;
    this.map.setOptions({ styles: theme === 'dark' ? DARK_MAP_STYLES : [] });
  }

  setTrafficVisible(visible) {
    this.showTraffic = visible;
    if (!this.map || !this.trafficLayer) return;
    this.trafficLayer.setMap(visible ? this.map : null);
    if (this.lastRoute && this.lastPoints) {
      this.renderRoute(this.lastRoute, this.lastPoints, { fitBounds: false });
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

  clearRoadEvents() {
    for (const o of this.eventOverlays) o.setMap(null);
    this.eventOverlays = [];
  }

  renderRoadEvents(events) {
    this.lastRoadEvents = events || [];
    this.clearRoadEvents();
    if (!this.map || !window.google?.maps || !this.showRoadEvents) return;

    this.eventOverlays = this.lastRoadEvents.map((ev) => {
      const cls = ev.kind === 'roadwork' ? 'gr-event-work' : 'gr-event-cam';
      const label = ev.maxspeed ? `${ev.icon}${ev.maxspeed}` : ev.icon;
      const html = `<div class="gr-event-pin ${cls}" title="${ev.title} (${ev.distanceKm} km)">${label}</div>`;
      return this.createHtmlOverlay(ev.lat, ev.lon, html, () => {
        if (!this.infoWindow) return;
        this.infoWindow.setContent(`
          <div style="color:#0f172a;font-family:Inter,sans-serif;font-size:13px;min-width:170px;">
            <div style="font-weight:800;">${ev.icon} ${ev.title}</div>
            <div style="color:#475569;font-size:12px;margin-top:2px;">${ev.distanceKm} km trasy</div>
            <div style="margin-top:4px;font-size:12px;color:#334155;">${ev.detail}</div>
          </div>
        `);
        this.infoWindow.setPosition({ lat: ev.lat, lng: ev.lon });
        this.infoWindow.open(this.map);
      });
    });
  }

  setFuelStationsVisible(visible) {
    this.showFuelStations = visible;
    this.renderFuelStations(this.lastFuelStations);
  }

  clearFuelStations() {
    for (const o of this.fuelOverlays) o.setMap(null);
    this.fuelOverlays = [];
  }

  renderFuelStations(stations) {
    this.lastFuelStations = stations || [];
    this.clearFuelStations();
    if (!this.map || !window.google?.maps || !this.showFuelStations) return;

    const esc = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    this.fuelOverlays = this.lastFuelStations.map((st) => {
      const html = `<div class="gr-event-pin gr-event-fuel" title="⛽ ${esc(st.brand)} (${st.distanceKm} km)">⛽</div>`;
      return this.createHtmlOverlay(st.lat, st.lon, html, () => {
        if (!this.infoWindow) return;
        const tags = [
          st.is24h ? '<span style="background:#dcfce7;color:#166534;padding:1px 6px;border-radius:999px;font-weight:700;font-size:11px;">24/7</span>' : '',
          `<span style="background:#e0f2fe;color:#075985;padding:1px 6px;border-radius:999px;font-weight:700;font-size:11px;">${st.sideIcon} ${esc(st.sideLabel)}</span>`,
          st.hasLpg ? '<span style="background:#fef3c7;color:#92400e;padding:1px 6px;border-radius:999px;font-weight:700;font-size:11px;">LPG</span>' : ''
        ]
          .filter(Boolean)
          .join(' ');
        this.infoWindow.setContent(`
          <div style="color:#0f172a;font-family:Inter,sans-serif;font-size:13px;min-width:185px;">
            <div style="font-weight:800;">⛽ ${esc(st.brand)}</div>
            ${st.extraName ? `<div style="color:#334155;font-size:12px;margin-top:1px;">${esc(st.extraName)}</div>` : ''}
            <div style="color:#475569;font-size:12px;margin-top:3px;">${st.distanceKm} km trasy • ~${st.offsetM} m od drogi</div>
            <div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:4px;">${tags}</div>
            <button type="button" data-add-fuel-id="${esc(st.id)}" style="margin-top:8px;width:100%;padding:6px 10px;border:none;border-radius:8px;background:#0284c7;color:#ffffff;font-weight:700;font-size:12px;cursor:pointer;">
              ➕ Dodaj stację do trasy
            </button>
          </div>
        `);
        this.infoWindow.setPosition({ lat: st.lat, lng: st.lon });
        this.infoWindow.open(this.map);
      });
    });
  }

  focusLatLon(lat, lon, zoom = 11) {
    if (!this.map) return;
    this.map.panTo({ lat, lng: lon });
    if ((this.map.getZoom() || 6) < zoom) this.map.setZoom(zoom);
  }

  setFollowCar(enabled) {
    this.followCar = Boolean(enabled);
    if (this.followCar) this.userDraggedMap = false;
    if (this.onFollowCarChange) this.onFollowCarChange(this.followCar);
  }

  centerOn(lat, lon, zoom = 14) {
    if (!this.map) return;
    const wasFollowing = this.followCar;
    this.lastCarLatLng = { lat, lng: lon };
    this.setFollowCar(true);
    this.map.panTo({ lat, lng: lon });
    if (!wasFollowing && (this.map.getZoom() || 6) < zoom) {
      this.map.setZoom(zoom);
    }
  }

  zoomBy(delta) {
    if (!this.map) return;
    const cur = this.map.getZoom() || 10;
    const next = Math.max(5, Math.min(18, cur + delta));
    if (this.followCar && this.lastCarLatLng) {
      this.pendingZoomRecenter = true;
      this.map.setCenter(this.lastCarLatLng);
      this.map.setZoom(next);
      this.map.setCenter(this.lastCarLatLng);
    } else {
      this.map.setZoom(next);
    }
  }

  setRadarFrame(host, path) {
    if (!this.map || !window.google?.maps) return;

    const removeOld = () => {
      if (this.radarLayer) {
        const idx = this.map.overlayMapTypes.getArray().indexOf(this.radarLayer);
        if (idx !== -1) this.map.overlayMapTypes.removeAt(idx);
        this.radarLayer = null;
      }
    };

    if (!path) {
      this.radarVisible = false;
      removeOld();
      return;
    }

    this.radarVisible = true;
    const gmaps = window.google.maps;
    const MAX_NATIVE_ZOOM = 7;

    // Custom MapType with seamless overzooming so radar stays visible at ANY zoom level (1..18)!
    const nextLayer = {
      tileSize: new gmaps.Size(256, 256),
      name: 'Radar opadów',
      getTile(coord, zoom, ownerDocument) {
        const div = ownerDocument.createElement('div');
        div.style.width = '256px';
        div.style.height = '256px';
        div.style.overflow = 'hidden';
        div.style.position = 'relative';
        div.style.pointerEvents = 'none';

        if (zoom < 1 || zoom > 18) return div;
        const maxTile = 1 << zoom;
        if (coord.y < 0 || coord.y >= maxTile) return div;

        const normX = ((coord.x % maxTile) + maxTile) % maxTile;
        const srcZoom = Math.min(zoom, MAX_NATIVE_ZOOM);
        const scale = 1 << (zoom - srcZoom);
        const srcX = Math.floor(normX / scale);
        const srcY = Math.floor(coord.y / scale);
        const offX = (normX - srcX * scale) * 256;
        const offY = (coord.y - srcY * scale) * 256;

        const img = ownerDocument.createElement('img');
        img.src = `${host}${path}/256/${srcZoom}/${srcX}/${srcY}/2/1_1.png`;
        img.alt = '';
        img.draggable = false;
        img.style.position = 'absolute';
        img.style.width = `${256 * scale}px`;
        img.style.height = `${256 * scale}px`;
        img.style.left = `${-offX}px`;
        img.style.top = `${-offY}px`;
        img.style.maxWidth = 'none';
        img.style.opacity = '0.58';
        img.style.pointerEvents = 'none';
        img.onerror = () => {
          img.style.display = 'none';
        };

        div.appendChild(img);
        return div;
      }
    };

    const oldLayer = this.radarLayer;
    this.map.overlayMapTypes.push(nextLayer);
    this.radarLayer = nextLayer;

    // Remove previous frame slightly after pushing next to minimize visual flicker during animation
    if (oldLayer) {
      setTimeout(() => {
        const idx = this.map.overlayMapTypes.getArray().indexOf(oldLayer);
        if (idx !== -1) this.map.overlayMapTypes.removeAt(idx);
      }, 140);
    }
  }

  createHtmlOverlay(lat, lng, html, onClick) {
    const gmaps = window.google.maps;
    class PillOverlay extends gmaps.OverlayView {
      constructor() {
        super();
        this.pos = new gmaps.LatLng(lat, lng);
        this.div = null;
      }
      onAdd() {
        this.div = document.createElement('div');
        this.div.style.position = 'absolute';
        this.div.innerHTML = html;
        this.div.addEventListener('click', (e) => {
          e.stopPropagation();
          onClick();
        });
        const panes = this.getPanes();
        panes.overlayMouseTarget.appendChild(this.div);
      }
      draw() {
        const proj = this.getProjection();
        if (!proj || !this.div) return;
        const px = proj.fromLatLngToDivPixel(this.pos);
        if (px) {
          this.div.style.left = `${px.x}px`;
          this.div.style.top = `${px.y}px`;
        }
      }
      onRemove() {
        if (this.div && this.div.parentNode) {
          this.div.parentNode.removeChild(this.div);
        }
        this.div = null;
      }
    }
    const ov = new PillOverlay();
    ov.setMap(this.map);
    return ov;
  }

  renderRoute(route, evaluatedPoints, { fitBounds = true } = {}) {
    if (!this.map || !window.google?.maps) return;
    this.lastRoute = route;
    this.lastPoints = evaluatedPoints;
    this.clearRoute();

    const gmaps = window.google.maps;
    const coords = route.coordinates;
    if (!coords || coords.length < 2) return;

    const fullPath = coords.map(([lat, lng]) => ({ lat, lng }));

    if (this.overlayMode === 'both') {
      // Translucent weather halo corridor around the road + dotted center guide
      // so Google's live TrafficLayer on the highway shines cleanly right through the middle!
      for (let i = 0; i < evaluatedPoints.length - 1; i++) {
        const a = evaluatedPoints[i];
        const b = evaluatedPoints[i + 1];
        const slice = fullPath.slice(a.polyIdx, b.polyIdx + 1);
        if (slice.length < 2) continue;

        const segSeverity = Math.max(a.hazard.severity, b.hazard.severity);
        const color = SEVERITY_COLORS[segSeverity];

        // Wide translucent weather glow corridor flanking the road
        this.polylines.push(
          new gmaps.Polyline({
            path: slice,
            strokeColor: color,
            strokeOpacity: segSeverity === 0 ? 0.24 : 0.36,
            strokeWeight: 18,
            zIndex: 1 + segSeverity,
            map: this.map
          })
        );

        // Crisp subtle dotted route line so you clearly follow your road without hiding traffic colors
        this.polylines.push(
          new gmaps.Polyline({
            path: slice,
            strokeOpacity: 0,
            zIndex: 4 + segSeverity,
            icons: [
              {
                icon: {
                  path: gmaps.SymbolPath.CIRCLE,
                  scale: 2.2,
                  fillColor: '#ffffff',
                  fillOpacity: 0.9,
                  strokeColor: color,
                  strokeWeight: 1.5
                },
                offset: '0',
                repeat: '18px'
              }
            ],
            map: this.map
          })
        );
      }
    } else if (this.overlayMode === 'weather') {
      // Solid high-contrast weather route (classic view)
      this.polylines.push(
        new gmaps.Polyline({
          path: fullPath,
          strokeColor: '#020617',
          strokeOpacity: 0.72,
          strokeWeight: 9,
          zIndex: 1,
          map: this.map
        })
      );

      for (let i = 0; i < evaluatedPoints.length - 1; i++) {
        const a = evaluatedPoints[i];
        const b = evaluatedPoints[i + 1];
        const slice = fullPath.slice(a.polyIdx, b.polyIdx + 1);
        if (slice.length < 2) continue;

        const segSeverity = Math.max(a.hazard.severity, b.hazard.severity);
        this.polylines.push(
          new gmaps.Polyline({
            path: slice,
            strokeColor: SEVERITY_COLORS[segSeverity],
            strokeOpacity: 0.96,
            strokeWeight: 5.5,
            zIndex: 2 + segSeverity,
            map: this.map
          })
        );
      }
    } else if (this.overlayMode === 'traffic') {
      // Ultra-minimal dashed outline so 100% of Google Traffic colors remain untouched
      this.polylines.push(
        new gmaps.Polyline({
          path: fullPath,
          strokeOpacity: 0,
          zIndex: 2,
          icons: [
            {
              icon: {
                path: 'M 0,-1 0,1',
                strokeOpacity: 0.75,
                strokeColor: '#38bdf8',
                scale: 2.4
              },
              offset: '0',
              repeat: '16px'
            }
          ],
          map: this.map
        })
      );
    }

    // Adaptive Weather Pill Overlays (clean on short/steady routes, detailed when weather is dynamic!)
    const visibleIndices = selectAdaptiveMapPointIndices(evaluatedPoints);
    this.overlays = visibleIndices.map((idx) => {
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
      const ov = this.createHtmlOverlay(pt.lat, pt.lon, html, () => {
        this.highlightMarker(idx);
        this.openPointInfo(pt);
        if (this.onSelectPoint) this.onSelectPoint(idx);
      });
      ov._pointData = pt;
      ov._pointIdx = idx;
      return ov;
    });

    const bounds = new gmaps.LatLngBounds();
    for (const p of fullPath) bounds.extend(p);
    this.routeBounds = bounds;
    if (fitBounds) this.fitRoute();
  }

  openPointInfo(pt) {
    if (!this.infoWindow || !this.map) return;
    this.infoWindow.setContent(buildInfoHtml(pt));
    this.infoWindow.setPosition({ lat: pt.lat, lng: pt.lon });
    this.infoWindow.open(this.map);
  }

  highlightMarker(index) {
    this.overlays.forEach((ov) => {
      const el = ov.div?.querySelector('.gr-marker');
      if (el) el.classList.toggle('selected', ov._pointIdx === index);
    });
  }

  focusPoint(index) {
    if (!this.map) return;
    const pt = this.lastPoints?.[index];
    if (!pt) return;
    this.highlightMarker(index);
    this.map.panTo({ lat: pt.lat, lng: pt.lon });
    if ((this.map.getZoom() || 6) < 9) this.map.setZoom(9);
    this.openPointInfo(pt);
  }

  fitRoute(carPos = null) {
    this.userDraggedMap = true;
    this.setFollowCar(false);
    if (!this.map) return;

    // When driving, frame strictly the REMAINING route from current vehicle position to destination!
    const coords = this.lastRoute?.coordinates;
    if (carPos && typeof carPos.lat === 'number' && Array.isArray(coords) && coords.length >= 2 && window.google?.maps) {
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
        const gmaps = window.google.maps;
        const remBounds = new gmaps.LatLngBounds();
        remBounds.extend({ lat: carPos.lat, lng: carPos.lon });
        for (let i = bestIdx; i < coords.length; i++) {
          remBounds.extend({ lat: coords[i][0], lng: coords[i][1] });
        }
        this.map.fitBounds(remBounds, 46);
        return;
      }
    }

    if (this.routeBounds) {
      this.map.fitBounds(this.routeBounds, 46);
    }
  }

  setCarPosition(lat, lon) {
    if (!this.map || !window.google?.maps) return;
    this.lastCarLatLng = { lat, lng: lon };
    const gmaps = window.google.maps;
    if (!this.carMarker) {
      this.carMarker = new gmaps.Marker({
        position: { lat, lng: lon },
        map: this.map,
        zIndex: 1000,
        icon: {
          path: gmaps.SymbolPath.CIRCLE,
          scale: 9,
          fillColor: '#38bdf8',
          fillOpacity: 1,
          strokeColor: '#ffffff',
          strokeWeight: 3
        }
      });
    } else {
      this.carMarker.setPosition({ lat, lng: lon });
    }

    // In pin/follow-car mode: keep vehicle dead-center at ANY zoom level (zoomed in OR zoomed out!).
    // In whole-route mode (followCar === false): never hijack the map view.
    if (this.followCar) {
      this.map.panTo({ lat, lng: lon });
    }
  }

  clearCarPosition() {
    if (this.carMarker) {
      this.carMarker.setMap(null);
      this.carMarker = null;
    }
  }

  clearRoute() {
    for (const p of this.polylines) p.setMap(null);
    for (const o of this.overlays) o.setMap(null);
    if (this.infoWindow) this.infoWindow.close();
    this.polylines = [];
    this.overlays = [];
    this.routeBounds = null;
  }

  resize() {
    if (this.map && window.google?.maps) {
      const center = this.map.getCenter();
      window.google.maps.event.trigger(this.map, 'resize');
      if (this.followCar && this.lastCarLatLng) {
        this.map.setCenter(this.lastCarLatLng);
      } else if (this.routeBounds && !this.userDraggedMap) {
        this.fitRoute();
      } else if (center) {
        this.map.setCenter(center);
      } else {
        this.map.setCenter({ lat: 52.0, lng: 19.3 });
      }
    }
  }
}
