'use strict';

const crypto = require('crypto');
const EventEmitter = require('events');
const { ChatCrypto } = require('./crypto-chat');

const LAN_ROOM_ID = 'lan-room';
const MAX_MESSAGES_PER_ROOM = 400;
const MAX_TEXT_BYTES = 16 * 1024 * 1024; // 16 MB
const MAX_IMAGE_BYTES = 12 * 1024 * 1024; // 12 MB
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const VALID_TTL_SECONDS = new Set([0, 15, 60, 300, 1800]);

function dmRoomId(peerId) {
  return `dm:${String(peerId)}`;
}

function parseDmPeerId(roomId) {
  if (typeof roomId === 'string' && roomId.startsWith('dm:')) {
    return roomId.slice(3);
  }
  return null;
}

function summarizeMessage(msg) {
  if (!msg) return '';
  if (msg.kind === 'sticker') return '[表情包]';
  if (msg.kind === 'image') {
    const cap = msg.text && msg.text.trim() ? ` ${msg.text.trim()}` : '';
    return `[图片]${cap}`.slice(0, 60);
  }
  const first = String(msg.text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!first) return '[空消息]';
  return first.length > 56 ? `${first.slice(0, 56)}…` : first;
}

/**
 * WarpDrop Ephemeral E2EE LAN Chat Engine.
 * - Pure in-memory storage (ZERO disk persistence — exiting the app wipes all chat history).
 * - End-to-end encrypted with X25519 ECDH + HKDF-SHA256 + AES-256-GCM per peer.
 * - Supports 1v1 Private Rooms + LAN-Wide Encrypted Broadcast Room (fan-out pairwise E2EE).
 * - Telegram-grade privacy: delete ANY message (own or peer's) for both sides,
 *   clear entire chat history for both sides, and per-room self-destruct (burn-after-reading) timers.
 * - Supports rich text/code (MD/SQL/JSON), Emoji, Image/GIF stickers, Quote Replies, and Reactions.
 */
class ChatEngine extends EventEmitter {
  constructor(options) {
    super();
    this.getLocalInfo = options.getLocalInfo;
    this.getPeers = options.getPeers;
    this.sendChatPacket = options.sendChatPacket; // async (peer, packet) => ack

    const initialLocal = this.getLocalInfo();
    this.crypto = new ChatCrypto(initialLocal.id);

    // Ephemeral peer public key directory: peerId -> base64 SPKI X25519 public key
    this.peerPubKeys = new Map();
    this._lastDiscoveryPubKeys = new Map();

    // Pure RAM rooms: roomId -> room object
    this.rooms = new Map();
    this._ensureLanRoom();

    this._sweepTimer = setInterval(() => this._sweepExpiredMessages(), 1000);
    if (this._sweepTimer.unref) this._sweepTimer.unref();
  }

  getPublicKeyB64() {
    return this.crypto.publicKeyB64;
  }

  registerPeerPubKey(peerId, pubKeyB64) {
    if (!peerId || !pubKeyB64 || typeof pubKeyB64 !== 'string') return;
    const prev = this.peerPubKeys.get(peerId);
    if (prev !== pubKeyB64) {
      this.peerPubKeys.set(peerId, pubKeyB64);
      this.emit('chat-rooms-changed', this.getState());
    }
  }

  syncPeers(peers) {
    if (!Array.isArray(peers)) return;
    let changed = false;
    for (const p of peers) {
      if (!p || !p.id) continue;
      if (p.chatPubKey) {
        const lastDisc = this._lastDiscoveryPubKeys.get(p.id);
        if (lastDisc !== p.chatPubKey) {
          this._lastDiscoveryPubKeys.set(p.id, p.chatPubKey);
          if (this.peerPubKeys.get(p.id) !== p.chatPubKey) {
            this.peerPubKeys.set(p.id, p.chatPubKey);
            changed = true;
          }
        }
      }
      const rid = dmRoomId(p.id);
      const room = this.rooms.get(rid);
      if (room && p.name && room.peerName !== p.name) {
        room.peerName = p.name;
        changed = true;
      }
    }
    if (changed) {
      this.emit('chat-rooms-changed', this.getState());
    }
  }

