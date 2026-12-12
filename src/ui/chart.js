// Interactive SVG Weather Profile Chart (Temperature + Precipitation + Wind Gusts + Hazard Zones)

import { SEVERITY_COLORS, formatClock } from '../config.js';

export function renderWeatherChart(containerEl, points, selectedIndex, onSelect) {
  if (!points || points.length < 2) {
    containerEl.innerHTML = '';
    return;
  }

  const W = 400;
  const H = 172;
  const padL = 32;
  const padR = 30;
  const padT = 26;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const temps = points.map((p) => p.weather.temp);
  const precips = points.map((p) => p.weather.precipitation || 0);
  const gusts = points.map((p) => p.weather.windGusts || 0);

  const minT = Math.floor(Math.min(...temps) - 2);
  const maxT = Math.ceil(Math.max(...temps) + 2);
  const rangeT = Math.max(4, maxT - minT);
  const maxP = Math.max(5, ...precips);
  const maxW = Math.max(60, Math.ceil(Math.max(...gusts) / 10) * 10 + 10);

  const xAt = (i) => padL + (i / (points.length - 1)) * plotW;
  const yTemp = (t) => padT + plotH - ((t - minT) / rangeT) * plotH;
  const yWind = (w) => padT + plotH - (w / maxW) * plotH;
  const hPrecip = (p) => (p / maxP) * (plotH * 0.65);

  // Subtle hazard background strips
  const hazardBands = [];
  for (let i = 0; i < points.length - 1; i++) {
    const sev = Math.max(points[i].hazard.severity, points[i + 1].hazard.severity);
    if (sev > 0) {
      const x1 = xAt(i);
      const x2 = xAt(i + 1);
      hazardBands.push(
        `<rect x="${x1.toFixed(1)}" y="${padT}" width="${(x2 - x1).toFixed(1)}" height="${plotH}" fill="${SEVERITY_COLORS[sev]}" opacity="0.11" />`
      );
    }
  }

  // Zero-degree frost reference line if within visible temperature range
  let zeroLine = '';
  if (minT <= 0 && maxT >= 0) {
    const y0 = yTemp(0);
    zeroLine = `
      <line x1="${padL}" y1="${y0.toFixed(1)}" x2="${W - padR}" y2="${y0.toFixed(1)}" stroke="#38bdf8" stroke-dasharray="3,3" stroke-width="1" opacity="0.65" />
      <text x="${padL - 4}" y="${(y0 + 3).toFixed(1)}" text-anchor="end" fill="#38bdf8" font-size="8.5" font-family="JetBrains Mono, monospace">0°</text>
    `;
  }

  // Precipitation bars
  const barW = Math.max(8, Math.min(18, plotW / points.length - 6));
  const bars = points
    .map((p, i) => {
      const pr = p.weather.precipitation || 0;
      if (pr <= 0.05) return '';
      const bh = Math.max(3, hPrecip(pr));
      const x = xAt(i) - barW / 2;
      const y = padT + plotH - bh;
      const fill = p.weather.snowfall > 0.1 ? '#e0f2fe' : '#38bdf8';
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="${fill}" opacity="0.42" />`;
    })
    .join('');

  // Wind gusts dashed line
  const windPts = points.map((p, i) => `${xAt(i).toFixed(1)},${yWind(p.weather.windGusts || 0).toFixed(1)}`);
  const windPath = `M ${windPts.join(' L ')}`;

  // Temperature line path
  const linePts = points.map((p, i) => `${xAt(i).toFixed(1)},${yTemp(p.weather.temp).toFixed(1)}`);
  const tempPath = `M ${linePts.join(' L ')}`;

  // Points & X-axis labels
  const labelStep = points.length > 8 ? 2 : 1;
  const dotsAndLabels = points
    .map((p, i) => {
      const x = xAt(i);
      const y = yTemp(p.weather.temp);
      const yw = yWind(p.weather.windGusts || 0);
      const isSel = i === selectedIndex;
      const color = SEVERITY_COLORS[p.hazard.severity];
      const showLabel = i === 0 || i === points.length - 1 || i % labelStep === 0;

      return `
        <g class="chart-pt" data-idx="${i}" style="cursor:pointer;">
          <rect x="${(x - 14).toFixed(1)}" y="${padT}" width="28" height="${plotH + 26}" fill="transparent" />
          ${isSel ? `<line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${padT + plotH}" stroke="#38bdf8" stroke-width="1.5" stroke-dasharray="2,2" />` : ''}
          <circle cx="${x.toFixed(1)}" cy="${yw.toFixed(1)}" r="${isSel ? 3.5 : 2.3}" fill="#2dd4bf" opacity="0.9" />
          <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${isSel ? 5.5 : 3.8}" fill="${color}" stroke="#0f172a" stroke-width="1.5" />
          ${
            showLabel
              ? `<text x="${x.toFixed(1)}" y="${(y - 7).toFixed(1)}" text-anchor="middle" fill="currentColor" font-size="9.5" font-weight="700" font-family="JetBrains Mono, monospace">${Math.round(p.weather.temp)}°</text>
                 <text x="${x.toFixed(1)}" y="${H - 15}" text-anchor="middle" fill="#94a3b8" font-size="9" font-family="JetBrains Mono, monospace">${formatClock(p.etaMs)}</text>
                 <text x="${x.toFixed(1)}" y="${H - 4}" text-anchor="middle" fill="#64748b" font-size="8">${Math.round(p.distanceM / 1000)}km</text>`
              : ''
          }
        </g>
      `;
    })
    .join('');

  containerEl.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Wykres temperatury, opadów i porywów wiatru wzdłuż trasy">
      <!-- Compact Legend -->
      <g font-size="8.5" font-family="Inter, sans-serif">
        <line x1="${padL}" y1="10" x2="${padL + 14}" y2="10" stroke="#f59e0b" stroke-width="2.4" />
        <text x="${padL + 18}" y="13" fill="#94a3b8">Temp (°C)</text>
        <rect x="${padL + 74}" y="5" width="9" height="9" rx="2" fill="#38bdf8" opacity="0.65" />
        <text x="${padL + 87}" y="13" fill="#94a3b8">Opad</text>
        <line x1="${padL + 125}" y1="10" x2="${padL + 141}" y2="10" stroke="#2dd4bf" stroke-width="2" stroke-dasharray="4,2" />
        <text x="${padL + 145}" y="13" fill="#94a3b8">Porywy wiatru (km/h)</text>
      </g>

      ${hazardBands.join('')}
      <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="rgba(148,163,184,0.28)" stroke-width="1" />

      <!-- Left Axis: Temp -->
      <text x="${padL - 4}" y="${padT + 6}" text-anchor="end" fill="#f59e0b" font-size="8.5" font-family="JetBrains Mono, monospace">${maxT}°</text>
      <text x="${padL - 4}" y="${padT + plotH}" text-anchor="end" fill="#f59e0b" font-size="8.5" font-family="JetBrains Mono, monospace">${minT}°</text>

      <!-- Right Axis: Wind gusts (km/h) -->
      <text x="${W - padR + 4}" y="${padT + 6}" text-anchor="start" fill="#2dd4bf" font-size="8" font-family="JetBrains Mono, monospace">${maxW}</text>
      <text x="${W - padR + 4}" y="${padT + plotH}" text-anchor="start" fill="#2dd4bf" font-size="8" font-family="JetBrains Mono, monospace">0</text>

      ${zeroLine}
      ${bars}
      <path d="${windPath}" fill="none" stroke="#2dd4bf" stroke-width="1.8" stroke-dasharray="4,3" stroke-linejoin="round" opacity="0.88" />
      <path d="${tempPath}" fill="none" stroke="#f59e0b" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" />
      ${dotsAndLabels}
    </svg>
  `;

  containerEl.querySelectorAll('.chart-pt').forEach((g) => {
    g.addEventListener('click', () => {
      const idx = parseInt(g.dataset.idx, 10);
      if (onSelect) onSelect(idx);
    });
  });
}
