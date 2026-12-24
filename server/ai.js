import { logger } from './logger.js';

/**
 * Multi-provider LLM client (Gemini / Groq / OpenRouter) with:
 * - Zero external SDK dependencies (native fetch + AbortController timeout)
 * - Strictly non-blocking async commentary queue
 * - Numeric hallucination verifier (rejects any LLM output containing an ungrounded number)
 * - Grounded deterministic fallback engine so the app works 100% accurately with or without API keys
 */

function extractNumbers(text) {
  if (!text) return [];
  const matches = String(text).match(/\d+(?:\.\d+)?/g);
  return matches ? matches.map((m) => Number(m)) : [];
}

/**
 * Recursively collect every numeric value from a structured fact object
 * (plus overs format strings like "4.5" and basic cricket constants 0..6, 10, 100).
 */
export function collectAllowedNumbers(obj, extraAllowed = []) {
  const allowed = new Set([0, 1, 2, 3, 4, 5, 6, 10, 100, ...extraAllowed]);
  const walk = (val) => {
    if (val === null || val === undefined) return;
    if (typeof val === 'number' && Number.isFinite(val)) {
      allowed.add(val);
      allowed.add(Math.round(val));
      allowed.add(Number(val.toFixed(1)));
      allowed.add(Number(val.toFixed(2)));
      return;
    }
    if (typeof val === 'string') {
      for (const n of extractNumbers(val)) {
        allowed.add(n);
        allowed.add(Math.round(n));
      }
      return;
    }
    if (Array.isArray(val)) {
      val.forEach(walk);
      return;
    }
    if (typeof val === 'object') {
      Object.values(val).forEach(walk);
    }
  };
  walk(obj);
  return allowed;
}

/**
 * Strict post-generation verifier: returns { valid: boolean, ungroundedNumbers: number[] }.
 */
export function verifyNumericGrounding(text, allowedNumbers) {
  const found = extractNumbers(text);
  const ungrounded = [];
  for (const n of found) {
    if (!allowedNumbers.has(n) && !allowedNumbers.has(Math.round(n))) {
      ungrounded.push(n);
    }
  }
  return {
    valid: ungrounded.length === 0,
    ungroundedNumbers: ungrounded,
  };
}