  _ensureLanRoom() {
    if (!this.rooms.has(LAN_ROOM_ID)) {
      this.rooms.set(LAN_ROOM_ID, {
        id: LAN_ROOM_ID,
        scope: 'lan',
        peerId: null,
        peerName: '局域网全员加密群聊',
        ttlSeconds: 0,
        unread: 0,
        messages: [],
      });
    }
    return this.rooms.get(LAN_ROOM_ID);
  }

  _ensureDmRoom(peerId, peerName = '') {
    const rid = dmRoomId(peerId);
    let room = this.rooms.get(rid);
    if (!room) {
      const known = this._findPeer(peerId);
      room = {
        id: rid,
        scope: 'dm',
        peerId: String(peerId),
        peerName: peerName || known?.name || '局域网设备',
        ttlSeconds: 0,
        unread: 0,
        messages: [],
      };
      this.rooms.set(rid, room);
    } else if (peerName && room.peerName !== peerName) {
      room.peerName = peerName;
    }
    return room;
  }

  _ensureRoom(roomId) {
    if (roomId === LAN_ROOM_ID) return this._ensureLanRoom();
    const peerId = parseDmPeerId(roomId);
    if (peerId) return this._ensureDmRoom(peerId);
    throw new Error(`无效的聊天会话 ID: ${roomId}`);
  }

  _findPeer(peerId) {
    const peers = this.getPeers() || [];
    return peers.find((p) => p.id === peerId) || null;
  }

  _getPeerPubKey(peer) {
    if (!peer) return null;
    const cached = this.peerPubKeys.get(peer.id);
    if (cached) return cached;
    if (peer.chatPubKey) {
      this.peerPubKeys.set(peer.id, peer.chatPubKey);
      this._lastDiscoveryPubKeys.set(peer.id, peer.chatPubKey);
      return peer.chatPubKey;
    }
    return null;
  }

  _serializeRoom(room) {
    const peerPubKey = room.peerId ? this.peerPubKeys.get(room.peerId) : null;
    const lastMsg = room.messages.length > 0 ? room.messages[room.messages.length - 1] : null;
    return {
      id: room.id,
      scope: room.scope,
      peerId: room.peerId,
      peerName: room.peerName,
      ttlSeconds: room.ttlSeconds,
      unread: room.unread,
      e2eeReady: room.scope === 'lan' ? true : Boolean(peerPubKey),
      fingerprint: room.peerId && peerPubKey ? this.crypto.getSafetyFingerprint(room.peerId, peerPubKey) : null,
      lastMessagePreview: lastMsg ? summarizeMessage(lastMsg) : '',
      lastMessageAt: lastMsg ? lastMsg.createdAt : 0,
      messageCount: room.messages.length,
      messages: room.messages,
    };
  }

  getState() {
    const roomsObj = {};
    for (const [id, room] of this.rooms.entries()) {
      roomsObj[id] = this._serializeRoom(room);
    }
    // Also expose safety fingerprints for all currently discovered peers even before a DM room is opened
    const peerSecurity = {};
    for (const p of this.getPeers() || []) {
      const pk = this._getPeerPubKey(p);
      peerSecurity[p.id] = {
        e2eeReady: Boolean(pk),
        fingerprint: pk ? this.crypto.getSafetyFingerprint(p.id, pk) : null,
      };
    }
    return {
      localPubKey: this.crypto.publicKeyB64,
      lanRoomId: LAN_ROOM_ID,
      rooms: roomsObj,
      peerSecurity,
    };
  }

  markRead(roomId) {
    const room = this.rooms.get(roomId);
    if (!room || room.unread === 0) return;
    room.unread = 0;
    this.emit('chat-rooms-changed', this.getState());
  }

  async setRoomTtl(roomId, ttlSeconds, syncPeer = true) {
    const ttl = Number(ttlSeconds) || 0;
    if (!VALID_TTL_SECONDS.has(ttl)) {
      throw new Error('不支持的阅后即焚时长');
    }
    const room = this._ensureRoom(roomId);
    room.ttlSeconds = ttl;
    this.emit('chat-rooms-changed', this.getState());

    if (syncPeer) {
      const payload = {
        action: 'ttl_sync',
        roomScope: room.scope,
        ttlSeconds: ttl,
        ts: Date.now(),
      };
      if (room.scope === 'dm') {
        const peer = this._findPeer(room.peerId);
        if (peer) {
          this._sendEncryptedToPeer(peer, payload).catch(() => {});
        }
      } else {
        this._fanOutEncryptedToLan(payload).catch(() => {});
      }
    }
    return { ok: true, roomId: room.id, ttlSeconds: ttl };
  }

