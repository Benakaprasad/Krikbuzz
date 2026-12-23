/**
 * Crisp responsive SVG charts: Manhattan (runs per over + wicket dots) and Run-Rate Worm.
 */

export function renderManhattanSvg(oversSummary, maxOvers = 10, teamColor = '#10B981') {
  const width = 560;
  const height = 210;
  const pad = { top: 20, right: 16, bottom: 28, left: 32 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const totalSlots = Math.max(maxOvers, oversSummary.length, 6);
  const maxRuns = Math.max(12, ...oversSummary.map((o) => o.runs), 16);
  const barSlot = plotW / totalSlots;
  const barW = Math.max(10, barSlot * 0.62);

  const gridLines = [0, 0.25, 0.5, 0.75, 1].map((t) => {
    const val = Math.round(maxRuns * t);
    const y = pad.top + plotH - t * plotH;
    return `
      <line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="rgba(148,163,184,0.14)" stroke-dasharray="3 3" />
      <text x="${pad.left - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="#94a3b8">${val}</text>
    `;
  }).join('');

  const bars = oversSummary.map((ov) => {
    const idx = ov.over - 1;
    const x = pad.left + idx * barSlot + (barSlot - barW) / 2;
    const barH = Math.max(3, (ov.runs / maxRuns) * plotH);
    const y = pad.top + plotH - barH;
    const fill = ov.runs >= 11 ? '#A855F7' : ov.runs >= 6 ? teamColor : '#38BDF8';

    const wicketDots = Array.from({ length: Math.min(ov.wickets, 3) }, (_, wi) => {
      const cy = Math.max(pad.top + 5, y - 8 - wi * 10);
      return `<circle cx="${x + barW / 2}" cy="${cy}" r="4" fill="#EF4444" stroke="#070D17" stroke-width="1.2" />`;
    }).join('');

    return `
      <g>
        <title>Over ${ov.over}: ${ov.runs} runs, ${ov.wickets} wkt (${ov.bowler || ''})</title>
        <rect x="${x}" y="${y}" width="${barW}" height="${barH}" rx="4" fill="${fill}" opacity="0.92" />
        <text x="${x + barW / 2}" y="${height - 10}" text-anchor="middle" font-size="10" fill="#94a3b8">${ov.over}</text>
        ${ov.runs > 0 ? `<text x="${x + barW / 2}" y="${Math.max(12, y - 3)}" text-anchor="middle" font-size="9" font-weight="700" fill="#cbd5e1">${ov.runs}</text>` : ''}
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
  const height = 210;
  const pad = { top: 20, right: 16, bottom: 28, left: 36 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const inn1 = snapshot.innings1.oversSummary;
  const inn2 = snapshot.innings2.oversSummary;
  const maxOvers = Math.max(snapshot.maxOvers, inn1.length, inn2.length, 6);
  const maxRuns = Math.max(
    40,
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
      <line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="rgba(148,163,184,0.14)" stroke-dasharray="3 3" />
      <text x="${pad.left - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="#94a3b8">${val}</text>
    `;
  }).join('');

  const xLabels = [];
  for (let i = 0; i <= maxOvers; i += Math.max(1, Math.floor(maxOvers / 5))) {
    xLabels.push(`<text x="${toX(i)}" y="${height - 10}" text-anchor="middle" font-size="10" fill="#94a3b8">${i}</text>`);
  }

  const p1 = buildPath(inn1);
  const p2 = buildPath(inn2);

  const dots = (list, color) => list.filter((o) => o.wickets > 0).map((o) =>
    `<circle cx="${toX(o.over)}" cy="${toY(o.cumulativeRuns)}" r="4.5" fill="#EF4444" stroke="${color}" stroke-width="1.5"><title>Over ${o.over}: ${o.wickets} wkt (${o.cumulativeRuns} runs)</title></circle>`
  ).join('');

  return `
    <svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img" aria-label="Worm comparison chart of cumulative runs">
      ${gridLines}
      ${xLabels.join('')}
      ${p1 ? `<path d="${p1}" fill="none" stroke="${snapshot.teamA.accent || '#60A5FA'}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />` : ''}
      ${p2 ? `<path d="${p2}" fill="none" stroke="#10B981" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />` : ''}
      ${dots(inn1, snapshot.teamA.accent || '#60A5FA')}
      ${dots(inn2, '#10B981')}
    </svg>
  `;
}
