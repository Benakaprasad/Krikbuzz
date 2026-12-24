import { renderManhattanSvg, renderWormSvg } from './charts.js';

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function ballBadgeText(ball) {
  if (ball.isWicket) return 'W';
  if (ball.extraType === 'wide') return ball.extraRuns > 1 ? `${ball.extraRuns}Wd` : 'Wd';
  if (ball.extraType === 'noball') return ball.runs > 0 ? `${ball.runs + 1}Nb` : 'Nb';
  if (ball.extraType === 'bye') return `${ball.extraRuns}B`;
  if (ball.extraType === 'legbye') return `${ball.extraRuns}Lb`;
  return String(ball.runs ?? 0);
}

export function ballBadgeClass(badge) {
  if (badge === 'W') return 'bp-W';
  if (badge === '6') return 'bp-6';
  if (badge === '4') return 'bp-4';
  if (badge === '0') return 'bp-0';
  if (/Wd|Nb|Lb|B/.test(badge)) return 'bp-extra';
  return '';
}

export function formatTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function renderMatchStrip(matches, activeMatchId) {
  if (!matches || matches.length === 0) return '';
  return matches.map((m) => {
    const active = m.id === activeMatchId;
    const modeLabel = m.mode === 'replay' ? 'CLASSIC REPLAY' : 'LIVE SIM';
    const statusChip = m.paused
      ? `<span class="meta-chip chip-amber">PAUSED</span>`
      : m.mode === 'replay'
        ? `<span class="meta-chip chip-sky">${modeLabel}</span>`
        : `<span class="meta-chip chip-emerald">${modeLabel}</span>`;
    const sc = m.score || {};
    const scoreLine = sc.legalBalls > 0 || sc.runs > 0 ? `${sc.battingCode || m.teamA.code} ${sc.runs}/${sc.wickets}` : m.shortTitle;
    const overLine = sc.legalBalls > 0 ? `${sc.overs}/${m.maxOvers} ov` : m.format;

    return `
      <button type="button" class="match-pill ${active ? 'active' : ''}" data-match-id="${escapeHtml(m.id)}" aria-pressed="${active}">
        <div class="mp-left">
          <span class="mp-title">${escapeHtml(m.title)}</span>
          <span class="mp-meta">${statusChip} <span>${escapeHtml(m.venue)}</span></span>
        </div>
        <div class="mp-right tabular-nums">
          <span class="mp-score">${escapeHtml(scoreLine)}</span>
          <span class="mp-overs">${escapeHtml(overLine)}</span>
        </div>
      </button>
    `;
  }).join('');
}

export function renderWinProbBar(snapshot) {
  const wp = snapshot?.winProbability;
  if (!wp) return '';
  const codeA = snapshot.teamA?.code || 'TEAM A';
  const codeB = snapshot.teamB?.code || 'TEAM B';
  const pctA = wp.teamA ?? wp[codeA] ?? 50;
  const pctB = wp.teamB ?? wp[codeB] ?? 50;
  const colorA = snapshot.teamA?.color || '#2563EB';
  const colorB = snapshot.teamB?.color || '#10B981';

  return `
    <div class="winprob-wrap" role="region" aria-label="Statistical win probability">
      <div class="winprob-head tabular-nums">
        <span style="color:${escapeHtml(snapshot.teamA?.accent || colorA)}">${escapeHtml(codeA)} ${pctA}%</span>
        <span class="winprob-sub">${wp.method === 'final-result' ? 'Final Result' : 'Win Probability · Est.'}</span>
        <span style="color:${escapeHtml(snapshot.teamB?.accent || colorB)}">${pctB}% ${escapeHtml(codeB)}</span>
      </div>
      <div class="winprob-track">
        <div class="winprob-fill" style="width:${pctA}%;background:${escapeHtml(colorA)}"></div>
        <div class="winprob-fill" style="width:${pctB}%;background:${escapeHtml(colorB)}"></div>
      </div>
    </div>
  `;
}