  /**
   * Sends a text, code, image, or GIF sticker message with end-to-end encryption.
   */
  async sendMessage({
    roomId,
    kind = 'text',
    text = '',
    format = 'auto',
    image = null,
    replyToId = null,
    ttlSeconds = undefined,
  }) {
    const room = this._ensureRoom(roomId);
    const localInfo = this.getLocalInfo();
    const cleanKind = kind === 'image' || kind === 'sticker' ? kind : 'text';
    const cleanText = typeof text === 'string' ? text : '';
    const cleanFormat = String(format || 'auto');

    if (cleanKind === 'text') {
      if (!cleanText.trim()) throw new Error('消息内容不能为空');
      if (Buffer.byteLength(cleanText, 'utf8') > MAX_TEXT_BYTES) {
        throw new Error('单条文本消息不能超过 16 MB');
      }
    } else {
      if (!image || typeof image.dataB64 !== 'string' || !ALLOWED_IMAGE_MIMES.has(image.mime)) {
        throw new Error('仅支持 PNG / JPG / GIF / WebP 格式图片或表情包');
      }
      const rawBytes = Math.floor((image.dataB64.length * 3) / 4);
      if (rawBytes === 0 || rawBytes > MAX_IMAGE_BYTES) {
        throw new Error('单张图片或表情包不能超过 12 MB');
      }
    }

    let replySnapshot = null;
    if (replyToId) {
      const ref = room.messages.find((m) => m.id === replyToId);
      if (ref) {
        replySnapshot = {
          id: ref.id,
          senderName: ref.sender?.name || '设备',
          preview: summarizeMessage(ref),
          kind: ref.kind,
        };
      }
    }

    const effectiveTtl =
      ttlSeconds !== undefined && VALID_TTL_SECONDS.has(Number(ttlSeconds))
        ? Number(ttlSeconds)
        : room.ttlSeconds;
    const now = Date.now();
    const msgId = crypto.randomBytes(8).toString('hex');

    const msgObj = {
      id: msgId,
      roomId: room.id,
      scope: room.scope,
      kind: cleanKind,
      direction: 'out',
      sender: {
        id: localInfo.id,
        name: localInfo.name,
        platform: localInfo.platform,
        ip: localInfo.primaryIp,
      },
      text: cleanText,
      format: cleanFormat,
      image:
        cleanKind === 'text'
          ? null
          : {
              mime: image.mime,
              dataB64: image.dataB64,
              name: String(image.name || (cleanKind === 'sticker' ? 'sticker' : 'image')).slice(0, 80),
              width: Number(image.width) || 0,
              height: Number(image.height) || 0,
            },
      replyTo: replySnapshot,
      reactions: {},
      ttlSeconds: effectiveTtl,
      expiresAt: effectiveTtl > 0 ? now + effectiveTtl * 1000 : null,
      encrypted: true,
      reverseMode: false,
      deliveredCount: 0,
      status: 'sending',
      error: null,
      createdAt: now,
    };

    this._pushMessage(room, msgObj);
    this.emit('chat-message', { roomId: room.id, message: msgObj });
    this.emit('chat-rooms-changed', this.getState());

    const wirePayload = {
      action: 'msg',
      id: msgId,
      roomScope: room.scope,
      kind: cleanKind,
      text: cleanText,
      format: cleanFormat,
      image: msgObj.image,
      replyTo: replySnapshot,
      ttlSeconds: effectiveTtl,
      createdAt: now,
    };

    try {
      if (room.scope === 'dm') {
        const peer = this._findPeer(room.peerId);
        if (!peer) {
          throw new Error('对端设备当前不在线');
        }
        const ack = await this._sendEncryptedToPeer(peer, wirePayload);
        msgObj.status = 'sent';
        msgObj.deliveredCount = 1;
        msgObj.reverseMode = Boolean(ack?.reverseMode);
      } else {
        const res = await this._fanOutEncryptedToLan(wirePayload);
        msgObj.status = 'sent';
        msgObj.deliveredCount = res.delivered;
        msgObj.reverseMode = res.usedReverse;
      }
      this.emit('chat-message-updated', { roomId: room.id, message: msgObj });
      this.emit('chat-rooms-changed', this.getState());
      return msgObj;
    } catch (err) {
      msgObj.status = 'failed';
      msgObj.error = err.message || '消息发送失败';
      this.emit('chat-message-updated', { roomId: room.id, message: msgObj });
      this.emit('chat-rooms-changed', this.getState());
      throw err;
    }
  }

