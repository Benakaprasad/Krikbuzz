import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatOvers,
  calculateRunRate,
  computeInningsStats,
  computeMatchSnapshot,
  getBucketForRuns,
} from '../server/cricket.js';
import { MATCHES_SEED } from '../server/seed-data.js';

test('formatOvers counts legal balls strictly (never 0.6 or 4.6)', () => {
  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(5), '0.5');
  assert.equal(formatOvers(6), '1.0');
  assert.equal(formatOvers(29), '4.5');
  assert.equal(formatOvers(30), '5.0');
  assert.equal(formatOvers(60), '10.0');
});

test('calculateRunRate handles zero legal balls and rounds to 2 decimals', () => {
  assert.equal(calculateRunRate(0, 0), 0);
  assert.equal(calculateRunRate(10, 6), 10);
  assert.equal(calculateRunRate(25, 12), 12.5);
  assert.equal(calculateRunRate(17, 10), 10.2);
});

test('wides and no-balls add runs but do NOT advance overs or count as balls faced for wide', () => {
  const balls = [
    { seq: 1, innings: 1, over: 1, ballInOver: 1, isLegal: false, runs: 0, extraRuns: 1, extraType: 'wide', batter: 'A', nonStriker: 'B', bowler: 'X' },
    { seq: 2, innings: 1, over: 1, ballInOver: 1, isLegal: false, runs: 4, extraRuns: 1, extraType: 'noball', batter: 'A', nonStriker: 'B', bowler: 'X' },
    { seq: 3, innings: 1, over: 1, ballInOver: 1, isLegal: true, runs: 2, extraRuns: 0, extraType: null, batter: 'A', nonStriker: 'B', bowler: 'X' },
    { seq: 4, innings: 1, over: 1, ballInOver: 2, isLegal: true, runs: 0, extraRuns: 2, extraType: 'legbye', batter: 'A', nonStriker: 'B', bowler: 'X' },
  ];

  const stats = computeInningsStats(balls, { maxOvers: 10, wicketsLimit: 10 });
  assert.equal(stats.runs, 10); // 1 + 5 + 2 + 2
  assert.equal(stats.legalBalls, 2); // wide & noball excluded
  assert.equal(stats.overs, '0.2');
  assert.equal(stats.extras.wides, 1);
  assert.equal(stats.extras.noballs, 1);
  assert.equal(stats.extras.legbyes, 2);
  assert.equal(stats.extras.total, 4);

  const batterA = stats.batters.find((b) => b.name === 'A');
  assert.equal(batterA.runs, 6); // 4 off noball + 2 legal (legbye excluded)
  assert.equal(batterA.balls, 3); // wide excluded, noball + legal + legbye counted

  const bowlerX = stats.bowlers.find((b) => b.name === 'X');
  assert.equal(bowlerX.legalBalls, 2);
  assert.equal(bowlerX.runs, 8); // legbyes NOT charged to bowler
});

test('maidens, wickets, and run-out accounting work accurately', () => {
  const balls = [];
  for (let i = 1; i <= 6; i++) {
    balls.push({
      seq: i,
      innings: 1,
      over: 1,
      ballInOver: i,
      isLegal: true,
      runs: 0,
      extraRuns: 0,
      extraType: null,
      isWicket: i === 6,
      dismissalKind: i === 6 ? 'run out' : null,
      dismissal: i === 6 ? 'A run out (Y)' : null,
      dismissedBatter: i === 6 ? 'A' : null,
      batter: 'A',
      nonStriker: 'B',
      bowler: 'X',
    });
  }
  const stats = computeInningsStats(balls, { maxOvers: 10, wicketsLimit: 10 });
  assert.equal(stats.overs, '1.0');
  assert.equal(stats.wickets, 1);
  assert.equal(stats.bowlers[0].maidens, 1);
  assert.equal(stats.bowlers[0].wickets, 0); // run-out not credited to bowler
  assert.equal(stats.fallOfWickets.length, 1);
  assert.equal(stats.batters[0].isOut, true);
});

test('computeMatchSnapshot tracks target, chase completion, and buckets accurately', () => {
  const match = MATCHES_SEED[0];
  const balls = [
    ...Array.from({ length: 12 }, (_, i) => ({
      seq: i + 1,
      innings: 1,
      over: Math.floor(i / 6) + 1,
      ballInOver: (i % 6) + 1,
      isLegal: true,
      runs: 2,
      extraRuns: 0,
      extraType: null,
      isWicket: false,
      batter: 'Arjun Mehta',
      nonStriker: 'Rohan Kulkarni',
      bowler: 'Saurabh Chawla',
    })),
    {
      seq: 13,
      innings: 2,
      over: 1,
      ballInOver: 1,
      isLegal: true,
      runs: 6,
      extraRuns: 0,
      extraType: null,
      isWicket: false,
      batter: 'Karthik Gowda',
      nonStriker: 'Aryan Reddy',
      bowler: 'Vikramaditya Singh',
    },
  ];
  const snap = computeMatchSnapshot({ ...match, maxOvers: 2 }, balls, 1);
  assert.equal(snap.currentInnings, 2);
  assert.equal(snap.score.target, 25);
  assert.equal(snap.score.runsNeeded, 19);
  assert.equal(snap.score.remainingBalls, 11);
  assert.equal(getBucketForRuns(0), '0-5');
  assert.equal(getBucketForRuns(5), '0-5');
  assert.equal(getBucketForRuns(6), '6-10');
  assert.equal(getBucketForRuns(10), '6-10');
  assert.equal(getBucketForRuns(11), '11+');
});