export function renderHeroScoreboard(snapshot, lastBall, popLast = false, isPaused = false) {
  if (!snapshot) return '<div class="empty-state">Loading match data…</div>';
  const sc = snapshot.score;
  const battingTeam = snapshot.currentInnings === 2 ? snapshot.teamB : snapshot.teamA;
  const currentInn = snapshot.currentInnings === 2 ? snapshot.innings2 : snapshot.innings1;
  const activeBatters = currentInn.activeBatters || [];
  const currentBowler = currentInn.currentBowler;
  const thisOverBalls = currentInn.currentOver?.balls || currentInn.lastCompletedOver?.balls || [];

  const lastBadge = lastBall ? ballBadgeText(lastBall) : '–';
  const stampClass = lastBadge === 'W' ? 'stamp-W' : lastBadge === '6' ? 'stamp-6' : lastBadge === '4' ? 'stamp-4' : '';
  const stampLabel = lastBall
    ? lastBall.isWicket ? 'Wicket!' : lastBall.runs === 6 ? 'Maximum!' : lastBall.runs === 4 ? 'Boundary!' : `Over ${lastBall.over - 1}.${lastBall.ballInOver}`
    : 'Ready';

  const oppPill = snapshot.currentInnings === 2
    ? `<span class="innings-opp-pill tabular-nums">${escapeHtml(snapshot.teamA.code)} ${snapshot.innings1.runs}/${snapshot.innings1.wickets} (${snapshot.innings1.overs})</span>`
    : `<span class="innings-opp-pill">${escapeHtml(snapshot.format)} · ${snapshot.maxOvers} ov</span>`;

  let chaseBar = '';
  if (snapshot.status === 'completed' && snapshot.result) {
    chaseBar = `<div class="chase-bar completed">Result: ${escapeHtml(snapshot.result)}</div>`;
  } else if (sc.target !== null) {
    chaseBar = `<div class="chase-bar tabular-nums">${escapeHtml(sc.battingCode)} need ${sc.runsNeeded} run${sc.runsNeeded === 1 ? '' : 's'} off ${sc.remainingBalls} ball${sc.remainingBalls === 1 ? '' : 's'} · Target ${sc.target} · RRR ${sc.requiredRunRate ?? '—'}</div>`;
  }

  const battersHtml = activeBatters.length > 0
    ? activeBatters.map((b) => {
        const isStriker = currentInn.striker === b.name;
        return `<span class="crease-item tabular-nums"><strong>${escapeHtml(b.name)}${isStriker ? '<span class="striker-dot">*</span>' : ''}</strong> ${b.runs} (${b.balls})</span>`;
      }).join('')
    : `<span class="crease-item">${escapeHtml(snapshot.toss)}</span>`;

  const bowlerHtml = currentBowler
    ? `<span class="crease-item tabular-nums">Bowler: <strong>${escapeHtml(currentBowler.name)}</strong> ${currentBowler.wickets}/${currentBowler.runs} (${currentBowler.overs})</span>`
    : '';

  const pillsHtml = thisOverBalls.length > 0
    ? thisOverBalls.map((b, idx) => {
        const cls = ballBadgeClass(b.badge);
        const isPop = popLast && idx === thisOverBalls.length - 1 ? 'pop' : '';
        return `<span class="ball-pill ${cls} ${isPop}" title="Ball ${idx + 1}">${escapeHtml(b.badge)}</span>`;
      }).join('')
    : '<span class="meta-chip">Over starting…</span>';

  const commHtml = lastBall
    ? `<div class="spotlight-comm">
        <span class="meta-chip ${lastBall.commentary ? 'chip-emerald' : ''}">${lastBall.commentary ? 'AI' : 'LIVE'}</span>
        <span>${escapeHtml(lastBall.commentary || `${lastBall.batter} vs ${lastBall.bowler} — ${lastBall.shot || 'delivery recorded'}`)}</span>
      </div>`
    : '';

  const modeBadge = snapshot.mode === 'replay'
    ? '<span class="meta-chip chip-sky">CLASSIC REPLAY</span>'
    : '<span class="meta-chip chip-emerald">LIVE SIM</span>';

  return `
    <div class="hero-meta-row">
      <span class="hero-series">${escapeHtml(snapshot.series)} · ${escapeHtml(snapshot.venue)}</span>
      <div class="hero-badges">
        ${sc.isFreeHit ? '<span class="freehit-banner">FREE HIT</span>' : ''}
        ${isPaused ? '<span class="meta-chip chip-amber">PAUSED</span>' : snapshot.status === 'live' ? '<span class="live-tag">Live</span>' : `<span class="meta-chip">${escapeHtml(snapshot.status.toUpperCase())}</span>`}
        ${modeBadge}
        <span class="meta-chip">${escapeHtml(sc.phase || 'Powerplay')}</span>
        <span class="meta-chip tabular-nums">Cycle #${snapshot.cycle}</span>
      </div>
    </div>

    <div class="hero-main">
      <div>
        <div class="team-score-row">
          <span class="team-badge" style="background:${escapeHtml(battingTeam.color)}">${escapeHtml(sc.battingCode)}</span>
          <span class="score-primary tabular-nums">${sc.runs}/${sc.wickets}</span>
          <span class="score-overs tabular-nums">(${sc.overs} ov)</span>
          ${oppPill}
        </div>
        <div class="score-stats-strip tabular-nums">
          <span>CRR <strong>${sc.runRate.toFixed(2)}</strong></span>
          <span>4s <strong>${sc.fours}</strong></span>
          <span>6s <strong>${sc.sixes}</strong></span>
          <span>Extras <strong>${sc.extras}</strong></span>
          <span>P'ship <strong>${currentInn.currentPartnership.runs}(${currentInn.currentPartnership.balls})</strong></span>
        </div>
      </div>

      <div class="event-stamp ${stampClass}">
        <div class="event-stamp-value tabular-nums">${escapeHtml(lastBadge)}</div>
        <div class="event-stamp-label">${escapeHtml(stampLabel)}</div>
      </div>
    </div>

    ${chaseBar}
    ${renderWinProbBar(snapshot)}

    <div class="hero-footer">
      <div class="crease-row">${battersHtml}${bowlerHtml}</div>
      <div class="this-over-wrap">
        <span class="this-over-label">This over</span>
        ${pillsHtml}
      </div>
    </div>
    ${commHtml}
  `;
}