  /**
   * Telegram-style privacy delete: delete ANY message (own OR peer's), optionally for everyone!
   */
  async deleteMessage({ roomId, messageId, forEveryone = true }) {
    const room = this.rooms.get(roomId);
    if (!room || !messageId) return { ok: false };

    const idx = room.messages.findIndex((m) => m.id === messageId);
    if (idx >= 0) {
      room.messages.splice(idx, 1);
    }
    this.emit('chat-message-deleted', { roomId: room.id, messageId, byRemote: false });
    this.emit('chat-rooms-changed', this.getState());

    let syncedCount = 0;
    if (forEveryone) {
      const wirePayload = {
        action: 'delete',
        roomScope: room.scope,
        messageId,
        ts: Date.now(),
      };
      if (room.scope === 'dm') {
        const peer = this._findPeer(room.peerId);
        if (peer) {
          await this._sendEncryptedToPeer(peer, wirePayload).then(() => {
            syncedCount = 1;
          }).catch(() => {});
        }
      } else {
        const res = await this._fanOutEncryptedToLan(wirePayload).catch(() => ({ delivered: 0 }));
        syncedCount = res.delivered;
      }
    }

    return { ok: true, roomId: room.id, messageId, forEveryone, syncedCount };
  }

  /**
   * Telegram-style clear entire conversation history, optionally wiping the peer's / LAN room's copy too!
   */
  async clearRoom({ roomId, forEveryone = true }) {
    const room = this.rooms.get(roomId);
    if (!room) return { ok: false };

    const beforeTs = Date.now();
    room.messages = [];
    room.unread = 0;
    this.emit('chat-room-cleared', { roomId: room.id, byRemote: false });
    this.emit('chat-rooms-changed', this.getState());

    let syncedCount = 0;
    if (forEveryone) {
      const wirePayload = {
        action: 'clear',
        roomScope: room.scope,
        beforeTs,
      };
      if (room.scope === 'dm') {
        const peer = this._findPeer(room.peerId);
        if (peer) {
          await this._sendEncryptedToPeer(peer, wirePayload).then(() => {
            syncedCount = 1;
          }).catch(() => {});
        }
      } else {
        const res = await this._fanOutEncryptedToLan(wirePayload).catch(() => ({ delivered: 0 }));
        syncedCount = res.delivered;
      }
    }

    return { ok: true, roomId: room.id, forEveryone, syncedCount };
  }

  /**
   * Toggle a quick emoji reaction (👍 ❤️ 😂 🔥 🎉 👀) on any message and sync via E2EE.
   */
  async toggleReaction({ roomId, messageId, emoji }) {
    const cleanEmoji = String(emoji || '').trim().slice(0, 16);
    if (!cleanEmoji) return { ok: false };
    const room = this.rooms.get(roomId);
    if (!room) return { ok: false };
    const msg = room.messages.find((m) => m.id === messageId);
    if (!msg) return { ok: false };

    const localInfo = this.getLocalInfo();
    this._applyReactionToggle(msg, cleanEmoji, { id: localInfo.id, name: localInfo.name });
    this.emit('chat-message-updated', { roomId: room.id, message: msg });

    const wirePayload = {
      action: 'reaction',
      roomScope: room.scope,
      messageId,
      emoji: cleanEmoji,
      ts: Date.now(),
    };
    if (room.scope === 'dm') {
      const peer = this._findPeer(room.peerId);
      if (peer) {
        this._sendEncryptedToPeer(peer, wirePayload).catch(() => {});
      }
    } else {
      this._fanOutEncryptedToLan(wirePayload).catch(() => {});
    }

    return { ok: true, message: msg };
  }

