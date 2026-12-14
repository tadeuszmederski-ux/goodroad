// Interactive SVG Weather Profile Chart (Temperature + Precipitation + Wind Gusts + Hazard Zones)

import { SEVERITY_COLORS, formatClock } from '../config.js';

export function renderWeatherChart(containerEl, points, selectedIndex, onSelect) {
  if (!points || points.length < 2) {
    containerEl.innerHTML = '';
    return;
  }

  const W = 410;
  const H = 190;
  const padL = 38;
  const padR = 38;
  const padT = 32;
  const padB = 38;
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
        `<rect x="${x1.toFixed(1)}" y="${padT}" width="${(x2 - x1).toFixed(1)}" height="${plotH}" fill="${SEVERITY_COLORS[sev]}" opacity="0.12" />`
      );
    }
  }

  // Zero-degree frost reference line if within visible temperature range
  let zeroLine = '';
  if (minT <= 0 && maxT >= 0) {
    const y0 = yTemp(0);
    zeroLine = `
      <line x1="${padL}" y1="${y0.toFixed(1)}" x2="${W - padR}" y2="${y0.toFixed(1)}" stroke="#0284c7" stroke-dasharray="4,3" stroke-width="1.2" opacity="0.75" />
      <text x="${padL - 5}" y="${(y0 + 3.5).toFixed(1)}" text-anchor="end" fill="#0284c7" font-size="10" font-weight="800" font-family="JetBrains Mono, monospace">0°</text>
    `;
  }

  // Precipitation bars
  const barW = Math.max(9, Math.min(20, plotW / points.length - 6));
  const bars = points
    .map((p, i) => {
      const pr = p.weather.precipitation || 0;
      if (pr <= 0.05) return '';
      const bh = Math.max(4, hPrecip(pr));
      const x = xAt(i) - barW / 2;
      const y = padT + plotH - bh;
      const fill = p.weather.snowfall > 0.1 ? '#7dd3fc' : '#0ea5e9';
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="${fill}" opacity="0.52" />`;
    })
    .join('');

  // Wind gusts dashed line
  const windPts = points.map((p, i) => `${xAt(i).toFixed(1)},${yWind(p.weather.windGusts || 0).toFixed(1)}`);
  const windPath = `M ${windPts.join(' L ')}`;

  // Temperature line path
  const linePts = points.map((p, i) => `${xAt(i).toFixed(1)},${yTemp(p.weather.temp).toFixed(1)}`);
  const tempPath = `M ${linePts.join(' L ')}`;

  // Points & X-axis labels
  const labelStep = points.length > 7 ? 2 : 1;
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
          <rect x="${(x - 16).toFixed(1)}" y="${padT}" width="32" height="${plotH + 30}" fill="transparent" />
          ${isSel ? `<line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${padT + plotH}" stroke="#0ea5e9" stroke-width="1.6" stroke-dasharray="2,2" />` : ''}
          <circle cx="${x.toFixed(1)}" cy="${yw.toFixed(1)}" r="${isSel ? 3.8 : 2.6}" fill="#0d9488" opacity="0.95" />
          <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${isSel ? 5.8 : 4.2}" fill="${color}" stroke="#0f172a" stroke-width="1.6" />
          ${
            showLabel
              ? `<text x="${x.toFixed(1)}" y="${(y - 8).toFixed(1)}" text-anchor="middle" fill="currentColor" font-size="11" font-weight="800" font-family="JetBrains Mono, monospace">${Math.round(p.weather.temp)}°</text>
                 <text x="${x.toFixed(1)}" y="${H - 18}" text-anchor="middle" fill="currentColor" opacity="0.88" font-size="10.5" font-weight="700" font-family="JetBrains Mono, monospace">${formatClock(p.etaMs)}</text>
                 <text x="${x.toFixed(1)}" y="${H - 5}" text-anchor="middle" fill="currentColor" opacity="0.68" font-size="9.5" font-weight="600">${Math.round(p.distanceM / 1000)} km</text>`
              : ''
          }
        </g>
      `;
    })
    .join('');

  containerEl.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Wykres temperatury, opadów i porywów wiatru wzdłuż trasy">
      <!-- High-Contrast Clear Legend -->
      <g font-size="10.5" font-weight="700" font-family="Inter, sans-serif">
        <line x1="8" y1="12" x2="24" y2="12" stroke="#f59e0b" stroke-width="3" stroke-linecap="round" />
        <text x="29" y="15.5" fill="currentColor">Temp (°C)</text>

        <rect x="114" y="6" width="11" height="11" rx="2.5" fill="#0ea5e9" opacity="0.8" />
        <text x="130" y="15.5" fill="currentColor">Opad (mm)</text>

        <line x1="214" y1="12" x2="232" y2="12" stroke="#0d9488" stroke-width="2.6" stroke-dasharray="4,2" />
        <text x="237" y="15.5" fill="currentColor">Porywy wiatru (km/h)</text>
      </g>

      ${hazardBands.join('')}
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="currentColor" opacity="0.22" stroke-width="1" />
      <line x1="${W - padR}" y1="${padT}" x2="${W - padR}" y2="${padT + plotH}" stroke="currentColor" opacity="0.22" stroke-width="1" />
      <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="currentColor" opacity="0.32" stroke-width="1.2" />

      <!-- Left Axis: Temp (°C) -->
      <text x="${padL - 5}" y="${padT + 7}" text-anchor="end" fill="#d97706" font-size="10.5" font-weight="800" font-family="JetBrains Mono, monospace">${maxT}°</text>
      <text x="${padL - 5}" y="${padT + plotH}" text-anchor="end" fill="#d97706" font-size="10.5" font-weight="800" font-family="JetBrains Mono, monospace">${minT}°</text>

      <!-- Right Axis: Wind gusts (km/h) -->
      <text x="${W - padR + 5}" y="${padT + 7}" text-anchor="start" fill="#0d9488" font-size="10" font-weight="800" font-family="JetBrains Mono, monospace">${maxW}</text>
      <text x="${W - padR + 5}" y="${padT + 18}" text-anchor="start" fill="#0d9488" opacity="0.85" font-size="8.5" font-weight="700" font-family="Inter, sans-serif">km/h</text>
      <text x="${W - padR + 5}" y="${padT + plotH}" text-anchor="start" fill="#0d9488" font-size="10" font-weight="800" font-family="JetBrains Mono, monospace">0</text>

      ${zeroLine}
      ${bars}
      <path d="${windPath}" fill="none" stroke="#0d9488" stroke-width="2.1" stroke-dasharray="5,3" stroke-linejoin="round" opacity="0.9" />
      <path d="${tempPath}" fill="none" stroke="#f59e0b" stroke-width="2.8" stroke-linejoin="round" stroke-linecap="round" />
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
