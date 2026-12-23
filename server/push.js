import crypto from 'node:crypto';
import { logger } from './logger.js';

/**
 * Push notification manager for wicket alerts (Bonus).
 * Stores Web Push subscriptions per match and also broadcasts `wicket_alert` frames
 * over the WebSocket hub so connected browsers with Notification permission get instant native alerts.
 */
export class PushNotificationManager {
  constructor({ db, hub }) {
    this.db = db;
    this.hub = hub;
    // Generate ephemeral VAPID-like public key label if none supplied in env
    this.publicKey = process.env.VAPID_PUBLIC_KEY || crypto.randomBytes(32).toString('base64url');
    this.enabled = true;
  }

  config(matchId = 'demo') {
    return {
      enabled: this.enabled,
      publicKey: this.publicKey,
      vapidConfigured: Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY),
      subscriberCount: this.db.countPushSubscriptions(matchId),
    };
  }

  subscribe({ matchId, userId, subscription }) {
    if (!subscription || typeof subscription !== 'object' || !subscription.endpoint) {
      throw new Error('Invalid push subscription: missing endpoint');
    }
    return this.db.savePushSubscription({ matchId, userId, subscription });
  }

  unsubscribe(endpoint) {
    if (!endpoint) return;
    this.db.deletePushSubscription(endpoint);
  }

  async notifyWicket(matchId, ball, score) {
    const title = `WICKET! ${score.battingCode} ${score.runs}/${score.wickets}`;
    const body = `${ball.dismissal || `${ball.batter} is out`} (${score.overs} ov)`;
    logger.debug('Dispatching wicket push alert', {
      matchId,
      seq: ball.seq,
      subscribers: this.db.countPushSubscriptions(matchId),
    });

    await this.hub.broadcast(matchId, {
      type: 'wicket_alert',
      matchId,
      seq: ball.seq,
      title,
      body,
      dismissal: ball.dismissal,
      batter: ball.batter,
      bowler: ball.bowler,
      score,
      timestamp: ball.timestamp,
    });
  }
}
