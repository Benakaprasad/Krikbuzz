import { getBucketForRuns } from './cricket.js';

export const VALID_BUCKETS = ['0-5', '6-10', '11+'];

const BUCKET_INDEX = {
  '0-5': 0,
  '6-10': 1,
  '11+': 2,
};

export function validateBucket(bucket) {
  return VALID_BUCKETS.includes(bucket);
}

/**
 * Scoring rules (per spec):
 * - 10 points for exact bucket match
 * -  3 points for adjacent bucket (0-5 <-> 6-10 <-> 11+)
 * -  0 points otherwise (0-5 vs 11+)
 */
export function scorePredictionBucket(predictedBucket, actualRuns) {
  const actualBucket = getBucketForRuns(actualRuns);
  const diff = Math.abs(BUCKET_INDEX[predictedBucket] - BUCKET_INDEX[actualBucket]);
  if (diff === 0) return { actualBucket, points: 10, status: 'exact' };
  if (diff === 1) return { actualBucket, points: 3, status: 'adjacent' };
  return { actualBucket, points: 0, status: 'missed' };
}

/**
 * Determine whether a prediction for (innings, over) is locked.
 * Locked when that over has already started (any ball recorded in that over),
 * or when the match has already moved past that innings / completed.
 */
export function isOverLocked({ db, match, snapshot, innings, over }) {
  if (snapshot.status === 'completed') {
    return { locked: true, reason: 'Match has already completed.' };
  }
  if (innings < snapshot.currentInnings) {
    return { locked: true, reason: `Innings ${innings} has already finished.` };
  }
  if (db.hasOverStarted(match.id, match.currentCycle, innings, over)) {
    return { locked: true, reason: `Over ${over} of innings ${innings} has already started and is locked.` };
  }
  return { locked: false, reason: null };
}

/**
 * Atomically score all pending predictions for a completed over.
 */
export function resolveOverPredictions({ db, matchId, cycle, innings, over, actualRuns }) {
  const pending = db.getPendingPredictionsForOver(matchId, cycle, innings, over);
  if (pending.length === 0) return [];

  const results = [];
  db.transaction(() => {
    for (const pred of pending) {
      const outcome = scorePredictionBucket(pred.bucket, actualRuns);
      db.scorePrediction(pred.id, {
        actualRuns,
        actualBucket: outcome.actualBucket,
        points: outcome.points,
        status: outcome.status,
      });
      results.push({
        ...pred,
        actualRuns,
        actualBucket: outcome.actualBucket,
        points: outcome.points,
        status: outcome.status,
      });
    }
  });
  return results;
}
