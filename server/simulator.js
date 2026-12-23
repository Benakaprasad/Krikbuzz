import { computeMatchSnapshot, buildCompactScore } from './cricket.js';
import { resolveOverPredictions } from './predictions.js';
import { DISMISSAL_TYPES, SHOT_DESCRIPTIONS } from './seed-data.js';
import { CLASSIC_REPLAY_BALLS } from './historical-replay.js';
import { logger } from './logger.js';

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

/**
 * Generates realistic cricket deliveries and drives:
 *  - `demo`: always-live looping state-machine simulator with Free Hits, chase-pressure pacing,
 *    wicket momentum, new-batter settling, and non-consecutive bowler rotation.
 *  - `classic-chase`: curated ball-by-ball replay of a dramatic 5-over thriller (pauseable/steppable).
 *
 * On match completion, loops cleanly into a new cycle while preserving STRICTLY MONOTONIC `seq`
 * so reconnecting WebSocket clients never lose sync.
 */
export class BallSimulator {
  constructor({ db, hub, ai, push, intervalMs = 2500, enabled = true }) {
    this.db = db;
    this.hub = hub;
    this.ai = ai;
    this.push = push;
    this.intervalMs = intervalMs;
    this.enabled = enabled;
    this.pausedByMatch = new Map();
    this.timers = new Map();
    this.isStepping = new Map();
  }

  isPaused(matchId = 'demo') {
    return Boolean(this.pausedByMatch.get(matchId));
  }

  start() {
    if (!this.enabled) return;

    const demoMatch = this.db.getMatch('demo');
    if (demoMatch) {
      const existing = this.db.getCycleBalls('demo', demoMatch.currentCycle);
      if (existing.length === 0) {
        logger.info('Bootstrapping initial live balls for demo match');
        for (let i = 0; i < 8; i++) {
          this.generateNextBall('demo', { emitEvents: false, queueAi: true });
        }
      }
    }

    // Bootstrap `classic-chase` replay with Innings 1 completed + Over 1 & Over 2 No-Ball Free Hit
    // so switching matches IMMEDIATELY shows a complete scorecard, G2 3-highlight summary, Worm chart, and chase!
    const replayMatch = this.db.getMatch('classic-chase');
    if (replayMatch) {
      const existing = this.db.getCycleBalls('classic-chase', replayMatch.currentCycle);
      if (existing.length === 0) {
        logger.info('Bootstrapping classic-chase historical replay match');
        const initialCount = 40; // Ends right after Over 2.3 No-Ball — FREE HIT is LIVE!
        for (let i = 0; i < initialCount; i++) {
          this.generateNextBall('classic-chase', { emitEvents: false, queueAi: false });
        }
        const seeded = this.db.getCycleBalls('classic-chase', replayMatch.currentCycle);
        const snap = computeMatchSnapshot(replayMatch, seeded, replayMatch.currentCycle);
        const scoreTag = buildCompactScore(snap);
        for (const b of seeded) {
          const comm = this.ai.buildGroundedCommentary(b, {
            ...scoreTag,
            battingCode: b.innings === 2 ? replayMatch.teamB.code : replayMatch.teamA.code,
            bowlingCode: b.innings === 2 ? replayMatch.teamA.code : replayMatch.teamB.code,
          });
          this.db.setBallCommentary('classic-chase', b.seq, comm, 'grounded-engine');
        }
      }
    }

    // Both demo (LIVE SIM) and classic-chase (CLASSIC REPLAY) auto-play by default
    // so visitors never see a stuck/paused match when switching. Admins can pause either anytime.
    this.pausedByMatch.set('classic-chase', false);
    this.scheduleLoop();
  }

  scheduleLoop() {
    if (this.timers.has('main')) clearInterval(this.timers.get('main'));
    const timer = setInterval(() => {
      if (!this.isPaused('demo')) {
        this.step('demo').catch((err) => logger.error('Simulator tick error', { matchId: 'demo', error: err.message }));
      }
      if (!this.isPaused('classic-chase')) {
        this.step('classic-chase').catch((err) => logger.error('Replay tick error', { matchId: 'classic-chase', error: err.message }));
      }
    }, this.intervalMs);
    timer.unref?.();
    this.timers.set('main', timer);
  }

