/**
 * Resilient WebSocket client with:
 * - Gap-free reconnect replay via `?matchId=<id>&since=<lastSeq>`
 * - Exponential backoff + jitter
 * - Online/offline network awareness
 * - Live RTT ping telemetry
 */
export class MatchStreamClient {
  constructor({ matchId, onMessage, onStatus }) {
    this.matchId = matchId;
    this.onMessage = onMessage;
    this.onStatus = onStatus;
    this.ws = null;
    this.lastSeq = null;
    this.attempts = 0;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.lastPingAt = 0;
    this.latencyMs = null;
    this.closed = false;
  }

  setLastSeq(seq) {
    if (Number.isFinite(seq) && (this.lastSeq === null || seq > this.lastSeq)) {
      this.lastSeq = seq;
    }
  }

  connect() {
    this.closed = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const params = new URLSearchParams({ matchId: this.matchId });
    if (this.lastSeq !== null && this.lastSeq > 0) {
      params.set('since', String(this.lastSeq));
    }
    const url = `${proto}//${window.location.host}/ws?${params.toString()}`;

    this.onStatus(this.attempts > 0 ? 'reconnecting' : 'connecting', { latencyMs: this.latencyMs });

    let socket;
    try {
      socket = new WebSocket(url);
      this.ws = socket;
    } catch {
      this.scheduleReconnect();
      return;
    }

    socket.addEventListener('open', () => {
      if (this.ws !== socket || this.closed) return;
      this.attempts = 0;
      this.onStatus('live', { latencyMs: this.latencyMs });
      this.startPing();
    });

    socket.addEventListener('message', (event) => {
      if (this.ws !== socket || this.closed) return;
      try {
        const msg = JSON.parse(event.data);
        if (msg.matchId && msg.matchId !== this.matchId) return;
        if (msg.snapshot?.matchId && msg.snapshot.matchId !== this.matchId) return;
        if (msg.type === 'pong') {
          this.latencyMs = Math.max(1, Math.round(performance.now() - this.lastPingAt));
          this.onStatus('live', { latencyMs: this.latencyMs });
          return;
        }
        if (msg.type === 'ball' && Number.isFinite(msg.seq)) {
          this.setLastSeq(msg.seq);
        }
        if ((msg.type === 'snapshot' || msg.type === 'replay_complete') && Number.isFinite(msg.lastSeq)) {
          this.setLastSeq(msg.lastSeq);
        }
        this.onMessage(msg);
      } catch {
        // ignore invalid frame
      }
    });

    socket.addEventListener('close', () => {
      if (this.ws !== socket) return;
      this.stopPing();
      if (!this.closed) {
        this.scheduleReconnect();
      }
    });

    socket.addEventListener('error', () => {
      // close event handles reconnect
    });
  }

  startPing() {
    this.stopPing();
    const sendPing = () => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.lastPingAt = performance.now();
        this.ws.send(JSON.stringify({ type: 'ping' }));
      }
    };
    setTimeout(sendPing, 600);
    this.pingTimer = setInterval(sendPing, 12_000);
  }

  stopPing() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  scheduleReconnect() {
    if (this.closed) return;
    if (!navigator.onLine) {
      this.onStatus('offline', { latencyMs: null });
      return;
    }
    this.attempts += 1;
    const base = Math.min(8000, 500 * 2 ** Math.min(this.attempts, 4));
    const jitter = Math.random() * 400;
    this.onStatus('reconnecting', { latencyMs: null, attempt: this.attempts });
    this.reconnectTimer = setTimeout(() => this.connect(), base + jitter);
  }

  switchMatch(newMatchId) {
    this.disconnect();
    this.matchId = newMatchId;
    this.lastSeq = null;
    this.attempts = 0;
    this.connect();
  }

  disconnect() {
    this.closed = true;
    this.stopPing();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const socket = this.ws;
    // Clear reference FIRST so any in-flight message/close event from old socket is ignored immediately
    this.ws = null;
    if (socket) {
      try { socket.close(1000, 'switch'); } catch {}
    }
  }
}
