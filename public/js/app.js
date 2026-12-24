import { apiFetch, getStoredToken, getStoredUser, saveAuth, clearAuth, saveOfflineSnapshot, loadOfflineSnapshot } from './api.js';
import { MatchStreamClient } from './ws.js';
import { isVoiceSupported, startVoiceRecognition, speakAnswer } from './voice.js';
import { playCue, requestWicketAlertsPermission, showWicketNotification } from './notifications.js';
import {
  renderMatchStrip,
  renderHeroScoreboard,
  renderSummaries,
  renderBallFeed,
  renderScorecard,
  renderCharts,
  renderPredictionsPanel,
  renderAdminPanel,
  renderChatMessages,
  renderAskHistory,
} from './render.js';

const state = {
  matchId: 'demo',
  matches: [],
  snapshot: null,
  balls: [],
  summaries: [],
  chat: [],
  leaderboard: [],
  myPredictions: [],
  askHistory: [],
  metrics: null,
  user: getStoredUser(),
  activeTab: 'live',
  selectedBucket: null,
  predFeedback: null,
  alertsEnabled: false,
  soundEnabled: false,
  ttsEnabled: false,
  authMode: 'login',
  deferredInstallPrompt: null,
  recognition: null,
  wsStatus: 'connecting',
  latencyMs: null,
  switchToken: 0,
  dropTestTimer: null,
  dropTestSeqs: [],
  dropTestActive: false,
  dropTestFromSeq: null,
};

const $ = (id) => document.getElementById(id);

function showToast(message, variant = '') {
  const container = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${variant ? `toast-${variant}` : ''}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

function announce(text, assertive = false) {
  const target = $(assertive ? 'sr-assertive' : 'sr-polite');
  if (!target) return;
  target.textContent = '';
  requestAnimationFrame(() => { target.textContent = text; });
}

function setBanner(text, { showRetry = false } = {}) {
  const banner = $('status-banner');
  const retryBtn = $('status-banner-retry');
  if (!text) {
    banner.hidden = true;
    return;
  }
  $('status-banner-text').textContent = text;
  if (retryBtn) retryBtn.hidden = !showRetry;
  banner.hidden = false;
}

function updateConnPill(status, meta = {}) {
  state.wsStatus = status;
  if (meta.latencyMs !== undefined) state.latencyMs = meta.latencyMs;
  const pill = $('conn-pill');
  const label = $('conn-label');
  pill.className = `conn-pill conn-${status}`;
  if (status === 'live') {
    label.textContent = state.latencyMs ? `Live · ${state.latencyMs}ms` : 'Live';
  } else if (status === 'reconnecting') {
    label.textContent = meta.attempt ? `Reconnecting (${meta.attempt})` : 'Reconnecting';
  } else if (status === 'offline') {
    label.textContent = 'Offline';
  } else {
    label.textContent = 'Connecting';
  }
}

function updateAuthUI() {
  const btn = $('btn-auth');
  const adminTab = $('tab-admin');
  const mobileAdminBtn = $('btn-mobile-admin');
  if (state.user) {
    btn.textContent = state.user.name.split(' ')[0];
    btn.classList.add('signed-in');
    adminTab.hidden = state.user.role !== 'admin';
    if (mobileAdminBtn) mobileAdminBtn.hidden = state.user.role !== 'admin';
  } else {
    btn.textContent = 'Sign in';
    btn.classList.remove('signed-in');
    adminTab.hidden = true;
    if (mobileAdminBtn) mobileAdminBtn.hidden = true;
    if (state.activeTab === 'admin') switchTab('live');
  }
}

function switchTab(tabName) {
  state.activeTab = tabName;
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    const active = panel.id === `panel-${tabName}`;
    panel.hidden = !active;
    panel.classList.toggle('active', active);
  });

  // Update mobile view mode
  document.body.dataset.mobileView = tabName;
  document.querySelectorAll('.mnav-btn, .msub-btn[data-mtab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mtab === tabName);
  });

  if (tabName === 'predict') loadPredictionsAndLeaderboard();
  if (tabName === 'admin' && state.user?.role === 'admin') loadAdminMetrics();
}

function flashHero(type) {
  const hero = $('hero-scoreboard');
  hero.classList.remove('flash-four', 'flash-six', 'flash-wicket');
  void hero.offsetWidth;
  if (type === 'W') hero.classList.add('flash-wicket');
  else if (type === '6') hero.classList.add('flash-six');
  else if (type === '4') hero.classList.add('flash-four');
  setTimeout(() => hero.classList.remove('flash-four', 'flash-six', 'flash-wicket'), 1100);
}

