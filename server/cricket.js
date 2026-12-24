/**
 * Pure cricket scoring engine.
 * Every aggregate (team score, overs, RR, batters, bowlers, FoW, partnerships, worm, Manhattan)
 * is derived directly from stored ball rows so the scoreboard and AI answers can never drift.
 */

export function isLegalDelivery(ball) {
  if (typeof ball.isLegal === 'boolean') return ball.isLegal;
  return ball.extraType !== 'wide' && ball.extraType !== 'noball';
}

export function formatOvers(legalBalls) {
  const safe = Math.max(0, Number(legalBalls) || 0);
  const completed = Math.floor(safe / 6);
  const rem = safe % 6;
  return `${completed}.${rem}`;
}

export function calculateRunRate(runs, legalBalls) {
  if (!legalBalls || legalBalls <= 0) return 0;
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

export function calculateRequiredRunRate(target, currentRuns, remainingBalls) {
  const needed = Math.max(0, target - currentRuns);
  if (needed === 0) return 0;
  if (remainingBalls <= 0) return null;
  return Number(((needed * 6) / remainingBalls).toFixed(2));
}

export function getBucketForRuns(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function getBallBadge(ball) {
  if (ball.isWicket) return 'W';
  if (ball.extraType === 'wide') return ball.extraRuns > 1 ? `${ball.extraRuns}Wd` : 'Wd';
  if (ball.extraType === 'noball') return ball.runs > 0 ? `${ball.runs + 1}Nb` : 'Nb';
  if (ball.extraType === 'bye') return `${ball.extraRuns}B`;
  if (ball.extraType === 'legbye') return `${ball.extraRuns}Lb`;
  return String(ball.runs ?? 0);
}

/**
 * Compute full innings state from a strictly ordered array of balls for ONE innings.
 */
export function computeInningsStats(balls, { maxOvers = 10, wicketsLimit = 10, battingTeam, bowlingTeam } = {}) {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let fours = 0;
  let sixes = 0;
  let dots = 0;
  let extras = { wides: 0, noballs: 0, byes: 0, legbyes: 0, total: 0 };

  const battersMap = new Map();
  const bowlersMap = new Map();
  const overMap = new Map();
  const fallOfWickets = [];
  const partnerships = [];

  let currentPartnership = {
    runs: 0,
    balls: 0,
    batter1: null,
    batter2: null,
    wicketNumber: 1,
  };

  let striker = null;
  let nonStriker = null;
  let lastBowler = null;
  let nextIsFreeHit = false;

  const ensureBatter = (name) => {
    if (!name) return null;
    if (!battersMap.has(name)) {
      battersMap.set(name, {
        name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        strikeRate: 0,
        isOut: false,
        dismissal: 'not out',
        order: battersMap.size,
      });
    }
    return battersMap.get(name);
  };

  const ensureBowler = (name) => {
    if (!name) return null;
    if (!bowlersMap.has(name)) {
      bowlersMap.set(name, {
        name,
        legalBalls: 0,
        overs: '0.0',
        maidens: 0,
        runs: 0,
        wickets: 0,
        wides: 0,
        noballs: 0,
        dots: 0,
        economy: 0,
        order: bowlersMap.size,
      });
    }
    return bowlersMap.get(name);
  };

  const ensureOver = (overNum) => {
    if (!overMap.has(overNum)) {
      overMap.set(overNum, {
        over: overNum,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        fours: 0,
        sixes: 0,
        extras: 0,
        bowler: null,
        balls: [],
        cumulativeRuns: 0,
        cumulativeWickets: 0,
        runRate: 0,
        bucket: '0-5',
        isComplete: false,
        runsByBowler: new Map(),
      });
    }
    return overMap.get(overNum);
  };

  for (const ball of balls) {
    const legal = isLegalDelivery(ball);
    const batRuns = Number(ball.runs) || 0;
    const extRuns = Number(ball.extraRuns) || 0;
    const totalBallRuns = batRuns + extRuns;
    const overNum = Number(ball.over) || Math.floor(legalBalls / 6) + 1;

    runs += totalBallRuns;
    if (legal) legalBalls += 1;

    if (ball.extraType === 'wide') {
      extras.wides += extRuns;
      extras.total += extRuns;
    } else if (ball.extraType === 'noball') {
      extras.noballs += extRuns;
      extras.total += extRuns;
    } else if (ball.extraType === 'bye') {
      extras.byes += extRuns;
      extras.total += extRuns;
    } else if (ball.extraType === 'legbye') {
      extras.legbyes += extRuns;
      extras.total += extRuns;
    }

    if (batRuns === 4) fours += 1;
    if (batRuns === 6) sixes += 1;
    if (legal && totalBallRuns === 0 && !ball.isWicket) dots += 1;

    // Batter accounting
    const batter = ensureBatter(ball.batter);
    if (ball.nonStriker) ensureBatter(ball.nonStriker);
    if (!currentPartnership.batter1 && ball.batter) currentPartnership.batter1 = ball.batter;
    if (!currentPartnership.batter2 && ball.nonStriker) currentPartnership.batter2 = ball.nonStriker;

    if (batter) {
      if (ball.extraType !== 'wide') {
        batter.balls += 1;
      }
      if (ball.extraType !== 'bye' && ball.extraType !== 'legbye') {
        batter.runs += batRuns;
        if (batRuns === 4) batter.fours += 1;
        if (batRuns === 6) batter.sixes += 1;
      }
      batter.strikeRate = batter.balls > 0 ? Number(((batter.runs * 100) / batter.balls).toFixed(1)) : 0;
    }

    // Bowler accounting (byes/leg-byes & run-outs do not count against bowler)
    const bowler = ensureBowler(ball.bowler);
    if (bowler) {
      lastBowler = bowler.name;
      if (legal) bowler.legalBalls += 1;
      if (ball.extraType === 'wide') {
        bowler.wides += 1;
        bowler.runs += extRuns;
      } else if (ball.extraType === 'noball') {
        bowler.noballs += 1;
        bowler.runs += extRuns + batRuns;
      } else if (ball.extraType === 'bye' || ball.extraType === 'legbye') {
        // Not charged to bowler
      } else {
        bowler.runs += batRuns;
      }
      if (legal && batRuns === 0 && ball.extraType !== 'noball' && ball.extraType !== 'wide') {
        bowler.dots += 1;
      }
      if (ball.isWicket && ball.dismissalKind !== 'run out') {
        bowler.wickets += 1;
      }
      bowler.overs = formatOvers(bowler.legalBalls);
      bowler.economy = calculateRunRate(bowler.runs, bowler.legalBalls);
    }

    // Partnership tracking
    currentPartnership.runs += totalBallRuns;
    if (legal) currentPartnership.balls += 1;

    // Over summary
    const ov = ensureOver(overNum);
    ov.runs += totalBallRuns;
    ov.extras += extRuns;
    if (legal) ov.legalBalls += 1;
    if (batRuns === 4) ov.fours += 1;
    if (batRuns === 6) ov.sixes += 1;
    if (ball.isWicket) ov.wickets += 1;
    if (!ov.bowler && ball.bowler) ov.bowler = ball.bowler;
    const bowlerCharge = ball.extraType === 'bye' || ball.extraType === 'legbye' ? 0 : totalBallRuns;
    if (ball.bowler) {
      ov.runsByBowler.set(ball.bowler, (ov.runsByBowler.get(ball.bowler) || 0) + bowlerCharge);
    }
    ov.balls.push({
      seq: ball.seq,
      badge: getBallBadge(ball),
      runs: totalBallRuns,
      batRuns,
      extraType: ball.extraType || null,
      isWicket: Boolean(ball.isWicket),
      isLegal: legal,
      ballInOver: ball.ballInOver,
    });
    ov.cumulativeRuns = runs;
    ov.cumulativeWickets = wickets + (ball.isWicket ? 1 : 0);
    ov.runRate = calculateRunRate(runs, legalBalls);
    ov.bucket = getBucketForRuns(ov.runs);
    if (ov.legalBalls >= 6) ov.isComplete = true;

    // Wicket handling
    if (ball.isWicket) {
      wickets += 1;
      const outBatterName = ball.dismissedBatter || ball.batter;
      const outBatter = ensureBatter(outBatterName);
      if (outBatter) {
        outBatter.isOut = true;
        outBatter.dismissal = ball.dismissal || 'out';
      }
      fallOfWickets.push({
        wicket: wickets,
        runs,
        overs: formatOvers(legalBalls),
        batter: outBatterName,
        dismissal: ball.dismissal || 'out',
        seq: ball.seq,
      });
      partnerships.push({ ...currentPartnership });
      currentPartnership = {
        runs: 0,
        balls: 0,
        batter1: null,
        batter2: null,
        wicketNumber: wickets + 1,
      };
    }

    striker = ball.nextStriker || (ball.isWicket ? null : ball.batter);
    nonStriker = ball.nextNonStriker || ball.nonStriker;

    // Track Free Hit rule: a no-ball sets free hit for the next delivery;
    // a wide or another no-ball preserves the free hit until a legal ball is bowled.
    if (ball.extraType === 'noball') {
      nextIsFreeHit = true;
    } else if (ball.extraType === 'wide') {
      // preserve existing free-hit state
    } else {
      nextIsFreeHit = false;
    }
  }

  // Maidens calculation
  for (const ov of overMap.values()) {
    if (ov.isComplete && ov.bowler) {
      const conceded = ov.runsByBowler.get(ov.bowler) || 0;
      if (conceded === 0) {
        const b = bowlersMap.get(ov.bowler);
        if (b) b.maidens += 1;
      }
    }
  }

  const oversList = Array.from(overMap.values())
    .sort((a, b) => a.over - b.over)
    .map(({ runsByBowler, ...rest }) => rest);

  const batters = Array.from(battersMap.values()).sort((a, b) => a.order - b.order);
  const bowlers = Array.from(bowlersMap.values()).sort((a, b) => a.order - b.order);
  const activeBatters = batters.filter((b) => !b.isOut).slice(-2);
  const currentOver = oversList.length > 0 ? oversList[oversList.length - 1] : null;
  const maxLegalBalls = maxOvers * 6;
  const isComplete = legalBalls >= maxLegalBalls || wickets >= wicketsLimit;

  return {
    battingTeam: battingTeam || null,
    bowlingTeam: bowlingTeam || null,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: calculateRunRate(runs, legalBalls),
    fours,
    sixes,
    dots,
    extras,
    batters,
    activeBatters,
    bowlers,
    currentBowler: lastBowler ? bowlersMap.get(lastBowler) || null : null,
    striker: striker && battersMap.has(striker) && !battersMap.get(striker).isOut ? striker : activeBatters[0]?.name || null,
    nonStriker: nonStriker && battersMap.has(nonStriker) && !battersMap.get(nonStriker).isOut ? nonStriker : activeBatters[1]?.name || null,
    fallOfWickets,
    partnerships: [...partnerships, currentPartnership].filter((p) => p.balls > 0 || p.runs > 0),
    currentPartnership,
    oversSummary: oversList,
    currentOver: currentOver && !currentOver.isComplete ? currentOver : null,
    lastCompletedOver: [...oversList].reverse().find((o) => o.isComplete) || null,
    isFreeHit: nextIsFreeHit,
    phase: legalBalls < maxLegalBalls * 0.3 ? 'Powerplay' : legalBalls < maxLegalBalls * 0.7 ? 'Middle' : 'Death',
    isComplete,
    maxOvers,
    wicketsLimit,
  };
}

/**
 * Transparent statistical Win Probability model (pure function of match state).
 * Clamped to [2, 98] while in progress; exact 100/0 or 50/50 when completed.
 */
export function computeWinProbability({ currentInnings, status, result, maxOvers, wicketsLimit = 10, innings1, innings2, score }) {
  const teamACode = innings1?.battingTeam?.code || 'TEAM A';
  const teamBCode = innings2?.battingTeam?.code || 'TEAM B';

  if (status === 'completed') {
    if (result && /tied/i.test(result)) {
      return { [teamACode]: 50, [teamBCode]: 50, teamA: 50, teamB: 50, favCode: 'TIE', favPct: 50, method: 'final-result' };
    }
    const target = score?.target ?? (innings1.runs + 1);
    const bWon = innings2.runs >= target;
    return {
      [teamACode]: bWon ? 0 : 100,
      [teamBCode]: bWon ? 100 : 0,
      teamA: bWon ? 0 : 100,
      teamB: bWon ? 100 : 0,
      favCode: bWon ? teamBCode : teamACode,
      favPct: 100,
      method: 'final-result',
    };
  }

  let probB = 0.5;
  if (currentInnings === 1) {
    // Compare projected final total against par T10/T20 scoring (~9.5 RPO) plus wicket penalty
    const parRate = maxOvers <= 10 ? 10.2 : 8.6;
    const progress = innings1.legalBalls / Math.max(1, maxOvers * 6);
    const currentDelta = innings1.legalBalls > 0 ? (innings1.runRate - parRate) * Math.min(1, progress * 1.8) : 0;
    const wicketPenalty = innings1.wickets * 0.42;
    const zA = currentDelta * 0.34 - wicketPenalty;
    const probA = 1 / (1 + Math.exp(-zA));
    probB = 1 - probA;
  } else {
    // Chase model: balance required run rate vs achievable rate weighted by wickets in hand
    const runsNeeded = Math.max(0, score.runsNeeded ?? 0);
    const remainingBalls = Math.max(0, score.remainingBalls ?? 0);
    if (runsNeeded === 0) {
      probB = 1;
    } else if (remainingBalls === 0 || innings2.wickets >= wicketsLimit) {
      probB = 0;
    } else {
      const wicketsLeft = Math.max(0, wicketsLimit - innings2.wickets);
      const rrr = (runsNeeded * 6) / remainingBalls;
      const parChase = maxOvers <= 10 ? 10.4 : 8.8;
      // Blend baseline par rate with current batting momentum
      const expectedRate = innings2.legalBalls >= 6 ? parChase * 0.6 + innings2.runRate * 0.4 : parChase;
      const resourceFactor = (wicketsLeft / wicketsLimit) * 2.2;
      const pressureGap = (expectedRate - rrr) * 0.48;
      const zB = pressureGap + (resourceFactor - 1.1) * 0.95;
      probB = 1 / (1 + Math.exp(-zB));
    }
  }

  const pctB = Math.round(Math.max(2, Math.min(98, probB * 100)));
  const pctA = 100 - pctB;
  const favCode = pctA >= pctB ? teamACode : teamBCode;
  return {
    [teamACode]: pctA,
    [teamBCode]: pctB,
    teamA: pctA,
    teamB: pctB,
    favCode,
    favPct: Math.max(pctA, pctB),
    method: 'logistic-resource-model',
  };
}

/**
 * Compute full match scoreboard snapshot across innings 1 and innings 2.
 */
export function computeMatchSnapshot(matchMeta, balls = [], cycle = 1) {
  const maxOvers = Number(matchMeta.maxOvers) || 10;
  const wicketsLimit = Number(matchMeta.wicketsLimit) || 10;
  const teamA = matchMeta.teamA;
  const teamB = matchMeta.teamB;

  const inn1Balls = balls.filter((b) => b.innings === 1);
  const inn2Balls = balls.filter((b) => b.innings === 2);

  const innings1 = computeInningsStats(inn1Balls, {
    maxOvers,
    wicketsLimit,
    battingTeam: teamA,
    bowlingTeam: teamB,
  });

  const target = innings1.isComplete || inn2Balls.length > 0 ? innings1.runs + 1 : null;

  const innings2 = computeInningsStats(inn2Balls, {
    maxOvers,
    wicketsLimit,
    battingTeam: teamB,
    bowlingTeam: teamA,
  });

  let currentInningsNumber = 1;
  let result = null;
  let status = matchMeta.status || 'live';

  if (inn2Balls.length > 0 || innings1.isComplete) {
    currentInningsNumber = 2;
    const chaseComplete =
      (target !== null && innings2.runs >= target) ||
      innings2.isComplete;

    if (chaseComplete && target !== null) {
      status = 'completed';
      if (innings2.runs >= target) {
        const wicketsLeft = Math.max(0, wicketsLimit - innings2.wickets);
        const ballsLeft = Math.max(0, maxOvers * 6 - innings2.legalBalls);
        result = `${teamB.name} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'} (${ballsLeft} ball${ballsLeft === 1 ? '' : 's'} left)`;
      } else if (innings2.runs === target - 1) {
        result = 'Match tied!';
      } else {
        const margin = target - 1 - innings2.runs;
        result = `${teamA.name} won by ${margin} run${margin === 1 ? '' : 's'}`;
      }
    } else {
      status = 'live';
    }
  } else if (balls.length === 0 && matchMeta.status === 'upcoming') {
    status = 'upcoming';
  } else {
    status = 'live';
  }

  const current = currentInningsNumber === 2 ? innings2 : innings1;
  const remainingBalls = Math.max(0, maxOvers * 6 - current.legalBalls);
  const runsNeeded = currentInningsNumber === 2 && target !== null ? Math.max(0, target - innings2.runs) : null;
  const requiredRunRate =
    currentInningsNumber === 2 && target !== null
      ? calculateRequiredRunRate(target, innings2.runs, remainingBalls)
      : null;

  // Determine the next predictable over (must NOT have started yet)
  let nextPredictableOver = null;
  if (status !== 'completed') {
    if (currentInningsNumber === 1) {
      const startedOvers = new Set(inn1Balls.map((b) => b.over));
      const candidate = innings1.oversSummary.length === 0
        ? 1
        : (innings1.currentOver ? innings1.currentOver.over + 1 : innings1.oversSummary.length + 1);
      if (candidate <= maxOvers && !startedOvers.has(candidate)) {
        nextPredictableOver = { innings: 1, over: candidate };
      } else if (candidate > maxOvers) {
        nextPredictableOver = { innings: 2, over: 1 };
      }
    } else {
      const startedOvers = new Set(inn2Balls.map((b) => b.over));
      const candidate = innings2.oversSummary.length === 0
        ? 1
        : (innings2.currentOver ? innings2.currentOver.over + 1 : innings2.oversSummary.length + 1);
      if (candidate <= maxOvers && !startedOvers.has(candidate)) {
        nextPredictableOver = { innings: 2, over: candidate };
      }
    }
  }

  // Last seq in this cycle (or 0 if none)
  const lastSeq = balls.length > 0 ? balls[balls.length - 1].seq : 0;

  const scoreObj = {
    innings: currentInningsNumber,
    battingCode: current.battingTeam?.code || teamA.code,
    battingName: current.battingTeam?.name || teamA.name,
    bowlingCode: current.bowlingTeam?.code || teamB.code,
    bowlingName: current.bowlingTeam?.name || teamB.name,
    runs: current.runs,
    wickets: current.wickets,
    legalBalls: current.legalBalls,
    overs: current.overs,
    runRate: current.runRate,
    target,
    runsNeeded,
    remainingBalls,
    requiredRunRate,
    fours: current.fours,
    sixes: current.sixes,
    extras: current.extras.total,
    isFreeHit: current.isFreeHit,
    phase: current.phase,
  };

  const winProbability = computeWinProbability({
    currentInnings: currentInningsNumber,
    status,
    result,
    maxOvers,
    wicketsLimit,
    innings1,
    innings2,
    score: scoreObj,
  });

  return {
    matchId: matchMeta.id,
    cycle,
    title: matchMeta.title,
    shortTitle: matchMeta.shortTitle,
    series: matchMeta.series,
    venue: matchMeta.venue,
    format: matchMeta.format,
    mode: matchMeta.mode || (matchMeta.id === 'classic-chase' ? 'replay' : 'simulator'),
    maxOvers,
    wicketsLimit,
    toss: matchMeta.toss,
    status,
    result,
    lastSeq,
    teamA,
    teamB,
    currentInnings: currentInningsNumber,
    score: scoreObj,
    winProbability,
    innings1,
    innings2,
    nextPredictableOver,
  };
}

/**
 * Compact score summary attached to every WebSocket ball frame.
 */
export function buildCompactScore(snapshot) {
  return {
    innings: snapshot.currentInnings,
    battingCode: snapshot.score.battingCode,
    bowlingCode: snapshot.score.bowlingCode,
    runs: snapshot.score.runs,
    wickets: snapshot.score.wickets,
    legalBalls: snapshot.score.legalBalls,
    overs: snapshot.score.overs,
    runRate: snapshot.score.runRate,
    target: snapshot.score.target,
    runsNeeded: snapshot.score.runsNeeded,
    remainingBalls: snapshot.score.remainingBalls,
    requiredRunRate: snapshot.score.requiredRunRate,
    isFreeHit: Boolean(snapshot.score.isFreeHit),
    phase: snapshot.score.phase || 'Powerplay',
    winProbability: snapshot.winProbability || null,
    status: snapshot.status,
    result: snapshot.result,
    nextPredictableOver: snapshot.nextPredictableOver,
  };
}