export function renderSummaries(summaries) {
  if (!summaries || summaries.length === 0) return '';
  return summaries.map((s) => `
    <article class="summary-card">
      <span class="meta-chip chip-emerald">✦ Innings ${s.innings} AI Summary · 3 Highlights</span>
      <h3 class="summary-headline">${escapeHtml(s.headline)}</h3>
      <ul class="summary-list">
        ${(s.highlights || []).map((h) => `<li>${escapeHtml(h)}</li>`).join('')}
      </ul>
    </article>
  `).join('');
}

export function renderBallFeed(balls) {
  if (!balls || balls.length === 0) {
    return '<div class="empty-state">Waiting for the first delivery…</div>';
  }
  const ordered = [...balls].sort((a, b) => b.seq - a.seq);
  return ordered.map((b, idx) => {
    const badge = ballBadgeText(b);
    const bpCls = ballBadgeClass(badge);
    const cardCls = badge === 'W' ? 'bc-W' : badge === '6' ? 'bc-6' : badge === '4' ? 'bc-4' : '';
    const commText = b.commentary
      ? `<p class="ball-comm comm-ready">${escapeHtml(b.commentary)}</p>`
      : `<p class="ball-comm ball-comm-pending">${escapeHtml(b.shot || 'Generating AI commentary…')}</p>`;
    const sourceTag = b.commentarySource && b.commentarySource.startsWith('llm:')
      ? `<span class="meta-chip chip-emerald">${escapeHtml(b.commentarySource)}</span>`
      : '';

    return `
      <article class="ball-card ${cardCls} ${idx === 0 ? 'bc-new' : ''}" data-seq="${b.seq}">
        <div class="ball-card-meta">
          <span class="ball-pill ${bpCls}">${escapeHtml(badge)}</span>
          <span class="ball-over-num">I${b.innings} · ${b.over - 1}.${b.ballInOver}</span>
        </div>
        <div>
          <div class="ball-card-title">
            <span>${escapeHtml(b.bowler)} to ${escapeHtml(b.batter)}</span>
            <span class="ball-seq">#${b.seq} ${sourceTag}</span>
          </div>
          ${commText}
        </div>
      </article>
    `;
  }).join('');
}