function renderMatchBar() {
  const strip = $('match-strip');
  if (!strip) return;
  const existingButtons = strip.querySelectorAll('.match-pill');
  const canPatchInPlace = existingButtons.length === state.matches.length && state.matches.length > 0;

  if (canPatchInPlace) {
    state.matches.forEach((m, idx) => {
      const btn = existingButtons[idx];
      if (!btn || btn.dataset.matchId !== m.id) return;
      const active = m.id === state.matchId;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
      const sc = m.score || {};
      const scoreLine = sc.legalBalls > 0 || sc.runs > 0 ? `${sc.battingCode || m.teamA.code} ${sc.runs}/${sc.wickets}` : m.shortTitle;
      const overLine = sc.legalBalls > 0 ? `${sc.overs}/${m.maxOvers} ov` : m.format;
      const scoreEl = btn.querySelector('.mp-score');
      const oversEl = btn.querySelector('.mp-overs');
      if (scoreEl && scoreEl.textContent !== scoreLine) scoreEl.textContent = scoreLine;
      if (oversEl && oversEl.textContent !== overLine) oversEl.textContent = overLine;
    });
    return;
  }

  strip.innerHTML = renderMatchStrip(state.matches, state.matchId);
  strip.querySelectorAll('.match-pill').forEach((btn) => {
    btn.addEventListener('click', () => switchMatch(btn.dataset.matchId));
  });
}

async function switchMatch(newId) {
  if (!newId || newId === state.matchId) return;
  const myToken = ++state.switchToken;
  cancelDropTest();
  if (snapshotRefreshTimer) {
    clearTimeout(snapshotRefreshTimer);
    snapshotRefreshTimer = null;
  }
  state.matchId = newId;
  state.snapshot = null;
  state.balls = [];
  state.summaries = [];
  state.chat = [];
  state.askHistory = [];
  state.predFeedback = null;
  state.selectedBucket = null;
  stream.disconnect();
  renderMatchBar();
  renderAsk();
  renderChat();
  $('hero-scoreboard').innerHTML = '<div class="skeleton-hero"><div class="skel skel-sm"></div><div class="skel skel-lg"></div><div class="skel skel-md"></div></div>';
  await Promise.all([loadMatch(newId, myToken), loadChat(myToken), loadPredictionsAndLeaderboard(myToken)]);
  if (myToken !== state.switchToken || state.matchId !== newId) return;
  if (state.user?.role === 'admin') await loadAdminMetrics(myToken);
  if (myToken !== state.switchToken || state.matchId !== newId) return;
  stream.switchMatch(newId);
}

function renderAll({ popLast = false, forcePredict = false } = {}) {
  if (state.snapshot && state.snapshot.matchId && state.snapshot.matchId !== state.matchId) {
    return;
  }
  const activeMeta = state.matches.find((m) => m.id === state.matchId);
  const isPaused = state.metrics?.simulator?.matchId === state.matchId
    ? Boolean(state.metrics?.simulator?.paused)
    : Boolean(activeMeta?.paused);
  const scopedBalls = state.balls.filter((b) => !b.matchId || b.matchId === state.matchId);
  const lastBall = scopedBalls.length > 0 ? [...scopedBalls].sort((a, b) => b.seq - a.seq)[0] : null;
  $('hero-scoreboard').innerHTML = renderHeroScoreboard(state.snapshot, lastBall, popLast, isPaused);
  const miniBar = $('mobile-mini-score');
  if (miniBar && state.snapshot?.score) {
    const sc = state.snapshot.score;
    miniBar.textContent = `${sc.battingCode} ${sc.runs}/${sc.wickets} (${sc.overs} ov) · CRR ${sc.runRate.toFixed(2)}  ${sc.isFreeHit ? '· FREE HIT' : '· Live ↑'}`;
    miniBar.hidden = false;
  }
  $('seq-badge').textContent = `SEQ #${lastBall ? lastBall.seq : (state.snapshot?.lastSeq || 0)}`;
  $('summaries-container').innerHTML = renderSummaries(state.summaries);
  $('ball-feed').innerHTML = renderBallFeed(scopedBalls);
  $('scorecard-container').innerHTML = renderScorecard(state.snapshot);
  $('charts-container').innerHTML = renderCharts(state.snapshot);
  // Avoid clobbering user bucket selection mid-click while on Predict tab
  if (forcePredict || state.activeTab !== 'predict' || !$('btn-submit-prediction')) {
    renderPredictView();
  }
  if (activeMeta && state.snapshot?.score) {
    activeMeta.score = state.snapshot.score;
    activeMeta.paused = isPaused;
    renderMatchBar();
  }
}

