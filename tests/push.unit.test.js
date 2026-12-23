import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { generateVapidKeys, createVapidJwt, encryptWebPushPayload } from '../server/push.js';

function b64uToBuf(str) {
  const n = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = n.length % 4;
  return Buffer.from(pad ? n + '='.repeat(4 - pad) : n, 'base64');
}

test('generateVapidKeys creates valid P-256 keys and createVapidJwt signs ES256 token', () => {
  const keys = generateVapidKeys();
  const rawPub = b64uToBuf(keys.publicKey);
  assert.equal(rawPub.length, 65);
  assert.equal(rawPub[0], 0x04);

  const jwt = createVapidJwt({
    endpoint: 'https://fcm.googleapis.com/fcm/send/sample-token',
    subject: 'mailto:test@krikbuzz.live',
    privateKeyPem: keys.privateKeyPem,
  });
  const parts = jwt.split('.');
  assert.equal(parts.length, 3);
  const header = JSON.parse(b64uToBuf(parts[0]).toString('utf8'));
  const payload = JSON.parse(b64uToBuf(parts[1]).toString('utf8'));
  assert.equal(header.alg, 'ES256');
  assert.equal(payload.aud, 'https://fcm.googleapis.com');
  assert.equal(payload.sub, 'mailto:test@krikbuzz.live');
});

test('encryptWebPushPayload round-trips cleanly via RFC 8291 aes128gcm decryption', () => {
  // Simulated browser subscriber keypair + auth secret
  const uaEcdh = crypto.createECDH('prime256v1');
  uaEcdh.generateKeys();
  const uaPublicKey = uaEcdh.getPublicKey(null, 'uncompressed');
  const authSecret = crypto.randomBytes(16);

  const original = JSON.stringify({ title: 'WICKET! MUM 42/2', body: 'Arjun b Chawla (4.2 ov)' });
  const { body, contentEncoding } = encryptWebPushPayload({
    payloadText: original,
    uaPublicKeyB64: uaPublicKey.toString('base64url'),
    authSecretB64: authSecret.toString('base64url'),
  });

  assert.equal(contentEncoding, 'aes128gcm');

  // Parse RFC 8188 header and decrypt as browser push service would
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  assert.equal(rs, 4096);
  const idLen = body[20];
  assert.equal(idLen, 65);
  const asPublicKey = body.subarray(21, 21 + idLen);
  const ciphertextAndTag = body.subarray(21 + idLen);
  const ciphertext = ciphertextAndTag.subarray(0, ciphertextAndTag.length - 16);
  const authTag = ciphertextAndTag.subarray(ciphertextAndTag.length - 16);

  const shared = uaEcdh.computeSecret(asPublicKey);
  const ikm = Buffer.from(
    crypto.hkdfSync('sha256', shared, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublicKey, asPublicKey]), 32)
  );
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));

  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  assert.equal(decrypted[decrypted.length - 1], 0x02);
  assert.equal(decrypted.subarray(0, -1).toString('utf8'), original);
});
