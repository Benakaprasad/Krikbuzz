import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MATCHES_SEED, SEEDED_CHAT_MESSAGES, CLASSIC_CHAT_MESSAGES } from './seed-data.js';
import { logger } from './logger.js';

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, originalHex] = parts;
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  const originalBuf = Buffer.from(originalHex, 'hex');
  if (derivedBuf.length !== originalBuf.length) return false;
  return crypto.timingSafeEqual(derivedBuf, originalBuf);
}

export class KrikbuzzDB {
  constructor(sqlitePath, config) {
    this.sqlitePath = sqlitePath;
    this.config = config;
    if (sqlitePath !== ':memory:') {
      fs.mkdirSync(path.dirname(sqlitePath), { recursive: true });
    }
    this.db = new DatabaseSync(sqlitePath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.migrate();
    this.prepareStatements();
    this.seed();
  }

  migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS matches (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        short_title TEXT NOT NULL,
        series TEXT NOT NULL,
        venue TEXT NOT NULL,
        format TEXT NOT NULL,
        max_overs INTEGER NOT NULL,
        wickets_limit INTEGER NOT NULL,
        toss TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'live',
        current_cycle INTEGER NOT NULL DEFAULT 1,
        next_seq INTEGER NOT NULL DEFAULT 1,
        team_a_json TEXT NOT NULL,
        team_b_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS balls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        cycle INTEGER NOT NULL DEFAULT 1,
        seq INTEGER NOT NULL,
        innings INTEGER NOT NULL CHECK (innings IN (1, 2)),
        over_num INTEGER NOT NULL,
        ball_in_over INTEGER NOT NULL,
        is_legal INTEGER NOT NULL,
        runs INTEGER NOT NULL DEFAULT 0,
        extra_runs INTEGER NOT NULL DEFAULT 0,
        extra_type TEXT,
        is_wicket INTEGER NOT NULL DEFAULT 0,
        dismissal TEXT,
        dismissal_kind TEXT,
        dismissed_batter TEXT,
        batter TEXT NOT NULL,
        non_striker TEXT NOT NULL,
        bowler TEXT NOT NULL,
        next_striker TEXT,
        next_non_striker TEXT,
        shot TEXT,
        commentary TEXT,
        commentary_source TEXT,
        created_at TEXT NOT NULL,
        UNIQUE(match_id, seq)
      );

      CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls(match_id, seq);
      CREATE INDEX IF NOT EXISTS idx_balls_match_cycle_seq ON balls(match_id, cycle, seq);
      CREATE INDEX IF NOT EXISTS idx_balls_match_cycle_over ON balls(match_id, cycle, innings, over_num);

      CREATE TABLE IF NOT EXISTS predictions (
        id TEXT PRIMARY KEY,
        match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        cycle INTEGER NOT NULL DEFAULT 1,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        innings INTEGER NOT NULL CHECK (innings IN (1, 2)),
        over_num INTEGER NOT NULL,
        bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
        actual_runs INTEGER,
        actual_bucket TEXT,
        points INTEGER,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'exact', 'adjacent', 'missed')),
        created_at TEXT NOT NULL,
        scored_at TEXT,
        UNIQUE(match_id, cycle, user_id, innings, over_num)
      );

      CREATE INDEX IF NOT EXISTS idx_predictions_lookup ON predictions(match_id, cycle, innings, over_num, status);
      CREATE INDEX IF NOT EXISTS idx_predictions_user ON predictions(match_id, user_id);

      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        user_id TEXT,
        user_name TEXT NOT NULL,
        user_role TEXT NOT NULL DEFAULT 'fan',
        text TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_chat_match_created ON chat_messages(match_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS innings_summaries (
        id TEXT PRIMARY KEY,
        match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        cycle INTEGER NOT NULL,
        innings INTEGER NOT NULL,
        headline TEXT NOT NULL,
        highlights_json TEXT NOT NULL,
        stats_json TEXT NOT NULL,
        engine TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(match_id, cycle, innings)
      );

      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id TEXT PRIMARY KEY,
        match_id TEXT NOT NULL,
        user_id TEXT,
        endpoint TEXT NOT NULL UNIQUE,
        subscription_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  prepareStatements() {
    this.stmts = {
      getUserByEmail: this.db.prepare('SELECT * FROM users WHERE email = ?'),
      getUserById: this.db.prepare('SELECT id, email, name, role, created_at FROM users WHERE id = ?'),
      insertUser: this.db.prepare(`
        INSERT INTO users (id, email, name, password_hash, role, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `),
      getAllMatches: this.db.prepare('SELECT * FROM matches ORDER BY CASE WHEN id = \'demo\' THEN 0 ELSE 1 END, created_at ASC'),
      getMatchById: this.db.prepare('SELECT * FROM matches WHERE id = ?'),
      insertMatch: this.db.prepare(`
        INSERT OR IGNORE INTO matches (
          id, title, short_title, series, venue, format, max_overs, wickets_limit,
          toss, status, current_cycle, next_seq, team_a_json, team_b_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      updateMatchStatus: this.db.prepare('UPDATE matches SET status = ? WHERE id = ?'),
      advanceMatchCycle: this.db.prepare('UPDATE matches SET current_cycle = current_cycle + 1, status = \'live\' WHERE id = ?'),
      bumpNextSeq: this.db.prepare('UPDATE matches SET next_seq = next_seq + 1 WHERE id = ?'),
      insertBall: this.db.prepare(`
        INSERT INTO balls (
          match_id, cycle, seq, innings, over_num, ball_in_over, is_legal,
          runs, extra_runs, extra_type, is_wicket, dismissal, dismissal_kind, dismissed_batter,
          batter, non_striker, bowler, next_striker, next_non_striker, shot,
          commentary, commentary_source, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      updateBallCommentary: this.db.prepare('UPDATE balls SET commentary = ?, commentary_source = ? WHERE match_id = ? AND seq = ?'),
      getBallsSince: this.db.prepare('SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?'),
      getCycleBalls: this.db.prepare('SELECT * FROM balls WHERE match_id = ? AND cycle = ? ORDER BY seq ASC'),
      getRecentBalls: this.db.prepare('SELECT * FROM balls WHERE match_id = ? ORDER BY seq DESC LIMIT ?'),
      hasOverStarted: this.db.prepare('SELECT 1 FROM balls WHERE match_id = ? AND cycle = ? AND innings = ? AND over_num = ? LIMIT 1'),
      pruneOldCycles: this.db.prepare('DELETE FROM balls WHERE match_id = ? AND cycle < ?'),
      pruneOldSummaries: this.db.prepare('DELETE FROM innings_summaries WHERE match_id = ? AND cycle < ?'),
      pruneOldPredictions: this.db.prepare('DELETE FROM predictions WHERE match_id = ? AND cycle < ?'),
      insertPrediction: this.db.prepare(`
        INSERT INTO predictions (id, match_id, cycle, user_id, innings, over_num, bucket, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)
      `),
      getUserPredictionForOver: this.db.prepare(`
        SELECT * FROM predictions WHERE match_id = ? AND cycle = ? AND user_id = ? AND innings = ? AND over_num = ?
      `),
      getPendingPredictionsForOver: this.db.prepare(`
        SELECT * FROM predictions WHERE match_id = ? AND cycle = ? AND innings = ? AND over_num = ? AND status = 'pending'
      `),
      scorePrediction: this.db.prepare(`
        UPDATE predictions SET actual_runs = ?, actual_bucket = ?, points = ?, status = ?, scored_at = ?
        WHERE id = ?
      `),
      getUserPredictions: this.db.prepare(`
        SELECT * FROM predictions WHERE match_id = ? AND user_id = ?
        ORDER BY cycle DESC, innings DESC, over_num DESC LIMIT 50
      `),
      getLeaderboard: this.db.prepare(`
        SELECT
          u.id AS user_id,
          u.name AS name,
          COALESCE(SUM(COALESCE(p.points, 0)), 0) AS points,
          SUM(CASE WHEN p.status = 'exact' THEN 1 ELSE 0 END) AS exact_hits,
          SUM(CASE WHEN p.status = 'adjacent' THEN 1 ELSE 0 END) AS adjacent_hits,
          SUM(CASE WHEN p.status IN ('exact', 'adjacent', 'missed') THEN 1 ELSE 0 END) AS scored_predictions,
          COUNT(p.id) AS total_predictions
        FROM predictions p
        JOIN users u ON u.id = p.user_id
        WHERE p.match_id = ?
        GROUP BY u.id, u.name
        ORDER BY points DESC, exact_hits DESC, adjacent_hits DESC, total_predictions ASC, u.name ASC
        LIMIT 100
      `),
      insertChatMessage: this.db.prepare(`
        INSERT INTO chat_messages (id, match_id, user_id, user_name, user_role, text, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `),
      getChatMessages: this.db.prepare(`
        SELECT * FROM chat_messages WHERE match_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?
      `),
      upsertSummary: this.db.prepare(`
        INSERT INTO innings_summaries (id, match_id, cycle, innings, headline, highlights_json, stats_json, engine, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(match_id, cycle, innings) DO UPDATE SET
          headline = excluded.headline,
          highlights_json = excluded.highlights_json,
          stats_json = excluded.stats_json,
          engine = excluded.engine,
          created_at = excluded.created_at
      `),
      getSummaries: this.db.prepare(`
        SELECT * FROM innings_summaries WHERE match_id = ? AND cycle = ? ORDER BY innings ASC
      `),
      upsertPushSub: this.db.prepare(`
        INSERT INTO push_subscriptions (id, match_id, user_id, endpoint, subscription_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(endpoint) DO UPDATE SET
          match_id = excluded.match_id,
          user_id = excluded.user_id,
          subscription_json = excluded.subscription_json
      `),
      deletePushSub: this.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?'),
      getPushSubsForMatch: this.db.prepare('SELECT * FROM push_subscriptions WHERE match_id = ?'),
    };
  }

  seed() {
    const now = new Date().toISOString();
    // Seed admin and demo fan users
    if (!this.stmts.getUserByEmail.get(this.config.adminEmail)) {
      this.stmts.insertUser.run(
        'usr_admin',
        this.config.adminEmail,
        this.config.adminName,
        hashPassword(this.config.adminPassword),
        'admin',
        now
      );
      logger.info('Seeded admin user', { email: this.config.adminEmail });
    }
    if (!this.stmts.getUserByEmail.get(this.config.demoFanEmail)) {
      this.stmts.insertUser.run(
        'usr_demo_fan',
        this.config.demoFanEmail,
        this.config.demoFanName,
        hashPassword(this.config.demoFanPassword),
        'fan',
        now
      );
    }

    // Remove retired empty upcoming placeholder if upgrading an existing local SQLite DB
    this.db.prepare("DELETE FROM matches WHERE id = 'ind-aus-t20'").run();

    // Seed matches
    for (const m of MATCHES_SEED) {
      const maxOvers = m.id === 'demo' ? this.config.demoMaxOvers : m.maxOvers;
      const wicketsLimit = m.id === 'demo' ? this.config.demoWicketsLimit : m.wicketsLimit;
      this.stmts.insertMatch.run(
        m.id,
        m.title,
        m.shortTitle,
        m.series,
        m.venue,
        m.format,
        maxOvers,
        wicketsLimit,
        m.toss,
        m.status,
        1,
        1,
        JSON.stringify(m.teamA),
        JSON.stringify(m.teamB),
        now
      );
    }

    // Seed friendly welcome chat messages on demo & classic-chase if empty
    const existingChat = this.stmts.getChatMessages.all('demo', 1);
    if (existingChat.length === 0) {
      for (const msg of SEEDED_CHAT_MESSAGES) {
        this.stmts.insertChatMessage.run(
          `msg_${crypto.randomBytes(6).toString('hex')}`,
          'demo',
          null,
          msg.name,
          'fan',
          msg.text,
          now
        );
      }
    }
    const existingClassicChat = this.stmts.getChatMessages.all('classic-chase', 1);
    if (existingClassicChat.length === 0) {
      for (const msg of CLASSIC_CHAT_MESSAGES) {
        this.stmts.insertChatMessage.run(
          `msg_${crypto.randomBytes(6).toString('hex')}`,
          'classic-chase',
          null,
          msg.name,
          'fan',
          msg.text,
          now
        );
      }
    }
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        if (this.db.isTransaction !== false) {
          this.db.exec('ROLLBACK');
        }
      } catch {
        // SQLite may auto-rollback on errors like SQLITE_FULL; preserve the original error.
      }
      throw err;
    }
  }

  mapMatch(row) {
    if (!row) return null;
    return {
      id: row.id,
      title: row.title,
      shortTitle: row.short_title,
      series: row.series,
      venue: row.venue,
      format: row.format,
      maxOvers: row.max_overs,
      wicketsLimit: row.wickets_limit,
      toss: row.toss,
      status: row.status,
      currentCycle: row.current_cycle,
      nextSeq: row.next_seq,
      teamA: JSON.parse(row.team_a_json),
      teamB: JSON.parse(row.team_b_json),
      createdAt: row.created_at,
    };
  }

  mapBall(row) {
    if (!row) return null;
    return {
      seq: row.seq,
      matchId: row.match_id,
      cycle: row.cycle,
      innings: row.innings,
      over: row.over_num,
      ballInOver: row.ball_in_over,
      isLegal: Boolean(row.is_legal),
      runs: row.runs,
      extraRuns: row.extra_runs,
      extraType: row.extra_type || null,
      isWicket: Boolean(row.is_wicket),
      dismissal: row.dismissal || null,
      dismissalKind: row.dismissal_kind || null,
      dismissedBatter: row.dismissed_batter || null,
      batter: row.batter,
      nonStriker: row.non_striker,
      bowler: row.bowler,
      nextStriker: row.next_striker || null,
      nextNonStriker: row.next_non_striker || null,
      shot: row.shot || null,
      commentary: row.commentary || null,
      commentarySource: row.commentary_source || null,
      timestamp: row.created_at,
    };
  }

  mapPrediction(row) {
    if (!row) return null;
    return {
      id: row.id,
      matchId: row.match_id,
      cycle: row.cycle,
      userId: row.user_id,
      innings: row.innings,
      over: row.over_num,
      bucket: row.bucket,
      actualRuns: row.actual_runs,
      actualBucket: row.actual_bucket,
      points: row.points,
      status: row.status,
      createdAt: row.created_at,
      scoredAt: row.scored_at,
    };
  }

  mapChatMessage(row) {
    if (!row) return null;
    return {
      id: row.id,
      matchId: row.match_id,
      userId: row.user_id,
      userName: row.user_name,
      userRole: row.user_role,
      text: row.text,
      timestamp: row.created_at,
    };
  }

  mapSummary(row) {
    if (!row) return null;
    return {
      id: row.id,
      matchId: row.match_id,
      cycle: row.cycle,
      innings: row.innings,
      headline: row.headline,
      highlights: JSON.parse(row.highlights_json),
      stats: JSON.parse(row.stats_json),
      engine: row.engine,
      createdAt: row.created_at,
    };
  }

  // Users
  createUser({ email, name, password, role = 'fan' }) {
    const id = `usr_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const normalizedEmail = email.trim().toLowerCase();
    const safeRole = role === 'admin' ? 'admin' : 'fan';
    const createdAt = new Date().toISOString();
    this.stmts.insertUser.run(id, normalizedEmail, name.trim(), hashPassword(password), safeRole, createdAt);
    return { id, email: normalizedEmail, name: name.trim(), role: safeRole, createdAt };
  }

  getUserByEmail(email) {
    return this.stmts.getUserByEmail.get(email.trim().toLowerCase()) || null;
  }

  getUserById(id) {
    return this.stmts.getUserById.get(id) || null;
  }

  // Matches
  listMatches() {
    return this.stmts.getAllMatches.all().map((r) => this.mapMatch(r));
  }

  getMatch(id) {
    return this.mapMatch(this.stmts.getMatchById.get(id));
  }

  updateMatchStatus(id, status) {
    this.stmts.updateMatchStatus.run(status, id);
  }

  advanceCycle(matchId) {
    return this.transaction(() => {
      this.stmts.advanceMatchCycle.run(matchId);
      const match = this.getMatch(matchId);
      const minCycleToKeep = Math.max(1, match.currentCycle - (this.config.maxStoredCycles - 1));
      this.stmts.pruneOldCycles.run(matchId, minCycleToKeep);
      this.stmts.pruneOldSummaries.run(matchId, minCycleToKeep);
      return match;
    });
  }

  // Balls — atomically allocate monotonic seq per match
  appendBall(matchId, ballData) {
    return this.transaction(() => {
      const match = this.getMatch(matchId);
      if (!match) throw new Error(`Match not found: ${matchId}`);
      const seq = match.nextSeq;
      const cycle = match.currentCycle;
      const now = ballData.timestamp || new Date().toISOString();

      this.stmts.bumpNextSeq.run(matchId);
      this.stmts.insertBall.run(
        matchId,
        cycle,
        seq,
        ballData.innings,
        ballData.over,
        ballData.ballInOver,
        ballData.isLegal ? 1 : 0,
        ballData.runs || 0,
        ballData.extraRuns || 0,
        ballData.extraType || null,
        ballData.isWicket ? 1 : 0,
        ballData.dismissal || null,
        ballData.dismissalKind || null,
        ballData.dismissedBatter || null,
        ballData.batter,
        ballData.nonStriker,
        ballData.bowler,
        ballData.nextStriker || null,
        ballData.nextNonStriker || null,
        ballData.shot || null,
        ballData.commentary || null,
        ballData.commentarySource || null,
        now
      );

      if (match.status !== 'live') {
        this.stmts.updateMatchStatus.run('live', matchId);
      }

      return {
        ...ballData,
        matchId,
        cycle,
        seq,
        timestamp: now,
      };
    });
  }

  setBallCommentary(matchId, seq, commentary, source) {
    this.stmts.updateBallCommentary.run(commentary, source, matchId, seq);
  }

  getBallsSince(matchId, sinceSeq = 0, limit = 500) {
    const safeSince = Number.isFinite(sinceSeq) ? Math.floor(sinceSeq) : 0;
    const safeLimit = Math.min(2000, Math.max(1, limit));
    return this.stmts.getBallsSince.all(matchId, safeSince, safeLimit).map((r) => this.mapBall(r));
  }

  getCycleBalls(matchId, cycle) {
    return this.stmts.getCycleBalls.all(matchId, cycle).map((r) => this.mapBall(r));
  }

  getRecentBalls(matchId, limit = 20) {
    return this.stmts.getRecentBalls.all(matchId, limit).map((r) => this.mapBall(r)).reverse();
  }

  hasOverStarted(matchId, cycle, innings, overNum) {
    return Boolean(this.stmts.hasOverStarted.get(matchId, cycle, innings, overNum));
  }

  // Predictions
  createPrediction({ matchId, cycle, userId, innings, over, bucket }) {
    const id = `prd_${crypto.randomBytes(6).toString('hex')}`;
    const createdAt = new Date().toISOString();
    this.stmts.insertPrediction.run(id, matchId, cycle, userId, innings, over, bucket, createdAt);
    return { id, matchId, cycle, userId, innings, over, bucket, status: 'pending', points: null, createdAt };
  }

  getUserPredictionForOver(matchId, cycle, userId, innings, over) {
    return this.mapPrediction(this.stmts.getUserPredictionForOver.get(matchId, cycle, userId, innings, over));
  }

  getPendingPredictionsForOver(matchId, cycle, innings, over) {
    return this.stmts.getPendingPredictionsForOver.all(matchId, cycle, innings, over).map((r) => this.mapPrediction(r));
  }

  scorePrediction(id, { actualRuns, actualBucket, points, status }) {
    this.stmts.scorePrediction.run(actualRuns, actualBucket, points, status, new Date().toISOString(), id);
  }

  getUserPredictions(matchId, userId) {
    return this.stmts.getUserPredictions.all(matchId, userId).map((r) => this.mapPrediction(r));
  }

  getLeaderboard(matchId) {
    const rows = this.stmts.getLeaderboard.all(matchId);
    return rows.map((row, idx) => ({
      rank: idx + 1,
      userId: row.user_id,
      name: row.name,
      points: Number(row.points) || 0,
      exactHits: Number(row.exact_hits) || 0,
      adjacentHits: Number(row.adjacent_hits) || 0,
      scoredPredictions: Number(row.scored_predictions) || 0,
      totalPredictions: Number(row.total_predictions) || 0,
      accuracy:
        row.scored_predictions > 0
          ? Number((((Number(row.exact_hits) || 0) / Number(row.scored_predictions)) * 100).toFixed(1))
          : 0,
    }));
  }

  // Chat
  createChatMessage({ matchId, userId, userName, userRole, text }) {
    const id = `msg_${crypto.randomBytes(6).toString('hex')}`;
    const createdAt = new Date().toISOString();
    this.stmts.insertChatMessage.run(id, matchId, userId || null, userName, userRole || 'fan', text, createdAt);
    return { id, matchId, userId, userName, userRole: userRole || 'fan', text, timestamp: createdAt };
  }

  getChatMessages(matchId, limit = 50) {
    const safeLimit = Math.min(200, Math.max(1, limit));
    return this.stmts.getChatMessages.all(matchId, safeLimit).map((r) => this.mapChatMessage(r)).reverse();
  }

  // Innings summaries (G2)
  saveInningsSummary({ matchId, cycle, innings, headline, highlights, stats, engine }) {
    const id = `sum_${matchId}_c${cycle}_i${innings}`;
    const createdAt = new Date().toISOString();
    this.stmts.upsertSummary.run(
      id,
      matchId,
      cycle,
      innings,
      headline,
      JSON.stringify(highlights),
      JSON.stringify(stats),
      engine,
      createdAt
    );
    return { id, matchId, cycle, innings, headline, highlights, stats, engine, createdAt };
  }

  getInningsSummaries(matchId, cycle) {
    return this.stmts.getSummaries.all(matchId, cycle).map((r) => this.mapSummary(r));
  }

  // Push subscriptions (Bonus)
  savePushSubscription({ matchId, userId, subscription }) {
    const endpoint = subscription.endpoint;
    const id = `push_${crypto.randomBytes(6).toString('hex')}`;
    this.stmts.upsertPushSub.run(id, matchId, userId || null, endpoint, JSON.stringify(subscription), new Date().toISOString());
    return { id, matchId, endpoint };
  }

  deletePushSubscription(endpoint) {
    this.stmts.deletePushSub.run(endpoint);
  }

  countPushSubscriptions(matchId) {
    return this.stmts.getPushSubsForMatch.all(matchId).length;
  }

  close() {
    this.db.close();
  }
}