function renderPredictView() {
  $('predict-container').innerHTML = renderPredictionsPanel({
    snapshot: state.snapshot,
    user: state.user,
    myPredictions: state.myPredictions,
    leaderboard: state.leaderboard,
    selectedBucket: state.selectedBucket,
    feedback: state.predFeedback,
  });

  const signInBtn = $('btn-pred-signin');
  if (signInBtn) signInBtn.addEventListener('click', () => openAuthDialog('login'));

  document.querySelectorAll('.bucket-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedBucket = btn.dataset.bucket;
      state.predFeedback = null;
      renderPredictView();
    });
  });

  const submitBtn = $('btn-submit-prediction');
  if (submitBtn) {
    submitBtn.addEventListener('click', submitPrediction);
  }
}

function renderAdminView() {
  if (state.user?.role !== 'admin') return;
  $('admin-container').innerHTML = renderAdminPanel(state.metrics, state.matchId, state.snapshot);

  document.querySelectorAll('[data-sim-event]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        btn.disabled = true;
        const event = btn.dataset.simEvent || undefined;
        await apiFetch(`/api/matches/${encodeURIComponent(state.matchId)}/simulate`, {
          method: 'POST',
          body: event ? { event } : {},
        });
        showToast(event ? `Simulated ${event}!` : 'Delivered next ball', 'ok');
        loadAdminMetrics();
      } catch (err) {
        showToast(err.message, 'wicket');
      } finally {
        btn.disabled = false;
      }
    });
  });

  document.querySelectorAll('[data-sim-speed]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const intervalMs = Number(btn.dataset.simSpeed);
        await apiFetch(`/api/admin/matches/${encodeURIComponent(state.matchId)}/simulator`, {
          method: 'POST',
          body: { intervalMs },
        });
        showToast(`Pace set to ${(intervalMs / 1000).toFixed(1)}s`, 'ok');
        await loadAdminMetrics();
      } catch (err) {
        showToast(err.message, 'wicket');
      }
    });
  });

  const toggleBtn = $('btn-sim-toggle');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', async () => {
      try {
        const nextPaused = !state.metrics?.simulator?.paused;
        await apiFetch(`/api/admin/matches/${encodeURIComponent(state.matchId)}/simulator`, {
          method: 'POST',
          body: { paused: nextPaused },
        });
        const meta = state.matches.find((m) => m.id === state.matchId);
        if (meta) meta.paused = nextPaused;
        await loadAdminMetrics();
        renderAll();
        showToast(nextPaused ? 'Match stream paused' : 'Match stream resumed', 'ok');
      } catch (err) {
        showToast(err.message, 'wicket');
      }
    });
  }

  const resetBtn = $('btn-sim-reset');
  if (resetBtn) {
    resetBtn.addEventListener('click', async () => {
      try {
        await apiFetch(`/api/admin/matches/${encodeURIComponent(state.matchId)}/simulator`, {
          method: 'POST',
          body: { reset: true },
        });
        showToast('Fresh match cycle started!', 'ok');
        await loadMatch(state.matchId);
      } catch (err) {
        showToast(err.message, 'wicket');
      }
    });
  }
}

function renderChat() {
  const box = $('chat-messages');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 90;
  box.innerHTML = renderChatMessages(state.chat);
  if (nearBottom) box.scrollTop = box.scrollHeight;
}

function renderAsk() {
  const box = $('ask-history');
  box.innerHTML = renderAskHistory(state.askHistory);
  box.scrollTop = 0;
}

async function loadMatchesList() {
  try {
    const [matchRes, healthRes] = await Promise.all([
      apiFetch('/api/matches'),
      apiFetch('/api/health').catch(() => null),
    ]);
    state.matches = matchRes.matches || [];
    renderMatchBar();

    const aiChip = $('ai-mode-chip');
    if (aiChip && healthRes) {
      if (healthRes.llmConfigured) {
        aiChip.textContent = `LLM: ${healthRes.ai}`;
        aiChip.className = 'meta-chip chip-emerald';
      } else {
        aiChip.textContent = 'SQL Grounded';
        aiChip.className = 'meta-chip chip-sky';
      }
    }
  } catch {
    // offline fallback keeps cached strip
  }
}

async function loadMatch(matchId, token = state.switchToken) {
  try {
    const data = await apiFetch(`/api/matches/${encodeURIComponent(matchId)}`);
    if (token !== state.switchToken || state.matchId !== matchId) return;
    if (data.match?.matchId && data.match.matchId !== matchId) return;
    state.snapshot = data.match;
    state.balls = (data.recentBalls || []).filter((b) => !b.matchId || b.matchId === matchId);
    state.summaries = data.summaries || [];
    saveOfflineSnapshot(matchId, data);
    setBanner('');
    if (data.match?.lastSeq) stream.setLastSeq(data.match.lastSeq);
    renderAll();
  } catch (err) {
    if (token !== state.switchToken || state.matchId !== matchId) return;
    const cached = loadOfflineSnapshot(matchId);
    if (cached?.payload?.match) {
      state.snapshot = cached.payload.match;
      state.balls = cached.payload.recentBalls || [];
      state.summaries = cached.payload.summaries || [];
      const savedTime = new Date(cached.savedAt).toLocaleTimeString();
      setBanner(`Offline mode — showing cached scorecard from ${savedTime}`, { showRetry: true });
      renderAll();
    } else {
      setBanner(`Unable to load match data: ${err.message}`, { showRetry: true });
    }
  }
}

