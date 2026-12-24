import crypto from 'node:crypto';
import { logger } from './logger.js';

function base64UrlEncode(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(str) {
  const normalized = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4;
  return Buffer.from(pad ? normalized + '='.repeat(4 - pad) : normalized, 'base64');
}

/**
 * Generate an ES256 (P-256) VAPID keypair in pure Node.js.
 */
export function generateVapidKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const pubJwk = publicKey.export({ format: 'jwk' });
  const rawPub = Buffer.concat([
    Buffer.from([0x04]),
    base64UrlDecode(pubJwk.x),
    base64UrlDecode(pubJwk.y),
  ]);
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  return {
    publicKey: base64UrlEncode(rawPub),
    privateKeyPem: privPem,
  };
}

/**
 * Sign a VAPID JWT (RFC 8292) using ES256 (IEEE P1363 signature format).
 */
export function createVapidJwt({ endpoint, subject, privateKeyPem, expSeconds = 12 * 3600 }) {
  const audience = new URL(endpoint).origin;
  const header = base64UrlEncode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      aud: audience,
      exp: Math.floor(Date.now() / 1000) + expSeconds,
      sub: subject || 'mailto:alerts@krikbuzz.live',
    })
  );
  const signingInput = `${header}.${payload}`;
  const sig = crypto.sign('sha256', Buffer.from(signingInput), {
    key: privateKeyPem,
    dsaEncoding: 'ieee-p1363',
  });
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

/**
 * Encrypt a Web Push payload according to RFC 8291 (`aes128gcm` content encoding).
 * Returns { body: Buffer, contentEncoding: 'aes128gcm' } ready to POST directly to push endpoints.
 */
export function encryptWebPushPayload({ payloadText, uaPublicKeyB64, authSecretB64 }) {
  const uaPublicKey = base64UrlDecode(uaPublicKeyB64);
  const authSecret = base64UrlDecode(authSecretB64);

  if (uaPublicKey.length !== 65 || uaPublicKey[0] !== 0x04) {
    throw new Error('Invalid subscriber p256dh public key');
  }
  if (authSecret.length !== 16) {
    throw new Error('Invalid subscriber auth secret');
  }

  const salt = crypto.randomBytes(16);
  const asEcdh = crypto.createECDH('prime256v1');
  asEcdh.generateKeys();
  const asPublicKey = asEcdh.getPublicKey(null, 'uncompressed');
  const sharedSecret = asEcdh.computeSecret(uaPublicKey);

  // RFC 8291 Section 3.4: derive IKM
  const keyInfo = Buffer.concat([
    Buffer.from('WebPush: info\0', 'utf8'),
    uaPublicKey,
    asPublicKey,
  ]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32));

  // RFC 8188: derive CEK (16 bytes) and Nonce (12 bytes)
  const cekInfo = Buffer.from('Content-Encoding: aes128gcm\0', 'utf8');
  const nonceInfo = Buffer.from('Content-Encoding: nonce\0', 'utf8');
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, cekInfo, 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, nonceInfo, 12));

  // Append final record delimiter 0x02
  const plaintext = Buffer.concat([Buffer.from(payloadText, 'utf8'), Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);

  // RFC 8188 header: salt (16) | rs (4, uint32BE=4096) | idlen (1) | keyid (65)
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);
  const idLen = Buffer.from([asPublicKey.length]);
  const body = Buffer.concat([salt, rs, idLen, asPublicKey, encrypted]);

  return { body, contentEncoding: 'aes128gcm' };
}

/**
 * Push notification manager for wicket alerts (Bonus).
 * Supports BOTH:
 *  1) Real encrypted RFC 8291 + VAPID Web Push delivery when subscribed via PushManager
 *  2) Instant WebSocket `wicket_alert` frames for in-tab Browser Notification API alerts
 */