function renderInningsCard(title, team, inn) {
  if (!inn || inn.batters.length === 0) {
    return `<div class="card-box"><strong>${escapeHtml(title)}</strong><p class="empty-state" style="margin-top:0.5rem">Innings yet to start.</p></div>`;
  }

  const batterRows = inn.batters.map((b) => `
    <tr>
      <td>
        <span class="batter-name">${escapeHtml(b.name)}${!b.isOut ? ' *' : ''}</span>
        <span class="batter-dismissal">${escapeHtml(b.dismissal)}</span>
      </td>
      <td class="num"><strong>${b.runs}</strong></td>
      <td class="num">${b.balls}</td>
      <td class="num">${b.fours}</td>
      <td class="num">${b.sixes}</td>
      <td class="num">${b.strikeRate.toFixed(1)}</td>
    </tr>
  `).join('');

  const bowlerRows = inn.bowlers.map((bw) => `
    <tr>
      <td><strong>${escapeHtml(bw.name)}</strong></td>
      <td class="num">${bw.overs}</td>
      <td class="num">${bw.maidens}</td>
      <td class="num">${bw.runs}</td>
      <td class="num"><strong>${bw.wickets}</strong></td>
      <td class="num">${bw.economy.toFixed(2)}</td>
    </tr>
  `).join('');

  const fowHtml = inn.fallOfWickets.length > 0
    ? `<div class="fow-list"><strong>Fall of wickets:</strong> ${inn.fallOfWickets.map((f) => `<span class="fow-chip tabular-nums">${f.wicket}-${f.runs} (${escapeHtml(f.batter)}, ${f.overs})</span>`).join('')}</div>`
    : '';

  return `
    <div class="card-box">
      <div class="card-box-header">
        <strong>${escapeHtml(title)} — ${escapeHtml(team.name)}</strong>
        <span class="meta-chip chip-emerald tabular-nums">${inn.runs}/${inn.wickets} (${inn.overs})</span>
      </div>
      <div class="table-scroll">
        <table class="stats-table">
          <thead><tr><th>Batter</th><th class="num">R</th><th class="num">B</th><th class="num">4s</th><th class="num">6s</th><th class="num">SR</th></tr></thead>
          <tbody>${batterRows}</tbody>
        </table>
      </div>
      <div class="score-stats-strip tabular-nums" style="margin:0.55rem 0">
        <span>Extras: <strong>${inn.extras.total}</strong> (wd ${inn.extras.wides}, nb ${inn.extras.noballs}, b ${inn.extras.byes}, lb ${inn.extras.legbyes})</span>
      </div>
      <div class="table-scroll" style="margin-top:0.55rem">
        <table class="stats-table">
          <thead><tr><th>Bowler</th><th class="num">O</th><th class="num">M</th><th class="num">R</th><th class="num">W</th><th class="num">Econ</th></tr></thead>
          <tbody>${bowlerRows}</tbody>
        </table>
      </div>
      ${fowHtml}
    </div>
  `;
}

export function renderScorecard(snapshot) {
  if (!snapshot) return '<div class="empty-state">No scorecard data yet.</div>';
  const cards = [];
  if (snapshot.currentInnings === 2) {
    cards.push(renderInningsCard('2nd Innings', snapshot.teamB, snapshot.innings2));
    cards.push(renderInningsCard('1st Innings', snapshot.teamA, snapshot.innings1));
  } else {
    cards.push(renderInningsCard('1st Innings', snapshot.teamA, snapshot.innings1));
    cards.push(renderInningsCard('2nd Innings', snapshot.teamB, snapshot.innings2));
  }
  return cards.join('');
}