async function loadChat(token = state.switchToken) {
  const targetMatchId = state.matchId;
  try {
    const data = await apiFetch(`/api/matches/${encodeURIComponent(targetMatchId)}/chat?limit=50`);
    if (token !== state.switchToken || state.matchId !== targetMatchId) return;
    state.chat = data.messages || [];
    renderChat();
  } catch {
    // offline
  }
}

async function loadPredictionsAndLeaderboard(token = state.switchToken) {
  const targetMatchId = state.matchId;
  try {
    const lbData = await apiFetch(`/api/matches/${encodeURIComponent(targetMatchId)}/leaderboard`);
    if (token !== state.switchToken || state.matchId !== targetMatchId) return;
    state.leaderboard = lbData.leaderboard || [];
    if (state.user) {
      const myData = await apiFetch(`/api/matches/${encodeURIComponent(targetMatchId)}/predictions`);
      if (token !== state.switchToken || state.matchId !== targetMatchId) return;
      state.myPredictions = myData.predictions || [];
    } else {
      state.myPredictions = [];
    }
    renderPredictView();
  } catch {
    // ignore when offline
  }
}

async function loadAdminMetrics(token = state.switchToken) {
  if (state.user?.role !== 'admin') return;
  const targetMatchId = state.matchId;
  try {
    const data = await apiFetch(`/api/admin/matches/${encodeURIComponent(targetMatchId)}/simulator`);
    if (token !== state.switchToken || state.matchId !== targetMatchId) return;
    state.metrics = data;
    renderAdminView();
  } catch {
    // ignore
  }
}

async function refreshSnapshotQuietly() {
  const targetMatchId = state.matchId;
  const token = state.switchToken;
  try {
    const data = await apiFetch(`/api/matches/${encodeURIComponent(targetMatchId)}`);
    if (token !== state.switchToken || state.matchId !== targetMatchId) return;
    if (data.match?.matchId && data.match.matchId !== targetMatchId) return;
    state.snapshot = data.match;
    state.summaries = data.summaries || state.summaries;
    saveOfflineSnapshot(targetMatchId, data);
    // popLast: false avoids re-running ballPop/slideIn animations and flickering!
    renderAll({ popLast: false });
  } catch {
    // keep current snapshot
  }
}

let snapshotRefreshTimer = null;
function scheduleSnapshotRefresh() {
  if (snapshotRefreshTimer) return;
  snapshotRefreshTimer = setTimeout(async () => {
    snapshotRefreshTimer = null;
    await refreshSnapshotQuietly();
  }, 180);
}

