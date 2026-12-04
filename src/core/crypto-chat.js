'use strict';

const crypto = require('crypto');

const E2EE_ALG = 'x25519-aes-256-gcm';
const HKDF_SALT = Buffer.from('warpdrop-e2ee-v2-salt', 'utf8');

// 64 distinct, easily recognizable visual symbols for Telegram-style SAS safety fingerprints
const FINGERPRINT_EMOJIS = [
  '🔐', '🛡️', '🦊', '🐳', '🚀', '⚡', '🌊', '🔥',
  '🌙', '⭐', '💎', '🧭', '🎯', '🪐', '🌈', '🍀',
  '🦋', '🐙', '🦉', '🦄', '🐝', '🐬', '🦩', '🦖',
  '🍉', '🍋', '🥑', '🌶️', '🍩', '☕', '🍵', '🧊',
  '🎸', '🎧', '🎮', '🎲', '🧩', '🪁', '🏆', '👑',
  '⚓', '🛸', '🚂', '🚲', '🏔️', '🌋', '🏝️', '🌵',
  '🔮', '🧲', '🔭', '🧪', '⚙️', '🔑', '📌', '💡',
  '🎨', '🎬', '📚', '🧸', '🎈', '🎉', '✨', '❄️',
];

/**
 * Ephemeral End-to-End Encryption (E2EE) module for WarpDrop Private Chat.
 * - Zero external dependencies (pure Node.js built-in `crypto`).
 * - Generates a fresh X25519 keypair in RAM on every launch (forward secrecy on restart).
 * - Derives pairwise 256-bit AES-GCM keys via X25519 ECDH + HKDF-SHA256.
 * - Authenticated encryption with AAD binding room/sender/packet metadata.
 */
class ChatCrypto {
  constructor(localDeviceId) {
    this.localDeviceId = String(localDeviceId || 'unknown');
    const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
    this.publicKey = publicKey;
    this.privateKey = privateKey;
    this.publicKeyB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');

    // Cache derived symmetric keys: `${peerId}:${peerPubKeyB64}` -> { key: Buffer, fingerprint }
    this._keyCache = new Map();
  }

  _deriveEntry(peerId, peerPubKeyB64) {
    if (!peerId || !peerPubKeyB64 || typeof peerPubKeyB64 !== 'string') {
      throw new Error('缺少对端端到端加密公钥');
    }
    const cacheKey = `${peerId}:${peerPubKeyB64}`;
    const existing = this._keyCache.get(cacheKey);
    if (existing) return existing;

    const peerKeyDer = Buffer.from(peerPubKeyB64, 'base64');
    const peerPubKey = crypto.createPublicKey({
      key: peerKeyDer,
      format: 'der',
      type: 'spki',
    });

    const sharedSecret = crypto.diffieHellman({
      privateKey: this.privateKey,
      publicKey: peerPubKey,
    });

    // Sort both device IDs & public keys so both peers produce the exact same HKDF info string
    const idPair = [this.localDeviceId, String(peerId)].sort().join('|');
    const pubPair = [this.publicKeyB64, peerPubKeyB64].sort().join('|');
    const info = Buffer.from(`warpdrop-chat-v2:${idPair}:${pubPair}`, 'utf8');

    const derived = Buffer.from(crypto.hkdfSync('sha256', sharedSecret, HKDF_SALT, info, 32));
    const fpHash = crypto.createHash('sha256').update(derived).digest();
    const emojis = [
      FINGERPRINT_EMOJIS[fpHash[0] & 63],
      FINGERPRINT_EMOJIS[fpHash[1] & 63],
      FINGERPRINT_EMOJIS[fpHash[2] & 63],
      FINGERPRINT_EMOJIS[fpHash[3] & 63],
    ].join('');
    const code = `${fpHash.subarray(4, 6).toString('hex').toUpperCase()}-${fpHash
      .subarray(6, 8)
      .toString('hex')
      .toUpperCase()}`;

    const entry = {
      key: derived,
      fingerprint: { emojis, code },
    };

    // Keep cache bounded
    if (this._keyCache.size > 128) {
      const firstKey = this._keyCache.keys().next().value;
      this._keyCache.delete(firstKey);
    }
    this._keyCache.set(cacheKey, entry);
    return entry;
  }

  getSafetyFingerprint(peerId, peerPubKeyB64) {
    if (!peerId || !peerPubKeyB64) return null;
    try {
      return this._deriveEntry(peerId, peerPubKeyB64).fingerprint;
    } catch {
      return null;
    }
  }

  encryptJson(peerId, peerPubKeyB64, payloadObj, aadString = '') {
    const { key } = this._deriveEntry(peerId, peerPubKeyB64);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    if (aadString) {
      cipher.setAAD(Buffer.from(aadString, 'utf8'));
    }
    const plainBuf = Buffer.from(JSON.stringify(payloadObj), 'utf8');
    const ct = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
    const tag = cipher.getAuthTag();

    return {
      alg: E2EE_ALG,
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ct: ct.toString('base64'),
    };
  }

  decryptJson(peerId, peerPubKeyB64, envelope, aadString = '') {
    if (!envelope || envelope.alg !== E2EE_ALG) {
      throw new Error('不支持的加密算法或消息格式');
    }
    const { key } = this._deriveEntry(peerId, peerPubKeyB64);
    const iv = Buffer.from(String(envelope.iv || ''), 'base64');
    const tag = Buffer.from(String(envelope.tag || ''), 'base64');
    const ct = Buffer.from(String(envelope.ct || ''), 'base64');
    if (iv.length !== 12 || tag.length !== 16) {
      throw new Error('加密信封参数无效');
    }

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    if (aadString) {
      decipher.setAAD(Buffer.from(aadString, 'utf8'));
    }
    decipher.setAuthTag(tag);
    const plainBuf = Buffer.concat([decipher.update(ct), decipher.final()]);
    return JSON.parse(plainBuf.toString('utf8'));
  }

  /**
   * Zeroes derived symmetric keys on app shutdown for defense-in-depth.
   */
  wipe() {
    for (const entry of this._keyCache.values()) {
      try {
        entry.key.fill(0);
      } catch {
        // ignore
      }
    }
    this._keyCache.clear();
  }
}

module.exports = {
  E2EE_ALG,
  ChatCrypto,
};