export function renderCharts(snapshot) {
  if (!snapshot) return '<div class="empty-state">No chart data yet.</div>';
  const currentInn = snapshot.currentInnings === 2 ? snapshot.innings2 : snapshot.innings1;
  const activeColor = snapshot.currentInnings === 2 ? 'var(--accent)' : (snapshot.teamA.color || '#2563EB');

  return `
    <div class="card-box">
      <div class="card-box-header">
        <strong>Win Probability (Statistical Model)</strong>
        <span class="meta-chip">${escapeHtml(snapshot.winProbability?.method || 'logistic-resource-model')}</span>
      </div>
      ${renderWinProbBar(snapshot)}
      <p style="font-size:0.78rem;color:var(--text-muted);margin:0.55rem 0 0">Computed transparently from stored balls only (overs, wickets in hand, CRR vs RRR/par) — zero hallucinated stats.</p>
    </div>

    <div class="card-box">
      <div class="card-box-header">
        <strong>Manhattan — Runs per Over (Innings ${snapshot.currentInnings})</strong>
        <span class="meta-chip">${escapeHtml(snapshot.score.battingCode)}</span>
      </div>
      ${currentInn.oversSummary.length > 0 ? renderManhattanSvg(currentInn.oversSummary, snapshot.maxOvers, activeColor) : '<div class="empty-state">Waiting for over data…</div>'}
      <div class="chart-legend">
        <span><span class="legend-dot" style="background:var(--sky)"></span>0–5</span>
        <span><span class="legend-dot" style="background:${activeColor}"></span>6–10</span>
        <span><span class="legend-dot" style="background:var(--violet)"></span>11+</span>
        <span><span class="legend-dot" style="background:var(--crimson)"></span>Wicket</span>
      </div>
    </div>

    <div class="card-box">
      <div class="card-box-header">
        <strong>Run-Rate Worm Comparison</strong>
        <span class="meta-chip">Cumulative</span>
      </div>
      ${renderWormSvg(snapshot)}
      <div class="chart-legend">
        <span><span class="legend-dot" style="background:${escapeHtml(snapshot.teamA.color || '#2563EB')}"></span>${escapeHtml(snapshot.teamA.code)}</span>
        <span><span class="legend-dot" style="background:var(--accent)"></span>${escapeHtml(snapshot.teamB.code)}</span>
        <span><span class="legend-dot" style="background:var(--crimson)"></span>Wicket</span>
      </div>
    </div>
  `;
}

