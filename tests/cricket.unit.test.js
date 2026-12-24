import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatOvers,
  calculateRunRate,
  computeInningsStats,
  computeMatchSnapshot,
  computeWinProbability,
  getBucketForRuns,
} from '../server/cricket.js';
import { MATCHES_SEED } from '../server/seed-data.js';
import { CLASSIC_REPLAY_BALLS } from '../server/historical-replay.js';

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

test('Free Hit rule persists through wides and clears after a legal delivery', () => {
  const nb = [
    { seq: 1, innings: 1, over: 1, ballInOver: 1, isLegal: false, runs: 0, extraRuns: 1, extraType: 'noball', batter: 'A', nonStriker: 'B', bowler: 'X' },
  ];
  assert.equal(computeInningsStats(nb).isFreeHit, true);

  const nbPlusWide = [
    ...nb,
    { seq: 2, innings: 1, over: 1, ballInOver: 1, isLegal: false, runs: 0, extraRuns: 1, extraType: 'wide', batter: 'A', nonStriker: 'B', bowler: 'X' },
  ];
  assert.equal(computeInningsStats(nbPlusWide).isFreeHit, true);

  const resolved = [
    ...nbPlusWide,
    { seq: 3, innings: 1, over: 1, ballInOver: 1, isLegal: true, runs: 6, extraRuns: 0, extraType: null, batter: 'A', nonStriker: 'B', bowler: 'X' },
  ];
  assert.equal(computeInningsStats(resolved).isFreeHit, false);
});

test('Classic Replay dataset computes exact mathematically consistent scorecard and finish', () => {
  const classicMeta = MATCHES_SEED.find((m) => m.id === 'classic-chase');
  assert.ok(classicMeta);
  const sequenced = CLASSIC_REPLAY_BALLS.map((b, idx) => ({ seq: idx + 1, ...b }));
  const snap = computeMatchSnapshot(classicMeta, sequenced, 1);

  assert.equal(snap.innings1.runs, 58);
  assert.equal(snap.innings1.wickets, 3);
  assert.equal(snap.innings1.overs, '5.0');
  assert.equal(snap.innings1.runRate, 11.6);
  assert.equal(snap.score.target, 59);

  assert.equal(snap.innings2.runs, 56);
  assert.equal(snap.innings2.wickets, 4);
  assert.equal(snap.innings2.overs, '5.0');
  assert.equal(snap.status, 'completed');
  assert.equal(snap.result, 'India Classic XI won by 2 runs');

  // Verify the Free Hit delivery right after Over 2.3 No-Ball
  const preFreeHit = CLASSIC_REPLAY_BALLS.slice(0, 40).map((b, i) => ({ seq: i + 1, ...b }));
  assert.equal(computeMatchSnapshot(classicMeta, preFreeHit, 1).score.isFreeHit, true);
});

test('computeWinProbability stays bounded while live and returns exact 100/0 on finish', () => {
  const classicMeta = MATCHES_SEED.find((m) => m.id === 'classic-chase');
  const startSnap = computeMatchSnapshot(classicMeta, [], 1);
  assert.equal(startSnap.winProbability.teamA + startSnap.winProbability.teamB, 100);
  assert.ok(startSnap.winProbability.teamA >= 40 && startSnap.winProbability.teamA <= 60);

  // When chasing team has lost 0 wickets and is ahead of rate vs struggling at 4 wickets down
  const midChase = computeMatchSnapshot(classicMeta, CLASSIC_REPLAY_BALLS.slice(0, 40).map((b, i) => ({ seq: i + 1, ...b })), 1);
  assert.ok(midChase.winProbability.teamA >= 2 && midChase.winProbability.teamA <= 98);
  assert.equal(midChase.winProbability.teamA + midChase.winProbability.teamB, 100);

  // Completed match: India won by 2 runs -> 100/0
  const finished = computeMatchSnapshot(classicMeta, CLASSIC_REPLAY_BALLS.map((b, i) => ({ seq: i + 1, ...b })), 1);
  assert.equal(finished.winProbability.teamA, 100);
  assert.equal(finished.winProbability.teamB, 0);
  assert.equal(finished.winProbability.method, 'final-result');

  // Direct check for tie
  const tie = computeWinProbability({
    currentInnings: 2,
    status: 'completed',
    result: 'Match tied!',
    maxOvers: 5,
    innings1: { battingTeam: { code: 'IND' }, runs: 50 },
    innings2: { battingTeam: { code: 'AUS' }, runs: 50 },
    score: { target: 51 },
  });
  assert.equal(tie.teamA, 50);
  assert.equal(tie.teamB, 50);
});
