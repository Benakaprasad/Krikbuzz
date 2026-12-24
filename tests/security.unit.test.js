import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidPushEndpoint } from '../server/push.js';
import { signToken, verifyToken } from '../server/auth.js';
import { hashPassword, verifyPassword, KrikbuzzDB } from '../server/db.js';
import { config } from '../server/config.js';
import { createApp } from '../server/index.js';

test('SSRF guard permits only HTTPS recognized browser push domains', () => {
  assert.equal(isValidPushEndpoint('https://fcm.googleapis.com/fcm/send/abc123'), true);
  assert.equal(isValidPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc'), true);
  assert.equal(isValidPushEndpoint('https://web.push.apple.com/abc'), true);
  assert.equal(isValidPushEndpoint('https://wns2-bl2p.notify.windows.com/w/?token=abc'), true);

  // Blocked SSRF targets
  assert.equal(isValidPushEndpoint('http://fcm.googleapis.com/fcm/send/abc'), false);
  assert.equal(isValidPushEndpoint('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isValidPushEndpoint('https://127.0.0.1:8080/internal'), false);
  assert.equal(isValidPushEndpoint('https://localhost/admin'), false);
  assert.equal(isValidPushEndpoint('https://evil.example.com/hook'), false);
  assert.equal(isValidPushEndpoint('https://user:pass@fcm.googleapis.com/fcm/send/a'), false);
  assert.equal(isValidPushEndpoint('https://[::1]/'), false);
  assert.equal(isValidPushEndpoint('javascript:alert(1)'), false);
});

test('JWT verification blocks alg:none, tampering, expiry, and oversized tokens', () => {
  const secret = 'super-strong-unit-test-secret-0123456789';
  const user = { id: 'usr_1', email: 'fan@test.dev', name: 'Fan', role: 'fan' };
  const valid = signToken(user, secret, 60);
  assert.equal(verifyToken(valid, secret)?.sub, 'usr_1');

  // Tampered payload (role escalated to admin)
  const [h, , s] = valid.split('.');
  const forgedPayload = Buffer.from(JSON.stringify({ sub: 'usr_1', role: 'admin', exp: Math.floor(Date.now() / 1000) + 60 })).toString('base64url');
  assert.equal(verifyToken(`${h}.${forgedPayload}.${s}`, secret), null);

  // alg: none attack
  const noneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  assert.equal(verifyToken(`${noneHeader}.${forgedPayload}.`, secret), null);

  // Wrong secret
  assert.equal(verifyToken(valid, 'different-secret-9876543210'), null);

  // Expired token
  const expired = signToken(user, secret, -10);
  assert.equal(verifyToken(expired, secret), null);

  // Oversized token DoS guard
  assert.equal(verifyToken('a'.repeat(3000), secret), null);
});

test('scrypt hashes are uniquely salted and password_hash is never projected by getUserById', () => {
  const h1 = hashPassword('CorrectHorseBattery');
  const h2 = hashPassword('CorrectHorseBattery');
  assert.notEqual(h1, h2);
  assert.equal(verifyPassword('CorrectHorseBattery', h1), true);
  assert.equal(verifyPassword('WrongPassword', h1), false);

  const db = new KrikbuzzDB(':memory:', config);
  try {
    const created = db.createUser({ email: 'privacy@test.dev', name: 'Privacy Check', password: 'Password123', role: 'fan' });
    const fetched = db.getUserById(created.id);
    assert.equal(fetched.password_hash, undefined);
    assert.equal(fetched.email, 'privacy@test.dev');
  } finally {
    db.close();
  }
});

test('HTTP security hardening: CSP headers, admin-gated metrics, SSRF rejection, malformed URL, password cap', async () => {
  const app = await createApp({
    port: 0,
    host: '127.0.0.1',
    sqlitePath: ':memory:',
    simulatorEnabled: false,
    jwtSecret: 'security-test-secret-0123456789abcdef',
  });
  const addr = await app.start();
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // CSP and frame protections on HTML & JSON
    const htmlRes = await fetch(`${base}/`);
    assert.ok(htmlRes.headers.get('content-security-policy')?.includes("frame-ancestors 'none'"));
    assert.equal(htmlRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');

    // /api/metrics requires admin role
    assert.equal((await fetch(`${base}/api/metrics`)).status, 401);

    const signup = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'secfan@test.dev', password: 'Password123', name: 'Sec Fan' }),
    });
    const fanToken = (await signup.json()).token;
    assert.equal((await fetch(`${base}/api/metrics`, { headers: { Authorization: `Bearer ${fanToken}` } })).status, 403);

    const adminLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: app.config.adminEmail, password: app.config.adminPassword }),
    });
    const adminToken = (await adminLogin.json()).token;
    assert.equal((await fetch(`${base}/api/metrics`, { headers: { Authorization: `Bearer ${adminToken}` } })).status, 200);

    // Oversized password rejected (prevents scrypt CPU DoS)
    const hugePw = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'dos@test.dev', password: 'x'.repeat(200), name: 'DoS Test' }),
    });
    assert.equal(hugePw.status, 400);

    // SSRF push endpoint rejected
    const ssrf = await fetch(`${base}/api/push/subscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ matchId: 'demo', subscription: { endpoint: 'http://169.254.169.254/latest/meta-data/' } }),
    });
    assert.equal(ssrf.status, 400);

    // Malformed percent-encoding returns 400 (never 500)
    const badUrl = await fetch(`${base}/api/matches/%E0%A4%A`);
    assert.equal(badUrl.status, 400);

    // User emails never exposed in public chat or leaderboard
    await fetch(`${base}/api/matches/demo/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ text: 'Clean message!' }),
    });
    const chatRes = await (await fetch(`${base}/api/matches/demo/chat`)).json();
    assert.equal(JSON.stringify(chatRes).includes('secfan@test.dev'), false);
  } finally {
    await app.close();
  }
});
