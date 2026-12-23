import test from 'node:test';
import assert from 'node:assert/strict';
import { validateBucket, scorePredictionBucket } from '../server/predictions.js';

test('validateBucket accepts only 0-5, 6-10, 11+', () => {
  assert.equal(validateBucket('0-5'), true);
  assert.equal(validateBucket('6-10'), true);
  assert.equal(validateBucket('11+'), true);
  assert.equal(validateBucket('0-6'), false);
  assert.equal(validateBucket('12+'), false);
  assert.equal(validateBucket(''), false);
});

test('scorePredictionBucket awards 10 exact, 3 adjacent, 0 non-adjacent', () => {
  assert.deepEqual(scorePredictionBucket('0-5', 3), { actualBucket: '0-5', points: 10, status: 'exact' });
  assert.deepEqual(scorePredictionBucket('0-5', 8), { actualBucket: '6-10', points: 3, status: 'adjacent' });
  assert.deepEqual(scorePredictionBucket('0-5', 14), { actualBucket: '11+', points: 0, status: 'missed' });

  assert.deepEqual(scorePredictionBucket('6-10', 4), { actualBucket: '0-5', points: 3, status: 'adjacent' });
  assert.deepEqual(scorePredictionBucket('6-10', 10), { actualBucket: '6-10', points: 10, status: 'exact' });
  assert.deepEqual(scorePredictionBucket('6-10', 11), { actualBucket: '11+', points: 3, status: 'adjacent' });

  assert.deepEqual(scorePredictionBucket('11+', 0), { actualBucket: '0-5', points: 0, status: 'missed' });
  assert.deepEqual(scorePredictionBucket('11+', 9), { actualBucket: '6-10', points: 3, status: 'adjacent' });
  assert.deepEqual(scorePredictionBucket('11+', 22), { actualBucket: '11+', points: 10, status: 'exact' });
});