  _applyReactionToggle(msg, emoji, actor) {
    if (!msg.reactions || typeof msg.reactions !== 'object') {
      msg.reactions = {};
    }
    const list = Array.isArray(msg.reactions[emoji]) ? msg.reactions[emoji] : [];
    const idx = list.findIndex((u) => u.id === actor.id);
    if (idx >= 0) {
      list.splice(idx, 1);
    } else {
      list.push({ id: actor.id, name: actor.name || '设备' });
    }
    if (list.length === 0) {
      delete msg.reactions[emoji];
    } else {
      msg.reactions[emoji] = list;
    }
  }

  async _sendEncryptedToPeer(peer, innerPayload, allowRetry = true, overridePubKey = null) {
    const localInfo = this.getLocalInfo();
    let peerPubKey = overridePubKey || this._getPeerPubKey(peer);

    // If peer's ephemeral X25519 key isn't known yet (e.g., manual IP before beacon),
    // perform an instant 1-RTT key-sync handshake over the firewall-proof control channel!
    if (!peerPubKey) {
      const syncAck = await this.sendChatPacket(peer, {
        type: 'CHAT_KEY_HELLO',
        sender: {
          id: localInfo.id,
          name: localInfo.name,
          platform: localInfo.platform,
          ip: localInfo.primaryIp,
        },
        senderPubKey: this.crypto.publicKeyB64,
      });
      if (!syncAck?.chatPubKey) {
        throw new Error('对端未升级到 WarpDrop v2.0，暂不支持加密聊天');
      }
      peerPubKey = syncAck.chatPubKey;
      this.registerPeerPubKey(peer.id, peerPubKey);
    }

    const packetId = crypto.randomBytes(8).toString('hex');
    const aad = `${localInfo.id}:${peer.id}:${packetId}`;
    const envelope = this.crypto.encryptJson(peer.id, peerPubKey, innerPayload, aad);

    const ack = await this.sendChatPacket(peer, {
      type: 'CHAT_PACKET',
      packetId,
      sender: {
        id: localInfo.id,
        name: localInfo.name,
        platform: localInfo.platform,
        ip: localInfo.primaryIp,
      },
      senderPubKey: this.crypto.publicKeyB64,
      recipientId: peer.id,
      recipientPubKey: peerPubKey,
      envelope,
    });

    // Transparently recover if peer restarted and rotated its ephemeral X25519 keypair
    if (ack && ack.refreshKey) {
      if (ack.chatPubKey && allowRetry) {
        this.registerPeerPubKey(peer.id, ack.chatPubKey);
        return this._sendEncryptedToPeer(peer, innerPayload, false, ack.chatPubKey);
      }
      throw new Error('对端加密密钥已更新，重试协商失败');
    }

    if (ack?.chatPubKey && ack.chatPubKey !== peerPubKey) {
      this.registerPeerPubKey(peer.id, ack.chatPubKey);
    }

    return ack;
  }

  async _fanOutEncryptedToLan(innerPayload) {
    const peers = this.getPeers() || [];
    if (peers.length === 0) {
      return { delivered: 0, total: 0, usedReverse: false };
    }
    const results = await Promise.allSettled(
      peers.map((peer) => this._sendEncryptedToPeer(peer, innerPayload))
    );
    let delivered = 0;
    let usedReverse = false;
    for (const r of results) {
      if (r.status === 'fulfilled') {
        delivered++;
        if (r.value?.reverseMode) usedReverse = true;
      }
    }
    return { delivered, total: peers.length, usedReverse };
  }

