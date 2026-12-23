import { computeMatchSnapshot, buildCompactScore } from './cricket.js';
import { resolveOverPredictions } from './predictions.js';
import { DISMISSAL_TYPES, SHOT_DESCRIPTIONS } from './seed-data.js';
import { logger } from './logger.js';

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

/**
 * Generates realistic cricket deliveries and drives the always-live `demo` match.
 * On match completion, waits a brief pause and loops cleanly into a new cycle
 * while preserving STRICTLY MONOTONIC `seq` so reconnecting clients never lose sync.
 */
export class BallSimulator {
  constructor({ db, hub, ai, push, intervalMs = 2500, enabled = true }) {
    this.db = db;
    this.hub = hub;
    this.ai = ai;
    this.push = push;
    this.intervalMs = intervalMs;
    this.enabled = enabled;
    this.paused = false;
    this.timer = null;
    this.loopResetTimeout = null;
    this.isStepping = false;
  }

  start() {
    if (!this.enabled) return;
    // Ensure demo match always has a few initial balls so first-time visitors see rich live data immediately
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
    this.scheduleLoop();
  }

  scheduleLoop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => {
      if (this.paused) return;
      this.step('demo').catch((err) => logger.error('Simulator tick error', { error: err.message }));
    }, this.intervalMs);
    this.timer.unref?.();
  }

  setPaused(paused) {
    this.paused = Boolean(paused);
    return this.status();
  }

  setIntervalMs(ms) {
    this.intervalMs = Math.max(500, Math.min(15_000, Number(ms) || 2500));
    if (this.enabled) this.scheduleLoop();
    return this.status();
  }

  status() {
    return {
      enabled: this.enabled,
      paused: this.paused,
      intervalMs: this.intervalMs,
    };
  }

  /**
   * Public step used by both the timer loop and POST /api/matches/:id/simulate (admin only).
   */
  async step(matchId = 'demo', options = {}) {
    if (this.isStepping) {
      // Wait briefly if an overlapping call hits
      await new Promise((r) => setTimeout(r, 20));
    }
    this.isStepping = true;
    try {
      return await this.generateNextBall(matchId, {
        emitEvents: true,
        queueAi: true,
        forcedEvent: options.forcedEvent || null,
      });
    } finally {
      this.isStepping = false;
    }
  }

  chooseOutcome(inningsStats, maxOvers, forcedEvent) {
    if (forcedEvent === 'six') return { runs: 6, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
    if (forcedEvent === 'four') return { runs: 4, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
    if (forcedEvent === 'dot') return { runs: 0, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
    if (forcedEvent === 'wide') return { runs: 0, extraRuns: 1, extraType: 'wide', isLegal: false, isWicket: false };
    if (forcedEvent === 'noball') return { runs: Math.random() < 0.4 ? 1 : 0, extraRuns: 1, extraType: 'noball', isLegal: false, isWicket: false };
    if (forcedEvent === 'wicket') return { runs: 0, extraRuns: 0, extraType: null, isLegal: true, isWicket: true };

    const overProgress = inningsStats.legalBalls / Math.max(1, maxOvers * 6);
    const isDeathOvers = overProgress >= 0.7;
    const isPowerplay = overProgress < 0.3;

    const r = Math.random();
    // Extras (~6%)
    if (r < 0.04) return { runs: 0, extraRuns: 1, extraType: 'wide', isLegal: false, isWicket: false };
    if (r < 0.055) return { runs: 0, extraRuns: 1, extraType: 'noball', isLegal: false, isWicket: false };
    if (r < 0.068) return { runs: 0, extraRuns: Math.random() < 0.7 ? 1 : 2, extraType: 'legbye', isLegal: true, isWicket: false };

    // Wicket probability slightly higher in death overs
    const wicketCutoff = isDeathOvers ? 0.135 : 0.115;
    if (r < wicketCutoff) return { runs: 0, extraRuns: 0, extraType: null, isLegal: true, isWicket: true };

    // Run distribution tailored to match phase
    const p = Math.random();
    if (isDeathOvers) {
      if (p < 0.22) return { runs: 0, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
      if (p < 0.50) return { runs: 1, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
      if (p < 0.64) return { runs: 2, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
      if (p < 0.67) return { runs: 3, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
      if (p < 0.85) return { runs: 4, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
      return { runs: 6, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
    }

    if (isPowerplay) {
      if (p < 0.30) return { runs: 0, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
      if (p < 0.60) return { runs: 1, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
      if (p < 0.73) return { runs: 2, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
      if (p < 0.76) return { runs: 3, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
      if (p < 0.92) return { runs: 4, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
      return { runs: 6, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
    }

    if (p < 0.28) return { runs: 0, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
    if (p < 0.64) return { runs: 1, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
    if (p < 0.79) return { runs: 2, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
    if (p < 0.82) return { runs: 3, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
    if (p < 0.94) return { runs: 4, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
    return { runs: 6, extraRuns: 0, extraType: null, isLegal: true, isWicket: false };
  }

  async generateNextBall(matchId, { emitEvents = true, queueAi = true, forcedEvent = null } = {}) {
    let match = this.db.getMatch(matchId);
    if (!match) throw new Error(`Match not found: ${matchId}`);

    let cycleBalls = this.db.getCycleBalls(matchId, match.currentCycle);
    let snapshot = computeMatchSnapshot(match, cycleBalls, match.currentCycle);

    // If match finished, loop cleanly into a new cycle while keeping seq strictly increasing!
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

    const inningsNum = snapshot.currentInnings;
    const inningsStats = inningsNum === 2 ? snapshot.innings2 : snapshot.innings1;
    const battingTeam = inningsNum === 2 ? match.teamB : match.teamA;
    const bowlingTeam = inningsNum === 2 ? match.teamA : match.teamB;

    const overNum = Math.floor(inningsStats.legalBalls / 6) + 1;
    const ballInOver = (inningsStats.legalBalls % 6) + 1;

    // Pick striker & non-striker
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

    // Rotate bowler every over
    const bowlerIdx = (overNum - 1) % bowlingTeam.bowlers.length;
    const bowlerObj = bowlingTeam.bowlers[bowlerIdx];
    const bowler = bowlerObj.name;

    const outcome = this.chooseOutcome(inningsStats, match.maxOvers, forcedEvent);

    let dismissal = null;
    let dismissalKind = null;
    let dismissedBatter = null;
    let shot = null;

    if (outcome.isWicket) {
      const disp = pick(DISMISSAL_TYPES);
      const fielder = pick(bowlingTeam.batters.filter((n) => n !== bowler));
      dismissalKind = disp.kind;
      dismissedBatter = striker;
      dismissal = disp.text(striker, bowler, fielder);
      shot = `wickets — ${disp.kind}`;
    } else if (outcome.extraType === 'wide') {
      shot = 'straying down leg, wide called';
    } else if (outcome.extraType === 'noball') {
      shot = 'overstepping the crease, no-ball!';
    } else if (outcome.extraType === 'legbye') {
      shot = 'clips the pad and sneaks away';
    } else {
      shot = pick(SHOT_DESCRIPTIONS[outcome.runs] || SHOT_DESCRIPTIONS[0]);
    }

    // Determine next striker/nonStriker (swap on odd runs & end of over)
    let nextStriker = striker;
    let nextNonStriker = nonStriker;
    if (outcome.isWicket) {
      const usedSet = new Set([...inningsStats.batters.map((b) => b.name), striker, nonStriker]);
      const incoming = battingTeam.batters.find((n) => !usedSet.has(n)) || null;
      nextStriker = incoming || nonStriker;
    } else {
      const totalRunSwitch = outcome.extraType === 'wide' ? outcome.extraRuns - 1 : outcome.runs + (outcome.extraType === 'legbye' || outcome.extraType === 'bye' ? outcome.extraRuns : 0);
      if (totalRunSwitch % 2 === 1) {
        [nextStriker, nextNonStriker] = [nonStriker, striker];
      }
    }
    const overCompleted = outcome.isLegal && ballInOver === 6;
    if (overCompleted) {
      [nextStriker, nextNonStriker] = [nextNonStriker, nextStriker];
    }

    // Persist ball immediately with monotonic seq (commentary generated asynchronously so live feed is NEVER blocked!)
    const ball = this.db.appendBall(matchId, {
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
    });

    const updatedBalls = [...cycleBalls, ball];
    const updatedSnapshot = computeMatchSnapshot(match, updatedBalls, match.currentCycle);
    const compactScore = buildCompactScore(updatedSnapshot);

    // Broadcast ball IMMEDIATELY (under a few milliseconds!)
    if (emitEvents) {
      const ballMsg = this.hub.formatBallMessage(ball, compactScore, false);
      await this.hub.broadcast(matchId, ballMsg);
    }

    // Score predictions immediately if over just completed!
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

    // Notify push subscribers on wicket (Bonus)
    if (emitEvents && ball.isWicket && this.push) {
      this.push.notifyWicket(matchId, ball, compactScore).catch(() => {});
    }

    // Check if an innings just completed -> trigger G2 AI Innings Summary (3 highlights)
    let inningsSummary = null;
    const prevInn = inningsNum === 2 ? snapshot.innings2 : snapshot.innings1;
    const nextInn = inningsNum === 2 ? updatedSnapshot.innings2 : updatedSnapshot.innings1;
    const inningsJustEnded = !prevInn.isComplete && (nextInn.isComplete || (inningsNum === 2 && updatedSnapshot.status === 'completed'));

    if (inningsJustEnded) {
      inningsSummary = this.ai.generateInningsSummary(updatedSnapshot, inningsNum, 'sync-fallback');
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
      // Also try upgrading with LLM asynchronously if API key is configured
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

    // Fire-and-forget async AI commentary (NEVER blocks the live feed!)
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
    if (this.timer) clearInterval(this.timer);
    if (this.loopResetTimeout) clearTimeout(this.loopResetTimeout);
    this.timer = null;
  }
}
