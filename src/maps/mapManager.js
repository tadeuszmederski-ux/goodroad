// Unified Map Manager switching seamlessly between OpenStreetMap (Leaflet) and Google Maps Platform

import { OsmMapRenderer } from './osmMap.js';
import { GoogleMapRenderer } from './googleMap.js';

export class MapManager {
  constructor(osmEl, googleEl, onSelectPoint) {
    this.osmEl = osmEl;
    this.googleEl = googleEl;
    this.osm = new OsmMapRenderer(osmEl, onSelectPoint);
    this.google = new GoogleMapRenderer(googleEl, onSelectPoint);
    this.activeProvider = 'osm';
    this.lastRoute = null;
    this.lastPoints = null;
    this.lastRoadEvents = [];
    this.lastFuelStations = [];
    this.theme = 'dark';
    this.showTraffic = true;
  }

  get active() {
    return this.activeProvider === 'google' ? this.google : this.osm;
  }

  async configure(settings) {
    this.theme = settings.theme || 'dark';
    this.showTraffic = settings.showTraffic !== false;

    const wantsGoogle = settings.provider === 'google' && Boolean(settings.googleApiKey?.trim());

    if (wantsGoogle) {
      this.osmEl.classList.add('hidden');
      this.googleEl.classList.remove('hidden');
      try {
        await this.google.init(settings.googleApiKey.trim(), this.theme, this.showTraffic);
        this.activeProvider = 'google';
      } catch (err) {
        // Fall back cleanly to OSM if Google Maps key fails
        this.googleEl.classList.add('hidden');
        this.osmEl.classList.remove('hidden');
        this.osm.init(this.theme);
        this.activeProvider = 'osm';
        throw err;
      }
    } else {
      this.googleEl.classList.add('hidden');
      this.osmEl.classList.remove('hidden');
      this.osm.init(this.theme);
      this.activeProvider = 'osm';
    }

    if (this.lastRoute && this.lastPoints) {
      this.active.renderRoute(this.lastRoute, this.lastPoints);
    }
    if (this.lastRoadEvents.length > 0) {
      this.active.renderRoadEvents(this.lastRoadEvents);
    }
    if (this.lastFuelStations.length > 0) {
      this.active.renderFuelStations(this.lastFuelStations);
    }
    this.active.resize();
  }

  setTheme(theme) {
    this.theme = theme;
    this.osm.setTheme(theme);
    this.google.setTheme(theme);
  }

  setTrafficVisible(visible) {
    this.showTraffic = visible;
    this.google.setTrafficVisible(visible);
  }

  setRadarFrame(host, path) {
    this.osm.setRadarFrame(host, path);
    this.google.setRadarFrame(host, path);
  }

  setOverlayMode(mode) {
    this.osm.setOverlayMode(mode);
    this.google.setOverlayMode(mode);
  }

  setWindVisible(visible) {
    this.osm.setWindVisible(visible);
    this.google.setWindVisible(visible);
  }

  setRoadEventsVisible(visible) {
    this.osm.setRoadEventsVisible(visible);
    this.google.setRoadEventsVisible(visible);
  }

  renderRoadEvents(events) {
    this.lastRoadEvents = events || [];
    this.active.renderRoadEvents(this.lastRoadEvents);
  }

  setFuelStationsVisible(visible) {
    this.osm.setFuelStationsVisible(visible);
    this.google.setFuelStationsVisible(visible);
  }

  renderFuelStations(stations) {
    this.lastFuelStations = stations || [];
    this.active.renderFuelStations(this.lastFuelStations);
  }

  focusLatLon(lat, lon, zoom = 11) {
    this.active.focusLatLon(lat, lon, zoom);
  }

  centerOn(lat, lon, zoom = 14) {
    this.active.centerOn(lat, lon, zoom);
  }

  zoomBy(delta) {
    this.active.zoomBy(delta);
  }

  setFollowCar(enabled) {
    this.osm.setFollowCar(enabled);
    this.google.setFollowCar(enabled);
  }

  isFollowingCar() {
    return Boolean(this.active?.followCar);
  }

  setOnFollowCarChange(cb) {
    this.osm.onFollowCarChange = cb;
    this.google.onFollowCarChange = cb;
  }

  renderRoute(route, evaluatedPoints, opts = { fitBounds: true }) {
    this.lastRoute = route;
    this.lastPoints = evaluatedPoints;
    this.active.renderRoute(route, evaluatedPoints, opts);
  }

  focusPoint(index) {
    this.active.focusPoint(index);
  }

  fitRoute(carPos = null) {
    this.active.fitRoute(carPos);
  }

  setCarPosition(lat, lon) {
    this.active.setCarPosition(lat, lon);
  }

  clearCarPosition() {
    this.osm.clearCarPosition();
    this.google.clearCarPosition();
  }
}
