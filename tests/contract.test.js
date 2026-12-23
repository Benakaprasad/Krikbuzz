import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/index.js';

function waitForWsMessages(ws, predicate, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const received = [];
    const timer = setTimeout(() => {
      ws.removeEventListener('message', onMsg);
      reject(new Error(`Timed out waiting for WS condition. Got ${received.length} messages: ${JSON.stringify(received.map((m) => m.type + (m.seq ? '#' + m.seq : '')))}`));
    }, timeoutMs);

    const onMsg = (ev) => {
      const msg = JSON.parse(ev.data);
      received.push(msg);
      if (predicate(received, msg)) {
        clearTimeout(timer);
        ws.removeEventListener('message', onMsg);
        resolve(received);
      }
    };
    ws.addEventListener('message', onMsg);
  });
}

test('full Krikbuzz Live API & WebSocket contract end-to-end', async () => {
  const app = await createApp({
    port: 0,
    host: '127.0.0.1',
    sqlitePath: ':memory:',
    simulatorEnabled: false,
    redisUrl: '',
    jwtSecret: 'test-secret-for-contract-suite-12345',
    geminiApiKey: '',
    groqApiKey: '',
    openRouterApiKey: '',
    demoMaxOvers: 2,
  });
  const addr = await app.start();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsUrl = `ws://127.0.0.1:${addr.port}/ws`;

  const req = async (path, options = {}) => {
    const res = await fetch(`${baseUrl}${path}`, {
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        ...(options.headers || {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data, headers: res.headers };
  };

  try {
    // 1. Health contract
    const health = await req('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.status, 'ok');

    // 2. Auth signup + server-side role enforcement (cannot self-assign admin!)
    const signup = await req('/api/auth/signup', {
      method: 'POST',
      body: { email: 'alice@test.dev', password: 'password123', name: 'Alice Fan', role: 'admin' },
    });
    assert.equal(signup.status, 201);
    assert.ok(signup.data.token);
    assert.equal(signup.data.user.role, 'fan');
    const fanToken = signup.data.token;

    // Login wrong password -> 401
    const badLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { email: 'alice@test.dev', password: 'wrong' },
    });
    assert.equal(badLogin.status, 401);

    // Admin login
    const adminLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { email: app.config.adminEmail, password: app.config.adminPassword },
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.data.user.role, 'admin');
    const adminToken = adminLogin.data.token;

    // 3. Simulate RBAC: 401 unauthed, 403 fan, 200 admin
    assert.equal((await req('/api/matches/demo/simulate', { method: 'POST' })).status, 401);
    assert.equal((await req('/api/matches/demo/simulate', { method: 'POST', token: fanToken })).status, 403);

    // 4. Matches list contains demo (simulator) AND classic-chase (replay)
    const matches = await req('/api/matches');
    assert.equal(matches.status, 200);
    assert.equal(matches.data.matches.find((m) => m.id === 'demo')?.mode, 'simulator');
    assert.equal(matches.data.matches.find((m) => m.id === 'classic-chase')?.mode, 'replay');

    // Admin pause/resume per match works, fan forbidden (403)
    assert.equal((await req('/api/admin/matches/demo/simulator', { method: 'POST', token: fanToken, body: { paused: true } })).status, 403);
    const paused = await req('/api/admin/matches/demo/simulator', { method: 'POST', token: adminToken, body: { paused: true } });
    assert.equal(paused.status, 200);
    assert.equal(paused.data.simulator.paused, true);
    const resumed = await req('/api/admin/matches/demo/simulator', { method: 'POST', token: adminToken, body: { paused: false } });
    assert.equal(resumed.data.simulator.paused, false);

    // 5. Predictions BEFORE over 1 starts
    const pred1 = await req('/api/matches/demo/predictions', {
      method: 'POST',
      token: fanToken,
      body: { innings: 1, over: 1, bucket: '6-10' },
    });
    assert.equal(pred1.status, 201);

    // Duplicate prediction rejected (409)
    const dup = await req('/api/matches/demo/predictions', {
      method: 'POST',
      token: fanToken,
      body: { innings: 1, over: 1, bucket: '0-5' },
    });
    assert.equal(dup.status, 409);

    // Invalid bucket rejected (400)
    const badBucket = await req('/api/matches/demo/predictions', {
      method: 'POST',
      token: fanToken,
      body: { innings: 1, over: 2, bucket: '12-18' },
    });
    assert.equal(badBucket.status, 400);

    // 6. Admin simulates 3 balls of over 1
    for (let i = 0; i < 3; i++) {
      const sim = await req('/api/matches/demo/simulate', {
        method: 'POST',
        token: adminToken,
        body: { event: i === 0 ? 'four' : 'dot' },
      });
      assert.equal(sim.status, 200);
      assert.equal(sim.data.ball.seq, i + 1);
    }

    // Over 1 has started -> now locked (409) for a second fan
    const bobSignup = await req('/api/auth/signup', {
      method: 'POST',
      body: { email: 'bob@test.dev', password: 'password123', name: 'Bob Fan' },
    });
    const bobToken = bobSignup.data.token;
    const lockedPred = await req('/api/matches/demo/predictions', {
      method: 'POST',
      token: bobToken,
      body: { innings: 1, over: 1, bucket: '0-5' },
    });
    assert.equal(lockedPred.status, 409);

    // Bob predicts over 2 BEFORE over 2 starts
    const bobOver2 = await req('/api/matches/demo/predictions', {
      method: 'POST',
      token: bobToken,
      body: { innings: 1, over: 2, bucket: '11+' },
    });
    assert.equal(bobOver2.status, 201);

    // 7. REST balls?since=1 returns seq 2 and 3 in order
    const sinceRes = await req('/api/matches/demo/balls?since=1');
    assert.equal(sinceRes.status, 200);
    assert.deepEqual(sinceRes.data.balls.map((b) => b.seq), [2, 3]);

    // 8. WebSocket gap-free replay: connect with since=1, expect missed balls [2, 3] BEFORE live [4]
    const ws = new WebSocket(`${wsUrl}?matchId=demo&since=1`);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    const replayPromise = waitForWsMessages(ws, (msgs) => {
      const ballSeqs = msgs.filter((m) => m.type === 'ball').map((m) => m.seq);
      return ballSeqs.includes(2) && ballSeqs.includes(3) && ballSeqs.includes(4);
    });

    // Give replay frame a beat then trigger live ball #4
    await new Promise((r) => setTimeout(r, 80));
    await req('/api/matches/demo/simulate', { method: 'POST', token: adminToken, body: { event: 'four' } });

    const wsMsgs = await replayPromise;
    const ballSeqs = wsMsgs.filter((m) => m.type === 'ball').map((m) => m.seq);
    assert.deepEqual(ballSeqs, [2, 3, 4]);
    ws.close();

    // Finish over 1 (balls 5 & 6) -> Alice's 6-10 prediction should score 10 exact pts (8 runs total!)
    await req('/api/matches/demo/simulate', { method: 'POST', token: adminToken, body: { event: 'dot' } });
    await req('/api/matches/demo/simulate', { method: 'POST', token: adminToken, body: { event: 'dot' } });

    const lb = await req('/api/matches/demo/leaderboard');
    assert.equal(lb.status, 200);
    assert.equal(lb.data.leaderboard[0].name, 'Alice Fan');
    assert.equal(lb.data.leaderboard[0].points, 10);

    // Complete over 2 (6 sixes = 36 runs -> bucket 11+) -> Bob gets 10 pts AND G2 Innings Summary created!
    for (let i = 0; i < 6; i++) {
      await req('/api/matches/demo/simulate', { method: 'POST', token: adminToken, body: { event: 'six' } });
    }
    const summaryRes = await req('/api/matches/demo/summary');
    assert.equal(summaryRes.status, 200);
    assert.equal(summaryRes.data.summaries.length, 1);
    assert.equal(summaryRes.data.summaries[0].highlights.length, 3);

    // 9. Ask the match (grounded + refusal)
    const askTop = await req('/api/matches/demo/ask', {
      method: 'POST',
      body: { question: 'Who is the top scorer?' },
    });
    assert.equal(askTop.status, 200);
    assert.equal(askTop.data.grounded, true);
    assert.equal(askTop.data.refused, false);
    assert.ok(askTop.data.answer.length > 10);

    const askRefuse = await req('/api/matches/demo/ask', {
      method: 'POST',
      body: { question: 'Who will win the match?' },
    });
    assert.equal(askRefuse.status, 200);
    assert.equal(askRefuse.data.refused, true);

    // 10. Fan chat: moderation (422) + rate limit (5 per 10s -> 6th returns 429)
    const abuse = await req('/api/matches/demo/chat', {
      method: 'POST',
      token: fanToken,
      body: { text: 'you are a fucking moron' },
    });
    assert.equal(abuse.status, 422);

    for (let i = 1; i <= 5; i++) {
      const okMsg = await req('/api/matches/demo/chat', {
        method: 'POST',
        token: fanToken,
        body: { text: `Great shot number ${i}!` },
      });
      assert.equal(okMsg.status, 201);
    }
    const rateLimited = await req('/api/matches/demo/chat', {
      method: 'POST',
      token: fanToken,
      body: { text: 'Sixth message inside 10s!' },
    });
    assert.equal(rateLimited.status, 429);
    assert.ok(rateLimited.headers.get('retry-after'));

    // 11. Free Hit rule enforced during simulation: noball -> free hit active -> wicket MUST be run out!
    const nb = await req('/api/matches/demo/simulate', { method: 'POST', token: adminToken, body: { event: 'noball' } });
    assert.equal(nb.status, 200);
    assert.equal(nb.data.score.isFreeHit, true);
    const fhWkt = await req('/api/matches/demo/simulate', { method: 'POST', token: adminToken, body: { event: 'wicket' } });
    assert.equal(fhWkt.status, 200);
    assert.equal(fhWkt.data.ball.dismissalKind, 'run out');
    assert.equal(fhWkt.data.score.isFreeHit, false);
  } finally {
    await app.close();
  }
});