  /**
   * Receiver-side handler invoked by TransferEngine when a CHAT_KEY_HELLO or CHAT_PACKET arrives.
   */
  handleIncomingPacket(msg, meta = {}) {
    if (!msg || typeof msg !== 'object') {
      return { ok: false, reason: '无效的聊天数据包' };
    }

    const sender = {
      id: String(msg.sender?.id || 'unknown'),
      name: String(msg.sender?.name || meta.remoteIp || '局域网设备').slice(0, 64),
      platform: String(msg.sender?.platform || 'unknown'),
      ip: String(msg.sender?.ip || meta.remoteIp || '').replace(/^::ffff:/, ''),
    };

    if (msg.senderPubKey) {
      this.registerPeerPubKey(sender.id, String(msg.senderPubKey));
    }

    if (msg.type === 'CHAT_KEY_HELLO') {
      return {
        ok: true,
        chatPubKey: this.crypto.publicKeyB64,
      };
    }

    if (msg.type !== 'CHAT_PACKET') {
      return { ok: false, reason: '未知聊天帧类型' };
    }

    // If sender encrypted against an outdated ephemeral public key (e.g., we restarted), ask for 1ms retry!
    if (msg.recipientPubKey && msg.recipientPubKey !== this.crypto.publicKeyB64) {
      return {
        ok: true,
        refreshKey: true,
        chatPubKey: this.crypto.publicKeyB64,
      };
    }

    const senderPubKey = String(msg.senderPubKey || this.peerPubKeys.get(sender.id) || '');
    if (!senderPubKey) {
      return { ok: false, reason: '缺少发送端加密公钥' };
    }

    const localInfo = this.getLocalInfo();
    const packetId = String(msg.packetId || '');
    const aad = `${sender.id}:${localInfo.id}:${packetId}`;

    let payload;
    try {
      payload = this.crypto.decryptJson(sender.id, senderPubKey, msg.envelope, aad);
    } catch {
      // Key mismatch fallback: prompt sender to refresh key and retry once
      return {
        ok: true,
        refreshKey: true,
        chatPubKey: this.crypto.publicKeyB64,
      };
    }

    if (!payload || typeof payload.action !== 'string') {
      return { ok: false, reason: '解密载荷无效' };
    }

    const room =
      payload.roomScope === 'lan'
        ? this._ensureLanRoom()
        : this._ensureDmRoom(sender.id, sender.name);

    if (payload.action === 'msg') {
      const msgId = String(payload.id || crypto.randomBytes(8).toString('hex'));
      if (room.messages.some((m) => m.id === msgId)) {
        return { ok: true, chatPubKey: this.crypto.publicKeyB64 };
      }

      const kind = payload.kind === 'image' || payload.kind === 'sticker' ? payload.kind : 'text';
      let safeImage = null;
      if (kind !== 'text') {
        if (!payload.image || !ALLOWED_IMAGE_MIMES.has(payload.image.mime) || typeof payload.image.dataB64 !== 'string') {
          return { ok: false, reason: '不支持的图片/表情包格式' };
        }
        const approxBytes = Math.floor((payload.image.dataB64.length * 3) / 4);
        if (approxBytes > MAX_IMAGE_BYTES) {
          return { ok: false, reason: '图片超过 12 MB 上限' };
        }
        safeImage = {
          mime: payload.image.mime,
          dataB64: payload.image.dataB64,
          name: String(payload.image.name || 'image').slice(0, 80),
          width: Number(payload.image.width) || 0,
          height: Number(payload.image.height) || 0,
        };
      }

      const ttlSeconds = VALID_TTL_SECONDS.has(Number(payload.ttlSeconds))
        ? Number(payload.ttlSeconds)
        : 0;
      const now = Date.now();
      const incoming = {
        id: msgId,
        roomId: room.id,
        scope: room.scope,
        kind,
        direction: 'in',
        sender,
        text: typeof payload.text === 'string' ? payload.text : '',
        format: String(payload.format || 'auto'),
        image: safeImage,
        replyTo: payload.replyTo || null,
        reactions: {},
        ttlSeconds,
        expiresAt: ttlSeconds > 0 ? now + ttlSeconds * 1000 : null,
        encrypted: true,
        reverseMode: Boolean(meta.reverseMode),
        deliveredCount: 1,
        status: 'sent',
        error: null,
        createdAt: Number(payload.createdAt) || now,
      };

      this._pushMessage(room, incoming);
      room.unread++;
      this.emit('chat-message', { roomId: room.id, message: incoming });
      this.emit('chat-incoming-notify', { roomId: room.id, roomName: room.peerName, message: incoming });
      this.emit('chat-rooms-changed', this.getState());
      return { ok: true, chatPubKey: this.crypto.publicKeyB64 };
    }

    if (payload.action === 'delete' && payload.messageId) {
      const targetId = String(payload.messageId);
      const idx = room.messages.findIndex((m) => m.id === targetId);
      if (idx >= 0) {
        room.messages.splice(idx, 1);
      }
      this.emit('chat-message-deleted', { roomId: room.id, messageId: targetId, byRemote: true, byName: sender.name });
      this.emit('chat-rooms-changed', this.getState());
      return { ok: true, chatPubKey: this.crypto.publicKeyB64 };
    }

    if (payload.action === 'clear') {
      const beforeTs = Number(payload.beforeTs) || Date.now();
      room.messages = room.messages.filter((m) => m.createdAt > beforeTs);
      room.unread = 0;
      this.emit('chat-room-cleared', { roomId: room.id, byRemote: true, byName: sender.name });
      this.emit('chat-rooms-changed', this.getState());
      return { ok: true, chatPubKey: this.crypto.publicKeyB64 };
    }

    if (payload.action === 'reaction' && payload.messageId && payload.emoji) {
      const target = room.messages.find((m) => m.id === String(payload.messageId));
      if (target) {
        this._applyReactionToggle(target, String(payload.emoji).slice(0, 16), {
          id: sender.id,
          name: sender.name,
        });
        this.emit('chat-message-updated', { roomId: room.id, message: target });
      }
      return { ok: true, chatPubKey: this.crypto.publicKeyB64 };
    }

    if (payload.action === 'ttl_sync' && VALID_TTL_SECONDS.has(Number(payload.ttlSeconds))) {
      room.ttlSeconds = Number(payload.ttlSeconds);
      this.emit('chat-rooms-changed', this.getState());
      return { ok: true, chatPubKey: this.crypto.publicKeyB64 };
    }

    return { ok: true, chatPubKey: this.crypto.publicKeyB64 };
  }

