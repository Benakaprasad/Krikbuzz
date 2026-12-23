import net from 'node:net';
import { EventEmitter } from 'node:events';
import { logger } from './logger.js';

/**
 * Minimal zero-dependency RESP2 encoder.
 */
function encodeRespCommand(...args) {
  let out = `*${args.length}\r\n`;
  for (const arg of args) {
    const str = String(arg);
    const byteLen = Buffer.byteLength(str, 'utf8');
    out += `$${byteLen}\r\n${str}\r\n`;
  }
  return out;
}

/**
 * Minimal zero-dependency RESP2 parser handling +, -, :, $, and * types.
 */
class RespParser {
  constructor(onValue) {
    this.buffer = Buffer.alloc(0);
    this.onValue = onValue;
  }

  feed(chunk) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    while (true) {
      const parsed = this.parseAt(0);
      if (!parsed) break;
      this.buffer = this.buffer.subarray(parsed.nextOffset);
      this.onValue(parsed.value);
    }
  }

  parseAt(offset) {
    if (offset >= this.buffer.length) return null;
    const prefix = this.buffer[offset];
    const lineEnd = this.buffer.indexOf('\r\n', offset);
    if (lineEnd === -1) return null;
    const line = this.buffer.toString('utf8', offset + 1, lineEnd);

    if (prefix === 43) { // '+'
      return { value: line, nextOffset: lineEnd + 2 };
    }
    if (prefix === 45) { // '-'
      return { value: new Error(line), nextOffset: lineEnd + 2 };
    }
    if (prefix === 58) { // ':'
      return { value: Number.parseInt(line, 10), nextOffset: lineEnd + 2 };
    }
    if (prefix === 36) { // '$'
      const len = Number.parseInt(line, 10);
      if (len === -1) return { value: null, nextOffset: lineEnd + 2 };
      const start = lineEnd + 2;
      const end = start + len;
      if (this.buffer.length < end + 2) return null;
      return { value: this.buffer.toString('utf8', start, end), nextOffset: end + 2 };
    }
    if (prefix === 42) { // '*'
      const count = Number.parseInt(line, 10);
      if (count === -1) return { value: null, nextOffset: lineEnd + 2 };
      const items = [];
      let cursor = lineEnd + 2;
      for (let i = 0; i < count; i++) {
        const child = this.parseAt(cursor);
        if (!child) return null;
        items.push(child.value);
        cursor = child.nextOffset;
      }
      return { value: items, nextOffset: cursor };
    }
    return { value: line, nextOffset: lineEnd + 2 };
  }
}

function parseRedisUrl(redisUrl) {
  const url = new URL(redisUrl);
  return {
    host: url.hostname || '127.0.0.1',
    port: Number(url.port || 6379),
    password: url.password ? decodeURIComponent(url.password) : null,
    username: url.username ? decodeURIComponent(url.username) : null,
  };
}

/**
 * In-process pub/sub bus (single-instance fallback when REDIS_URL is not configured).
 */
export class InProcessBus extends EventEmitter {
  constructor(instanceId) {
    super();
    this.mode = 'memory';
    this.instanceId = instanceId;
    this.connected = true;
    this.handlers = new Map();
  }

  async connect() {
    this.connected = true;
  }

  async subscribe(channel, handler) {
    if (!this.handlers.has(channel)) this.handlers.set(channel, new Set());
    this.handlers.get(channel).add(handler);
  }

  async publish(channel, payload) {
    const envelope = JSON.stringify({ origin: this.instanceId, payload });
    const listeners = this.handlers.get(channel);
    if (!listeners) return 0;
    for (const handler of listeners) {
      handler(envelope);
    }
    return listeners.size;
  }

  status() {
    return { mode: 'memory', connected: true, instanceId: this.instanceId };
  }

  async close() {
    this.handlers.clear();
  }
}

/**
 * Pure-Node Redis RESP2 Pub/Sub bus for horizontal scaling across multiple API instances (G1).
 * Uses two TCP connections: one dedicated to SUBSCRIBE, one for PUBLISH.
 */
