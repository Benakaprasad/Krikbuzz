import test from 'node:test';
import assert from 'node:assert/strict';
import { KrikbuzzAI, collectAllowedNumbers, verifyNumericGrounding } from '../server/ai.js';
import { checkDeterministicModeration } from '../server/moderation.js';
import { computeMatchSnapshot } from '../server/cricket.js';
import { MATCHES_SEED } from '../server/seed-data.js';

test('verifyNumericGrounding blocks fabricated numbers and accepts verified facts', () => {
  const facts = { runs: 42, balls: 19, strikeRate: 221.1, overs: '3.1' };
  const allowed = collectAllowedNumbers(facts);

  assert.equal(verifyNumericGrounding('He smashed 42 runs off 19 balls at SR 221.1.', allowed).valid, true);
  const bad = verifyNumericGrounding('He has scored 87 runs off 19 balls!', allowed);
  assert.equal(bad.valid, false);
  assert.deepEqual(bad.ungroundedNumbers, [87]);
});

test('moderation blocks profanity, Hinglish abuse, threats, and scam links while allowing cricket banter', () => {
  assert.equal(checkDeterministicModeration('What a massive six by Arjun!').allowed, true);
  assert.equal(checkDeterministicModeration('Bowling looks tight this over, predicting 0-5.').allowed, true);

  assert.equal(checkDeterministicModeration('You are a fucking idiot').allowed, false);
  assert.equal(checkDeterministicModeration('what a chutiya shot').allowed, false);
  assert.equal(checkDeterministicModeration('Join telegram.me/free_fix for guaranteed bet').allowed, false);
  assert.equal(checkDeterministicModeration('I will kill you after the match').allowed, false);
});

test('Ask the match returns exact grounded stats and refuses out-of-scope questions', async () => {
  const ai = new KrikbuzzAI({ geminiApiKey: '', groqApiKey: '', openRouterApiKey: '' });
  const balls = [
    { seq: 1, innings: 1, over: 1, ballInOver: 1, isLegal: true, runs: 6, extraRuns: 0, extraType: null, isWicket: false, batter: 'Arjun Mehta', nonStriker: 'Rohan Kulkarni', bowler: 'Saurabh Chawla' },
    { seq: 2, innings: 1, over: 1, ballInOver: 2, isLegal: true, runs: 4, extraRuns: 0, extraType: null, isWicket: false, batter: 'Arjun Mehta', nonStriker: 'Rohan Kulkarni', bowler: 'Saurabh Chawla' },
    { seq: 3, innings: 1, over: 1, ballInOver: 3, isLegal: true, runs: 0, extraRuns: 0, extraType: null, isWicket: true, dismissalKind: 'bowled', dismissal: 'Arjun Mehta b Saurabh Chawla', dismissedBatter: 'Arjun Mehta', batter: 'Arjun Mehta', nonStriker: 'Rohan Kulkarni', bowler: 'Saurabh Chawla' },
  ];
  const snapshot = computeMatchSnapshot(MATCHES_SEED[0], balls, 1);

  const top = await ai.askMatch({ question: 'Who is the top scorer?', snapshot, leaderboard: [], balls });
  assert.equal(top.grounded, true);
  assert.equal(top.refused, false);
  assert.match(top.answer, /Arjun Mehta/);
  assert.match(top.answer, /10/);

  const wkt = await ai.askMatch({ question: 'Who has the most wickets?', snapshot, leaderboard: [], balls });
  assert.match(wkt.answer, /Saurabh Chawla/);
  assert.match(wkt.answer, /1 wicket/);

  const future = await ai.askMatch({ question: 'Who will win this match?', snapshot, leaderboard: [], balls });
  assert.equal(future.refused, true);

  const career = await ai.askMatch({ question: 'What is Arjun Mehta career salary and age?', snapshot, leaderboard: [], balls });
  assert.equal(career.refused, true);
});