  setPaused(paused, matchId = 'demo') {
    this.pausedByMatch.set(matchId, Boolean(paused));
    return this.status(matchId);
  }

  setIntervalMs(ms) {
    this.intervalMs = Math.max(500, Math.min(15_000, Number(ms) || 2500));
    if (this.enabled) this.scheduleLoop();
    return this.status('demo');
  }

  status(matchId = 'demo') {
    return {
      matchId,
      enabled: this.enabled,
      paused: this.isPaused(matchId),
      intervalMs: this.intervalMs,
      modes: {
        demo: { paused: this.isPaused('demo') },
        'classic-chase': { paused: this.isPaused('classic-chase') },
      },
    };
  }

  async step(matchId = 'demo', options = {}) {
    if (this.isStepping.get(matchId)) {
      await new Promise((r) => setTimeout(r, 20));
    }
    this.isStepping.set(matchId, true);
    try {
      return await this.generateNextBall(matchId, {
        emitEvents: true,
        queueAi: true,
        forcedEvent: options.forcedEvent || null,
      });
    } finally {
      this.isStepping.set(matchId, false);
    }
  }

  pickBowler(bowlingTeam, overNum, inningsStats, maxOvers) {
    const prevBowler = inningsStats.oversSummary.find((o) => o.over === overNum - 1)?.bowler || null;
    const maxPerBowler = Math.max(2, Math.ceil(maxOvers / 5));
    const bowledMap = new Map(inningsStats.bowlers.map((b) => [b.name, Math.floor(b.legalBalls / 6)]));

    const eligible = bowlingTeam.bowlers.filter(
      (b) => b.name !== prevBowler && (bowledMap.get(b.name) || 0) < maxPerBowler
    );
    if (eligible.length > 0) {
      return eligible[(overNum - 1) % eligible.length];
    }
    const fallback = bowlingTeam.bowlers.filter((b) => b.name !== prevBowler);
    return fallback[(overNum - 1) % Math.max(1, fallback.length)] || bowlingTeam.bowlers[0];
  }