function handleWsMessage(msg) {
  // CRITICAL: ignore any stale message from a match we switched away from!
  if (!msg || (msg.matchId && msg.matchId !== state.matchId)) return;
  if (msg.snapshot?.matchId && msg.snapshot.matchId !== state.matchId) return;

  if (msg.type === 'snapshot') {
    const sameSeq = state.snapshot?.matchId === msg.snapshot?.matchId && state.snapshot?.lastSeq === msg.lastSeq;
    state.snapshot = msg.snapshot;
    state.balls = (msg.recentBalls || []).filter((b) => !b.matchId || b.matchId === state.matchId);
    saveOfflineSnapshot(state.matchId, { match: msg.snapshot, recentBalls: state.balls, summaries: state.summaries });
    if (!sameSeq) renderAll();
    return;
  }

  if (msg.type === 'replay_complete') {
    state.snapshot = msg.snapshot || state.snapshot;
    if (state.dropTestActive) {
      const seqs = [...state.dropTestSeqs].sort((a, b) => a - b);
      let gapFree = true;
      for (let i = 1; i < seqs.length; i++) {
        if (seqs[i] !== seqs[i - 1] + 1) gapFree = false;
      }
      const fromSeq = state.dropTestFromSeq ?? 0;
      const summary = seqs.length > 0
        ? `Caught up ${seqs.length} missed ball${seqs.length === 1 ? '' : 's'} (seq #${seqs[0]} → #${seqs[seqs.length - 1]}) after drop at #${fromSeq} · ${gapFree ? '0 gaps!' : 'verified'}`
        : `Reconnected cleanly at seq #${msg.lastSeq} — 0 missed balls!`;
      showToast(summary, 'ok');
      setBanner(summary);
      setTimeout(() => { if (!state.dropTestActive) setBanner(''); }, 6500);
      state.dropTestActive = false;
      state.dropTestSeqs = [];
      state.dropTestFromSeq = null;
      resetDropButtons();
    } else if (msg.replayedCount > 0) {
      showToast(`Caught up ${msg.replayedCount} missed ball${msg.replayedCount === 1 ? '' : 's'}!`, 'ok');
    }
    renderAll();
    return;
  }

  if (msg.type === 'ball') {
    if (msg.replayed && state.dropTestActive) {
      state.dropTestSeqs.push(msg.seq);
    }
    const exists = state.balls.some((b) => b.seq === msg.seq);
    if (!exists) {
      state.balls.push(msg);
      if (state.balls.length > 40) state.balls.shift();
    }
    // Instant score + win probability update without waiting for REST round-trip
    if (state.snapshot && msg.score) {
      state.snapshot.score = { ...state.snapshot.score, ...msg.score };
      if (msg.score.winProbability) state.snapshot.winProbability = msg.score.winProbability;
      state.snapshot.status = msg.score.status || state.snapshot.status;
      state.snapshot.result = msg.score.result || null;
      state.snapshot.currentInnings = msg.score.innings || state.snapshot.currentInnings;
      state.snapshot.nextPredictableOver = msg.score.nextPredictableOver;
      state.snapshot.lastSeq = msg.seq;
    }

    if (!msg.replayed) {
      if (msg.isWicket) {
        flashHero('W');
        announce(`Wicket! ${msg.dismissal || msg.batter}. Score ${msg.score?.runs} for ${msg.score?.wickets}.`, true);
        if (state.soundEnabled) playCue('wicket');
      } else if (msg.runs === 6) {
        flashHero('6');
        announce(`Six runs by ${msg.batter}!`, false);
        if (state.soundEnabled) playCue('six');
      } else if (msg.runs === 4) {
        flashHero('4');
        announce(`Four runs by ${msg.batter}.`, false);
      }
    }

    renderAll({ popLast: !msg.replayed });
    if (!msg.replayed) scheduleSnapshotRefresh();
    return;
  }

  if (msg.type === 'commentary') {
    const target = state.balls.find((b) => b.seq === msg.seq);
    if (target) {
      target.commentary = msg.commentary;
      target.commentarySource = msg.source;
      renderAll();
    }
    return;
  }

  if (msg.type === 'chat' && msg.message) {
    if (!state.chat.some((c) => c.id === msg.message.id)) {
      state.chat.push(msg.message);
      if (state.chat.length > 80) state.chat.shift();
      renderChat();
    }
    return;
  }

  if (msg.type === 'prediction_scored') {
    state.leaderboard = msg.leaderboard || state.leaderboard;
    showToast(`Over ${msg.over} scored (${msg.actualRuns} runs → ${msg.actualBucket})!`, 'ok');
    loadPredictionsAndLeaderboard();
    return;
  }

  if (msg.type === 'innings_summary' && msg.summary) {
    const idx = state.summaries.findIndex((s) => s.innings === msg.summary.innings);
    if (idx >= 0) state.summaries[idx] = msg.summary;
    else state.summaries.push(msg.summary);
    showToast(`Innings ${msg.summary.innings} AI summary ready!`, 'ok');
    renderAll();
    return;
  }

  if (msg.type === 'wicket_alert') {
    showToast(`${msg.title} — ${msg.body}`, 'wicket');
    if (state.alertsEnabled) {
      showWicketNotification({ title: msg.title, body: msg.body });
    }
    return;
  }

  if (msg.type === 'match_reset') {
    state.balls = [];
    state.summaries = [];
    state.snapshot = msg.snapshot;
    showToast(msg.message || 'New match cycle started!', 'ok');
    renderAll();
    loadPredictionsAndLeaderboard();
  }
}

async function submitPrediction() {
  const next = state.snapshot?.nextPredictableOver;
  if (!next || !state.selectedBucket) return;
  try {
    state.predFeedback = null;
    await apiFetch(`/api/matches/${encodeURIComponent(state.matchId)}/predictions`, {
      method: 'POST',
      body: { innings: next.innings, over: next.over, bucket: state.selectedBucket },
    });
    state.predFeedback = { ok: true, text: `Locked '${state.selectedBucket}' for Innings ${next.innings}, Over ${next.over}!` };
    state.selectedBucket = null;
    await loadPredictionsAndLeaderboard();
  } catch (err) {
    state.predFeedback = { ok: false, text: err.message };
    renderPredictView();
  }
}