  /**
   * Interop helper: mirrors incoming legacy v1.5 TEXT_MESSAGE packets into the peer's DM room.
   */
  ingestLegacyTextTransfer(transfer) {
    if (!transfer || transfer.kind !== 'text' || !transfer.peer?.id) return;
    const room = this._ensureDmRoom(transfer.peer.id, transfer.peer.name);
    if (room.messages.some((m) => m.id === transfer.id)) return;
    const msg = {
      id: transfer.id,
      roomId: room.id,
      scope: 'dm',
      kind: 'text',
      direction: transfer.direction === 'send' ? 'out' : 'in',
      sender: transfer.peer,
      text: transfer.text || '',
      format: transfer.textFormat || 'auto',
      image: null,
      replyTo: null,
      reactions: {},
      ttlSeconds: 0,
      expiresAt: null,
      encrypted: false,
      reverseMode: Boolean(transfer.reverseMode),
      deliveredCount: 1,
      status: 'sent',
      error: null,
      createdAt: transfer.createdAt || Date.now(),
    };
    this._pushMessage(room, msg);
    if (msg.direction === 'in') room.unread++;
    this.emit('chat-message', { roomId: room.id, message: msg });
    this.emit('chat-rooms-changed', this.getState());
  }

  _pushMessage(room, msg) {
    room.messages.push(msg);
    if (room.messages.length > MAX_MESSAGES_PER_ROOM) {
      room.messages.splice(0, room.messages.length - MAX_MESSAGES_PER_ROOM);
    }
  }

  _sweepExpiredMessages() {
    const now = Date.now();
    let anyExpired = false;
    for (const room of this.rooms.values()) {
      const expiredIds = [];
      for (let i = room.messages.length - 1; i >= 0; i--) {
        const m = room.messages[i];
        if (m.expiresAt && m.expiresAt <= now) {
          expiredIds.push(m.id);
          room.messages.splice(i, 1);
        }
      }
      if (expiredIds.length > 0) {
        anyExpired = true;
        this.emit('chat-messages-expired', { roomId: room.id, messageIds: expiredIds });
      }
    }
    if (anyExpired) {
      this.emit('chat-rooms-changed', this.getState());
    }
  }

  stop() {
    if (this._sweepTimer) {
      clearInterval(this._sweepTimer);
      this._sweepTimer = null;
    }
    // Zero-trace shutdown: wipe all RAM chat histories and derived encryption keys
    this.rooms.clear();
    this.peerPubKeys.clear();
    this.crypto.wipe();
  }
}

module.exports = {
  LAN_ROOM_ID,
  ALLOWED_IMAGE_MIMES,
  VALID_TTL_SECONDS,
  dmRoomId,
  parseDmPeerId,
  ChatEngine,
};