const UNANSWERABLE_PATTERNS = [
  { re: /\b(who will win|predict.*winner|guarantee|chance.*win.*percent|odds|betting|fix(?:ed|ing))\b/i, reason: 'I only answer from recorded match events — I cannot predict future outcomes or give betting odds.' },
  { re: /\b(weather|rain|humidity|wind|temperature|pitch report|dew|toss prediction|stadium capacity|ticket price)\b/i, reason: 'Weather, pitch moisture, and stadium logistics are not tracked in the match database.' },
  { re: /\b(career|all[- ]time|international|test match|odi|world cup|ipl history|centuries in career|total career|age|birthday|wife|net worth|salary|contract|auction price|jersey number|height)\b/i, reason: 'Only deliveries from this live match are stored here — career stats and personal bios are outside my grounded dataset.' },
  { re: /\b(capital of|president|prime minister|recipe|write (a )?(poem|code|essay)|stock price|bitcoin|movie|news|politics|homework)\b/i, reason: 'I can only answer questions about this cricket match using verified ball-by-ball data.' },
  { re: /\b(what did .* think|umpire('s)? opinion|crowd mood|referee|why did the captain)\b/i, reason: 'I cannot infer player thoughts or unrecorded opinions — I only report facts verified from match data.' },
];

export class KrikbuzzAI {
  constructor(config) {
    this.config = config;
    this.provider = this.detectProvider();
    this.queue = [];
    this.inFlight = 0;
    this.maxConcurrency = 2;
    this.maxQueueSize = 40;
    this.stats = {
      commentaryGenerated: 0,
      commentaryFallbacks: 0,
      hallucinationsBlocked: 0,
      askTotal: 0,
      askRefused: 0,
    };
  }

  detectProvider() {
    if (this.config.geminiApiKey) {
      return { name: 'gemini', model: this.config.geminiModel, key: this.config.geminiApiKey };
    }
    if (this.config.groqApiKey) {
      return { name: 'groq', model: this.config.groqModel, key: this.config.groqApiKey };
    }
    if (this.config.openRouterApiKey) {
      return { name: 'openrouter', model: this.config.openRouterModel, key: this.config.openRouterApiKey };
    }
    return { name: 'grounded-engine', model: 'deterministic-v1', key: null };
  }

  hasLlm() {
    return Boolean(this.provider.key);
  }

  status() {
    return {
      provider: this.provider.name,
      model: this.provider.model,
      llmConfigured: this.hasLlm(),
      queueDepth: this.queue.length,
      inFlight: this.inFlight,
      ...this.stats,
    };
  }

  async callLlm({ system, user, maxTokens = 120, temperature = 0.25 }) {
    if (!this.hasLlm()) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.aiTimeoutMs || 4500);

    try {
      if (this.provider.name === 'gemini') {
        // Send API key in header rather than URL query string so it never leaks into logs/proxies
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.provider.model)}:generateContent`;
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': this.provider.key,
          },
          signal: controller.signal,
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: 'user', parts: [{ text: user }] }],
            generationConfig: { maxOutputTokens: maxTokens, temperature },
          }),
        });
        if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
        const data = await res.json();
        return data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
      }

      // OpenAI-compatible endpoint (Groq / OpenRouter)
      const url =
        this.provider.name === 'groq'
          ? 'https://api.groq.com/openai/v1/chat/completions'
          : 'https://openrouter.ai/api/v1/chat/completions';

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.provider.key}`,
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: this.provider.model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          max_tokens: maxTokens,
          temperature,
        }),
      });
      if (!res.ok) throw new Error(`${this.provider.name} HTTP ${res.status}`);
      const data = await res.json();
      return data?.choices?.[0]?.message?.content?.trim() || null;
    } catch (err) {
      logger.debug('LLM request failed, using grounded fallback', { provider: this.provider.name, error: err.message });
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Optional LLM chat moderation check (layer 2).
   */
  async moderateWithLlm(text) {
    const raw = await this.callLlm({
      system: 'You are a strict cricket fan-chat safety moderator. Reply ONLY with JSON: {"allowed":true} or {"allowed":false,"reason":"short reason"}. Block profanity, hate speech, harassment, slurs, threats, scams, or severe spam. Allow excited cricket banter.',
      user: `Message: ${JSON.stringify(text)}`,
      maxTokens: 60,
      temperature: 0,
    });
    if (!raw) return null;
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return null;
    return JSON.parse(match[0]);
  }

  /**
   * Non-blocking fire-and-forget commentary queue.
   * Never slows down or blocks ball persistence or WebSocket broadcast.
   */
  enqueueCommentary(ball, score, onReady) {
    if (this.queue.length >= this.maxQueueSize) {
      // Shed oldest backlog item cleanly under burst pressure
      this.queue.shift();
    }
    this.queue.push({ ball, score, onReady });
    this.drainQueue();
  }

  drainQueue() {
    while (this.inFlight < this.maxConcurrency && this.queue.length > 0) {
      const job = this.queue.shift();
      this.inFlight += 1;
      this.generateBallCommentary(job.ball, job.score)
        .then((res) => job.onReady(res))
        .catch((err) => logger.debug('Commentary callback error', { error: err.message }))
        .finally(() => {
          this.inFlight -= 1;
          this.drainQueue();
        });
    }
  }

  async generateBallCommentary(ball, score) {
    const fallback = this.buildGroundedCommentary(ball, score);
    if (!this.hasLlm()) {
      this.stats.commentaryGenerated += 1;
      return { commentary: fallback, source: 'grounded-engine' };
    }

    const facts = {
      over: `${ball.over - 1}.${ball.ballInOver}`,
      bowler: ball.bowler,
      batter: ball.batter,
      runs: ball.runs,
      extraType: ball.extraType,
      extraRuns: ball.extraRuns,
      isWicket: ball.isWicket,
      dismissal: ball.dismissal,
      shot: ball.shot,
      teamScore: `${score.runs}/${score.wickets}`,
      teamOvers: score.overs,
      battingCode: score.battingCode,
    };

    const raw = await this.callLlm({
      system: 'You are a crisp T20 cricket commentator. Write EXACTLY ONE lively commentary sentence (max 22 words) using ONLY the facts provided. Do NOT invent player history, speeds, distances, or any number not in the JSON.',
      user: JSON.stringify(facts),
      maxTokens: 60,
      temperature: 0.4,
    });

    if (raw) {
      const cleaned = raw.replace(/\s+/g, ' ').replace(/^["']|["']$/g, '').trim();
      const allowed = collectAllowedNumbers(facts);
      const check = verifyNumericGrounding(cleaned, allowed);
      if (cleaned && check.valid) {
        this.stats.commentaryGenerated += 1;
        return { commentary: cleaned, source: `llm:${this.provider.name}` };
      }
      if (!check.valid) {
        this.stats.hallucinationsBlocked += 1;
        logger.debug('Blocked ungrounded number in AI commentary', { ungrounded: check.ungroundedNumbers });
      }
    }

    this.stats.commentaryFallbacks += 1;
    this.stats.commentaryGenerated += 1;
    return { commentary: fallback, source: 'grounded-engine' };
  }

  buildGroundedCommentary(ball, score) {
    const label = `${ball.over - 1}.${ball.ballInOver}`;
    const shotText = ball.shot ? `, ${ball.shot}` : '';
    const scoreTag = `${score.battingCode} ${score.runs}/${score.wickets}`;
    const isFreeHit = /free hit/i.test(ball.shot || '');

    if (ball.isWicket) {
      return isFreeHit
        ? `WICKET on the FREE HIT at ${label}! ${ball.dismissal || `${ball.batter} run out`} — unbelievable drama, ${scoreTag}!`
        : `WICKET at ${label}! ${ball.dismissal || `${ball.batter} departs`} — huge breakthrough for ${score.bowlingCode}, ${scoreTag}!`;
    }
    if (ball.extraType === 'wide') {
      return isFreeHit
        ? `${label} Wide from ${ball.bowler}! Free hit stays alive and ${scoreTag} moves up.`
        : `${label} ${ball.bowler} to ${ball.batter}: wide ball (${ball.extraRuns} extra), free run keeps ${scoreTag} ticking.`;
    }
    if (ball.extraType === 'noball') {
      return `${label} NO-BALL from ${ball.bowler}! ${ball.extraRuns + ball.runs} added to ${scoreTag} — FREE HIT coming up next!`;
    }
    if (ball.extraType === 'legbye' || ball.extraType === 'bye') {
      return `${label} ${ball.extraRuns} ${ball.extraType === 'legbye' ? 'leg bye' : 'bye'} off ${ball.bowler} — smart hustle pushes ${scoreTag}.`;
    }
    if (ball.runs === 6) {
      return isFreeHit
        ? `FREE HIT SIX at ${label}! ${ball.batter} punishes ${ball.bowler} into the stands — ${scoreTag}!`
        : `SIX at ${label}! ${ball.batter} sends ${ball.bowler} soaring${shotText} — ${scoreTag}!`;
    }
    if (ball.runs === 4) {
      return isFreeHit
        ? `FREE HIT FOUR at ${label}! ${ball.batter} cashes in off ${ball.bowler} — ${scoreTag}!`
        : `FOUR at ${label}! ${ball.batter} punishes ${ball.bowler}${shotText} — ${scoreTag}.`;
    }
    if (ball.runs === 0) {
      return `${label} Dot ball. ${ball.bowler} keeps it tight to ${ball.batter}${shotText} (${scoreTag}).`;
    }
    return `${label} ${ball.batter} takes ${ball.runs} off ${ball.bowler}${shotText} (${scoreTag}).`;
  }

  /**
   * Build the structured authoritative fact sheet passed to both deterministic QA and LLM verifier.
   */
  buildFactSheet(snapshot, leaderboard = [], balls = []) {
    const allBatters = [
      ...snapshot.innings1.batters.map((b) => ({ ...b, team: snapshot.teamA.name, teamCode: snapshot.teamA.code, innings: 1 })),
      ...snapshot.innings2.batters.map((b) => ({ ...b, team: snapshot.teamB.name, teamCode: snapshot.teamB.code, innings: 2 })),
    ];
    const allBowlers = [
      ...snapshot.innings1.bowlers.map((b) => ({ ...b, team: snapshot.teamB.name, teamCode: snapshot.teamB.code, innings: 1 })),
      ...snapshot.innings2.bowlers.map((b) => ({ ...b, team: snapshot.teamA.name, teamCode: snapshot.teamA.code, innings: 2 })),
    ];

    const topScorers = [...allBatters].sort((a, b) => b.runs - a.runs || a.balls - b.balls).slice(0, 5);
    const topWicketTakers = [...allBowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs).slice(0, 5);
    const bestStrikeRate = [...allBatters].filter((b) => b.balls >= 3).sort((a, b) => b.strikeRate - a.strikeRate).slice(0, 3);
    const bestEconomy = [...allBowlers].filter((b) => b.legalBalls >= 6).sort((a, b) => a.economy - b.economy).slice(0, 3);
    const mostSixes = [...allBatters].sort((a, b) => b.sixes - a.sixes || b.runs - a.runs).slice(0, 3);
    const mostFours = [...allBatters].sort((a, b) => b.fours - a.fours || b.runs - a.runs).slice(0, 3);

    const allOvers = [
      ...snapshot.innings1.oversSummary.map((o) => ({ innings: 1, ...o })),
      ...snapshot.innings2.oversSummary.map((o) => ({ innings: 2, ...o })),
    ];
    const highestOver = [...allOvers].sort((a, b) => b.runs - a.runs)[0] || null;
    const currentInn = snapshot.currentInnings === 2 ? snapshot.innings2 : snapshot.innings1;
    const lastOver = currentInn.lastCompletedOver || currentInn.currentOver || null;
    const allWickets = [
      ...snapshot.innings1.fallOfWickets.map((w) => ({ innings: 1, ...w })),
      ...snapshot.innings2.fallOfWickets.map((w) => ({ innings: 2, ...w })),
    ];
    const lastWicket = allWickets.length > 0 ? allWickets[allWickets.length - 1] : null;
    const powerplayOvers = snapshot.innings1.oversSummary.filter((o) => o.over <= 3);
    const powerplayRuns = powerplayOvers.reduce((sum, o) => sum + o.runs, 0);
    const powerplayWickets = powerplayOvers.reduce((sum, o) => sum + o.wickets, 0);

    return {
      matchTitle: snapshot.title,
      series: snapshot.series,
      venue: snapshot.venue,
      format: snapshot.format,
      toss: snapshot.toss,
      status: snapshot.status,
      result: snapshot.result,
      totalBallsRecorded: balls.length,
      lastSeq: snapshot.lastSeq,
      score: snapshot.score,
      innings1Summary: {
        team: snapshot.teamA.name,
        code: snapshot.teamA.code,
        runs: snapshot.innings1.runs,
        wickets: snapshot.innings1.wickets,
        overs: snapshot.innings1.overs,
        runRate: snapshot.innings1.runRate,
        fours: snapshot.innings1.fours,
        sixes: snapshot.innings1.sixes,
        extras: snapshot.innings1.extras,
      },
      innings2Summary: {
        team: snapshot.teamB.name,
        code: snapshot.teamB.code,
        runs: snapshot.innings2.runs,
        wickets: snapshot.innings2.wickets,
        overs: snapshot.innings2.overs,
        runRate: snapshot.innings2.runRate,
        fours: snapshot.innings2.fours,
        sixes: snapshot.innings2.sixes,
        extras: snapshot.innings2.extras,
      },
      activeBatters: currentInn.activeBatters,
      currentBowler: currentInn.currentBowler,
      currentPartnership: currentInn.currentPartnership,
      topScorers,
      topWicketTakers,
      bestStrikeRate,
      bestEconomy,
      mostSixes,
      mostFours,
      highestOver,
      lastOver,
      lastWicket,
      powerplay: { overs: powerplayOvers.length, runs: powerplayRuns, wickets: powerplayWickets },
      totalWickets: allWickets.length,
      totalFours: snapshot.innings1.fours + snapshot.innings2.fours,
      totalSixes: snapshot.innings1.sixes + snapshot.innings2.sixes,
      totalExtras: snapshot.innings1.extras.total + snapshot.innings2.extras.total,
      allBatters,
      allBowlers,
      leaderboardTop: leaderboard.slice(0, 5),
      last3Balls: balls.slice(-3).map((b) => ({
        seq: b.seq,
        over: `${b.over - 1}.${b.ballInOver}`,
        batter: b.batter,
        bowler: b.bowler,
        runs: b.runs,
        extraType: b.extraType,
        extraRuns: b.extraRuns,
        isWicket: b.isWicket,
        dismissal: b.dismissal,
      })),
    };
  }

  /**
   * Grounded "Ask the match" Q&A (M6b).
   */
  async askMatch({ question, snapshot, leaderboard = [], balls = [] }) {
    this.stats.askTotal += 1;
    // Strip ASCII control characters and cap length to limit prompt-injection / token abuse
    const q = String(question || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300);

    if (!q) {
      this.stats.askRefused += 1;
      return {
        answer: 'Ask me a question about the live match — for example: "Who is the top scorer?", "Most wickets?", "What is the current run rate?", or "How many sixes?"',
        grounded: true,
        refused: true,
        sources: [],
        engine: 'guardrail',
      };
    }

    // Layer 1: refuse clearly unanswerable / out-of-scope questions immediately
    for (const rule of UNANSWERABLE_PATTERNS) {
      if (rule.re.test(q)) {
        this.stats.askRefused += 1;
        return {
          answer: rule.reason,
          grounded: true,
          refused: true,
          sources: ['match-scope-guardrail'],
          engine: 'guardrail',
        };
      }
    }

    const facts = this.buildFactSheet(snapshot, leaderboard, balls);
    if (balls.length === 0) {
      return {
        answer: `No balls have been bowled yet in ${snapshot.title} (${snapshot.status}). ${snapshot.toss}.`,
        grounded: true,
        refused: false,
        sources: ['matches'],
        engine: 'deterministic-sql',
      };
    }

    const deterministic = this.answerFromFacts(q, facts, snapshot);

    // If deterministic engine refused because question is outside match data, return refusal directly
    if (deterministic.refused) {
      this.stats.askRefused += 1;
      return deterministic;
    }

    // Layer 2: optional LLM phrasing polish, strictly verified against fact sheet numbers
    if (this.hasLlm()) {
      const compactFacts = {
        matchTitle: facts.matchTitle,
        status: facts.status,
        result: facts.result,
        score: facts.score,
        innings1: facts.innings1Summary,
        innings2: facts.innings2Summary,
        topScorers: facts.topScorers.slice(0, 3),
        topWicketTakers: facts.topWicketTakers.slice(0, 3),
        bestStrikeRate: facts.bestStrikeRate.slice(0, 2),
        bestEconomy: facts.bestEconomy.slice(0, 2),
        mostSixes: facts.mostSixes.slice(0, 2),
        mostFours: facts.mostFours.slice(0, 2),
        highestOver: facts.highestOver ? { innings: facts.highestOver.innings, over: facts.highestOver.over, runs: facts.highestOver.runs, wickets: facts.highestOver.wickets, bowler: facts.highestOver.bowler } : null,
        lastOver: facts.lastOver ? { over: facts.lastOver.over, runs: facts.lastOver.runs, wickets: facts.lastOver.wickets } : null,
        lastWicket: facts.lastWicket,
        currentPartnership: facts.currentPartnership,
        activeBatters: facts.activeBatters,
        currentBowler: facts.currentBowler,
        powerplay: facts.powerplay,
        totalSixes: facts.totalSixes,
        totalFours: facts.totalFours,
        totalExtras: facts.totalExtras,
        toss: facts.toss,
        leaderboardTop: facts.leaderboardTop.slice(0, 3),
        deterministicDraft: deterministic.answer,
      };

      const raw = await this.callLlm({
        system: [
          'You are Krikbuzz Live AI Match Analyst.',
          'Answer the user question in 1-2 crisp sentences using ONLY the exact facts in the JSON.',
          'NEVER invent any number, player, or stat. Every number you output MUST appear verbatim in the JSON.',
          'If the data cannot answer the question, start your reply with "REFUSE:".',
        ].join(' '),
        user: `Question: ${q}\n\nVerifiedMatchFacts:\n${JSON.stringify(compactFacts)}`,
        maxTokens: 110,
        temperature: 0.1,
      });

      if (raw) {
        const cleaned = raw.replace(/\s+/g, ' ').trim();
        if (/^REFUSE:/i.test(cleaned)) {
          this.stats.askRefused += 1;
          return {
            answer: cleaned.replace(/^REFUSE:\s*/i, '').trim() || 'That information is not available in the stored match data.',
            grounded: true,
            refused: true,
            sources: deterministic.sources,
            engine: `llm:${this.provider.name}+refusal`,
          };
        }
        const allowed = collectAllowedNumbers(compactFacts);
        const check = verifyNumericGrounding(cleaned, allowed);
        if (check.valid) {
          return {
            answer: cleaned,
            grounded: true,
            refused: false,
            sources: deterministic.sources,
            engine: `llm:${this.provider.name}+verified`,
          };
        }
        this.stats.hallucinationsBlocked += 1;
        logger.warn('Blocked ungrounded LLM Q&A response', { ungrounded: check.ungroundedNumbers });
      }
    }

    return deterministic;
  }

  answerFromFacts(question, facts, snapshot) {
    const q = question.toLowerCase();
    const score = facts.score;
    const seqRef = `balls:seq<=${facts.lastSeq}`;

    // Check specific player lookup first
    const matchedBatter = facts.allBatters.find((b) => {
      const lower = b.name.toLowerCase();
      const parts = lower.split(' ');
      return q.includes(lower) || parts.some((p) => p.length >= 4 && q.includes(p));
    });
    const matchedBowler = facts.allBowlers.find((b) => {
      const lower = b.name.toLowerCase();
      const parts = lower.split(' ');
      return q.includes(lower) || parts.some((p) => p.length >= 4 && q.includes(p));
    });

    if (matchedBatter && (q.includes('score') || q.includes('run') || q.includes('how') || q.includes('stat') || q.includes('doing') || q.includes('bat') || q.includes('out') || q.includes('strike'))) {
      const sr = matchedBatter.strikeRate;
      const bowlNote = matchedBowler && matchedBowler.legalBalls > 0
        ? ` With the ball: ${matchedBowler.wickets}/${matchedBowler.runs} in ${matchedBowler.overs} overs (Econ ${matchedBowler.economy}).`
        : '';
      return {
        answer: `${matchedBatter.name} (${matchedBatter.teamCode}) scored ${matchedBatter.runs} off ${matchedBatter.balls} balls (${matchedBatter.fours} fours, ${matchedBatter.sixes} sixes, SR ${sr}) — status: ${matchedBatter.dismissal}.${bowlNote}`,
        grounded: true,
        refused: false,
        sources: [seqRef, `innings:${matchedBatter.innings}`],
        engine: 'deterministic-sql',
      };
    }

    if (matchedBowler && (q.includes('bowl') || q.includes('wicket') || q.includes('econ') || q.includes('over') || q.includes('stat') || q.includes('how'))) {
      return {
        answer: `${matchedBowler.name} (${matchedBowler.teamCode}) has figures of ${matchedBowler.wickets}/${matchedBowler.runs} in ${matchedBowler.overs} overs (${matchedBowler.maidens} maidens, economy ${matchedBowler.economy}, ${matchedBowler.dots} dots).`,
        grounded: true,
        refused: false,
        sources: [seqRef, `innings:${matchedBowler.innings}`],
        engine: 'deterministic-sql',
      };
    }

    // Top scorer / highest runs / leading batter
    if (/(top scorer|highest scorer|most runs|leading (run|batter|batsman)|best batter|orange cap)/.test(q)) {
      const top = facts.topScorers[0];
      if (!top) {
        return { answer: 'No batting figures recorded yet.', grounded: true, refused: false, sources: [seqRef], engine: 'deterministic-sql' };
      }
      const runner = facts.topScorers[1];
      const runnerText = runner ? ` Next is ${runner.name} (${runner.runs} off ${runner.balls}).` : '';
      return {
        answer: `${top.name} (${top.teamCode}) is the top scorer with ${top.runs} runs off ${top.balls} balls (${top.fours} ${top.fours === 1 ? 'four' : 'fours'}, ${top.sixes} ${top.sixes === 1 ? 'six' : 'sixes'}, SR ${top.strikeRate}, ${top.dismissal}).${runnerText}`,
        grounded: true,
        refused: false,
        sources: [seqRef, `innings:${top.innings}`],
        engine: 'deterministic-sql',
      };
    }

    // Most wickets / top bowler
    if (/(most wickets|top bowler|leading wicket|highest wicket|best bowler|purple cap)/.test(q)) {
      const top = facts.topWicketTakers[0];
      if (!top || top.wickets === 0) {
        return { answer: 'No wickets have fallen yet in this match, so no bowler has taken a wicket.', grounded: true, refused: false, sources: [seqRef], engine: 'deterministic-sql' };
      }
      const runner = facts.topWicketTakers[1];
      const runnerText = runner && runner.wickets > 0 ? ` Followed by ${runner.name} with ${runner.wickets}/${runner.runs}.` : '';
      return {
        answer: `${top.name} (${top.teamCode}) leads the wicket chart with ${top.wickets} wicket${top.wickets === 1 ? '' : 's'} for ${top.runs} runs in ${top.overs} overs (economy ${top.economy}).${runnerText}`,
        grounded: true,
        refused: false,
        sources: [seqRef, `innings:${top.innings}`],
        engine: 'deterministic-sql',
      };
    }

    // Best economy
    if (/(best economy|most economical|lowest economy|tightest bowler|economy)/.test(q)) {
      const top = facts.bestEconomy[0];
      if (!top) {
        return { answer: 'No bowler has completed a full over yet to compare economy rates.', grounded: true, refused: false, sources: [seqRef], engine: 'deterministic-sql' };
      }
      return {
        answer: `${top.name} (${top.teamCode}) has the best economy rate at ${top.economy} (${top.wickets}/${top.runs} in ${top.overs} overs).`,
        grounded: true,
        refused: false,
        sources: [seqRef, `innings:${top.innings}`],
        engine: 'deterministic-sql',
      };
    }

    // Strike rate
    if (/(strike rate|fastest|quickest scorer|highest sr)/.test(q)) {
      const top = facts.bestStrikeRate[0];
      if (!top) {
        return { answer: 'Not enough balls faced yet (minimum 3 balls) to rank strike rates.', grounded: true, refused: false, sources: [seqRef], engine: 'deterministic-sql' };
      }
      return {
        answer: `${top.name} (${top.teamCode}) holds the highest strike rate (min 3 balls) at ${top.strikeRate} — ${top.runs} off ${top.balls} balls.`,
        grounded: true,
        refused: false,
        sources: [seqRef, `innings:${top.innings}`],
        engine: 'deterministic-sql',
      };
    }

    // Sixes / fours / boundaries
    if (/(six|sixes|maximum|6s)/.test(q)) {
      const top = facts.mostSixes[0];
      const leaderText = top && top.sixes > 0 ? ` ${top.name} leads with ${top.sixes}.` : ' None hit yet.';
      return {
        answer: `There have been ${facts.totalSixes} sixes in this match (${snapshot.innings1.sixes} in innings 1, ${snapshot.innings2.sixes} in innings 2).${leaderText}`,
        grounded: true,
        refused: false,
        sources: [seqRef],
        engine: 'deterministic-sql',
      };
    }

    if (/(four|fours|boundaries|boundary|4s)/.test(q)) {
      const top = facts.mostFours[0];
      const leaderText = top && top.fours > 0 ? ` Most fours: ${top.name} (${top.fours}).` : '';
      return {
        answer: `Total fours: ${facts.totalFours} (${snapshot.innings1.fours} in innings 1, ${snapshot.innings2.fours} in innings 2). Combined boundaries (4s + 6s): ${facts.totalFours + facts.totalSixes}.${leaderText}`,
        grounded: true,
        refused: false,
        sources: [seqRef],
        engine: 'deterministic-sql',
      };
    }

    // Powerplay
    if (/powerplay/.test(q)) {
      return {
        answer: `In the first ${facts.powerplay.overs} over(s) of innings 1, ${snapshot.teamA.code} scored ${facts.powerplay.runs}/${facts.powerplay.wickets}.`,
        grounded: true,
        refused: false,
        sources: [seqRef, 'innings:1'],
        engine: 'deterministic-sql',
      };
    }

    // Highest scoring over
    if (/(highest|biggest|most expensive|best) over/.test(q)) {
      const ho = facts.highestOver;
      if (!ho) {
        return { answer: 'No overs recorded yet.', grounded: true, refused: false, sources: [seqRef], engine: 'deterministic-sql' };
      }
      return {
        answer: `The highest-scoring over is innings ${ho.innings}, over ${ho.over}: ${ho.runs} runs (${ho.wickets} wicket${ho.wickets === 1 ? '' : 's'}) bowled by ${ho.bowler || 'bowler'}.`,
        grounded: true,
        refused: false,
        sources: [seqRef, `innings:${ho.innings}`, `over:${ho.over}`],
        engine: 'deterministic-sql',
      };
    }

    // Last wicket / fall of wickets
    if (/(last wicket|recent wicket|fall of wicket|who got out)/.test(q)) {
      const lw = facts.lastWicket;
      if (!lw) {
        return { answer: 'No wickets have fallen yet in this match.', grounded: true, refused: false, sources: [seqRef], engine: 'deterministic-sql' };
      }
      return {
        answer: `Last wicket: ${lw.dismissal} at ${lw.runs}/${lw.wicket} (${lw.overs} overs, innings ${lw.innings}).`,
        grounded: true,
        refused: false,
        sources: [seqRef, `ball:seq=${lw.seq}`],
        engine: 'deterministic-sql',
      };
    }

    // Last over / recent balls
    if (/(last over|previous over|recent over|what happened)/.test(q)) {
      const lo = facts.lastOver;
      if (!lo) {
        return { answer: 'No over data yet.', grounded: true, refused: false, sources: [seqRef], engine: 'deterministic-sql' };
      }
      const ballStr = lo.balls.map((b) => b.badge).join(' ');
      return {
        answer: `Over ${lo.over} (${lo.bowler || 'bowler'}): ${lo.runs} runs, ${lo.wickets} wicket${lo.wickets === 1 ? '' : 's'} — sequence: ${ballStr}.`,
        grounded: true,
        refused: false,
        sources: [seqRef, `over:${lo.over}`],
        engine: 'deterministic-sql',
      };
    }

    // Partnership / currently batting / crease / bowling right now
    if (/(partnership|crease|batting now|who is batting|current batter|who is bowling|current bowler)/.test(q)) {
      const bText = facts.activeBatters.map((b) => `${b.name} ${b.runs}*(${b.balls})`).join(' and ') || 'opening batters';
      const p = facts.currentPartnership;
      const bowl = facts.currentBowler ? ` Current bowler: ${facts.currentBowler.name} (${facts.currentBowler.wickets}/${facts.currentBowler.runs} in ${facts.currentBowler.overs}).` : '';
      return {
        answer: `At the crease: ${bText}. Current partnership: ${p.runs} runs off ${p.balls} balls.${bowl}`,
        grounded: true,
        refused: false,
        sources: [seqRef, `innings:${snapshot.currentInnings}`],
        engine: 'deterministic-sql',
      };
    }

    // Extras
    if (/(extra|wide|no[- ]?ball|bye|legbye)/.test(q)) {
      const inn = snapshot.currentInnings === 2 ? snapshot.innings2 : snapshot.innings1;
      return {
        answer: `Total extras across the match: ${facts.totalExtras}. Current innings (${score.battingCode}): ${inn.extras.total} (${inn.extras.wides} wd, ${inn.extras.noballs} nb, ${inn.extras.byes} b, ${inn.extras.legbyes} lb).`,
        grounded: true,
        refused: false,
        sources: [seqRef],
        engine: 'deterministic-sql',
      };
    }

    // Target / chase / required run rate
    if (/(target|need|required|rrr|chase)/.test(q)) {
      if (score.target === null) {
        return {
          answer: `No target is set yet — ${snapshot.teamA.name} are still batting first (${snapshot.innings1.runs}/${snapshot.innings1.wickets} in ${snapshot.innings1.overs} overs, CRR ${snapshot.innings1.runRate}).`,
          grounded: true,
          refused: false,
          sources: [seqRef, 'innings:1'],
          engine: 'deterministic-sql',
        };
      }
      if (snapshot.status === 'completed') {
        return { answer: `Match completed: ${snapshot.result}. Target was ${score.target}.`, grounded: true, refused: false, sources: [seqRef], engine: 'deterministic-sql' };
      }
      return {
        answer: `${score.battingName} need ${score.runsNeeded} runs off ${score.remainingBalls} balls to reach ${score.target} (RRR ${score.requiredRunRate ?? 'N/A'}, current RR ${score.runRate}).`,
        grounded: true,
        refused: false,
        sources: [seqRef, 'innings:2'],
        engine: 'deterministic-sql',
      };
    }

    // Leaderboard / predictions
    if (/(leaderboard|prediction|top fan|who is winning prediction|points)/.test(q)) {
      if (facts.leaderboardTop.length === 0) {
        return { answer: 'No fan predictions have been submitted yet on this match.', grounded: true, refused: false, sources: ['predictions'], engine: 'deterministic-sql' };
      }
      const leader = facts.leaderboardTop[0];
      return {
        answer: `${leader.name} leads the prediction leaderboard with ${leader.points} points (${leader.exactHits} exact, ${leader.adjacentHits} adjacent).`,
        grounded: true,
        refused: false,
        sources: ['leaderboard'],
        engine: 'deterministic-sql',
      };
    }

    // Toss / venue / series
    if (/(toss|venue|stadium|where is|format|series)/.test(q)) {
      return {
        answer: `${snapshot.title} (${snapshot.format}) at ${snapshot.venue}. ${snapshot.toss}.`,
        grounded: true,
        refused: false,
        sources: ['matches'],
        engine: 'deterministic-sql',
      };
    }

    // Score / run rate / status / summary
    if (/(score|run rate|crr|status|update|summary|how many runs|wickets)/.test(q)) {
      const chaseNote = score.target !== null
        ? snapshot.result
          ? ` Result: ${snapshot.result}.`
          : ` Target ${score.target}, need ${score.runsNeeded} off ${score.remainingBalls} balls (RRR ${score.requiredRunRate ?? 'N/A'}).`
        : '';
      return {
        answer: `${score.battingName} are ${score.runs}/${score.wickets} in ${score.overs} overs (run rate ${score.runRate}, ${score.fours} fours, ${score.sixes} sixes).${chaseNote}`,
        grounded: true,
        refused: false,
        sources: [seqRef],
        engine: 'deterministic-sql',
      };
    }

    // Unknown question -> honest refusal rather than guessing or hallucinating!
    return {
      answer: `I couldn't answer that from the stored match data. Try asking about the live score, top scorer, most wickets, best economy, strike rate, powerplay, highest over, partnership, boundaries, extras, last wicket, target/RRR, or predictions leaderboard.`,
      grounded: true,
      refused: true,
      sources: [seqRef],
      engine: 'guardrail',
    };
  }

  /**
   * G2: Generate innings summary with exactly 3 grounded highlights.
   */
  generateInningsSummary(snapshot, inningsNum, engine = 'grounded-engine') {
    const inn = inningsNum === 2 ? snapshot.innings2 : snapshot.innings1;
    const team = inningsNum === 2 ? snapshot.teamB : snapshot.teamA;
    const opp = inningsNum === 2 ? snapshot.teamA : snapshot.teamB;

    const topBatter = [...inn.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] || null;
    const topBowler = [...inn.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0] || null;
    const bigOver = [...inn.oversSummary].sort((a, b) => b.runs - a.runs)[0] || null;

    const headline = `${team.name} posted ${inn.runs}/${inn.wickets} in ${inn.overs} overs (RR ${inn.runRate})`;
    const highlights = [
      topBatter
        ? `Batting anchor: ${topBatter.name} smashed ${topBatter.runs} off ${topBatter.balls} balls (${topBatter.fours} fours, ${topBatter.sixes} sixes, SR ${topBatter.strikeRate}).`
        : `Steady team batting display with ${inn.fours} fours and ${inn.sixes} sixes.`,
      topBowler
        ? `Bowling standout: ${topBowler.name} (${opp.code}) returned ${topBowler.wickets}/${topBowler.runs} in ${topBowler.overs} overs (Econ ${topBowler.economy}).`
        : `${opp.name} bowled ${inn.dots} dot balls across ${inn.overs} overs.`,
      bigOver
        ? `Momentum swing: Over ${bigOver.over} produced ${bigOver.runs} runs (${bigOver.wickets} wicket${bigOver.wickets === 1 ? '' : 's'}), shaping the innings total of ${inn.runs}.`
        : `Total boundaries: ${inn.fours} fours and ${inn.sixes} sixes with ${inn.extras.total} extras.`,
    ];

    return {
      innings: inningsNum,
      headline,
      highlights,
      stats: {
        teamCode: team.code,
        teamName: team.name,
        runs: inn.runs,
        wickets: inn.wickets,
        overs: inn.overs,
        runRate: inn.runRate,
        fours: inn.fours,
        sixes: inn.sixes,
        extras: inn.extras.total,
      },
      engine,
    };
  }

  async generateInningsSummaryAsync(snapshot, inningsNum) {
    if (!this.hasLlm()) return null;
    const base = this.generateInningsSummary(snapshot, inningsNum, `llm:${this.provider.name}+verified`);
    const facts = { ...base.stats, baseHighlights: base.highlights };
    const raw = await this.callLlm({
      system: 'Write a crisp cricket innings recap as JSON: {"headline":"...","highlights":["h1","h2","h3"]}. Use EXACTLY 3 highlights and ONLY numbers present in the input JSON.',
      user: JSON.stringify(facts),
      maxTokens: 180,
      temperature: 0.25,
    });
    if (!raw) return null;
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try {
      const parsed = JSON.parse(m[0]);
      if (!parsed.headline || !Array.isArray(parsed.highlights) || parsed.highlights.length !== 3) return null;
      const allowed = collectAllowedNumbers(facts);
      const check = verifyNumericGrounding([parsed.headline, ...parsed.highlights].join(' '), allowed);
      if (!check.valid) {
        this.stats.hallucinationsBlocked += 1;
        return null;
      }
      return {
        ...base,
        headline: String(parsed.headline).trim(),
        highlights: parsed.highlights.map((h) => String(h).trim()),
        engine: `llm:${this.provider.name}+verified`,
      };
    } catch {
      return null;
    }
  }
}