  chooseOutcome(snapshot, inningsStats, strikerStats, maxOvers, forcedEvent) {
    const isFreeHit = Boolean(inningsStats.isFreeHit);

    if (forcedEvent === 'six') return { runs: 6, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
    if (forcedEvent === 'four') return { runs: 4, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
    if (forcedEvent === 'dot') return { runs: 0, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
    if (forcedEvent === 'wide') return { runs: 0, extraRuns: 1, extraType: 'wide', isLegal: false, isWicket: false };
    if (forcedEvent === 'noball') return { runs: Math.random() < 0.35 ? 1 : 0, extraRuns: 1, extraType: 'noball', isLegal: false, isWicket: false };
    if (forcedEvent === 'wicket') {
      return {
        runs: 0,
        extraRuns: 0,
        extraType: null,
        isLegal: true,
        isWicket: true,
        forcedRunOut: isFreeHit,
      };
    }

    const overProgress = inningsStats.legalBalls / Math.max(1, maxOvers * 6);
    const isDeathOvers = overProgress >= 0.7;
    const isPowerplay = overProgress < 0.3;
    const batterBalls = strikerStats?.balls || 0;
    const isNewBatter = batterBalls < 3;
    const isSetBatter = batterBalls >= 12;

    let pressure = 0;
    if (snapshot.currentInnings === 2 && snapshot.score.requiredRunRate !== null) {
      const diff = snapshot.score.requiredRunRate - inningsStats.runRate;
      pressure = Math.max(-0.5, Math.min(0.8, diff / 8));
    }

    const r = Math.random();
    if (r < 0.038) return { runs: 0, extraRuns: 1, extraType: 'wide', isLegal: false, isWicket: false };
    if (r < 0.056) return { runs: 0, extraRuns: 1, extraType: 'noball', isLegal: false, isWicket: false };
    if (r < 0.068) return { runs: 0, extraRuns: Math.random() < 0.7 ? 1 : 2, extraType: 'legbye', isLegal: true, isWicket: false };

    if (isFreeHit) {
      const fp = Math.random();
      if (fp < 0.025) return { runs: 0, extraRuns: 0, extraType: null, isLegal: true, isWicket: true, forcedRunOut: true };
      if (fp < 0.14) return { runs: 0, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
      if (fp < 0.34) return { runs: 1, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
      if (fp < 0.44) return { runs: 2, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
      if (fp < 0.72) return { runs: 4, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
      return { runs: 6, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
    }

    let wicketChance = isDeathOvers ? 0.075 : isPowerplay ? 0.048 : 0.044;
    if (isNewBatter) wicketChance += 0.02;
    if (isSetBatter) wicketChance -= 0.012;
    wicketChance = Math.max(0.02, Math.min(0.11, wicketChance + pressure * 0.035));

    if (r < 0.068 + wicketChance) {
      return { runs: 0, extraRuns: 0, extraType: null, isLegal: true, isWicket: true };
    }

    const boostSix = Math.max(0, pressure * 0.09 + (isSetBatter ? 0.04 : 0));
    const boostFour = Math.max(0, pressure * 0.07 + (isPowerplay ? 0.03 : 0));
    const dotCut = isNewBatter ? -0.05 : Math.min(0.08, Math.max(0, pressure * 0.08));

    const p = Math.random();
    const dotEdge = Math.max(0.14, (isDeathOvers ? 0.21 : isPowerplay ? 0.29 : 0.27) - dotCut);
    const singleEdge = dotEdge + (isDeathOvers ? 0.28 : 0.34);
    const twoEdge = singleEdge + 0.13;
    const threeEdge = twoEdge + 0.025;
    const fourEdge = Math.min(0.92, threeEdge + 0.13 + boostFour);

    if (p < dotEdge) return { runs: 0, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
    if (p < singleEdge) return { runs: 1, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
    if (p < twoEdge) return { runs: 2, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
    if (p < threeEdge) return { runs: 3, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
    if (p < Math.max(fourEdge, 0.96 - (0.1 + boostSix))) return { runs: 4, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
    return { runs: 6, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
  }

  async generateNextBall(matchId, { emitEvents = true, queueAi = true, forcedEvent = null } = {}) {
    let match = this.db.getMatch(matchId);
    if (!match) throw new Error(`Match not found: ${matchId}`);

    let cycleBalls = this.db.getCycleBalls(matchId, match.currentCycle);
    let snapshot = computeMatchSnapshot(match, cycleBalls, match.currentCycle);

    if (snapshot.status === 'completed') {
      match = this.db.advanceCycle(matchId);
      cycleBalls = [];
      snapshot = computeMatchSnapshot(match, cycleBalls, match.currentCycle);
      if (emitEvents) {
        await this.hub.broadcast(matchId, {
          type: 'match_reset',
          matchId,
          cycle: match.currentCycle,
          message: `New match cycle #${match.currentCycle} underway!`,
          snapshot,
          timestamp: new Date().toISOString(),
        });
      }
    }

    const isReplayMode = matchId === 'classic-chase' && !forcedEvent;
    let ballData;

    if (isReplayMode && cycleBalls.length < CLASSIC_REPLAY_BALLS.length) {
      const scripted = CLASSIC_REPLAY_BALLS[cycleBalls.length];
      const battingTeam = scripted.innings === 2 ? match.teamB : match.teamA;
      const inningsStats = scripted.innings === 2 ? snapshot.innings2 : snapshot.innings1;
      const overCompleted = scripted.isLegal && scripted.ballInOver === 6;

      let nextStriker = scripted.batter;
      let nextNonStriker = scripted.nonStriker;
      if (scripted.isWicket) {
        const usedSet = new Set([...inningsStats.batters.map((b) => b.name), scripted.batter, scripted.nonStriker]);
        nextStriker = battingTeam.batters.find((n) => !usedSet.has(n)) || scripted.nonStriker;
      } else if (scripted.runs % 2 === 1) {
        [nextStriker, nextNonStriker] = [scripted.nonStriker, scripted.batter];
      }
      if (overCompleted) {
        [nextStriker, nextNonStriker] = [nextNonStriker, nextStriker];
      }

      ballData = {
        innings: scripted.innings,
        over: scripted.over,
        ballInOver: scripted.ballInOver,
        isLegal: scripted.isLegal,
        runs: scripted.runs,
        extraRuns: scripted.extraRuns,
        extraType: scripted.extraType,
        isWicket: scripted.isWicket,
        dismissal: scripted.dismissal || null,
        dismissalKind: scripted.dismissalKind || null,
        dismissedBatter: scripted.dismissedBatter || null,
        batter: scripted.batter,
        nonStriker: scripted.nonStriker,
        bowler: scripted.bowler,
        nextStriker,
        nextNonStriker,
        shot: scripted.shot,
        commentary: null,
        commentarySource: null,
      };
    } else {
      const inningsNum = snapshot.currentInnings;
      const inningsStats = inningsNum === 2 ? snapshot.innings2 : snapshot.innings1;
      const battingTeam = inningsNum === 2 ? match.teamB : match.teamA;
      const bowlingTeam = inningsNum === 2 ? match.teamA : match.teamB;

      const overNum = Math.floor(inningsStats.legalBalls / 6) + 1;
      const ballInOver = (inningsStats.legalBalls % 6) + 1;

      const dismissedSet = new Set(inningsStats.batters.filter((b) => b.isOut).map((b) => b.name));
      const availableBatters = battingTeam.batters.filter((name) => !dismissedSet.has(name));

      let striker = inningsStats.striker;
      let nonStriker = inningsStats.nonStriker;
      if (!striker || dismissedSet.has(striker)) {
        striker = availableBatters.find((n) => n !== nonStriker) || battingTeam.batters[0];
      }
      if (!nonStriker || dismissedSet.has(nonStriker) || nonStriker === striker) {
        nonStriker = availableBatters.find((n) => n !== striker) || battingTeam.batters[1];
      }

      const strikerStats = inningsStats.batters.find((b) => b.name === striker) || null;
      const bowlerObj = this.pickBowler(bowlingTeam, overNum, inningsStats, match.maxOvers);
      const bowler = bowlerObj.name;

      const outcome = this.chooseOutcome(snapshot, inningsStats, strikerStats, match.maxOvers, forcedEvent);

      let dismissal = null;
      let dismissalKind = null;
      let dismissedBatter = null;
      let shot = null;
      const wasFreeHit = Boolean(inningsStats.isFreeHit);

      if (outcome.isWicket) {
        const disp = outcome.forcedRunOut
          ? DISMISSAL_TYPES.find((d) => d.kind === 'run out')
          : pick(DISMISSAL_TYPES);
        const fielder = pick(bowlingTeam.batters.filter((n) => n !== bowler));
        dismissalKind = disp.kind;
        dismissedBatter = striker;
        dismissal = disp.text(striker, bowler, fielder);
        shot = wasFreeHit ? 'run out on the FREE HIT!' : `wicket — ${disp.kind}`;
      } else if (outcome.extraType === 'wide') {
        shot = wasFreeHit ? 'wide called — FREE HIT stays alive!' : 'straying down leg, wide called';
      } else if (outcome.extraType === 'noball') {
        shot = 'overstepping the crease — NO-BALL! Free Hit next!';
      } else if (outcome.extraType === 'legbye') {
        shot = 'clips the pad and sneaks away';
      } else {
        const desc = pick(SHOT_DESCRIPTIONS[outcome.runs] || SHOT_DESCRIPTIONS[0]);
        shot = wasFreeHit ? `FREE HIT! ${desc}` : desc;
      }

      let nextStriker = striker;
      let nextNonStriker = nonStriker;
      if (outcome.isWicket) {
        const usedSet = new Set([...inningsStats.batters.map((b) => b.name), striker, nonStriker]);
        const incoming = battingTeam.batters.find((n) => !usedSet.has(n)) || null;
        nextStriker = incoming || nonStriker;
      } else {
        const totalRunSwitch = outcome.extraType === 'wide'
          ? outcome.extraRuns - 1
          : outcome.runs + (outcome.extraType === 'legbye' || outcome.extraType === 'bye' ? outcome.extraRuns : 0);
        if (totalRunSwitch % 2 === 1) {
          [nextStriker, nextNonStriker] = [nonStriker, striker];
        }
      }
      const overCompleted = outcome.isLegal && ballInOver === 6;
      if (overCompleted) {
        [nextStriker, nextNonStriker] = [nextNonStriker, nextStriker];
      }

      ballData = {
        innings: inningsNum,
        over: overNum,
        ballInOver,
        isLegal: outcome.isLegal,
        runs: outcome.runs,
        extraRuns: outcome.extraRuns,
        extraType: outcome.extraType,
        isWicket: outcome.isWicket,
        dismissal,
        dismissalKind,
        dismissedBatter,
        batter: striker,
        nonStriker,
        bowler,
        nextStriker,
        nextNonStriker,
        shot,
        commentary: null,
        commentarySource: null,
      };
    }

    const inningsNum = ballData.innings;
    const overNum = ballData.over;
    const overCompleted = ballData.isLegal && ballData.ballInOver === 6;

    const ball = this.db.appendBall(matchId, ballData);
    const updatedBalls = [...cycleBalls, ball];
    const updatedSnapshot = computeMatchSnapshot(match, updatedBalls, match.currentCycle);
    const compactScore = buildCompactScore(updatedSnapshot);

    if (emitEvents) {
      const ballMsg = this.hub.formatBallMessage(ball, compactScore, false);
      await this.hub.broadcast(matchId, ballMsg);
    }

    let predictionResults = [];
    if (overCompleted) {
      const updatedInn = inningsNum === 2 ? updatedSnapshot.innings2 : updatedSnapshot.innings1;
      const completedOver = updatedInn.oversSummary.find((o) => o.over === overNum);
      if (completedOver) {
        predictionResults = resolveOverPredictions({
          db: this.db,
          matchId,
          cycle: match.currentCycle,
          innings: inningsNum,
          over: overNum,
          actualRuns: completedOver.runs,
        });
        if (emitEvents && predictionResults.length > 0) {
          const leaderboard = this.db.getLeaderboard(matchId);
          await this.hub.broadcast(matchId, {
            type: 'prediction_scored',
            matchId,
            innings: inningsNum,
            over: overNum,
            actualRuns: completedOver.runs,
            actualBucket: completedOver.bucket,
            scoredCount: predictionResults.length,
            leaderboard,
          });
        }
      }
    }

    if (emitEvents && ball.isWicket && this.push) {
      this.push.notifyWicket(matchId, ball, compactScore).catch(() => {});
    }

    let inningsSummary = null;
    const prevInn = inningsNum === 2 ? snapshot.innings2 : snapshot.innings1;
    const nextInn = inningsNum === 2 ? updatedSnapshot.innings2 : updatedSnapshot.innings1;
    const inningsJustEnded = !prevInn.isComplete && (nextInn.isComplete || (inningsNum === 2 && updatedSnapshot.status === 'completed'));

    if (inningsJustEnded) {
      inningsSummary = this.ai.generateInningsSummary(updatedSnapshot, inningsNum, 'grounded-engine');
      this.db.saveInningsSummary({
        matchId,
        cycle: match.currentCycle,
        innings: inningsNum,
        ...inningsSummary,
      });
      if (emitEvents) {
        await this.hub.broadcast(matchId, {
          type: 'innings_summary',
          matchId,
          cycle: match.currentCycle,
          innings: inningsNum,
          summary: inningsSummary,
        });
      }
      if (this.ai.hasLlm() && queueAi) {
        this.ai.generateInningsSummaryAsync(updatedSnapshot, inningsNum).then((rich) => {
          if (!rich) return;
          this.db.saveInningsSummary({ matchId, cycle: match.currentCycle, innings: inningsNum, ...rich });
          if (emitEvents) {
            this.hub.broadcast(matchId, {
              type: 'innings_summary',
              matchId,
              cycle: match.currentCycle,
              innings: inningsNum,
              summary: rich,
            });
          }
        }).catch(() => {});
      }
    }

    if (queueAi) {
      this.ai.enqueueCommentary(ball, compactScore, async ({ commentary, source }) => {
        this.db.setBallCommentary(matchId, ball.seq, commentary, source);
        if (emitEvents) {
          await this.hub.broadcast(matchId, {
            type: 'commentary',
            matchId,
            seq: ball.seq,
            commentary,
            source,
          });
        }
      });
    }

    return {
      ball,
      score: compactScore,
      snapshot: updatedSnapshot,
      predictionResults,
      inningsSummary,
    };
  }

  stop() {
    for (const timer of this.timers.values()) clearInterval(timer);
    this.timers.clear();
  }
}
