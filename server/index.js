import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { config as defaultConfig } from './config.js';
import { logger } from './logger.js';
import { KrikbuzzDB } from './db.js';
import { computeMatchSnapshot } from './cricket.js';
import { createPubSubBus } from './redis.js';
import { MatchWebSocketHub } from './ws.js';
import { BallSimulator } from './simulator.js';
import { KrikbuzzAI } from './ai.js';
import { PushNotificationManager } from './push.js';
import { SlidingWindowRateLimiter } from './ratelimit.js';
import { createRequestHandler } from './router.js';

export async function createApp(overrides = {}) {
  const config = { ...defaultConfig, ...overrides };

  if (config.jwtUsingEphemeralSecret && config.env === 'production') {
    logger.warn('JWT_SECRET not set; using ephemeral secret (tokens will reset on restart). Set JWT_SECRET in env!');
  }

  const db = new KrikbuzzDB(config.sqlitePath, config);
  const bus = createPubSubBus(config.redisUrl, config.instanceId);
  await bus.connect();

  const ai = new KrikbuzzAI(config);

  const getMatchSnapshot = (matchId) => {
    const match = db.getMatch(matchId);
    if (!match) return null;
    const cycleBalls = db.getCycleBalls(matchId, match.currentCycle);
    return computeMatchSnapshot(match, cycleBalls, match.currentCycle);
  };

  const hub = new MatchWebSocketHub({
    db,
    bus,
    getMatchSnapshot,
    instanceId: config.instanceId,
  });
  await hub.init();

  const push = new PushNotificationManager({ db, hub });

  const simulator = new BallSimulator({
    db,
    hub,
    ai,
    push,
    intervalMs: config.simulatorIntervalMs,
    enabled: config.simulatorEnabled,
  });

  const chatLimiter = new SlidingWindowRateLimiter({
    maxRequests: config.chatRateLimitMax,
    windowMs: config.chatRateLimitWindowMs,
  });
  const authLimiter = new SlidingWindowRateLimiter({
    maxRequests: config.authRateLimitMax,
    windowMs: config.authRateLimitWindowMs,
  });

  const handleRequest = createRequestHandler({
    config,
    db,
    hub,
    simulator,
    ai,
    push,
    chatLimiter,
    authLimiter,
    getMatchSnapshot,
  });

  const server = http.createServer(handleRequest);
  server.on('upgrade', (req, socket, head) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      hub.handleUpgrade(req, socket, head, url);
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
    }
  });

  async function start() {
    simulator.start();
    await new Promise((resolve) => {
      server.listen(config.port, config.host, resolve);
    });
    const addr = server.address();
    logger.info('Krikbuzz Live server started', {
      url: `http://${config.host}:${addr.port}`,
      instanceId: config.instanceId,
      bus: bus.status().mode,
      aiProvider: ai.provider.name,
      simulatorEnabled: config.simulatorEnabled,
      simulatorIntervalMs: config.simulatorIntervalMs,
    });
    return addr;
  }

  async function close() {
    simulator.stop();
    chatLimiter.close();
    authLimiter.close();
    hub.close();
    await bus.close();
    await new Promise((resolve) => server.close(() => resolve()));
    db.close();
  }

  return { server, db, hub, bus, simulator, ai, push, config, start, close };
}

// Run directly when invoked as main entry point
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const app = await createApp();
  await app.start();

  const shutdown = async (signal) => {
    logger.info(`Received ${signal}, shutting down gracefully...`);
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