export class RedisPubSubBus {
  constructor(redisUrl, instanceId) {
    this.redisUrl = redisUrl;
    this.opts = parseRedisUrl(redisUrl);
    this.instanceId = instanceId;
    this.mode = 'redis';
    this.pubSocket = null;
    this.subSocket = null;
    this.connected = false;
    this.closing = false;
    this.handlers = new Map();
    this.reconnectTimer = null;
    this.localFallback = new InProcessBus(instanceId);
  }

  async connect() {
    try {
      await Promise.all([this.openPub(), this.openSub()]);
      this.connected = true;
      logger.info('Connected to Redis Pub/Sub', { host: this.opts.host, port: this.opts.port, instanceId: this.instanceId });
    } catch (err) {
      this.connected = false;
      logger.warn('Redis unavailable, falling back to local bus while retrying', { error: err.message });
      this.scheduleReconnect();
    }
  }

  openSocket(role) {
    return new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: this.opts.host, port: this.opts.port });
      sock.setKeepAlive(true, 15_000);
      sock.setNoDelay(true);
      let settled = false;

      const onError = (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        } else {
          logger.warn(`Redis ${role} socket error`, { error: err.message });
        }
      };

      sock.on('error', onError);
      sock.once('connect', () => {
        if (this.opts.password) {
          if (this.opts.username) {
            sock.write(encodeRespCommand('AUTH', this.opts.username, this.opts.password));
          } else {
            sock.write(encodeRespCommand('AUTH', this.opts.password));
          }
        }
        settled = true;
        resolve(sock);
      });
      sock.on('close', () => {
        if (this.connected && !this.closing) {
          this.connected = false;
          logger.warn(`Redis ${role} disconnected, scheduling reconnect`);
          this.scheduleReconnect();
        }
      });
    });
  }

  async openPub() {
    if (this.pubSocket) this.pubSocket.destroy();
    const sock = await this.openSocket('pub');
    const parser = new RespParser(() => {});
    sock.on('data', (chunk) => parser.feed(chunk));
    this.pubSocket = sock;
  }

  async openSub() {
    if (this.subSocket) this.subSocket.destroy();
    const sock = await this.openSocket('sub');
    const parser = new RespParser((val) => {
      if (Array.isArray(val) && val[0] === 'message' && val.length === 3) {
        const [, channel, message] = val;
        const listeners = this.handlers.get(channel);
        if (listeners) {
          for (const handler of listeners) handler(message);
        }
      }
    });
    sock.on('data', (chunk) => parser.feed(chunk));
    this.subSocket = sock;
    // Re-subscribe to all active channels
    for (const channel of this.handlers.keys()) {
      this.subSocket.write(encodeRespCommand('SUBSCRIBE', channel));
    }
  }

  scheduleReconnect() {
    if (this.closing || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      await this.connect();
    }, 3000);
    this.reconnectTimer.unref?.();
  }

  async subscribe(channel, handler) {
    if (!this.handlers.has(channel)) this.handlers.set(channel, new Set());
    this.handlers.get(channel).add(handler);
    await this.localFallback.subscribe(channel, handler);
    if (this.subSocket && !this.subSocket.destroyed) {
      this.subSocket.write(encodeRespCommand('SUBSCRIBE', channel));
    }
  }

  async publish(channel, payload) {
    const envelope = JSON.stringify({ origin: this.instanceId, payload });
    if (this.connected && this.pubSocket && !this.pubSocket.destroyed) {
      this.pubSocket.write(encodeRespCommand('PUBLISH', channel, envelope));
      return 1;
    }
    return this.localFallback.publish(channel, payload);
  }

  status() {
    return {
      mode: 'redis',
      connected: this.connected,
      instanceId: this.instanceId,
    };
  }

  async close() {
    this.closing = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.pubSocket) this.pubSocket.destroy();
    if (this.subSocket) this.subSocket.destroy();
    await this.localFallback.close();
  }
}

export function createPubSubBus(redisUrl, instanceId) {
  if (redisUrl) {
    return new RedisPubSubBus(redisUrl, instanceId);
  }
  return new InProcessBus(instanceId);
}