async function handleAskSubmit(e) {
  if (e) e.preventDefault();
  const input = $('ask-input');
  const question = input.value.trim();
  if (!question) return;

  const btn = $('ask-submit');
  btn.disabled = true;
  btn.textContent = '…';
  try {
    const res = await apiFetch(`/api/matches/${encodeURIComponent(state.matchId)}/ask`, {
      method: 'POST',
      body: { question },
    });
    state.askHistory.unshift({ question, ...res });
    if (state.askHistory.length > 10) state.askHistory.pop();
    renderAsk();
    input.value = '';
    if (state.ttsEnabled) speakAnswer(res.answer);
  } catch (err) {
    showToast(err.message, 'wicket');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Ask';
  }
}

async function handleChatSubmit(e) {
  e.preventDefault();
  const fb = $('chat-feedback');
  fb.hidden = true;

  if (!state.user) {
    openAuthDialog('login');
    return;
  }

  const input = $('chat-input');
  const text = input.value.trim();
  if (!text) return;

  const btn = $('chat-submit');
  btn.disabled = true;
  try {
    const res = await apiFetch(`/api/matches/${encodeURIComponent(state.matchId)}/chat`, {
      method: 'POST',
      body: { text },
    });
    input.value = '';
    if (res.message && !state.chat.some((c) => c.id === res.message.id)) {
      state.chat.push(res.message);
      renderChat();
    }
  } catch (err) {
    fb.textContent = err.status === 422
      ? `Moderation blocked: ${err.message}`
      : err.status === 429
        ? `Slow down! ${err.message}`
        : err.message;
    fb.hidden = false;
  } finally {
    btn.disabled = false;
  }
}

// Auth Modal
function openAuthDialog(mode = 'login') {
  state.authMode = mode;
  $('auth-error').hidden = true;

  if (state.user) {
    $('auth-form-view').hidden = true;
    $('auth-user-view').hidden = false;
    $('auth-dialog-title').textContent = 'Your Account';
    $('profile-avatar').textContent = state.user.name[0]?.toUpperCase() || 'U';
    $('profile-name').textContent = state.user.name;
    $('profile-email').textContent = state.user.email;
    $('profile-role').textContent = state.user.role.toUpperCase();
  } else {
    $('auth-form-view').hidden = false;
    $('auth-user-view').hidden = true;
    $('auth-dialog-title').textContent = mode === 'signup' ? 'Create Fan Account' : 'Log in to Krikbuzz Live';
    setAuthMode(mode);
  }
  $('auth-dialog').showModal();
}

function setAuthMode(mode) {
  state.authMode = mode;
  document.querySelectorAll('.auth-mode-btn').forEach((b) => {
    const active = b.dataset.mode === mode;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  });
  $('auth-name-wrap').hidden = mode !== 'signup';
  $('auth-name').required = mode === 'signup';
  $('auth-submit').textContent = mode === 'signup' ? 'Create account' : 'Log in';
  $('auth-password').setAttribute('autocomplete', mode === 'signup' ? 'new-password' : 'current-password');
}

async function handleAuthSubmit(e) {
  e.preventDefault();
  const errEl = $('auth-error');
  errEl.hidden = true;
  const email = $('auth-email').value.trim();
  const password = $('auth-password').value;
  const name = $('auth-name').value.trim();

  try {
    const endpoint = state.authMode === 'signup' ? '/api/auth/signup' : '/api/auth/login';
    const body = state.authMode === 'signup' ? { email, password, name } : { email, password };
    const res = await apiFetch(endpoint, { method: 'POST', body });
    saveAuth(res.token, res.user);
    state.user = res.user;
    updateAuthUI();
    $('auth-dialog').close();
    showToast(`Welcome, ${res.user.name}!`, 'ok');
    loadPredictionsAndLeaderboard();
    if (res.user.role === 'admin') loadAdminMetrics();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.hidden = false;
  }
}

// Verify stored session on boot
async function verifyStoredSession() {
  if (!getStoredToken()) return;
  try {
    const res = await apiFetch('/api/auth/me');
    state.user = res.user;
    saveAuth(getStoredToken(), res.user);
    updateAuthUI();
  } catch (err) {
    if (err.status === 401) {
      clearAuth();
      state.user = null;
      updateAuthUI();
    }
  }
}

function applyThemeIcon(theme) {
  const icon = $('theme-icon');
  if (!icon) return;
  if (theme === 'light') {
    icon.innerHTML = '<path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z"/>';
  } else {
    icon.innerHTML = '<circle cx="12" cy="12" r="5"/><path d="M12 1v2m0 18v2M4.22 4.22l1.42 1.42m12.72 12.72l1.42 1.42M1 12h2m18 0h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/>';
  }
}

// Theme
function initTheme() {
  const saved = localStorage.getItem('krikbuzz_theme') || 'dark';
  document.documentElement.dataset.theme = saved;
  applyThemeIcon(saved);
  $('btn-theme').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('krikbuzz_theme', next);
    applyThemeIcon(next);
  });
}