const ALLOWED_PUSH_HOST_SUFFIXES = [
  '.googleapis.com',
  '.push.services.mozilla.com',
  '.push.apple.com',
  '.notify.windows.com',
  '.push.opera.com',
  '.push.samsungosp.com',
];

/**
 * Strict SSRF guard for Web Push subscription endpoints.
 * Permits only HTTPS URLs pointing to recognized browser push service domains.
 */
export function isValidPushEndpoint(endpoint) {
  if (!endpoint || typeof endpoint !== 'string' || endpoint.length > 1024) return false;
  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) {
    return false;
  }
  return ALLOWED_PUSH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

export class PushNotificationManager {
  constructor({ db, hub }) {
    this.db = db;
    this.hub = hub;
    this.subject = process.env.PUSH_CONTACT_EMAIL || 'mailto:alerts@krikbuzz.live';

    if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
      this.publicKey = process.env.VAPID_PUBLIC_KEY.trim();
      this.privateKeyPem = process.env.VAPID_PRIVATE_KEY.replace(/\\n/g, '\n');
      this.vapidConfigured = true;
    } else {
      const generated = generateVapidKeys();
      this.publicKey = generated.publicKey;
      this.privateKeyPem = generated.privateKeyPem;
      this.vapidConfigured = false;
    }
    this.enabled = true;
  }

  config(matchId = 'demo') {
    return {
      enabled: this.enabled,
      publicKey: this.publicKey,
      vapidConfigured: this.vapidConfigured,
      rfc8291Supported: true,
      subscriberCount: this.db.countPushSubscriptions(matchId),
    };
  }

  subscribe({ matchId, userId, subscription }) {
    if (!subscription || typeof subscription !== 'object' || !subscription.endpoint) {
      const err = new Error('Invalid push subscription: missing endpoint');
      err.status = 400;
      throw err;
    }
    if (!isValidPushEndpoint(subscription.endpoint)) {
      const err = new Error('Push endpoint rejected: must be HTTPS on a supported browser push service.');
      err.status = 400;
      throw err;
    }
    return this.db.savePushSubscription({ matchId, userId, subscription });
  }

  unsubscribe(endpoint) {
    if (!endpoint) return;
    this.db.deletePushSubscription(endpoint);
  }

  async sendEncryptedPush(subscription, payloadObj) {
    if (!subscription?.keys?.p256dh || !subscription?.keys?.auth) return false;
    if (!isValidPushEndpoint(subscription.endpoint)) return false;
    const { body, contentEncoding } = encryptWebPushPayload({
      payloadText: JSON.stringify(payloadObj),
      uaPublicKeyB64: subscription.keys.p256dh,
      authSecretB64: subscription.keys.auth,
    });
    const jwt = createVapidJwt({
      endpoint: subscription.endpoint,
      subject: this.subject,
      privateKeyPem: this.privateKeyPem,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch(subscription.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Encoding': contentEncoding,
          'Content-Length': String(body.length),
          TTL: '60',
          Urgency: 'high',
          Authorization: `vapid t=${jwt}, k=${this.publicKey}`,
        },
        body,
        signal: controller.signal,
      });
      if (res.status === 404 || res.status === 410) {
        this.db.deletePushSubscription(subscription.endpoint);
      }
      return res.ok;
    } catch (err) {
      logger.debug('Web Push delivery failed', { endpoint: subscription.endpoint, error: err.message });
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async notifyWicket(matchId, ball, score) {
    const title = `WICKET! ${score.battingCode} ${score.runs}/${score.wickets}`;
    const body = `${ball.dismissal || `${ball.batter} is out`} (${score.overs} ov)`;

    const subs = this.db.stmts.getPushSubsForMatch.all(matchId);
    if (subs.length > 0) {
      const payload = { title, body, matchId, seq: ball.seq };
      Promise.allSettled(
        subs.map((row) => this.sendEncryptedPush(JSON.parse(row.subscription_json), payload))
      ).catch(() => {});
    }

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
