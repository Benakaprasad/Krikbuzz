/**
 * Crisp responsive SVG charts using CSS theme variables so BOTH Dark and Light themes
 * have sharp WCAG-friendly contrast: Manhattan (runs per over + wicket dots) and Run-Rate Worm.
 */

export function renderManhattanSvg(oversSummary, maxOvers = 10, teamColor = '#10B981') {
  const width = 560;
  const height = 215;
  const pad = { top: 22, right: 16, bottom: 28, left: 34 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const totalSlots = Math.max(maxOvers, oversSummary.length, 5);
  const maxRuns = Math.max(12, ...oversSummary.map((o) => o.runs), 16);
  const barSlot = plotW / totalSlots;
  const barW = Math.max(12, Math.min(48, barSlot * 0.62));

  const gridLines = [0, 0.25, 0.5, 0.75, 1].map((t) => {
    const val = Math.round(maxRuns * t);
    const y = pad.top + plotH - t * plotH;
    return `
      <line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="var(--grid-line)" stroke-dasharray="3 3" />
      <text x="${pad.left - 7}" y="${y + 4}" text-anchor="end" font-size="10.5" fill="var(--text-muted)">${val}</text>
    `;
  }).join('');

  const bars = oversSummary.map((ov) => {
    const idx = ov.over - 1;
    const x = pad.left + idx * barSlot + (barSlot - barW) / 2;
    const barH = Math.max(4, (ov.runs / maxRuns) * plotH);
    const y = pad.top + plotH - barH;
    const fill = ov.runs >= 11 ? 'var(--violet)' : ov.runs >= 6 ? teamColor : 'var(--sky)';

    const wicketDots = Array.from({ length: Math.min(ov.wickets, 3) }, (_, wi) => {
      const cy = Math.max(pad.top + 5, y - 9 - wi * 10);
      return `<circle cx="${x + barW / 2}" cy="${cy}" r="4.2" fill="var(--crimson)" stroke="var(--bg-card)" stroke-width="1.4" />`;
    }).join('');

    return `
      <g>
        <title>Over ${ov.over}: ${ov.runs} runs, ${ov.wickets} wkt (${ov.bowler || ''})</title>
        <rect x="${x}" y="${y}" width="${barW}" height="${barH}" rx="4" fill="${fill}" opacity="0.93" />
        <text x="${x + barW / 2}" y="${height - 10}" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--text-muted)">${ov.over}</text>
        ${ov.runs > 0 ? `<text x="${x + barW / 2}" y="${Math.max(13, y - 4)}" text-anchor="middle" font-size="9.5" font-weight="700" fill="var(--text)">${ov.runs}</text>` : ''}
        ${wicketDots}
      </g>
    `;
  }).join('');

  return `
    <svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img" aria-label="Manhattan chart of runs per over">
      ${gridLines}
      ${bars}
    </svg>
  `;
}

export function renderWormSvg(snapshot) {
  const width = 560;
  const height = 215;
  const pad = { top: 22, right: 16, bottom: 28, left: 38 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const inn1 = snapshot.innings1.oversSummary;
  const inn2 = snapshot.innings2.oversSummary;
  const maxOvers = Math.max(snapshot.maxOvers, inn1.length, inn2.length, 5);
  const maxRuns = Math.max(
    30,
    ...inn1.map((o) => o.cumulativeRuns),
    ...inn2.map((o) => o.cumulativeRuns),
    snapshot.score.target || 0
  );

  const toX = (over) => pad.left + (over / maxOvers) * plotW;
  const toY = (runs) => pad.top + plotH - (runs / maxRuns) * plotH;

  const buildPath = (list) => {
    if (list.length === 0) return '';
    const pts = [{ x: toX(0), y: toY(0) }, ...list.map((o) => ({ x: toX(o.over), y: toY(o.cumulativeRuns) }))];
    return pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  };

  const gridLines = [0, 0.25, 0.5, 0.75, 1].map((t) => {
    const val = Math.round(maxRuns * t);
    const y = pad.top + plotH - t * plotH;
    return `
      <line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="var(--grid-line)" stroke-dasharray="3 3" />
      <text x="${pad.left - 7}" y="${y + 4}" text-anchor="end" font-size="10.5" fill="var(--text-muted)">${val}</text>
    `;
  }).join('');

  const xLabels = [];
  const step = Math.max(1, Math.floor(maxOvers / 5));
  for (let i = 0; i <= maxOvers; i += step) {
    xLabels.push(`<text x="${toX(i)}" y="${height - 10}" text-anchor="middle" font-size="10.5" fill="var(--text-muted)">${i}</text>`);
  }

  const p1Color = snapshot.teamA.color || '#2563EB';
  const p2Color = 'var(--accent)';
  const p1 = buildPath(inn1);
  const p2 = buildPath(inn2);

  const targetLine = snapshot.score.target
    ? `<line x1="${pad.left}" y1="${toY(snapshot.score.target)}" x2="${width - pad.right}" y2="${toY(snapshot.score.target)}" stroke="var(--amber)" stroke-dasharray="5 4" stroke-width="1.3" opacity="0.7" />
       <text x="${width - pad.right - 2}" y="${Math.max(12, toY(snapshot.score.target) - 4)}" text-anchor="end" font-size="9.5" font-weight="700" fill="var(--amber-text)">Target ${snapshot.score.target}</text>`
    : '';

  const dots = (list, color) => list.filter((o) => o.wickets > 0).map((o) =>
    `<circle cx="${toX(o.over)}" cy="${toY(o.cumulativeRuns)}" r="4.5" fill="var(--crimson)" stroke="${color}" stroke-width="1.6"><title>Over ${o.over}: ${o.wickets} wkt (${o.cumulativeRuns} runs)</title></circle>`
  ).join('');

  return `
    <svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img" aria-label="Worm comparison chart of cumulative runs">
      ${gridLines}
      ${targetLine}
      ${xLabels.join('')}
      ${p1 ? `<path d="${p1}" fill="none" stroke="${p1Color}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" />` : ''}
      ${p2 ? `<path d="${p2}" fill="none" stroke="${p2Color}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" />` : ''}
      ${dots(inn1, p1Color)}
      ${dots(inn2, p2Color)}
    </svg>
  `;
}