// PWA Service Worker & Install Prompt
function initPwa() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    $('btn-install').hidden = false;
  });
  $('btn-install').addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    $('btn-install').hidden = true;
  });
}

const REFRESH_ICON_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>';
const MOBILE_DROP_DEFAULT = `${REFRESH_ICON_SVG}<span>Test Drop</span>`;

function resetDropButtons() {
  const btn = $('btn-test-reconnect');
  if (btn) {
    btn.disabled = false;
    btn.classList.remove('testing', 'replaying');
    btn.innerHTML = REFRESH_ICON_SVG;
  }
  const mBtn = $('btn-mobile-drop');
  if (mBtn) {
    mBtn.disabled = false;
    mBtn.innerHTML = MOBILE_DROP_DEFAULT;
  }
}

function cancelDropTest() {
  if (state.dropTestTimer) {
    clearInterval(state.dropTestTimer);
    state.dropTestTimer = null;
  }
  state.dropTestActive = false;
  state.dropTestSeqs = [];
  state.dropTestFromSeq = null;
  resetDropButtons();
}

function startDropReconnectDemo() {
  if (state.dropTestTimer || state.dropTestActive) return;
  const btn = $('btn-test-reconnect');
  const mBtn = $('btn-mobile-drop');
  const frozenSeq = stream.lastSeq || state.snapshot?.lastSeq || 0;
  state.dropTestFromSeq = frozenSeq;
  state.dropTestSeqs = [];
  state.dropTestActive = true;
  if (btn) {
    btn.disabled = true;
    btn.classList.add('testing');
  }
  if (mBtn) mBtn.disabled = true;

  stream.disconnect();
  updateConnPill('offline');
  let remaining = 6;
  const updateCountdown = () => {
    if (btn) btn.textContent = `${remaining}s`;
    if (mBtn) mBtn.textContent = `${remaining}s…`;
    setBanner(`Simulated network drop at seq #${frozenSeq} — reconnecting with ?since=${frozenSeq} in ${remaining}s…`);
  };
  updateCountdown();

  state.dropTestTimer = setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      clearInterval(state.dropTestTimer);
      state.dropTestTimer = null;
      if (btn) {
        btn.classList.remove('testing');
        btn.classList.add('replaying');
        btn.innerHTML = REFRESH_ICON_SVG;
      }
      if (mBtn) mBtn.textContent = 'Syncing…';
      stream.lastSeq = frozenSeq;
      stream.connect();
      return;
    }
    updateCountdown();
  }, 1000);
}

// Wire Event Listeners
const stream = new MatchStreamClient({
  matchId: state.matchId,
  onMessage: handleWsMessage,
  onStatus: updateConnPill,
});

