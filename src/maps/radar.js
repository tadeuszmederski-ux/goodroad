// Shared RainViewer Live Radar Controller (5-min auto-refresh + 2-hour cloud movement animation)

const REFRESH_INTERVAL_MS = 5 * 60_000; // 5 minutes (RainViewer publishes new frames every 10 min)
const FRAME_STEP_MS = 850;
const LATEST_PAUSE_MS = 1600;

export class RadarController {
  constructor(onFrameChange) {
    this.onFrameChange = onFrameChange; // ({ host, path, time, isLatest, active, playing }) => void
    this.active = false;
    this.playing = false;
    this.host = 'https://tilecache.rainviewer.com';
    this.frames = [];
    this.currentIndex = 0;
    this.lastLatestTime = 0;
    this.refreshTimer = null;
    this.animTimer = null;
  }

  async fetchFrames() {
    const res = await fetch('https://api.rainviewer.com/public/weather-maps.json');
    if (!res.ok) throw new Error('Radar niedostępny');
    const data = await res.json();
    const past = data?.radar?.past;
    if (!Array.isArray(past) || past.length === 0) return false;

    this.host = data.host || 'https://tilecache.rainviewer.com';
    const recent = past.slice(-12); // last ~2 hours (every 10 min)
    const newestTime = recent[recent.length - 1].time;
    const hasChanged = newestTime !== this.lastLatestTime || this.frames.length === 0;

    this.frames = recent;
    this.lastLatestTime = newestTime;
    return hasChanged;
  }

  emitCurrent() {
    if (!this.active || this.frames.length === 0) {
      this.onFrameChange({ active: false, playing: false, frame: null });
      return;
    }
    const idx = Math.max(0, Math.min(this.frames.length - 1, this.currentIndex));
    const frame = this.frames[idx];
    this.onFrameChange({
      active: true,
      playing: this.playing,
      host: this.host,
      frame,
      isLatest: idx === this.frames.length - 1,
      index: idx,
      total: this.frames.length
    });
  }

  async enable() {
    this.active = true;
    try {
      await this.fetchFrames();
      this.currentIndex = Math.max(0, this.frames.length - 1);
      this.emitCurrent();
    } catch {
      this.active = false;
      this.emitCurrent();
      return false;
    }

    this.clearRefreshTimer();
    this.refreshTimer = setInterval(async () => {
      if (!this.active) return;
      try {
        const changed = await this.fetchFrames();
        if (changed && !this.playing) {
          this.currentIndex = Math.max(0, this.frames.length - 1);
          this.emitCurrent();
        }
      } catch {
        // keep current frame on transient network hiccup
      }
    }, REFRESH_INTERVAL_MS);

    return true;
  }

  disable() {
    this.active = false;
    this.stopAnimation(false);
    this.clearRefreshTimer();
    this.emitCurrent();
  }

  async startAnimation() {
    if (!this.active) {
      const ok = await this.enable();
      if (!ok) return false;
    }
    if (this.frames.length < 2) return false;

    this.playing = true;
    this.currentIndex = 0;
    this.emitCurrent();
    this.scheduleNextFrame();
    return true;
  }

  scheduleNextFrame() {
    this.clearAnimTimer();
    if (!this.playing || !this.active) return;
    const isAtLatest = this.currentIndex >= this.frames.length - 1;
    const delay = isAtLatest ? LATEST_PAUSE_MS : FRAME_STEP_MS;

    this.animTimer = setTimeout(() => {
      if (!this.playing || !this.active) return;
      this.currentIndex = (this.currentIndex + 1) % this.frames.length;
      this.emitCurrent();
      this.scheduleNextFrame();
    }, delay);
  }

  stopAnimation(snapToLatest = true) {
    this.playing = false;
    this.clearAnimTimer();
    if (snapToLatest && this.active && this.frames.length > 0) {
      this.currentIndex = this.frames.length - 1;
      this.emitCurrent();
    }
  }

  clearRefreshTimer() {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  clearAnimTimer() {
    if (this.animTimer) {
      clearTimeout(this.animTimer);
      this.animTimer = null;
    }
  }
}