export function renderPredictionsPanel({ snapshot, user, myPredictions, leaderboard, selectedBucket, feedback }) {
  const next = snapshot?.nextPredictableOver;
  const existingForNext = next && myPredictions
    ? myPredictions.find((p) => p.cycle === snapshot.cycle && p.innings === next.innings && p.over === next.over)
    : null;

  let pickerHtml = '';
  if (!next) {
    pickerHtml = '<div class="empty-state">No upcoming overs open for prediction right now.</div>';
  } else if (!user) {
    pickerHtml = `
      <p style="font-size:0.84rem;color:var(--text-muted);margin:0.35rem 0 0.7rem">
        Sign in to predict runs for <strong>Innings ${next.innings}, Over ${next.over}</strong>. Exact bucket = <strong>10 pts</strong>, adjacent = <strong>3 pts</strong>!
      </p>
      <button type="button" class="primary-btn" id="btn-pred-signin">Sign in to predict</button>
    `;
  } else if (existingForNext) {
    pickerHtml = `
      <div class="inline-feedback ok">
        Locked in <strong>${escapeHtml(existingForNext.bucket)}</strong> runs for Innings ${next.innings}, Over ${next.over}. Results score automatically when the over ends!
      </div>
    `;
  } else {
    const buckets = [
      { id: '0-5', hint: 'Tight over' },
      { id: '6-10', hint: 'Steady flow' },
      { id: '11+', hint: 'Big over!' },
    ];
    pickerHtml = `
      <p style="font-size:0.84rem;color:var(--text-muted);margin:0.25rem 0">
        How many runs in <strong>Innings ${next.innings}, Over ${next.over}</strong>? Locks the moment the over begins.
      </p>
      <div class="bucket-grid" role="group" aria-label="Select runs bucket">
        ${buckets.map((b) => `
          <button type="button" class="bucket-btn ${selectedBucket === b.id ? 'selected' : ''}" data-bucket="${b.id}">
            <span class="bucket-label">${b.id}</span>
            <span class="bucket-hint">${b.hint}</span>
          </button>
        `).join('')}
      </div>
      <button type="button" class="primary-btn full-width" id="btn-submit-prediction" ${selectedBucket ? '' : 'disabled'}>
        ${selectedBucket ? `Lock prediction: ${selectedBucket} runs` : 'Choose a bucket'}
      </button>
    `;
  }

  const feedbackHtml = feedback
    ? `<div class="inline-feedback ${feedback.ok ? 'ok' : ''}" style="margin-top:0.55rem">${escapeHtml(feedback.text)}</div>`
    : '';

  const historyHtml = user && myPredictions.length > 0
    ? `<div class="card-box">
        <div class="card-box-header"><strong>Your Predictions</strong><span class="meta-chip">${myPredictions.length}</span></div>
        <div class="pred-list">
          ${myPredictions.slice(0, 8).map((p) => {
            const cls = p.status === 'exact' ? 'chip-emerald' : p.status === 'adjacent' ? 'chip-amber' : p.status === 'missed' ? 'chip-crimson' : '';
            const label = p.status === 'pending' ? 'Pending' : `${p.status.toUpperCase()} +${p.points} (${p.actualRuns}r)`;
            return `<div class="pred-row tabular-nums"><span>I${p.innings} · Ov ${p.over} — <strong>${escapeHtml(p.bucket)}</strong></span><span class="meta-chip ${cls}">${escapeHtml(label)}</span></div>`;
          }).join('')}
        </div>
      </div>`
    : '';

  const lbRows = leaderboard.length > 0
    ? leaderboard.map((row) => `
        <div class="lb-row ${user && row.userId === user.id ? 'is-me' : ''}">
          <span class="lb-rank rank-${row.rank}">#${row.rank}</span>
          <div>
            <strong>${escapeHtml(row.name)}</strong>
            <span class="batter-dismissal tabular-nums">${row.exactHits} exact · ${row.adjacentHits} adjacent · ${row.totalPredictions} picks</span>
          </div>
          <span class="lb-pts">${row.points} pts</span>
        </div>
      `).join('')
    : '<div class="empty-state">No scored predictions yet — be the first on the board!</div>';

  return `
    <div class="card-box">
      <div class="card-box-header">
        <strong>Over Prediction Challenge</strong>
        <span class="meta-chip chip-emerald">10 exact · 3 adjacent</span>
      </div>
      ${pickerHtml}
      ${feedbackHtml}
    </div>
    ${historyHtml}
    <div class="card-box">
      <div class="card-box-header">
        <strong>Live Leaderboard</strong>
        <span class="meta-chip">${leaderboard.length} fan${leaderboard.length === 1 ? '' : 's'}</span>
      </div>
      ${lbRows}
    </div>
  `;
}