function wireEvents() {
  document.body.dataset.mobileView = 'live';

  // Desktop tabs with arrow-key accessibility
  const tabBtns = Array.from(document.querySelectorAll('.tab-btn'));
  tabBtns.forEach((btn, idx) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const visible = tabBtns.filter((b) => !b.hidden);
        const cur = visible.indexOf(btn);
        const nextIdx = e.key === 'ArrowRight' ? (cur + 1) % visible.length : (cur - 1 + visible.length) % visible.length;
        visible[nextIdx].focus();
        switchTab(visible[nextIdx].dataset.tab);
      }
    });
  });

  // Mobile bottom nav & secondary quick-action pills (Charts / Director / mini-score bar)
  document.querySelectorAll('.mnav-btn, .msub-btn[data-mtab]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.mtab));
  });
  const miniScoreBtn = $('mobile-mini-score');
  if (miniScoreBtn) miniScoreBtn.addEventListener('click', () => switchTab('live'));
  const mobileDropBtn = $('btn-mobile-drop');
  if (mobileDropBtn) mobileDropBtn.addEventListener('click', startDropReconnectDemo);

  // Retry banner (shown only on actual offline/error states)
  $('status-banner-retry').addEventListener('click', () => {
    cancelDropTest();
    loadMatch(state.matchId);
    stream.connect();
  });

  // Online / Offline listeners
  window.addEventListener('offline', () => {
    updateConnPill('offline');
    setBanner('You are offline. Viewing cached scorecard.', { showRetry: true });
  });
  window.addEventListener('online', () => {
    setBanner('');
    loadMatch(state.matchId);
    stream.connect();
  });

  // Auth modal
  $('btn-auth').addEventListener('click', () => openAuthDialog('login'));
  $('auth-close').addEventListener('click', () => $('auth-dialog').close());
  $('auth-dialog').addEventListener('click', (e) => {
    if (e.target === $('auth-dialog')) $('auth-dialog').close();
  });
  document.querySelectorAll('.auth-mode-btn').forEach((b) => {
    b.addEventListener('click', () => setAuthMode(b.dataset.mode));
  });
  $('auth-form').addEventListener('submit', handleAuthSubmit);
  $('btn-logout').addEventListener('click', () => {
    clearAuth();
    state.user = null;
    updateAuthUI();
    $('auth-dialog').close();
    showToast('Signed out');
    renderPredictView();
  });
  $('fill-fan').addEventListener('click', () => {
    setAuthMode('login');
    $('auth-email').value = 'fan@krikbuzz.live';
    $('auth-password').value = 'Fan@Krikbuzz2026';
  });
  $('fill-admin').addEventListener('click', () => {
    setAuthMode('login');
    $('auth-email').value = 'admin@krikbuzz.live';
    $('auth-password').value = 'Admin@Krikbuzz2026';
  });

  // Ask AI + Voice + TTS
  $('ask-form').addEventListener('submit', handleAskSubmit);
  document.querySelectorAll('.prompt-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      $('ask-input').value = chip.dataset.q;
      handleAskSubmit();
    });
  });

  $('btn-tts').addEventListener('click', () => {
    state.ttsEnabled = !state.ttsEnabled;
    $('btn-tts').setAttribute('aria-pressed', String(state.ttsEnabled));
    showToast(state.ttsEnabled ? 'AI voice read-aloud ON' : 'AI voice read-aloud OFF');
  });

  const voiceBtn = $('btn-voice');
  if (!isVoiceSupported()) {
    voiceBtn.title = 'Voice input unavailable in this browser';
  }
  voiceBtn.addEventListener('click', () => {
    if (state.recognition) {
      state.recognition.stop();
      state.recognition = null;
      return;
    }
    state.recognition = startVoiceRecognition({
      onStateChange: (listening) => voiceBtn.classList.toggle('listening', listening),
      onResult: (text, isFinal) => {
        $('ask-input').value = text;
        if (isFinal && text) {
          state.recognition = null;
          handleAskSubmit();
        }
      },
      onError: (msg) => showToast(msg, 'wicket'),
    });
  });

  // Chat
  $('chat-form').addEventListener('submit', handleChatSubmit);

  // Alerts (Bonus Web Push / Notification API)
  $('btn-alerts').addEventListener('click', async () => {
    if (state.alertsEnabled) {
      state.alertsEnabled = false;
      $('btn-alerts').setAttribute('aria-pressed', 'false');
      showToast('Wicket push alerts paused');
      return;
    }
    const perm = await requestWicketAlertsPermission();
    if (perm.granted) {
      state.alertsEnabled = true;
      $('btn-alerts').setAttribute('aria-pressed', 'true');
      showToast('Wicket alerts enabled!', 'ok');
    } else {
      showToast(perm.reason || 'Could not enable notifications', 'wicket');
    }
  });

  // Test Reconnect & Catch-Up Demo Button (visual proof of M3 buffer-before-replay)
  const testReconnectBtn = $('btn-test-reconnect');
  if (testReconnectBtn) {
    testReconnectBtn.addEventListener('click', startDropReconnectDemo);
  }

  // Global keyboard shortcuts: '/' -> Ask the Match, 'c' -> Fan Chat, 'Escape' -> blur
  document.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable;
    if (e.key === 'Escape' && isTyping) {
      document.activeElement.blur();
      return;
    }
    if (isTyping || e.metaKey || e.ctrlKey || e.altKey || $('auth-dialog')?.open) return;
    if (e.key === '/') {
      e.preventDefault();
      if (window.innerWidth <= 680) switchTab('ask');
      $('ask-input')?.focus();
    } else if (e.key.toLowerCase() === 'c') {
      e.preventDefault();
      if (window.innerWidth <= 680) switchTab('chat');
      $('chat-input')?.focus();
    }
  });

  // Sound cues
  $('btn-sound').addEventListener('click', () => {
    state.soundEnabled = !state.soundEnabled;
    $('btn-sound').setAttribute('aria-pressed', String(state.soundEnabled));
    showToast(state.soundEnabled ? 'Stadium sound cues ON' : 'Stadium sound cues OFF');
    if (state.soundEnabled) playCue('six');
  });
}

// Boot
async function boot() {
  try {
    initTheme();
    initPwa();
    updateAuthUI();
    wireEvents();
    renderAsk();

    await Promise.all([
      loadMatchesList(),
      loadMatch(state.matchId),
      loadChat(),
      verifyStoredSession(),
    ]);
    await loadPredictionsAndLeaderboard();
    stream.connect();
  } catch (err) {
    console.error('Boot error:', err);
    setBanner(`Failed to initialize Krikbuzz Live: ${err.message}`, { showRetry: true });
    const hero = $('hero-scoreboard');
    if (hero) {
      hero.innerHTML = `<div class="empty-state">Unable to load live scoreboard (${err.message}). Click Retry above or hard-refresh (Cmd+Shift+R).</div>`;
    }
  }
}

boot();
