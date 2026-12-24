import crypto from 'node:crypto';
import { logger } from './logger.js';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 128 * 1024;
const MAX_BUFFERED_BYTES = 2 * 1024 * 1024;

/**
 * Encode an unmasked RFC 6455 server->client frame once so it can be fanned out
 * to hundreds/thousands of sockets with zero re-serialization.
 */
export function encodeFrame(payload, opcode = 0x1) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
  const len = data.length;
  let header;

  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, data]);
}

function encodeCloseFrame(code = 1000, reason = '') {
  const reasonBuf = Buffer.from(reason, 'utf8');
  const payload = Buffer.alloc(2 + reasonBuf.length);
  payload.writeUInt16BE(code, 0);
  reasonBuf.copy(payload, 2);
  return encodeFrame(payload, 0x8);
}

/**
 * Incremental RFC 6455 frame parser for masked client->server frames.
 */
class WsFrameParser {
  constructor({ onMessage, onPing, onPong, onClose, onError }) {
    this.buffer = Buffer.alloc(0);
    this.onMessage = onMessage;
    this.onPing = onPing;
    this.onPong = onPong;
    this.onClose = onClose;
    this.onError = onError;
    this.fragOpcode = null;
    this.fragChunks = [];
  }

  feed(chunk) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const bigLen = this.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_FRAME_BYTES)) {
          this.onError(new Error('Frame too large'));
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_FRAME_BYTES) {
        this.onError(new Error('Frame too large'));
        return;
      }

      const maskLen = masked ? 4 : 0;
      const totalLen = offset + maskLen + payloadLen;
      if (this.buffer.length < totalLen) return;

      let payload;
      if (masked) {
        const mask = this.buffer.subarray(offset, offset + 4);
        payload = Buffer.allocUnsafe(payloadLen);
        const start = offset + 4;
        for (let i = 0; i < payloadLen; i++) {
          payload[i] = this.buffer[start + i] ^ mask[i & 3];
        }
      } else {
        payload = this.buffer.subarray(offset, offset + payloadLen);
      }

      this.buffer = this.buffer.subarray(totalLen);

      if (opcode === 0x8) {
        this.onClose();
        return;
      }
      if (opcode === 0x9) {
        this.onPing(payload);
        continue;
      }
      if (opcode === 0xa) {
        this.onPong(payload);
        continue;
      }

      if (opcode === 0x0) {
        this.fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragChunks);
          const op = this.fragOpcode;
          this.fragChunks = [];
          this.fragOpcode = null;
          if (op === 0x1) this.onMessage(full.toString('utf8'));
        }
      } else if (fin) {
        if (opcode === 0x1) this.onMessage(payload.toString('utf8'));
      } else {
        this.fragOpcode = opcode;
        this.fragChunks = [payload];
      }
    }
  }
}

/**
 * WebSocket Match Hub with Gap-Free Buffer-Before-Replay protocol.
 *
 * Guarantees:
 * 1. Every client connecting with `?matchId=<id>&since=<seq>` is registered in `replaying`
 *    BEFORE querying the DB for missed balls.
 * 2. Any live ball broadcast while the replay runs is queued in client.pendingQueue.
 * 3. Missed balls (seq > since) are streamed strictly in ascending seq order.
 * 4. Pending live balls are then flushed with deduplication (ball.seq > client.lastSentSeq).
 * 5. Once flushed, the client promotes to `live` state.
 * 6. Pre-serialized RFC 6455 frame buffers are written once per event to all clients in a room.
 */
export class MatchWebSocketHub {
  constructor({ db, bus, getMatchSnapshot, instanceId }) {
    this.db = db;
    this.bus = bus;
    this.getMatchSnapshot = getMatchSnapshot;
    this.instanceId = instanceId;
    this.rooms = new Map(); // matchId -> Set<client>
    this.totalBroadcasts = 0;
    this.totalDeliveries = 0;
    this.recentFanoutMs = [];
    this.heartbeatTimer = null;
    this.subscribed = false;
  }

  async init() {
    if (this.subscribed) return;
    this.subscribed = true;
    await this.bus.subscribe('krikbuzz:events', (rawEnvelope) => {
      try {
        const envelope = JSON.parse(rawEnvelope);
        const event = envelope.payload;
        if (!event || !event.matchId) return;
        // Local instance already broadcast directly with lowest latency when it originated the event
        if (envelope.origin === this.instanceId && this.bus.mode === 'redis') return;
        if (envelope.origin === this.instanceId && this.bus.mode === 'memory') return;
        this.deliverLocal(event.matchId, event);
      } catch (err) {
        logger.warn('Failed to parse pub/sub event', { error: err.message });
      }
    });

    this.heartbeatTimer = setInterval(() => this.runHeartbeat(), 25_000);
    this.heartbeatTimer.unref?.();
  }

  getRoom(matchId) {
    if (!this.rooms.has(matchId)) this.rooms.set(matchId, new Set());
    return this.rooms.get(matchId);
  }

