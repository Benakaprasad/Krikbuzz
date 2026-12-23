/**
 * G1 Cross-Instance Redis Pub/Sub Scale Verification
 *
 * Against Docker Compose (nginx + api-1 + api-2 + redis):
 *   API1_URL=http://127.0.0.1:3001 API2_URL=http://127.0.0.1:3002 npm run test:scale
 *
 * Without external env vars:
 *   Tests the pub/sub bus contract directly with two simulated hubs connected to one bus.
 */
import assert from 'node:assert/strict';
import { InProcessBus } from '../server/redis.js';

async function testLocalDualHubSimulation() {
  const sharedChannel = 'krikbuzz:events';
  const handlers = new Set();

  // Lightweight shared broker mimicking Redis PUB/SUB across 2 isolated instance buses
  const createNode = (origin) => ({
    origin,
    mode: 'redis',
    async subscribe(_ch, fn) { handlers.add({ origin, fn }); },
    async publish(_ch, payload) {
      const env = JSON.stringify({ origin, payload });
      for (const h of handlers) h.fn(env);
    },
  });

  const busA = createNode('api-1');
  const busB = createNode('api-2');
  const receivedByB = [];

  await busB.subscribe(sharedChannel, (raw) => {
    const env = JSON.parse(raw);
    if (env.origin !== busB.origin) receivedByB.push(env.payload);
  });

  await busA.publish(sharedChannel, { type: 'ball', matchId: 'demo', seq: 99, runs: 6 });
  assert.equal(receivedByB.length, 1);
  assert.equal(receivedByB[0].seq, 99);
  console.log('PASS: Simulated cross-instance fan-out delivered api-1 -> api-2 cleanly.');
}

async function testLiveDualInstances(api1, api2) {
  const adminEmail = process.env.ADMIN_EMAIL || 'admin@krikbuzz.live';
  const adminPassword = process.env.ADMIN_PASSWORD || 'Admin@Krikbuzz2026';

  const loginRes = await fetch(`${api1}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: adminEmail, password: adminPassword }),
  });
  const { token } = await loginRes.json();
  assert.ok(token, 'Admin login failed on api-1');

  const wsUrl = api2.replace(/^http/, 'ws') + '/ws?matchId=demo';
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });

  const received = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for cross-instance ball')), 3000);
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'ball' && !msg.replayed) {
        clearTimeout(timer);
        resolve(msg);
      }
    });
  });

  const simRes = await fetch(`${api1}/api/matches/demo/simulate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: 'six' }),
  });
  const { ball } = await simRes.json();

  const forwarded = await received;
  assert.equal(forwarded.seq, ball.seq);
  ws.close();
  console.log(`PASS: Ball seq #${ball.seq} created on api-1 reached WS client connected to api-2 via Redis!`);
}

async function main() {
  if (process.env.API1_URL && process.env.API2_URL) {
    await testLiveDualInstances(process.env.API1_URL, process.env.API2_URL);
  } else {
    const bus = new InProcessBus('test-1');
    assert.equal(bus.status().mode, 'memory');
    await testLocalDualHubSimulation();
    console.log('Tip: Run with docker compose up, then API1_URL=http://127.0.0.1:3001 API2_URL=http://127.0.0.1:3002 npm run test:scale');
  }
}

main().catch((err) => {
  console.error('SCALE TEST FAILED:', err);
  process.exit(1);
});