export function renderAdminPanel(metrics, activeMatchId = 'demo', snapshot = null) {
  const ws = metrics?.ws || {};
  const ai = metrics?.ai || {};
  const sim = metrics?.simulator || {};
  const isReplay = snapshot?.mode === 'replay';
  const curInterval = sim.intervalMs || 2500;

  return `
    <div class="card-box">
      <div class="card-box-header">
        <strong>Match Director — ${escapeHtml(snapshot?.shortTitle || activeMatchId)}</strong>
        <span class="meta-chip ${sim.paused ? 'chip-amber' : 'chip-emerald'}">${sim.paused ? 'PAUSED' : isReplay ? 'REPLAY PLAYING' : 'AUTO-SIM ON'}</span>
      </div>
      <p style="font-size:0.82rem;color:var(--text-muted);margin:0 0 0.5rem">
        ${isReplay
          ? 'Step through the curated IND vs AUS 5-over thriller ball-by-ball, or press Resume to auto-play the chase.'
          : 'Pause/resume the live simulator, change pace, or inject deliveries to verify real-time fan-out, Free Hits, predictions scoring, and wicket alerts.'}
      </p>
      <div class="admin-grid">
        <button type="button" class="primary-btn btn-sm" data-sim-event="">${isReplay ? 'Play Next Ball' : 'Next Ball'}</button>
        <button type="button" class="ghost-btn btn-sm" id="btn-sim-toggle">${sim.paused ? (isReplay ? 'Resume Replay' : 'Resume Auto-Sim') : (isReplay ? 'Pause Replay' : 'Pause Auto-Sim')}</button>
        <button type="button" class="ghost-btn btn-sm" id="btn-sim-reset">${isReplay ? 'Restart Replay' : 'Start Fresh Cycle'}</button>
      </div>
      <div class="admin-grid" style="margin-top:0.55rem">
        <button type="button" class="ghost-btn btn-sm" data-sim-event="four">Hit FOUR (4)</button>
        <button type="button" class="ghost-btn btn-sm" data-sim-event="six">Hit SIX (6)</button>
        <button type="button" class="danger-btn btn-sm" data-sim-event="wicket">Take WICKET</button>
        <button type="button" class="ghost-btn btn-sm" data-sim-event="wide">Bowl Wide</button>
        <button type="button" class="ghost-btn btn-sm" data-sim-event="noball">No-ball (Free Hit)</button>
        <button type="button" class="ghost-btn btn-sm" data-sim-event="dot">Dot Ball</button>
      </div>
      <div class="speed-row">
        <span>Auto-pace:</span>
        <button type="button" class="ghost-btn btn-xs ${curInterval <= 1000 ? 'active' : ''}" data-sim-speed="1000">1s Fast</button>
        <button type="button" class="ghost-btn btn-xs ${curInterval === 2500 ? 'active' : ''}" data-sim-speed="2500">2.5s Normal</button>
        <button type="button" class="ghost-btn btn-xs ${curInterval >= 5000 ? 'active' : ''}" data-sim-speed="5000">5s Relaxed</button>
      </div>
    </div>

    <div class="card-box">
      <div class="card-box-header">
        <strong>Live Telemetry</strong>
        <span class="meta-chip">${escapeHtml(metrics?.instanceId || '—')}</span>
      </div>
      <div class="metric-grid">
        <div class="metric-box"><div class="metric-val">${ws.connections ?? 0}</div><div class="metric-lbl">WS Clients</div></div>
        <div class="metric-box"><div class="metric-val">${ws.p95FanoutMs ?? 0}ms</div><div class="metric-lbl">P95 Fan-Out</div></div>
        <div class="metric-box"><div class="metric-val">${escapeHtml(ws.bus?.mode || 'memory')}</div><div class="metric-lbl">Pub/Sub Bus</div></div>
        <div class="metric-box"><div class="metric-val">${escapeHtml(ai.provider || '—')}</div><div class="metric-lbl">AI Engine</div></div>
        <div class="metric-box"><div class="metric-val">${ai.queueDepth ?? 0}</div><div class="metric-lbl">AI Queue</div></div>
        <div class="metric-box"><div class="metric-val">${ai.hallucinationsBlocked ?? 0}</div><div class="metric-lbl">Stats Blocked</div></div>
      </div>
    </div>
  `;
}

export function renderChatMessages(messages) {
  if (!messages || messages.length === 0) {
    return '<div class="empty-state">No messages yet. Say hello!</div>';
  }
  return messages.map((m) => `
    <div class="chat-msg">
      <div class="chat-msg-head">
        <span class="chat-author ${m.userRole === 'admin' ? 'role-admin' : ''}">${escapeHtml(m.userName)}${m.userRole === 'admin' ? ' · DIR' : ''}</span>
        <span class="chat-time tabular-nums">${formatTime(m.timestamp)}</span>
      </div>
      <p class="chat-text">${escapeHtml(m.text)}</p>
    </div>
  `).join('');
}

export function renderAskHistory(items) {
  if (!items || items.length === 0) {
    return '<div class="empty-state" style="padding:0.9rem">Ask any stat — grounded strictly in stored ball data.</div>';
  }
  return items.map((item) => `
    <div class="qa-item ${item.refused ? 'qa-refused' : ''}">
      <div class="qa-q">${escapeHtml(item.question)}</div>
      <p class="qa-a">${escapeHtml(item.answer)}</p>
      <div class="qa-meta">
        <span>${item.refused ? 'REFUSED (OUT OF SCOPE)' : 'GROUNDED'}</span>
        <span>${escapeHtml(item.engine || '')}</span>
        ${item.sources?.length ? `<span>src: ${escapeHtml(item.sources.join(', '))}</span>` : ''}
      </div>
    </div>
  `).join('');
}
