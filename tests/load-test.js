/**
 * 50-Client Realtime WebSocket Fan-Out Load Benchmark
 * Verifies Round 2 M3 evaluation requirement:
 * "50 clients on your live link, every ball to every client within 1 s"
 *
 * Usage:
 *   npm run test:load                                  # Spins up local test instance
 *   TARGET_URL=https://your-live-link.com npm run test:load  # Benchmarks a live deployment
 */
import assert from 'node:assert/strict';
import { createApp } from '../server/index.js';

const CLIENT_COUNT = Number(process.env.CLIENTS || 50);
const BALLS_TO_TEST = Number(process.env.BALLS || 5);

async function run() {
  let app = null;
  let baseUrl = process.env.TARGET_URL || '';
  let adminEmail = process.env.ADMIN_EMAIL || 'admin@krikbuzz.live';
  let adminPassword = process.env.ADMIN_PASSWORD || 'Admin@Krikbuzz2026';

  if (!baseUrl) {
    app = await createApp({
      port: 0,
      host: '127.0.0.1',
      sqlitePath: ':memory:',
      simulatorEnabled: false,
      jwtSecret: 'load-test-secret-12345',
      geminiApiKey: '',
      groqApiKey: '',
      openRouterApiKey: '',
    });
    const addr = await app.start();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  }

  const wsBase = baseUrl.replace(/^http/, 'ws');

  try {
    // Login as admin
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: adminEmail, password: adminPassword }),
    });
    const { token } = await loginRes.json();
    assert.ok(token, 'Admin login failed');

    // Open 50 concurrent WebSocket connections
    const sockets = [];
    const receivedBySeq = new Map();

    await Promise.all(
      Array.from({ length: CLIENT_COUNT }, (_, idx) => new Promise((resolve, reject) => {
        const ws = new WebSocket(`${wsBase}/ws?matchId=demo`);
        sockets.push(ws);
        ws.addEventListener('open', () => resolve(), { once: true });
        ws.addEventListener('error', (e) => reject(new Error(`WS ${idx} failed: ${e.message}`)), { once: true });
        ws.addEventListener('message', (ev) => {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'ball' && !msg.replayed) {
            if (!receivedBySeq.has(msg.seq)) receivedBySeq.set(msg.seq, []);
            receivedBySeq.get(msg.seq).push(performance.now());
          }
        });
      }))
    );

    console.log(`Connected ${CLIENT_COUNT} concurrent WebSocket clients to ${wsBase}`);

    const latencies = [];
    let totalExpected = 0;
    let totalDelivered = 0;

    for (let i = 0; i < BALLS_TO_TEST; i++) {
      const start = performance.now();
      const simRes = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const { ball } = await simRes.json();
      const seq = ball.seq;
      totalExpected += CLIENT_COUNT;

      // Wait up to 1500ms for all 50 clients to receive this seq
      const deadline = Date.now() + 1500;
      while (Date.now() < deadline) {
        const hits = receivedBySeq.get(seq) || [];
        if (hits.length >= CLIENT_COUNT) break;
        await new Promise((r) => setTimeout(r, 5));
      }

      const hits = receivedBySeq.get(seq) || [];
      totalDelivered += hits.length;
      const maxHit = hits.length > 0 ? Math.max(...hits) - start : Infinity;
      for (const ts of hits) latencies.push(ts - start);
      console.log(`Ball seq #${seq}: ${hits.length}/${CLIENT_COUNT} clients received (max=${maxHit.toFixed(1)}ms)`);
    }

    latencies.sort((a, b) => a - b);
    const p50 = latencies[Math.floor(latencies.length * 0.5)] || 0;
    const p95 = latencies[Math.floor(latencies.length * 0.95)] || 0;
    const p99 = latencies[Math.floor(latencies.length * 0.99)] || 0;
    const max = latencies[latencies.length - 1] || 0;

    console.log('\n--- Fan-out Benchmark Summary ---');
    console.log(`Delivered : ${totalDelivered}/${totalExpected} (${((totalDelivered / totalExpected) * 100).toFixed(2)}%)`);
    console.log(`P50       : ${p50.toFixed(2)} ms`);
    console.log(`P95       : ${p95.toFixed(2)} ms`);
    console.log(`P99       : ${p99.toFixed(2)} ms`);
    console.log(`Max       : ${max.toFixed(2)} ms`);

    assert.equal(totalDelivered, totalExpected, 'Every client must receive every ball');
    assert.ok(max < 1000, `Expected max latency < 1000ms, got ${max.toFixed(2)}ms`);

    sockets.forEach((ws) => ws.close());
    console.log('\nPASS: 50 clients received every ball in under 1 second!');
  } finally {
    if (app) await app.close();
  }
}

run().catch((err) => {
  console.error('LOAD TEST FAILED:', err);
  process.exit(1);
});