  /**
   * Handle HTTP Upgrade request for /ws?matchId=<id>&since=<seq>
   */
  handleUpgrade(req, socket, head, url) {
    if (url.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    const key = req.headers['sec-websocket-key'];
    const upgradeHeader = (req.headers.upgrade || '').toLowerCase();
    if (!key || upgradeHeader !== 'websocket') {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    // Memory-exhaustion guard: cap total concurrent WebSocket sockets per instance
    let totalSockets = 0;
    for (const r of this.rooms.values()) totalSockets += r.size;
    if (totalSockets >= 5000) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\nRetry-After: 5\r\n\r\n');
      socket.destroy();
      return;
    }

    const matchId = url.searchParams.get('matchId') || 'demo';
    const match = this.db.getMatch(matchId);
    if (!match) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    const sinceRaw = url.searchParams.get('since');
    const hasSince = sinceRaw !== null && sinceRaw !== '';
    let sinceSeq = null;
    if (hasSince) {
      const parsed = Number.parseInt(sinceRaw, 10);
      if (!Number.isFinite(parsed)) {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }
      sinceSeq = parsed;
    }

    const acceptKey = crypto
      .createHash('sha1')
      .update(key + WS_MAGIC_GUID)
      .digest('base64');

    const headers = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${acceptKey}`,
      '\r\n',
    ].join('\r\n');

    socket.setNoDelay(true);
    socket.write(headers);

    const client = {
      id: `ws_${crypto.randomBytes(5).toString('hex')}`,
      matchId,
      socket,
      state: 'replaying', // 'replaying' | 'live' | 'closed'
      lastSentSeq: sinceSeq !== null ? sinceSeq : 0,
      pendingQueue: [],
      isAlive: true,
      connectedAt: Date.now(),
    };

    const room = this.getRoom(matchId);
    // CRITICAL: register BEFORE querying DB so no ball emitted mid-replay is lost!
    room.add(client);

    const cleanup = () => {
      if (client.state === 'closed') return;
      client.state = 'closed';
      room.delete(client);
      if (room.size === 0) this.rooms.delete(matchId);
      client.pendingQueue.length = 0;
    };

    const parser = new WsFrameParser({
      onMessage: (text) => this.handleClientMessage(client, text),
      onPing: (payload) => this.safeWrite(client, encodeFrame(payload, 0xa)),
      onPong: () => { client.isAlive = true; },
      onClose: () => {
        this.safeWrite(client, encodeCloseFrame(1000, 'bye'));
        cleanup();
        socket.end();
      },
      onError: () => {
        cleanup();
        socket.destroy();
      },
    });

    socket.on('data', (chunk) => {
      client.isAlive = true;
      parser.feed(chunk);
    });
    socket.on('error', cleanup);
    socket.on('close', cleanup);

    if (head && head.length > 0) parser.feed(head);

    // Run catch-up replay synchronously on this tick (fast SQLite read, zero race window)
    try {
      this.replayAndPromote(client, match, sinceSeq);
    } catch (err) {
      logger.error('WS replay failed', { matchId, error: err.message });
      this.safeSendJson(client, { type: 'error', message: 'Failed to catch up match stream' });
      cleanup();
      socket.destroy();
    }
  }

  replayAndPromote(client, match, sinceSeq) {
    if (sinceSeq !== null) {
      // Contract replay mode: send EVERY ball after sinceSeq in strictly ascending order
      let cursor = sinceSeq;
      let replayedCount = 0;
      const batchSize = 500;

      while (true) {
        const missed = this.db.getBallsSince(client.matchId, cursor, batchSize);
        if (missed.length === 0) break;
        for (const ball of missed) {
          this.safeSendJson(client, this.formatBallMessage(ball, null, true));
          cursor = ball.seq;
          client.lastSentSeq = ball.seq;
          replayedCount += 1;
        }
        if (missed.length < batchSize) break;
      }

      // Send replay complete marker with current snapshot
      const snapshot = this.getMatchSnapshot(client.matchId);
      this.safeSendJson(client, {
        type: 'replay_complete',
        matchId: client.matchId,
        replayedCount,
        lastSeq: client.lastSentSeq,
        instanceId: this.instanceId,
        snapshot,
      });
    } else {
      // Fresh dashboard connection: send current snapshot & recent balls immediately
      const snapshot = this.getMatchSnapshot(client.matchId);
      const recentBalls = this.db.getRecentBalls(client.matchId, 18);
      if (recentBalls.length > 0) {
        client.lastSentSeq = recentBalls[recentBalls.length - 1].seq;
      }
      this.safeSendJson(client, {
        type: 'snapshot',
        matchId: client.matchId,
        lastSeq: client.lastSentSeq,
        instanceId: this.instanceId,
        snapshot,
        recentBalls,
      });
    }

    // Drain any live events buffered during replay, deduplicating ball seq <= lastSentSeq
    while (client.pendingQueue.length > 0) {
      const { event, frame } = client.pendingQueue.shift();
      if (event.type === 'ball') {
        if (event.seq <= client.lastSentSeq) continue;
        client.lastSentSeq = event.seq;
      }
      this.safeWrite(client, frame);
    }

    client.state = 'live';
  }

  handleClientMessage(client, rawText) {
    try {
      const msg = JSON.parse(rawText);
      if (msg.type === 'ping') {
        this.safeSendJson(client, { type: 'pong', ts: Date.now() });
      }
    } catch {
      // Ignore malformed client messages
    }
  }

  formatBallMessage(ball, score, replayed = false) {
    return {
      type: 'ball',
      matchId: ball.matchId,
      cycle: ball.cycle,
      seq: ball.seq,
      innings: ball.innings,
      over: ball.over,
      ballInOver: ball.ballInOver,
      isLegal: Boolean(ball.isLegal),
      runs: ball.runs,
      extraRuns: ball.extraRuns,
      extraType: ball.extraType || null,
      isWicket: Boolean(ball.isWicket),
      dismissal: ball.dismissal || null,
      dismissalKind: ball.dismissalKind || null,
      dismissedBatter: ball.dismissedBatter || null,
      batter: ball.batter,
      nonStriker: ball.nonStriker,
      bowler: ball.bowler,
      shot: ball.shot || null,
      commentary: ball.commentary || null,
      commentarySource: ball.commentarySource || null,
      score: score || undefined,
      replayed,
      instanceId: this.instanceId,
      timestamp: ball.timestamp,
    };
  }

  /**
   * Publish an event locally right away AND replicate across Redis for other instances.
   */
  async broadcast(matchId, event) {
    const start = performance.now();
    this.deliverLocal(matchId, event);
    const fanoutMs = performance.now() - start;
    this.recordFanout(fanoutMs);
    await this.bus.publish('krikbuzz:events', event);
  }

  deliverLocal(matchId, event) {
    const room = this.rooms.get(matchId);
    if (!room || room.size === 0) return;

    // Serialize JSON & build RFC 6455 frame ONCE for the entire room
    const frame = encodeFrame(JSON.stringify(event), 0x1);
    this.totalBroadcasts += 1;

    for (const client of room) {
      if (client.state === 'closed') continue;
      if (client.state === 'replaying') {
        if (client.pendingQueue.length < 500) {
          client.pendingQueue.push({ event, frame });
        }
        continue;
      }
      if (event.type === 'ball') {
        if (event.seq <= client.lastSentSeq) continue;
        client.lastSentSeq = event.seq;
      }
      this.safeWrite(client, frame);
      this.totalDeliveries += 1;
    }
  }

  safeSendJson(client, obj) {
    this.safeWrite(client, encodeFrame(JSON.stringify(obj), 0x1));
  }

  safeWrite(client, frame) {
    if (client.state === 'closed' || client.socket.destroyed || !client.socket.writable) return;
    if (client.socket.writableLength > MAX_BUFFERED_BYTES) {
      // Backpressure guard: drop slow consumer rather than blowing server RAM
      logger.warn('Dropping slow WebSocket consumer', { clientId: client.id, matchId: client.matchId });
      client.state = 'closed';
      const room = this.rooms.get(client.matchId);
      room?.delete(client);
      client.socket.destroy();
      return;
    }
    client.socket.write(frame);
  }

  runHeartbeat() {
    const pingFrame = encodeFrame(Buffer.alloc(0), 0x9);
    for (const [matchId, room] of this.rooms.entries()) {
      for (const client of room) {
        if (!client.isAlive) {
          client.state = 'closed';
          room.delete(client);
          client.socket.destroy();
          continue;
        }
        client.isAlive = false;
        this.safeWrite(client, pingFrame);
      }
      if (room.size === 0) this.rooms.delete(matchId);
    }
  }

  recordFanout(ms) {
    this.recentFanoutMs.push(ms);
    if (this.recentFanoutMs.length > 200) this.recentFanoutMs.shift();
  }

  metrics() {
    let connections = 0;
    const byMatch = {};
    for (const [matchId, room] of this.rooms.entries()) {
      connections += room.size;
      byMatch[matchId] = room.size;
    }
    const sorted = [...this.recentFanoutMs].sort((a, b) => a - b);
    const p95 = sorted.length > 0 ? sorted[Math.floor(sorted.length * 0.95)] : 0;
    const avg = sorted.length > 0 ? sorted.reduce((a, b) => a + b, 0) / sorted.length : 0;

    return {
      connections,
      byMatch,
      totalBroadcasts: this.totalBroadcasts,
      totalDeliveries: this.totalDeliveries,
      avgFanoutMs: Number(avg.toFixed(3)),
      p95FanoutMs: Number(p95.toFixed(3)),
      bus: this.bus.status(),
    };
  }

  close() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    const closeFrame = encodeCloseFrame(1001, 'Server shutting down');
    for (const room of this.rooms.values()) {
      for (const client of room) {
        this.safeWrite(client, closeFrame);
        client.socket.end();
      }
    }
    this.rooms.clear();
  }
}
