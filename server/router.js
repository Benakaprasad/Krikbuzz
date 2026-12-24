import fs from 'node:fs';
import path from 'node:path';
import { resolveUser, signToken } from './auth.js';
import { verifyPassword } from './db.js';
import { computeMatchSnapshot } from './cricket.js';
import { VALID_BUCKETS, validateBucket, isOverLocked } from './predictions.js';
import { moderateChatMessage } from './moderation.js';
import { logger } from './logger.js';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), geolocation=(), payment=(), microphone=(self)',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
};

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...SECURITY_HEADERS,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    ...extraHeaders,
  });
  res.end(body);
}

function stripControlChars(str) {
  return String(str || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
}

function safeDecodeURIComponent(str) {
  try {
    return decodeURIComponent(str);
  } catch {
    return null;
  }
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        const err = new Error('Request body too large');
        err.status = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw.trim() ? JSON.parse(raw) : {});
      } catch {
        const err = new Error('Invalid JSON payload');
        err.status = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

function isValidEmail(email) {
  return typeof email === 'string' && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

export function createRequestHandler({
  config,
  db,
  hub,
  simulator,
  ai,
  push,
  chatLimiter,
  authLimiter,
  getMatchSnapshot,
}) {
  return async function handleRequest(req, res) {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;
    const method = req.method || 'GET';

    // Handle CORS preflight cleanly
    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Max-Age': '86400',
      });
      res.end();
      return;
    }

    try {
      // --- 1. Health & Metrics ---
      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          status: 'ok',
          instanceId: config.instanceId,
          uptimeSec: Math.round(process.uptime()),
          bus: hub.bus.status(),
          ai: ai.provider.name,
          llmConfigured: ai.hasLlm(),
          wsConnections: hub.metrics().connections,
          timestamp: new Date().toISOString(),
        });
      }

      if (method === 'GET' && pathname === '/api/metrics') {
        const user = resolveUser(req, db, config.jwtSecret);
        if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
        if (user.role !== 'admin') return sendJson(res, 403, { error: 'Forbidden: admin role required.' });
        return sendJson(res, 200, {
          instanceId: config.instanceId,
          uptimeSec: Math.round(process.uptime()),
          memoryMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1)),
          ws: hub.metrics(),
          ai: ai.status(),
          simulator: simulator.status(),
        });
      }

      // --- 2. Auth & Roles (M1) ---
      if (method === 'POST' && pathname === '/api/auth/signup') {
        const ip = getClientIp(req);
        const rl = authLimiter.consume(`signup:${ip}`);
        if (!rl.allowed) {
          return sendJson(res, 429, { error: 'Too many signup attempts. Please try again shortly.' }, { 'Retry-After': String(rl.retryAfterSec) });
        }

        const body = await readJsonBody(req, config.maxBodyBytes);
        const { email, password, name } = body || {};

        if (!isValidEmail(email)) {
          return sendJson(res, 400, { error: 'A valid email address is required.' });
        }
        if (typeof password !== 'string' || password.length < 6 || password.length > 128) {
          return sendJson(res, 400, { error: 'Password must be between 6 and 128 characters.' });
        }
        const safeName = stripControlChars(name);
        if (typeof name !== 'string' || safeName.length < 2 || safeName.length > 60) {
          return sendJson(res, 400, { error: 'Name must be between 2 and 60 characters.' });
        }

        const existing = db.getUserByEmail(email);
        if (existing) {
          return sendJson(res, 409, { error: 'An account with this email already exists.' });
        }

        // Security invariant: never trust client-supplied role on signup
        const user = db.createUser({ email, name: safeName, password, role: 'fan' });
        const token = signToken(user, config.jwtSecret, config.jwtExpiresInSeconds);
        return sendJson(res, 201, { token, user });
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        const ip = getClientIp(req);
        const rl = authLimiter.consume(`login:${ip}`);
        if (!rl.allowed) {
          return sendJson(res, 429, { error: 'Too many login attempts. Please wait a moment.' }, { 'Retry-After': String(rl.retryAfterSec) });
        }

        const body = await readJsonBody(req, config.maxBodyBytes);
        const { email, password } = body || {};
        if (!isValidEmail(email) || typeof password !== 'string' || !password || password.length > 128) {
          return sendJson(res, 400, { error: 'Email and password are required.' });
        }

        const row = db.getUserByEmail(email);
        if (!row || !verifyPassword(password, row.password_hash)) {
          return sendJson(res, 401, { error: 'Invalid email or password.' });
        }

        const user = { id: row.id, email: row.email, name: row.name, role: row.role };
        const token = signToken(user, config.jwtSecret, config.jwtExpiresInSeconds);
        return sendJson(res, 200, { token, user });
      }

      if (method === 'GET' && pathname === '/api/auth/me') {
        const user = resolveUser(req, db, config.jwtSecret);
        if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
        return sendJson(res, 200, { user });
      }

      // --- 3. Push Notification Config & Subscribe (Bonus) ---
      if (method === 'GET' && pathname === '/api/push/config') {
        const matchId = url.searchParams.get('matchId') || 'demo';
        return sendJson(res, 200, push.config(matchId));
      }

      if (method === 'POST' && pathname === '/api/push/subscribe') {
        const ip = getClientIp(req);
        const rl = authLimiter.consume(`push:${ip}`);
        if (!rl.allowed) {
          return sendJson(res, 429, { error: 'Too many subscription requests.' }, { 'Retry-After': String(rl.retryAfterSec) });
        }
        const user = resolveUser(req, db, config.jwtSecret);
        const body = await readJsonBody(req, config.maxBodyBytes);
        const matchId = String(body.matchId || 'demo');
        if (!db.getMatch(matchId)) {
          return sendJson(res, 404, { error: `Match '${matchId}' not found.` });
        }
        const saved = push.subscribe({ matchId, userId: user?.id || null, subscription: body.subscription });
        return sendJson(res, 201, { subscribed: true, ...saved });
      }

      if (method === 'DELETE' && pathname === '/api/push/subscribe') {
        const user = resolveUser(req, db, config.jwtSecret);
        if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
        const body = await readJsonBody(req, config.maxBodyBytes);
        push.unsubscribe(body?.endpoint);
        return sendJson(res, 200, { unsubscribed: true });
      }

      // --- 4. Matches List ---
      if (method === 'GET' && pathname === '/api/matches') {
        const matches = db.listMatches().map((m) => {
          const snapshot = getMatchSnapshot(m.id);
          return {
            id: m.id,
            title: m.title,
            shortTitle: m.shortTitle,
            series: m.series,
            venue: m.venue,
            format: m.format,
            mode: snapshot.mode,
            paused: simulator.isPaused(m.id),
            maxOvers: m.maxOvers,
            toss: m.toss,
            status: snapshot.status,
            result: snapshot.result,
            cycle: m.currentCycle,
            lastSeq: snapshot.lastSeq,
            teamA: { code: m.teamA.code, name: m.teamA.name, color: m.teamA.color },
            teamB: { code: m.teamB.code, name: m.teamB.name, color: m.teamB.color },
            score: snapshot.score,
          };
        });
        return sendJson(res, 200, { matches });
      }

      // --- 5. Match-scoped routes: /api/matches/:id/... ---
      const matchRoute = pathname.match(/^\/api\/matches\/([^/]+)(?:\/([^/]+))?$/);
      if (matchRoute) {
        const matchId = safeDecodeURIComponent(matchRoute[1]);
        if (matchId === null) {
          return sendJson(res, 400, { error: 'Malformed match identifier.' });
        }
        const sub = matchRoute[2] || '';
        const match = db.getMatch(matchId);
        if (!match) {
          return sendJson(res, 404, { error: `Match '${matchId}' not found.` });
        }

        // GET /api/matches/:id
        if (method === 'GET' && !sub) {
          const snapshot = getMatchSnapshot(matchId);
          const summaries = db.getInningsSummaries(matchId, match.currentCycle);
          const recentBalls = db.getRecentBalls(matchId, 24);
          return sendJson(res, 200, {
            match: snapshot,
            recentBalls,
            summaries,
          });
        }

        // GET /api/matches/:id/balls?since=<seq>
        if (method === 'GET' && sub === 'balls') {
          const sinceParam = url.searchParams.get('since');
          let since = 0;
          if (sinceParam !== null && sinceParam !== '') {
            const parsed = Number.parseInt(sinceParam, 10);
            if (!Number.isFinite(parsed)) {
              return sendJson(res, 400, { error: '`since` query param must be an integer sequence number.' });
            }
            since = parsed;
          }
          const limitParam = url.searchParams.get('limit');
          const limit = limitParam ? Number.parseInt(limitParam, 10) || 500 : 500;
          const balls = db.getBallsSince(matchId, since, limit);
          return sendJson(res, 200, {
            matchId,
            since,
            count: balls.length,
            lastSeq: balls.length > 0 ? balls[balls.length - 1].seq : since,
            balls,
          });
        }

        // GET /api/matches/:id/summary (G2)
        if (method === 'GET' && sub === 'summary') {
          const summaries = db.getInningsSummaries(matchId, match.currentCycle);
          return sendJson(res, 200, { matchId, cycle: match.currentCycle, summaries });
        }

        // GET /api/matches/:id/predictions (user's own predictions)
        if (method === 'GET' && sub === 'predictions') {
          const user = resolveUser(req, db, config.jwtSecret);
          if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
          const predictions = db.getUserPredictions(matchId, user.id);
          const snapshot = getMatchSnapshot(matchId);
          return sendJson(res, 200, {
            predictions,
            nextPredictableOver: snapshot.nextPredictableOver,
            cycle: match.currentCycle,
          });
        }

        // POST /api/matches/:id/predictions {innings, over, bucket}
        if (method === 'POST' && sub === 'predictions') {
          const user = resolveUser(req, db, config.jwtSecret);
          if (!user) return sendJson(res, 401, { error: 'Authentication required to submit predictions.' });

          const body = await readJsonBody(req, config.maxBodyBytes);
          const innings = Number.parseInt(body?.innings, 10);
          const over = Number.parseInt(body?.over, 10);
          const bucket = String(body?.bucket || '').trim();

          if (![1, 2].includes(innings)) {
            return sendJson(res, 400, { error: '`innings` must be 1 or 2.' });
          }
          if (!Number.isFinite(over) || over < 1 || over > match.maxOvers) {
            return sendJson(res, 400, { error: `\`over\` must be between 1 and ${match.maxOvers}.` });
          }
          if (!validateBucket(bucket)) {
            return sendJson(res, 400, { error: `\`bucket\` must be one of: ${VALID_BUCKETS.join(', ')}.` });
          }

          const snapshot = getMatchSnapshot(matchId);
          const lock = isOverLocked({ db, match, snapshot, innings, over });
          if (lock.locked) {
            return sendJson(res, 409, { error: lock.reason, code: 'OVER_LOCKED' });
          }

          const existing = db.getUserPredictionForOver(matchId, match.currentCycle, user.id, innings, over);
          if (existing) {
            return sendJson(res, 409, {
              error: `You have already predicted '${existing.bucket}' for innings ${innings}, over ${over}.`,
              code: 'DUPLICATE_PREDICTION',
            });
          }

          try {
            const prediction = db.createPrediction({
              matchId,
              cycle: match.currentCycle,
              userId: user.id,
              innings,
              over,
              bucket,
            });
            return sendJson(res, 201, { prediction });
          } catch (err) {
            if (String(err.message).includes('UNIQUE')) {
              return sendJson(res, 409, { error: 'Duplicate prediction for this over.', code: 'DUPLICATE_PREDICTION' });
            }
            throw err;
          }
        }

        // GET /api/matches/:id/leaderboard
        if (method === 'GET' && sub === 'leaderboard') {
          const user = resolveUser(req, db, config.jwtSecret);
          const leaderboard = db.getLeaderboard(matchId);
          const me = user ? leaderboard.find((e) => e.userId === user.id) || null : null;
          return sendJson(res, 200, { matchId, leaderboard, me });
        }

        // GET /api/matches/:id/chat
        if (method === 'GET' && sub === 'chat') {
          const limit = Number.parseInt(url.searchParams.get('limit') || '50', 10) || 50;
          const messages = db.getChatMessages(matchId, limit);
          return sendJson(res, 200, { matchId, messages });
        }

        // POST /api/matches/:id/chat {text} -> 422 AI moderation, 429 rate limit (5 msgs / 10s)
        if (method === 'POST' && sub === 'chat') {
          const user = resolveUser(req, db, config.jwtSecret);
          if (!user) return sendJson(res, 401, { error: 'Authentication required to post in fan chat.' });

          const body = await readJsonBody(req, config.maxBodyBytes);
          const text = typeof body?.text === 'string' ? body.text.trim() : '';

          // Two-layer AI moderation (returns HTTP 422 on abuse / policy violation)
          // Checked before consuming the normal chat quota so a blocked message doesn't
          // break legitimate subsequent messages (while still guarding abuse floods via authLimiter).
          const moderation = await moderateChatMessage(text, ai);
          if (!moderation.allowed) {
            const abuseRl = authLimiter.consume(`chat-abuse:${user.id}`);
            if (!abuseRl.allowed) {
              return sendJson(
                res,
                429,
                { error: 'Too many blocked messages. Please slow down.', retryAfterSec: abuseRl.retryAfterSec },
                { 'Retry-After': String(abuseRl.retryAfterSec) }
              );
            }
            return sendJson(res, 422, {
              error: moderation.reason || 'Message blocked by AI moderation.',
              moderated: true,
              layer: moderation.layer,
            });
          }

          // Rate limit: 5 accepted messages per 10 seconds per user
          const rl = chatLimiter.consume(`chat:${user.id}`);
          if (!rl.allowed) {
            return sendJson(
              res,
              429,
              {
                error: `Rate limit exceeded: max ${config.chatRateLimitMax} messages per ${Math.round(config.chatRateLimitWindowMs / 1000)} seconds.`,
                retryAfterSec: rl.retryAfterSec,
              },
              { 'Retry-After': String(rl.retryAfterSec) }
            );
          }

          const message = db.createChatMessage({
            matchId,
            userId: user.id,
            userName: user.name,
            userRole: user.role,
            text,
          });

          await hub.broadcast(matchId, {
            type: 'chat',
            matchId,
            message,
          });

          return sendJson(res, 201, { message, remaining: rl.remaining });
        }

        // POST /api/matches/:id/ask {question}
        if (method === 'POST' && sub === 'ask') {
          const body = await readJsonBody(req, config.maxBodyBytes);
          const question = typeof body?.question === 'string' ? body.question : '';
          const cycleBalls = db.getCycleBalls(matchId, match.currentCycle);
          const snapshot = computeMatchSnapshot(match, cycleBalls, match.currentCycle);
          const leaderboard = db.getLeaderboard(matchId);
          const result = await ai.askMatch({ question, snapshot, leaderboard, balls: cycleBalls });
          return sendJson(res, 200, result);
        }

        // POST /api/matches/:id/simulate (ADMIN ONLY)
        if (method === 'POST' && sub === 'simulate') {
          const user = resolveUser(req, db, config.jwtSecret);
          if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
          if (user.role !== 'admin') {
            return sendJson(res, 403, { error: 'Forbidden: admin role required to simulate deliveries.' });
          }

          const body = await readJsonBody(req, config.maxBodyBytes);
          const allowedEvents = ['six', 'four', 'wicket', 'wide', 'noball', 'dot'];
          const forcedEvent = body?.event && allowedEvents.includes(body.event) ? body.event : null;
          const result = await simulator.step(matchId, { forcedEvent });
          return sendJson(res, 200, {
            ball: result.ball,
            score: result.score,
            predictionResults: result.predictionResults,
            inningsSummary: result.inningsSummary,
          });
        }
      }

      // --- 6. Admin Simulator / Replay Controls ---
      const adminSimRoute = pathname.match(/^\/api\/admin\/matches\/([^/]+)\/simulator$/);
      if (adminSimRoute) {
        const user = resolveUser(req, db, config.jwtSecret);
        if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
        if (user.role !== 'admin') return sendJson(res, 403, { error: 'Forbidden: admin role required.' });

        const matchId = decodeURIComponent(adminSimRoute[1]);
        if (!db.getMatch(matchId)) {
          return sendJson(res, 404, { error: `Match '${matchId}' not found.` });
        }

        if (method === 'GET') {
          return sendJson(res, 200, { simulator: simulator.status(matchId), ai: ai.status(), ws: hub.metrics() });
        }
        if (method === 'POST') {
          const body = await readJsonBody(req, config.maxBodyBytes);
          if (typeof body.paused === 'boolean') simulator.setPaused(body.paused, matchId);
          if (body.intervalMs !== undefined) simulator.setIntervalMs(body.intervalMs);
          if (body.reset === true) {
            const updated = db.advanceCycle(matchId);
            const snapshot = getMatchSnapshot(matchId);
            await hub.broadcast(matchId, {
              type: 'match_reset',
              matchId,
              cycle: updated.currentCycle,
              message: `Admin started a fresh ${snapshot.mode === 'replay' ? 'replay' : 'match cycle'}.`,
              snapshot,
              timestamp: new Date().toISOString(),
            });
          }
          return sendJson(res, 200, { simulator: simulator.status(matchId) });
        }
      }

      // Unknown API endpoint
      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { error: `API route not found: ${method} ${pathname}` });
      }

      // --- 7. Static File Serving & SPA Fallback ---
      if (method !== 'GET' && method !== 'HEAD') {
        return sendJson(res, 405, { error: 'Method not allowed' });
      }

      const decodedStaticPath = safeDecodeURIComponent(pathname);
      if (decodedStaticPath === null) {
        return sendJson(res, 400, { error: 'Malformed URL path.' });
      }
      const safePath = path.normalize(decodedStaticPath).replace(/^(\.\.[/\\])+/, '');
      let filePath = path.join(config.publicDir, safePath === '/' ? 'index.html' : safePath);

      // Guard against path traversal
      if (!filePath.startsWith(config.publicDir)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        // SPA fallback for client routes
        filePath = path.join(config.publicDir, 'index.html');
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const cacheControl = ['.html', '.js', '.mjs', '.css', '.webmanifest'].includes(ext)
        ? 'no-cache, must-revalidate'
        : 'public, max-age=3600';

      const content = fs.readFileSync(filePath);
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': cacheControl,
        ...SECURITY_HEADERS,
      });
      res.end(method === 'HEAD' ? undefined : content);
    } catch (err) {
      const status = err.status || 500;
      if (status >= 500) {
        logger.error('Unhandled request error', { method, pathname, error: err.message, stack: err.stack });
      }
      sendJson(res, status, { error: status >= 500 ? 'Internal server error' : err.message });
    }
  };
}
