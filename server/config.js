import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');

function loadDotEnv() {
  const envPath = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadDotEnv();

function intEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function boolEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(raw).toLowerCase());
}

const ephemeralSecret = crypto.randomBytes(32).toString('hex');

export const config = {
  env: process.env.NODE_ENV || 'development',
  port: intEnv('PORT', 3000),
  host: process.env.HOST || '0.0.0.0',
  instanceId: process.env.INSTANCE_ID || `api-${crypto.randomBytes(3).toString('hex')}`,

  sqlitePath: process.env.SQLITE_PATH
    ? path.resolve(ROOT_DIR, process.env.SQLITE_PATH)
    : path.join(ROOT_DIR, 'data', 'krikbuzz.sqlite'),

  jwtSecret: process.env.JWT_SECRET || ephemeralSecret,
  jwtUsingEphemeralSecret: !process.env.JWT_SECRET,
  jwtExpiresInSeconds: intEnv('JWT_EXPIRES_IN_SECONDS', 60 * 60 * 24 * 7),

  adminEmail: (process.env.ADMIN_EMAIL || 'admin@krikbuzz.live').toLowerCase(),
  adminPassword: process.env.ADMIN_PASSWORD || 'Admin@Krikbuzz2026',
  adminName: process.env.ADMIN_NAME || 'Match Director',

  demoFanEmail: (process.env.DEMO_FAN_EMAIL || 'fan@krikbuzz.live').toLowerCase(),
  demoFanPassword: process.env.DEMO_FAN_PASSWORD || 'Fan@Krikbuzz2026',
  demoFanName: process.env.DEMO_FAN_NAME || 'Aarav Sharma',

  simulatorEnabled: boolEnv('SIMULATOR_ENABLED', true),
  simulatorIntervalMs: Math.max(500, intEnv('SIMULATOR_INTERVAL_MS', 2500)),
  demoMaxOvers: Math.max(2, Math.min(20, intEnv('DEMO_MAX_OVERS', 10))),
  demoWicketsLimit: Math.max(3, Math.min(10, intEnv('DEMO_WICKETS_LIMIT', 10))),
  maxStoredCycles: intEnv('MAX_STORED_CYCLES', 5),

  redisUrl: (process.env.REDIS_URL || '').trim(),

  geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
  geminiModel: process.env.GEMINI_MODEL || 'gemini-2.0-flash',
  groqApiKey: (process.env.GROQ_API_KEY || '').trim(),
  groqModel: process.env.GROQ_MODEL || 'llama-3.1-8b-instant',
  openRouterApiKey: (process.env.OPENROUTER_API_KEY || '').trim(),
  openRouterModel: process.env.OPENROUTER_MODEL || 'meta-llama/llama-3.1-8b-instruct:free',
  aiTimeoutMs: intEnv('AI_TIMEOUT_MS', 4500),

  chatRateLimitMax: intEnv('CHAT_RATE_LIMIT_MAX', 5),
  chatRateLimitWindowMs: intEnv('CHAT_RATE_LIMIT_WINDOW_MS', 10_000),
  authRateLimitMax: intEnv('AUTH_RATE_LIMIT_MAX', 100),
  authRateLimitWindowMs: intEnv('AUTH_RATE_LIMIT_WINDOW_MS', 60_000),

  maxBodyBytes: 64 * 1024,
  publicDir: path.join(ROOT_DIR, 'public'),
};
