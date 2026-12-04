'use strict';

const net = require('net');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const EventEmitter = require('events');

const {
  MAGIC,
  VERSION,
  ROLE_PROBE,
  ROLE_CONTROL,
  ROLE_DATA_LANE,
  ROLE_REVERSE_CONTROL,
  ROLE_REVERSE_DATA_LANE,
  ROLE_SIGNAL,
  FRAME_CHUNK,
  FRAME_LANE_DONE,
  CHUNK_HEADER_SIZE,
  HANDSHAKE_SIZE,
  REVERSE_CONTROL_AUTH_SIZE,
  DATA_LANE_AUTH_SIZE,
  MAX_CONTROL_MSG_BYTES,
  MAX_CHUNK_PAYLOAD,
  DEFAULT_TRANSFER_PORT,
  DEFAULT_LANES,
  MAX_LANES,
  MEDIUM_FILE_THRESHOLD,
  LARGE_FILE_THRESHOLD,
  MEDIUM_CHUNK_SIZE,
  LARGE_CHUNK_SIZE,
  SOCKET_HWM,
  buildHandshake,
  buildReverseControlAuth,
  buildDataLaneAuth,
  buildChunkHeader,
  buildLaneDoneFrame,
  encodeControlMessage,
  StreamReader,
} = require('./protocol');
const {
  fastCrc32,
  sanitizeRelativePath,
  safeJoinUnder,
  resolveUniqueName,
} = require('./utils');
const { scanPaths } = require('./scanner');

/**
 * Concurrency-safe, ref-counted LRU FileHandle pool.
 * Supports multiple parallel TCP lanes writing chunks to the same large file simultaneously
 * while keeping open file descriptors strictly bounded (zero EMFILE errors on 20k-file folders).
 */
class WriteFilePool {
  constructor(maxOpen = 32) {
    this.maxOpen = maxOpen;
    this.entries = new Map(); // fileIndex -> { handle, opening, inUse, lastUsed, closing }
    this.openedOnce = new Set();
    this.aborted = false;
    this._activeWrites = new Set();
  }

  async _evictIfNeeded() {
    let openCount = 0;
    let oldestKey = null;
    let oldestTime = Infinity;

    for (const [key, entry] of this.entries.entries()) {
      if (entry.handle || entry.opening) openCount++;
      if (entry.handle && !entry.opening && entry.inUse === 0 && entry.lastUsed < oldestTime) {
        oldestTime = entry.lastUsed;
        oldestKey = key;
      }
    }

    if (openCount >= this.maxOpen && oldestKey !== null) {
      const victim = this.entries.get(oldestKey);
      const handle = victim.handle;
      victim.handle = null;
      this.entries.delete(oldestKey);
      try {
        await handle.close();
      } catch {
        // ignore close errors during eviction
      }
    }
  }

  writeAt(fileIndex, fullPath, buffer, offset, expectedSize = 0) {
    if (this.aborted) {
      return Promise.reject(new Error('传输已取消'));
    }

    const op = (async () => {
      let entry = this.entries.get(fileIndex);
      if (!entry) {
        entry = { handle: null, opening: null, inUse: 0, lastUsed: Date.now(), closing: false };
        this.entries.set(fileIndex, entry);
      }

      entry.inUse++;
      entry.lastUsed = Date.now();

      try {
        if (this.aborted) throw new Error('传输已取消');
        if (!entry.handle) {
          if (!entry.opening) {
            const flags = this.openedOnce.has(fileIndex) ? 'r+' : 'w';
            this.openedOnce.add(fileIndex);
            entry.opening = (async () => {
              await this._evictIfNeeded();
              if (this.aborted) throw new Error('传输已取消');
              const fh = await fsp.open(fullPath, flags);
              // Pre-allocate contiguous space for large files to eliminate parallel EOF lock contention
              if (flags === 'w' && expectedSize >= 8 * 1024 * 1024) {
                await fh.truncate(expectedSize).catch(() => {});
              }
              return fh;
            })().finally(() => {
              entry.opening = null;
            });
          }
          entry.handle = await entry.opening;
        }

        if (this.aborted) throw new Error('传输已取消');

        let written = 0;
        while (written < buffer.length) {
          if (this.aborted) throw new Error('传输已取消');
          const res = await entry.handle.write(
            buffer,
            written,
            buffer.length - written,
            offset + written
          );
          if (res.bytesWritten <= 0) {
            throw new Error('Short write (0 bytes written)');
          }
          written += res.bytesWritten;
        }
      } finally {
        entry.inUse--;
        entry.lastUsed = Date.now();
        if ((entry.closing || this.aborted) && entry.inUse === 0 && entry.handle) {
          const h = entry.handle;
          entry.handle = null;
          this.entries.delete(fileIndex);
          await h.close().catch(() => {});
        }
      }
    })();

    this._activeWrites.add(op);
    const removeActive = () => this._activeWrites.delete(op);
    op.then(removeActive, removeActive);
    return op;
  }

  async abortAndCloseAll() {
    this.aborted = true;
    if (this._activeWrites.size > 0) {
      await Promise.allSettled(Array.from(this._activeWrites));
    }
    await this.closeAll();
  }

  async closeFile(fileIndex) {
    const entry = this.entries.get(fileIndex);
    if (!entry) return;
    entry.closing = true;
    if (entry.opening) {
      try {
        entry.handle = await entry.opening;
      } catch {
        // ignore
      }
      entry.opening = null;
    }
    if (entry.inUse === 0 && entry.handle) {
      const h = entry.handle;
      entry.handle = null;
      this.entries.delete(fileIndex);
      await h.close().catch(() => {});
    }
  }

  async closeAll() {
    const closing = [];
    for (const [key, entry] of this.entries.entries()) {
      entry.closing = true;
      closing.push(
        (async () => {
          if (entry.opening) {
            try {
              entry.handle = await entry.opening;
            } catch {
              // ignore
            }
            entry.opening = null;
          }
          if (entry.handle) {
            const h = entry.handle;
            entry.handle = null;
            await h.close().catch(() => {});
          }
          this.entries.delete(key);
        })()
      );
    }
    await Promise.all(closing);
  }
}

/**
 * Concurrency-safe read-only FileHandle pool for sender lanes.
 * Lets 6 parallel lanes read chunks of the same large file using one shared FileHandle.
 */
class ReadFilePool {
  constructor(maxOpen = 16) {
    this.maxOpen = maxOpen;
    this.entries = new Map(); // absPath -> { handle, opening, inUse, lastUsed }
  }

  async _evictIfNeeded() {
    let openCount = 0;
    let oldestKey = null;
    let oldestTime = Infinity;
    for (const [key, entry] of this.entries.entries()) {
      if (entry.handle || entry.opening) openCount++;
      if (entry.handle && !entry.opening && entry.inUse === 0 && entry.lastUsed < oldestTime) {
        oldestTime = entry.lastUsed;
        oldestKey = key;
      }
    }
    if (openCount >= this.maxOpen && oldestKey !== null) {
      const victim = this.entries.get(oldestKey);
      const h = victim.handle;
      victim.handle = null;
      this.entries.delete(oldestKey);
      await h.close().catch(() => {});
    }
  }

  async readChunk(absPath, offset, length) {
    let entry = this.entries.get(absPath);
    if (!entry) {
      entry = { handle: null, opening: null, inUse: 0, lastUsed: Date.now() };
      this.entries.set(absPath, entry);
    }
    entry.inUse++;
    entry.lastUsed = Date.now();

    try {
      if (!entry.handle) {
        if (!entry.opening) {
          entry.opening = (async () => {
            await this._evictIfNeeded();
            return await fsp.open(absPath, 'r');
          })().finally(() => {
            entry.opening = null;
          });
        }
        entry.handle = await entry.opening;
      }

      const buf = Buffer.allocUnsafe(length);
      let totalRead = 0;
      while (totalRead < length) {
        const res = await entry.handle.read(buf, totalRead, length - totalRead, offset + totalRead);
        if (res.bytesRead === 0) break;
        totalRead += res.bytesRead;
      }
      return totalRead === length ? buf : buf.subarray(0, totalRead);
    } finally {
      entry.inUse--;
      entry.lastUsed = Date.now();
    }
  }

  async closeAll() {
    const tasks = [];
    for (const [key, entry] of this.entries.entries()) {
      tasks.push(
        (async () => {
          if (entry.opening) {
            try {
              entry.handle = await entry.opening;
            } catch {
              // ignore
            }
            entry.opening = null;
          }
          if (entry.handle) {
            const h = entry.handle;
            entry.handle = null;
            await h.close().catch(() => {});
          }
          this.entries.delete(key);
        })()
      );
    }
    await Promise.all(tasks);
  }
}

class SpeedTracker {
  constructor(windowMs = 1500) {
    this.windowMs = windowMs;
    this.samples = [];
    this.startTime = Date.now();
  }

  reset() {
    this.samples = [];
    this.startTime = Date.now();
  }

  record(totalBytesDone) {
    const now = Date.now();
    this.samples.push({ t: now, b: totalBytesDone });
    const cutoff = now - this.windowMs;
    while (this.samples.length > 2 && this.samples[0].t < cutoff) {
      this.samples.shift();
    }
  }

  getInstantSpeed(totalBytesDone) {
    const now = Date.now();
    if (this.samples.length >= 2) {
      const first = this.samples[0];
      const dt = (now - first.t) / 1000;
      if (dt > 0.05) {
        return Math.max(0, (totalBytesDone - first.b) / dt);
      }
    }
    const elapsed = Math.max(0.05, (now - this.startTime) / 1000);
    return totalBytesDone / elapsed;
  }

  getAverageSpeed(totalBytesDone) {
    const elapsed = Math.max(0.001, (Date.now() - this.startTime) / 1000);
    return totalBytesDone / elapsed;
  }
}

function writeSocketWithBackpressure(socket, hdr, payload) {
  if (socket.destroyed) {
    return Promise.reject(new Error('连接已断开'));
  }
  socket.cork();
  socket.write(hdr);
  const ok = payload && payload.length > 0 ? socket.write(payload) : true;
  socket.uncork();

  if (ok) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onErr = (err) => {
      cleanup();
      reject(err);
    };
    const onClose = () => {
      cleanup();
      reject(new Error('传输通道意外关闭'));
    };
    const cleanup = () => {
      socket.off('drain', onDrain);
      socket.off('error', onErr);
      socket.off('close', onClose);
    };
    socket.once('drain', onDrain);
    socket.once('error', onErr);
    socket.once('close', onClose);
  });
}

function attachControlReader(socket, initialBuf, onMessage, onError) {
  const reader = new StreamReader();
  const processBuffer = () => {
    while (reader.length >= 4) {
      const len = reader.peekUInt32BE();
      if (len === null || len > MAX_CONTROL_MSG_BYTES) {
        onError(new Error(`Invalid control message size: ${len}`));
        socket.destroy();
        return;
      }
      if (reader.length < 4 + len) return;
      reader.consume(4);
      const jsonBuf = reader.consume(len);
      try {
        const msg = JSON.parse(jsonBuf.toString('utf8'));
        onMessage(msg);
      } catch (err) {
        onError(err);
        socket.destroy();
        return;
      }
    }
  };

  socket.on('data', (chunk) => {
    reader.push(chunk);
    processBuffer();
  });

  if (initialBuf && initialBuf.length > 0) {
    reader.push(initialBuf);
    processBuffer();
  }
}

class TransferEngine extends EventEmitter {
  constructor(options) {
    super();
    this.getLocalInfo = options.getLocalInfo;
    this.getSettings = options.getSettings;
    this.requestReverseConnect = options.requestReverseConnect || null;
    this.port = options.port || DEFAULT_TRANSFER_PORT;
    this.server = null;
    this.transfers = new Map(); // transferId -> internal session
    this.pendingReverseControl = new Map(); // transferId -> { resolve, reject, timer }
    this.pendingReverseLanes = new Map();   // transferId -> { expected, sockets, resolve, reject, timer }
    this.handledReverseControl = new Set(); // dedupe UDP/TCP retries on receiver
    this.signalSockets = new Map();         // peerId -> net.Socket (persistent firewall-proof TCP signal link)
    this.signalConnecting = new Set();
    this.signalCooldown = new Map();        // peerId -> timestamp until next outbound signal retry
    this.peerRouteCache = new Map();        // peerId -> { mode: 'direct'|'reverse', ip, expiresAt }
    this.onChatPacket = options.onChatPacket || null;
  }

  setChatPacketHandler(fn) {
    this.onChatPacket = typeof fn === 'function' ? fn : null;
  }

  async start() {
    if (this.server) return this.port;

    const tryListen = (candidatePort) =>
      new Promise((resolve, reject) => {
        const srv = net.createServer(
          { highWaterMark: SOCKET_HWM, noDelay: true },
          (socket) => this._handleIncomingSocket(socket)
        );
        srv.once('error', (err) => reject(err));
        srv.listen(candidatePort, '0.0.0.0', () => {
          srv.removeAllListeners('error');
          srv.on('error', (err) => this.emit('error', err));
          resolve(srv);
        });
      });

    // Try default port first, then fallback ports 41236..41250, then ephemeral
    let boundServer = null;
    for (let offset = 0; offset <= 15; offset++) {
      const p = offset === 15 ? 0 : this.port + offset;
      try {
        boundServer = await tryListen(p);
        break;
      } catch (err) {
        if (err.code !== 'EADDRINUSE' && err.code !== 'EACCES') throw err;
      }
    }

    if (!boundServer) {
      throw new Error('无法监听局域网传输端口');
    }

    this.server = boundServer;
    this.port = boundServer.address().port;
    return this.port;
  }

  async stop() {
    for (const session of this.transfers.values()) {
      if (session.status === 'transferring' || session.status === 'waiting_accept' || session.status === 'scanning') {
        await this.cancelTransfer(session.id).catch(() => {});
      }
    }
    for (const sock of this.signalSockets.values()) {
      try { sock.destroy(); } catch { /* ignore */ }
    }
    this.signalSockets.clear();
    if (this.server) {
      const srv = this.server;
      this.server = null;
      await new Promise((resolve) => srv.close(() => resolve()));
    }
  }

  getAllTransfers() {
    return Array.from(this.transfers.values())
      .map((s) => this._serializeTransfer(s))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  _serializeTransfer(s) {
    return {
      id: s.id,
      kind: s.kind || 'files', // 'files' | 'text'
      direction: s.direction, // 'send' | 'receive'
      peer: s.peer,
      status: s.status, // 'scanning' | 'waiting_accept' | 'transferring' | 'completed' | 'rejected' | 'cancelled' | 'error'
      title: s.title,
      text: s.kind === 'text' ? s.text : undefined,
      textFormat: s.kind === 'text' ? (s.textFormat || 'auto') : undefined,
      topLevelNames: s.topLevelNames || [],
      totalFiles: s.totalFiles,
      totalDirs: s.totalDirs,
      totalBytes: s.totalBytes,
      bytesDone: s.bytesDone,
      filesDone: s.filesDone,
      progress: s.totalBytes > 0 ? Math.min(1, s.bytesDone / s.totalBytes) : (s.status === 'completed' ? 1 : 0),
      speedBps: s.speedBps,
      avgSpeedBps: s.avgSpeedBps,
      etaSeconds: s.etaSeconds,
      lanes: s.lanes,
      reverseMode: Boolean(s.reverseMode),
      cleanedUp: Boolean(s.cleanedUp),
      savePath: s.savePath || null,
      revealPath: s.revealPath || null,
      error: s.error || null,
      createdAt: s.createdAt,
      elapsedMs: s.elapsedMs || 0,
      verified: Boolean(s.verified),
    };
  }

  _emitTransfer(s) {
    this.emit('transfer-update', this._serializeTransfer(s));
  }

  // ==================== INCOMING SOCKET DISPATCH ====================

  _handleIncomingSocket(socket) {
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 10000);

    const reader = new StreamReader();
    const timeout = setTimeout(() => {
      socket.destroy();
    }, 10000);

    const onData = (chunk) => {
      reader.push(chunk);
      if (reader.length < HANDSHAKE_SIZE) return;

      clearTimeout(timeout);
      socket.off('data', onData);

      const hdr = reader.consume(HANDSHAKE_SIZE);
      if (!hdr.subarray(0, 4).equals(MAGIC) || hdr[4] !== VERSION) {
        socket.destroy();
        return;
      }

      const role = hdr[5];
      const leftover = reader.length > 0 ? reader.consume(reader.length) : null;

      if (role === ROLE_PROBE) {
        this._handleProbeSocket(socket);
      } else if (role === ROLE_CONTROL) {
        this._handleIncomingControl(socket, leftover, null);
      } else if (role === ROLE_DATA_LANE) {
        this._handleIncomingDataLane(socket, leftover, null);
      } else if (role === ROLE_REVERSE_CONTROL) {
        this._handleIncomingReverseControl(socket, leftover);
      } else if (role === ROLE_REVERSE_DATA_LANE) {
        this._handleIncomingReverseDataLane(socket, leftover);
      } else if (role === ROLE_SIGNAL) {
        this._handleIncomingSignal(socket, leftover);
      } else {
        socket.destroy();
      }
    };

    socket.on('data', onData);
    socket.on('error', () => {
      clearTimeout(timeout);
    });
  }

  _handleProbeSocket(socket) {
    const info = this.getLocalInfo();
    socket.end(encodeControlMessage(info));
  }

  // ==================== PERSISTENT TCP SIGNALING (FIREWALL-PROOF) ====================

  /**
   * Maintains a lightweight persistent outbound TCP signal channel to each discovered peer.
   * When Windows blocks inbound TCP/UDP, Windows's outbound signal socket to Mac still connects
   * cleanly and acts as a bidirectional 1ms reverse-connect trigger!
   */
  syncPeerSignals(peers) {
    if (!Array.isArray(peers) || !this.server) return;
    for (const peer of peers) {
      if (!peer || !peer.id || !peer.ip || !peer.port) continue;
      const existing = this.signalSockets.get(peer.id);
      if (existing && !existing.destroyed) continue;
      if (this.signalConnecting.has(peer.id)) continue;
      const until = this.signalCooldown.get(peer.id) || 0;
      if (Date.now() < until) continue;
      this._connectSignalPeer(peer);
    }
  }

  async _connectSignalPeer(peer) {
    this.signalConnecting.add(peer.id);
    try {
      const sock = await this._connectTcp(peer.ip, peer.port, 2000);
      if (!this.server) {
        sock.destroy();
        return;
      }
      const local = this.getLocalInfo();
      sock.write(buildHandshake(ROLE_SIGNAL));
      sock.write(
        encodeControlMessage({
          type: 'SIGNAL_HELLO',
          peerId: local.id,
          port: local.port,
        })
      );
      this._registerSignalSocket(peer.id, sock, null);
    } catch {
      // Peer's inbound port may be blocked by firewall; back off 15s (the peer will dial US outbound!)
      this.signalCooldown.set(peer.id, Date.now() + 15000);
    } finally {
      this.signalConnecting.delete(peer.id);
    }
  }

  _handleIncomingSignal(socket, leftover) {
    let registeredPeerId = null;
    const handshakeTimeout = setTimeout(() => {
      if (!registeredPeerId) socket.destroy();
    }, 6000);
    if (handshakeTimeout.unref) handshakeTimeout.unref();

    const remoteIp = String(socket.remoteAddress || '').replace(/^::ffff:/, '');

    attachControlReader(
      socket,
      leftover,
      (msg) => {
        if (!msg || typeof msg.type !== 'string') return;
        if (msg.type === 'SIGNAL_HELLO' && msg.peerId) {
          clearTimeout(handshakeTimeout);
          registeredPeerId = String(msg.peerId);
          this._storeSignalSocket(registeredPeerId, socket);
          const local = this.getLocalInfo();
          try {
            socket.write(
              encodeControlMessage({
                type: 'SIGNAL_ACK',
                peerId: local.id,
                port: local.port,
              })
            );
          } catch {
            // ignore
          }
          return;
        }
        if (msg.type === 'REV_CONNECT' && msg.transferId && msg.port) {
          const targetHost = remoteIp || msg.host;
          this.handleReverseConnectRequest({
            transferId: String(msg.transferId),
            host: targetHost,
            port: Number(msg.port),
          });
        }
      },
      () => {
        clearTimeout(handshakeTimeout);
      }
    );

    socket.on('error', () => clearTimeout(handshakeTimeout));
    socket.on('close', () => {
      clearTimeout(handshakeTimeout);
      if (registeredPeerId && this.signalSockets.get(registeredPeerId) === socket) {
        this.signalSockets.delete(registeredPeerId);
      }
    });
  }

  _registerSignalSocket(peerId, socket, leftover) {
    this._storeSignalSocket(peerId, socket);
    const remoteIp = String(socket.remoteAddress || '').replace(/^::ffff:/, '');

    attachControlReader(
      socket,
      leftover,
      (msg) => {
        if (!msg || typeof msg.type !== 'string') return;
        if (msg.type === 'REV_CONNECT' && msg.transferId && msg.port) {
          const targetHost = remoteIp || msg.host;
          this.handleReverseConnectRequest({
            transferId: String(msg.transferId),
            host: targetHost,
            port: Number(msg.port),
          });
        }
      },
      () => {}
    );

    socket.on('error', () => {});
    socket.on('close', () => {
      if (this.signalSockets.get(peerId) === socket) {
        this.signalSockets.delete(peerId);
      }
    });
  }

  _storeSignalSocket(peerId, socket) {
    const prev = this.signalSockets.get(peerId);
    if (prev && prev !== socket && !prev.destroyed) {
      try { prev.destroy(); } catch { /* ignore */ }
    }
    this.signalSockets.set(peerId, socket);
    this.signalCooldown.delete(peerId);
  }

  _sendSignalReverseConnect(peerId, transferId) {
    const sock = this.signalSockets.get(peerId);
    if (!sock || sock.destroyed) return false;
    const local = this.getLocalInfo();
    try {
      sock.write(
        encodeControlMessage({
          type: 'REV_CONNECT',
          transferId,
          host: local.primaryIp,
          port: local.port,
        })
      );
      return true;
    } catch {
      return false;
    }
  }

  // ==================== REVERSE-CONNECT FIREWALL TRAVERSAL ====================

  _handleIncomingReverseControl(socket, leftover) {
    const reader = new StreamReader();
    if (leftover && leftover.length > 0) reader.push(leftover);

    const timer = setTimeout(() => socket.destroy(), 8000);
    const tryResolve = () => {
      if (reader.length < REVERSE_CONTROL_AUTH_SIZE) return;
      clearTimeout(timer);
      socket.off('data', onData);
      const transferId = reader.consume(REVERSE_CONTROL_AUTH_SIZE).toString('ascii');
      const rem = reader.length > 0 ? reader.consume(reader.length) : null;
      const waiter = this.pendingReverseControl.get(transferId);
      if (!waiter) {
        socket.destroy();
        return;
      }
      clearTimeout(waiter.timer);
      this.pendingReverseControl.delete(transferId);
      waiter.resolve({ socket, leftover: rem });
    };
    const onData = (chunk) => {
      reader.push(chunk);
      tryResolve();
    };
    socket.on('data', onData);
    socket.on('error', () => clearTimeout(timer));
    if (reader.length > 0) tryResolve();
  }

  _handleIncomingReverseDataLane(socket, leftover) {
    const reader = new StreamReader();
    if (leftover && leftover.length > 0) reader.push(leftover);

    const timer = setTimeout(() => socket.destroy(), 8000);
    const tryResolve = () => {
      if (reader.length < DATA_LANE_AUTH_SIZE) return;
      clearTimeout(timer);
      socket.off('data', onData);
      const auth = reader.consume(DATA_LANE_AUTH_SIZE);
      const transferId = auth.subarray(0, 16).toString('ascii');
      const waiter = this.pendingReverseLanes.get(transferId);
      if (!waiter) {
        socket.destroy();
        return;
      }
      waiter.sockets.push(socket);
      if (waiter.sockets.length >= waiter.expected) {
        if (waiter.timer) clearTimeout(waiter.timer);
        this.pendingReverseLanes.delete(transferId);
        waiter.resolve(waiter.sockets);
      }
    };
    const onData = (chunk) => {
      reader.push(chunk);
      tryResolve();
    };
    socket.on('data', onData);
    socket.on('error', () => clearTimeout(timer));
    if (reader.length > 0) tryResolve();
  }

  /**
   * Receiver-side handler invoked when a peer notifies us via UDP that its direct TCP connect
   * was blocked (e.g. by Windows Defender Firewall). We open an outbound TCP control connection
   * back to the sender so the transfer runs at full 6-lane speed without firewall changes!
   */
  async handleReverseConnectRequest({ transferId, host, port }) {
    if (!transferId || !host || !port) return;
    if (!/^[a-f0-9]{16}$/i.test(transferId)) return;
    if (this.handledReverseControl.has(transferId) || this.transfers.has(transferId)) return;

    this.handledReverseControl.add(transferId);
    const cleanupTimer = setTimeout(() => this.handledReverseControl.delete(transferId), 30000);
    if (cleanupTimer.unref) cleanupTimer.unref();

    try {
      const sock = await this._connectTcp(host, port, 5000);
      sock.write(buildHandshake(ROLE_REVERSE_CONTROL));
      sock.write(buildReverseControlAuth(transferId));
      this._handleIncomingControl(sock, null, { host, port });
    } catch {
      this.handledReverseControl.delete(transferId);
    }
  }

  // ==================== RECEIVER CONTROL & DATA LANES ====================

  _handleIncomingControl(socket, leftover, reverseInfo = null) {
    let session = null;

    const cleanupFailure = async (errMsg) => {
      if (!session) return;
      if (session.status === 'completed' || session.status === 'cancelled' || session.status === 'rejected') {
        return;
      }
      session.aborted = true;
      session.status = 'error';
      session.error = errMsg;
      session.speedBps = 0;
      this._stopProgressTimer(session);
      this._closeSessionSockets(session);
      await this._cleanupPartialFiles(session);
      this._emitTransfer(session);
    };

    socket.on('error', (err) => {
      cleanupFailure(err.message || '控制连接中断');
    });

    socket.on('close', () => {
      if (session && (session.status === 'waiting_accept' || session.status === 'transferring')) {
        cleanupFailure('发送端已断开连接');
      }
    });

    attachControlReader(
      socket,
      leftover,
      async (msg) => {
        if (!msg || typeof msg.type !== 'string') return;

        if (msg.type === 'CHAT_PACKET' || msg.type === 'CHAT_KEY_HELLO') {
          if (session) return;
          if (typeof this.onChatPacket !== 'function') {
            socket.end(encodeControlMessage({ type: 'CHAT_ACK', ok: false, reason: '对端暂未启用加密聊天引擎' }));
            return;
          }
          try {
            const res = await this.onChatPacket(msg, {
              remoteIp: String(socket.remoteAddress || '').replace(/^::ffff:/, ''),
              reverseMode: Boolean(reverseInfo),
            });
            socket.end(encodeControlMessage({ type: 'CHAT_ACK', ...(res || { ok: true }) }));
          } catch (err) {
            socket.end(encodeControlMessage({ type: 'CHAT_ACK', ok: false, reason: err.message || '聊天消息处理失败' }));
          }
          return;
        }

        if (msg.type === 'TEXT_MESSAGE') {
          if (session) return;
          const transferId = String(msg.transferId || '');
          if (!/^[a-f0-9]{16}$/i.test(transferId) || typeof msg.text !== 'string') {
            socket.destroy();
            return;
          }
          const textBuf = Buffer.from(msg.text, 'utf8');
          if (textBuf.length > 16 * 1024 * 1024) {
            socket.end(encodeControlMessage({ type: 'TEXT_ERR', transferId, reason: '文本超过 16 MB 上限' }));
            return;
          }
          if (msg.crc32 !== undefined && fastCrc32(textBuf) !== (Number(msg.crc32) >>> 0)) {
            socket.end(encodeControlMessage({ type: 'TEXT_ERR', transferId, reason: '文本 CRC32 校验失败' }));
            return;
          }

          const sender = {
            id: String(msg.sender?.id || 'unknown'),
            name: String(msg.sender?.name || socket.remoteAddress || '未知设备'),
            platform: String(msg.sender?.platform || 'unknown'),
            ip: String(msg.sender?.ip || socket.remoteAddress || '').replace(/^::ffff:/, ''),
          };

          const cleanTitle =
            typeof msg.title === 'string' && msg.title.trim()
              ? msg.title.trim().slice(0, 80)
              : this._buildTextTitle(msg.text);

          session = {
            id: transferId,
            kind: 'text',
            direction: 'receive',
            peer: sender,
            status: 'completed',
            title: cleanTitle,
            text: msg.text,
            textFormat: String(msg.format || 'auto'),
            topLevelNames: [],
            totalFiles: 1,
            totalDirs: 0,
            totalBytes: textBuf.length,
            bytesDone: textBuf.length,
            filesDone: 1,
            speedBps: 0,
            avgSpeedBps: textBuf.length * 100,
            etaSeconds: 0,
            lanes: 1,
            reverseInfo,
            reverseMode: Boolean(reverseInfo),
            controlSocket: socket,
            dataSockets: new Set(),
            createdAt: Date.now(),
            startedAt: Date.now(),
            elapsedMs: 1,
            verified: true,
            aborted: false,
            cleanedUp: false,
            error: null,
          };

          this.transfers.set(transferId, session);
          try {
            socket.end(encodeControlMessage({ type: 'TEXT_ACK', transferId }));
          } catch {
            // ignore
          }
          const serialized = this._serializeTransfer(session);
          this.emit('transfer-update', serialized);
          this.emit('incoming-text', serialized);
          return;
        }

        if (msg.type === 'OFFER') {
          if (session) return;
          const transferId = String(msg.transferId || '');
          if (!/^[a-f0-9]{16}$/i.test(transferId)) {
            socket.destroy();
            return;
          }

          const manifest = msg.manifest || {};
          const rawFiles = Array.isArray(manifest.files) ? manifest.files : [];
          const rawDirs = Array.isArray(manifest.dirs) ? manifest.dirs : [];
          const topLevel = Array.isArray(manifest.topLevel) ? manifest.topLevel : [];

          const settings = this.getSettings();
          const requestedLanes = Math.max(1, Math.min(MAX_LANES, Number(msg.lanes) || settings.maxLanes || DEFAULT_LANES));
          const sender = {
            id: String(msg.sender?.id || 'unknown'),
            name: String(msg.sender?.name || socket.remoteAddress || '未知设备'),
            platform: String(msg.sender?.platform || 'unknown'),
            ip: String(msg.sender?.ip || socket.remoteAddress || '').replace(/^::ffff:/, ''),
          };

          const topNames = topLevel.map((t) => String(t.name || '')).filter(Boolean);
          const title = this._buildTransferTitle(topNames, rawFiles.length, rawDirs.length);

          session = {
            id: transferId,
            direction: 'receive',
            peer: sender,
            status: 'waiting_accept',
            title,
            topLevelNames: topNames,
            manifest: {
              files: rawFiles,
              dirs: rawDirs,
              topLevel,
            },
            totalFiles: rawFiles.length,
            totalDirs: rawDirs.length,
            totalBytes: Number(manifest.totalBytes) || 0,
            bytesDone: 0,
            filesDone: 0,
            speedBps: 0,
            avgSpeedBps: 0,
            etaSeconds: null,
            lanes: requestedLanes,
            reverseInfo,
            reverseMode: Boolean(reverseInfo),
            controlSocket: socket,
            dataSockets: new Set(),
            lanesDone: 0,
            fileBytesWritten: new Float64Array(rawFiles.length),
            resolvedFiles: [],
            createdTopPaths: [],
            savePath: settings.saveDir,
            revealPath: null,
            writePool: new WriteFilePool(48),
            tracker: new SpeedTracker(),
            progressTimer: null,
            createdAt: Date.now(),
            startedAt: null,
            elapsedMs: 0,
            verified: false,
            aborted: false,
            cleanedUp: false,
            error: null,
          };

          this.transfers.set(transferId, session);
          this._emitTransfer(session);

          const isTrusted =
            Boolean(settings.autoAccept) ||
            (Array.isArray(settings.trustedDeviceIds) && settings.trustedDeviceIds.includes(sender.id));

          if (isTrusted) {
            await this.acceptTransfer(transferId);
          } else {
            this.emit('incoming-offer', this._serializeTransfer(session));
          }
          return;
        }

        if (msg.type === 'CANCEL' && session) {
          if (session.status === 'completed' || session.status === 'cancelled') return;
          session.aborted = true;
          session.status = 'cancelled';
          session.speedBps = 0;
          this._stopProgressTimer(session);
          this._closeSessionSockets(session);
          await this._cleanupPartialFiles(session);
          this._emitTransfer(session);
        }
      },
      (err) => {
        cleanupFailure(err.message || '协议解析错误');
      }
    );
  }

  async acceptTransfer(transferId) {
    const session = this.transfers.get(transferId);
    if (!session || session.direction !== 'receive' || session.status !== 'waiting_accept') {
      return false;
    }

    const settings = this.getSettings();
    const saveDir = path.resolve(settings.saveDir);
    await fsp.mkdir(saveDir, { recursive: true });
    session.savePath = saveDir;

    try {
      // Build collision-free root name remapping for top-level files and folders
      const rootRemap = new Map();
      const topLevel = session.manifest.topLevel || [];
      const createdTopPaths = [];
      let firstRevealPath = null;

      for (const item of topLevel) {
        const sanitizedRoot = sanitizeRelativePath(item.name).split('/')[0];
        const uniqueName = resolveUniqueName(saveDir, sanitizedRoot, !item.isDir);
        rootRemap.set(sanitizedRoot, uniqueName);
        const topFullPath = path.join(saveDir, uniqueName);
        createdTopPaths.push(topFullPath);
        if (!firstRevealPath) {
          firstRevealPath = topFullPath;
        }
      }

      session.createdTopPaths = createdTopPaths;

      const mapRelPath = (rawRel) => {
        const clean = sanitizeRelativePath(rawRel);
        const parts = clean.split('/');
        const mappedRoot = rootRemap.get(parts[0]) || parts[0];
        parts[0] = mappedRoot;
        return parts.join('/');
      };

      // 1. Pre-create all directories upfront (eliminates per-file mkdir syscalls during streaming!)
      const dirSet = new Set();
      for (const d of session.manifest.dirs) {
        const mapped = mapRelPath(d);
        dirSet.add(safeJoinUnder(saveDir, mapped));
      }

      const resolvedFiles = new Array(session.manifest.files.length);
      for (let i = 0; i < session.manifest.files.length; i++) {
        const f = session.manifest.files[i];
        const mapped = mapRelPath(f.relPath);
        const fullPath = safeJoinUnder(saveDir, mapped);
        dirSet.add(path.dirname(fullPath));
        resolvedFiles[i] = {
          index: i,
          fullPath,
          size: Number(f.size) || 0,
          mtimeMs: Number(f.mtimeMs) || 0,
        };
        if (!firstRevealPath) firstRevealPath = fullPath;
      }

      if (session.createdTopPaths.length === 0) {
        session.createdTopPaths = resolvedFiles.map((f) => f.fullPath);
      }

      // 1. Pre-create all directories in depth-grouped concurrent batches
      const sortedDirs = Array.from(dirSet).sort((a, b) => a.length - b.length);
      const MKDIR_BATCH = 16;
      for (let i = 0; i < sortedDirs.length; i += MKDIR_BATCH) {
        await Promise.all(
          sortedDirs.slice(i, i + MKDIR_BATCH).map((dirPath) => fsp.mkdir(dirPath, { recursive: true }))
        );
      }

      // 2. Create all 0-byte empty files in concurrent batches
      const emptyFiles = resolvedFiles.filter((f) => f.size === 0);
      for (let i = 0; i < emptyFiles.length; i += 16) {
        await Promise.all(
          emptyFiles.slice(i, i + 16).map(async (f) => {
            const fh = await fsp.open(f.fullPath, 'w');
            await fh.close();
            session.filesDone++;
          })
        );
      }

      session.resolvedFiles = resolvedFiles;
      session.revealPath = firstRevealPath || saveDir;
      session.status = 'transferring';
      session.startedAt = Date.now();
      session.tracker.reset();

      this._startProgressTimer(session);
      this._emitTransfer(session);

      session.controlSocket.write(
        encodeControlMessage({
          type: 'ACCEPT',
          transferId: session.id,
          lanes: session.lanes,
          reverseData: Boolean(session.reverseInfo),
        })
      );

      // In Reverse-Connect mode (e.g., Windows Firewall blocking inbound TCP),
      // receiver proactively dials outbound parallel data lanes back to the sender!
      if (session.reverseInfo) {
        const { host, port } = session.reverseInfo;
        Promise.all(
          Array.from({ length: session.lanes }, async (_, laneId) => {
            const sock = await this._connectTcp(host, port, 8000);
            sock.write(buildHandshake(ROLE_REVERSE_DATA_LANE));
            sock.write(buildDataLaneAuth(session.id, laneId));
            this._handleIncomingDataLane(sock, null, session);
          })
        ).catch(async (err) => {
          if (session.status === 'transferring' && !session.aborted) {
            session.aborted = true;
            session.status = 'error';
            session.error = `反向建立传输通道失败: ${err.message}`;
            session.speedBps = 0;
            this._stopProgressTimer(session);
            this._closeSessionSockets(session);
            await this._cleanupPartialFiles(session);
            this._emitTransfer(session);
          }
        });
      }
      return true;
    } catch (err) {
      session.status = 'error';
      session.error = `准备写入目录失败: ${err.message}`;
      this._emitTransfer(session);
      try {
        session.controlSocket.write(encodeControlMessage({ type: 'REJECT', transferId: session.id, reason: err.message }));
      } catch {
        // ignore
      }
      this._closeSessionSockets(session);
      return false;
    }
  }

  async rejectTransfer(transferId) {
    const session = this.transfers.get(transferId);
    if (!session || session.direction !== 'receive' || session.status !== 'waiting_accept') {
      return false;
    }
    session.status = 'rejected';
    try {
      session.controlSocket.write(encodeControlMessage({ type: 'REJECT', transferId: session.id }));
    } catch {
      // ignore
    }
    this._closeSessionSockets(session);
    this._emitTransfer(session);
    return true;
  }

  _handleIncomingDataLane(socket, leftover, preAuthSession = null) {
    const reader = new StreamReader();
    if (leftover && leftover.length > 0) reader.push(leftover);

    let session = preAuthSession || null;
    let authenticated = Boolean(preAuthSession);
    if (preAuthSession) {
      preAuthSession.dataSockets.add(socket);
    }
    let pumping = false;
    let laneFinished = false;
    let socketClosed = false;
    let pendingHdr = null; // Cached parsed 21B frame header (avoids re-parsing across 64KB TCP segments!)
    let neededBytes = authenticated ? CHUNK_HEADER_SIZE : DATA_LANE_AUTH_SIZE;

    // Pipelined async disk writes per lane — hides NTFS/APFS disk write latency behind TCP reception!
    const MAX_INFLIGHT_WRITES = 4;
    const MAX_INFLIGHT_BYTES = 16 * 1024 * 1024;
    const PAUSE_THRESHOLD = 12 * 1024 * 1024;
    const RESUME_THRESHOLD = 6 * 1024 * 1024;
    const inFlightWrites = new Set();
    let inFlightBytes = 0;

    const failLane = async (errMsg) => {
      if (laneFinished) return;
      laneFinished = true;
      socket.destroy();
      if (session && session.status === 'transferring' && !session.aborted) {
        session.aborted = true;
        session.status = 'error';
        session.error = errMsg;
        session.speedBps = 0;
        this._stopProgressTimer(session);
        this._closeSessionSockets(session);
        await this._cleanupPartialFiles(session);
        this._emitTransfer(session);
      }
    };

    const canAcceptMoreWrites = () =>
      inFlightWrites.size < MAX_INFLIGHT_WRITES && inFlightBytes < MAX_INFLIGHT_BYTES;

    const maybeResumeSocket = () => {
      if (!laneFinished && !socket.destroyed && socket.isPaused()) {
        if (reader.length < RESUME_THRESHOLD && canAcceptMoreWrites()) {
          socket.resume();
        }
      }
    };

    const pump = async () => {
      if (pumping || laneFinished) return;
      pumping = true;

      try {
        // Step 1: Authenticate data lane [16B transferId][1B laneId]
        if (!authenticated) {
          neededBytes = DATA_LANE_AUTH_SIZE;
          if (reader.length < DATA_LANE_AUTH_SIZE) return;
          const auth = reader.consume(DATA_LANE_AUTH_SIZE);
          const transferId = auth.subarray(0, 16).toString('ascii');
          session = this.transfers.get(transferId);
          if (!session || session.direction !== 'receive' || session.status !== 'transferring') {
            socket.destroy();
            laneFinished = true;
            return;
          }
          authenticated = true;
          session.dataSockets.add(socket);
        }

        // Step 2: Continuously parse frames & dispatch pipelined async disk writes
        while (session.status === 'transferring' && !session.aborted && !laneFinished) {
          if (!canAcceptMoreWrites()) {
            if (!socket.destroyed && !socket.isPaused()) socket.pause();
            break;
          }

          // Parse 21-byte frame header ONCE and cache until full payload arrives
          if (!pendingHdr) {
            neededBytes = CHUNK_HEADER_SIZE;
            if (reader.length < CHUNK_HEADER_SIZE) break;

            const hdr = reader.consume(CHUNK_HEADER_SIZE);
            const frameType = hdr[0];

            if (frameType === FRAME_LANE_DONE) {
              laneFinished = true;
              session.dataSockets.delete(socket);
              socket.end();
              if (inFlightWrites.size > 0) {
                await Promise.allSettled(Array.from(inFlightWrites));
              }
              if (session.status === 'transferring' && !session.aborted) {
                session.lanesDone++;
                await this._checkReceiveComplete(session);
              }
              return;
            }

            if (frameType !== FRAME_CHUNK) {
              await failLane(`未知数据帧类型: 0x${frameType.toString(16)}`);
              return;
            }

            const payloadLen = hdr.readUInt32BE(13);
            if (payloadLen > MAX_CHUNK_PAYLOAD) {
              await failLane(`数据块超过上限: ${payloadLen}`);
              return;
            }

            pendingHdr = {
              fileIndex: hdr.readUInt32BE(1),
              offset: Number(hdr.readBigUInt64BE(5)),
              payloadLen,
              expectedCrc: hdr.readUInt32BE(17),
            };
          }

          neededBytes = pendingHdr.payloadLen;
          if (reader.length < neededBytes) {
            if (!socket.destroyed && socket.isPaused() && canAcceptMoreWrites()) {
              socket.resume();
            }
            break;
          }

          const { fileIndex, offset, payloadLen, expectedCrc } = pendingHdr;
          pendingHdr = null;
          neededBytes = CHUNK_HEADER_SIZE;
          const payload = reader.consume(payloadLen);

          // Hardware-speed C++ CRC32 verification before dispatching disk write
          const actualCrc = fastCrc32(payload);
          if (actualCrc !== expectedCrc) {
            await failLane(`数据块 CRC32 校验失败 (file #${fileIndex}, offset ${offset})`);
            return;
          }

          const fileEntry = session.resolvedFiles[fileIndex];
          if (!fileEntry) {
            await failLane(`无效的文件索引: ${fileIndex}`);
            return;
          }

          // Dispatch async disk write into libuv threadpool without blocking next TCP frame!
          inFlightBytes += payloadLen;
          const writeTask = (async () => {
            try {
              await session.writePool.writeAt(fileIndex, fileEntry.fullPath, payload, offset, fileEntry.size);
              if (session.aborted || session.status !== 'transferring') return;

              session.fileBytesWritten[fileIndex] += payloadLen;
              session.bytesDone += payloadLen;

              if (session.fileBytesWritten[fileIndex] >= fileEntry.size) {
                session.filesDone++;
                await session.writePool.closeFile(fileIndex);
                if (fileEntry.mtimeMs > 0 && session.totalFiles <= 500) {
                  const mtimeSec = fileEntry.mtimeMs / 1000;
                  fsp.utimes(fileEntry.fullPath, mtimeSec, mtimeSec).catch(() => {});
                }
              }
            } catch (err) {
              if (!session.aborted && !laneFinished) {
                await failLane(err.message || '写入文件失败');
              }
            } finally {
              inFlightBytes -= payloadLen;
              inFlightWrites.delete(writeTask);
              maybeResumeSocket();
              if (!laneFinished && !pumping && canAcceptMoreWrites()) {
                if (reader.length >= neededBytes) {
                  setImmediate(() => pump());
                } else if (socketClosed && session && session.status === 'transferring' && !session.aborted) {
                  failLane('接收通道提前断开');
                }
              }
            }
          })();

          inFlightWrites.add(writeTask);
        }
      } catch (err) {
        await failLane(err.message || '写入文件失败');
      } finally {
        pumping = false;
        if (!laneFinished) {
          maybeResumeSocket();
          if (canAcceptMoreWrites() && reader.length >= neededBytes) {
            setImmediate(() => pump());
          } else if (
            socketClosed &&
            canAcceptMoreWrites() &&
            reader.length < neededBytes &&
            session &&
            session.status === 'transferring' &&
            !session.aborted
          ) {
            failLane('接收通道提前断开');
          }
        }
      }
    };

    socket.on('data', (chunk) => {
      reader.push(chunk);
      if ((reader.length >= PAUSE_THRESHOLD || !canAcceptMoreWrites()) && !socket.isPaused()) {
        socket.pause();
      }
      pump();
    });

    socket.on('error', (err) => {
      if (!laneFinished) failLane(err.message || '接收通道网络错误');
    });

    socket.on('close', () => {
      socketClosed = true;
      if (!laneFinished && !pumping && canAcceptMoreWrites()) {
        if (reader.length >= neededBytes) {
          pump();
        } else if (session && session.status === 'transferring' && !session.aborted) {
          failLane('接收通道提前断开');
        }
      }
    });

    if (reader.length > 0) {
      pump();
    }
  }

  async _checkReceiveComplete(session) {
    if (session.status !== 'transferring') return;
    if (session.lanesDone < session.lanes) return;

    await session.writePool.closeAll();

    if (session.bytesDone !== session.totalBytes) {
      session.status = 'error';
      session.error = `接收字节数不完整 (${session.bytesDone} / ${session.totalBytes})`;
      this._stopProgressTimer(session);
      this._closeSessionSockets(session);
      this._emitTransfer(session);
      return;
    }

    session.elapsedMs = Math.max(1, Date.now() - (session.startedAt || session.createdAt));
    session.avgSpeedBps = session.totalBytes / (session.elapsedMs / 1000);
    session.speedBps = 0;
    session.etaSeconds = 0;
    session.verified = true;
    session.status = 'completed';

    this._stopProgressTimer(session);
    try {
      session.controlSocket.write(
        encodeControlMessage({
          type: 'COMPLETE',
          transferId: session.id,
          bytesDone: session.bytesDone,
          elapsedMs: session.elapsedMs,
        })
      );
      session.controlSocket.end();
    } catch {
      // ignore
    }
    this._emitTransfer(session);
  }

  // ==================== SENDER FLOW (MULTI-LANE WORK-STEALING) ====================

  async sendToPeer(peer, inputPaths) {
    if (!peer || !peer.ip || !peer.port) {
      throw new Error('请先选择目标设备');
    }
    if (!Array.isArray(inputPaths) || inputPaths.length === 0) {
      throw new Error('没有选择要发送的文件或文件夹');
    }

    const transferId = crypto.randomBytes(8).toString('hex'); // exactly 16 ASCII chars
    const settings = this.getSettings();
    const maxLanes = Math.max(1, Math.min(MAX_LANES, Number(settings.maxLanes) || DEFAULT_LANES));

    const session = {
      id: transferId,
      direction: 'send',
      peer: {
        id: peer.id,
        name: peer.name,
        platform: peer.platform,
        ip: peer.ip,
        ips: Array.isArray(peer.ips) ? peer.ips : [peer.ip],
        port: peer.port,
        discoveryPort: peer.discoveryPort,
      },
      status: 'scanning',
      reverseMode: false,
      title: '正在扫描文件...',
      topLevelNames: [],
      totalFiles: 0,
      totalDirs: 0,
      totalBytes: 0,
      bytesDone: 0,
      filesDone: 0,
      speedBps: 0,
      avgSpeedBps: 0,
      etaSeconds: null,
      lanes: maxLanes,
      controlSocket: null,
      dataSockets: new Set(),
      readPool: new ReadFilePool(24),
      tracker: new SpeedTracker(),
      progressTimer: null,
      createdAt: Date.now(),
      startedAt: null,
      elapsedMs: 0,
      verified: false,
      error: null,
      aborted: false,
    };

    this.transfers.set(transferId, session);
    this._emitTransfer(session);

    // Run asynchronously so UI receives immediate transfer handle
    this._runSendSession(session, inputPaths, maxLanes).catch((err) => {
      if (session.status !== 'cancelled' && session.status !== 'rejected' && session.status !== 'completed') {
        session.status = 'error';
        session.error = err.message || '发送失败';
        session.speedBps = 0;
        this._stopProgressTimer(session);
        this._closeSessionSockets(session);
        session.readPool.closeAll().catch(() => {});
        this._emitTransfer(session);
      }
    });

    return this._serializeTransfer(session);
  }

  async _runSendSession(session, inputPaths, maxLanes) {
    // 1. Scan files & folders
    const scanResult = await scanPaths(inputPaths, {
      skipJunk: true,
      onProgress: ({ files, dirs, totalBytes }) => {
        if (session.aborted) return;
        session.totalFiles = files;
        session.totalDirs = dirs;
        session.totalBytes = totalBytes;
        session.title = `扫描中 (${files} 个文件)...`;
        this._emitTransfer(session);
      },
    });

    if (session.aborted) return;

    if (scanResult.totalFiles === 0 && scanResult.totalDirs === 0) {
      throw new Error('所选路径中不包含有效文件或文件夹');
    }

    const topNames = scanResult.topLevel.map((t) => t.name);
    session.topLevelNames = topNames;
    session.totalFiles = scanResult.totalFiles;
    session.totalDirs = scanResult.totalDirs;
    session.totalBytes = scanResult.totalBytes;
    session.title = this._buildTransferTitle(topNames, scanResult.totalFiles, scanResult.totalDirs);

    // Adaptive chunking for maximum parallelism across small, medium, and giant files:
    // - < 2 MB   : whole file intact (zero slicing overhead, pipelined over warm lanes!)
    // - 2..32 MB : 1 MB chunks (lights up all 8 parallel lanes even on a 6-10 MB file!)
    // - >= 32 MB : 4 MB chunks (minimal syscall overhead, maxes out Wi-Fi 6E / 2.5GbE / NVMe!)
    const tasks = [];
    const fileRemainingBytes = new Float64Array(scanResult.items.length);

    for (const item of scanResult.items) {
      fileRemainingBytes[item.index] = item.size;
      if (item.size === 0) {
        session.filesDone++;
        continue;
      }
      if (item.size >= LARGE_FILE_THRESHOLD) {
        for (let offset = 0; offset < item.size; offset += LARGE_CHUNK_SIZE) {
          const length = Math.min(LARGE_CHUNK_SIZE, item.size - offset);
          tasks.push({
            fileIndex: item.index,
            absPath: item.absPath,
            offset,
            length,
            isLarge: true,
          });
        }
      } else if (item.size >= MEDIUM_FILE_THRESHOLD) {
        for (let offset = 0; offset < item.size; offset += MEDIUM_CHUNK_SIZE) {
          const length = Math.min(MEDIUM_CHUNK_SIZE, item.size - offset);
          tasks.push({
            fileIndex: item.index,
            absPath: item.absPath,
            offset,
            length,
            isLarge: true,
          });
        }
      } else {
        tasks.push({
          fileIndex: item.index,
          absPath: item.absPath,
          offset: 0,
          length: item.size,
          isLarge: false,
        });
      }
    }

    // Optimal lane count: avoid spawning unused TCP connections for tiny transfers
    const effectiveLanes =
      tasks.length === 0 ? 1 : Math.max(1, Math.min(maxLanes, tasks.length));
    session.lanes = effectiveLanes;
    session.status = 'waiting_accept';
    this._emitTransfer(session);

    // 2. Open Control TCP channel (Direct with Smart Route Cache + Firewall-Proof Reverse-Connect)
    const { socket: controlSocket, leftover: controlLeftover, activeDirectIp } =
      await this._openControlChannel(session);

    if (session.aborted) {
      controlSocket.destroy();
      return;
    }
    session.controlSocket = controlSocket;

    let resolveAccept;
    let rejectAccept;
    const acceptPromise = new Promise((res, rej) => {
      resolveAccept = res;
      rejectAccept = rej;
    });
    acceptPromise.catch(() => {});

    let resolveComplete;
    let rejectComplete;
    const completePromise = new Promise((res, rej) => {
      resolveComplete = res;
      rejectComplete = rej;
    });
    completePromise.catch(() => {});

    // Pre-register reverse data lane collector BEFORE sending OFFER so fast reverse connections
    // arriving right after ACCEPT never race!
    let reverseLanesPromise = null;
    if (session.reverseMode) {
      reverseLanesPromise = new Promise((resolve, reject) => {
        this.pendingReverseLanes.set(session.id, {
          expected: effectiveLanes,
          sockets: [],
          resolve,
          reject,
          timer: null,
        });
      });
      reverseLanesPromise.catch(() => {});
    }

    const cleanupReverseWaiters = () => {
      const rw = this.pendingReverseLanes.get(session.id);
      if (rw) {
        if (rw.timer) clearTimeout(rw.timer);
        this.pendingReverseLanes.delete(session.id);
        for (const s of rw.sockets) {
          try { s.destroy(); } catch { /* ignore */ }
        }
      }
    };

    attachControlReader(
      controlSocket,
      controlLeftover,
      (msg) => {
        if (!msg) return;
        if (msg.type === 'ACCEPT') {
          resolveAccept(msg);
        } else if (msg.type === 'REJECT') {
          cleanupReverseWaiters();
          session.status = 'rejected';
          this._emitTransfer(session);
          rejectAccept(new Error(msg.reason || '对方拒绝了接收'));
        } else if (msg.type === 'CANCEL') {
          cleanupReverseWaiters();
          session.aborted = true;
          session.status = 'cancelled';
          session.speedBps = 0;
          this._stopProgressTimer(session);
          this._closeSessionSockets(session);
          this._emitTransfer(session);
          const err = new Error('对方取消了传输');
          rejectAccept(err);
          rejectComplete(err);
        } else if (msg.type === 'COMPLETE') {
          resolveComplete(msg);
        }
      },
      (err) => {
        cleanupReverseWaiters();
        rejectAccept(err);
        rejectComplete(err);
      }
    );

    controlSocket.on('error', (err) => {
      cleanupReverseWaiters();
      rejectAccept(err);
      rejectComplete(err);
    });

    controlSocket.on('close', () => {
      const err = new Error('与对方设备的连接已断开');
      rejectAccept(err);
      rejectComplete(err);
    });

    const localInfo = this.getLocalInfo();
    if (!session.reverseMode) {
      controlSocket.write(buildHandshake(ROLE_CONTROL));
    }
    controlSocket.write(
      encodeControlMessage({
        type: 'OFFER',
        transferId: session.id,
        lanes: effectiveLanes,
        sender: {
          id: localInfo.id,
          name: localInfo.name,
          platform: localInfo.platform,
          ip: localInfo.primaryIp,
        },
        manifest: {
          totalBytes: scanResult.totalBytes,
          totalFiles: scanResult.totalFiles,
          totalDirs: scanResult.totalDirs,
          topLevel: scanResult.topLevel,
          dirs: scanResult.dirs,
          files: scanResult.items.map((it) => ({
            relPath: it.relPath,
            size: it.size,
            mtimeMs: it.mtimeMs,
          })),
        },
      })
    );

    const acceptMsg = await acceptPromise;
    if (session.aborted) {
      cleanupReverseWaiters();
      return;
    }

    const negotiatedLanes = Math.max(1, Math.min(effectiveLanes, Number(acceptMsg.lanes) || effectiveLanes));
    session.lanes = negotiatedLanes;
    session.status = 'transferring';
    session.startedAt = Date.now();
    session.tracker.reset();
    this._startProgressTimer(session);
    this._emitTransfer(session);

    // 3. Establish parallel data lanes (either direct outbound OR reverse inbound!)
    let laneSockets;
    if (session.reverseMode) {
      const waiter = this.pendingReverseLanes.get(session.id);
      if (waiter) {
        waiter.expected = negotiatedLanes;
        if (waiter.sockets.length >= waiter.expected) {
          this.pendingReverseLanes.delete(session.id);
          waiter.resolve(waiter.sockets);
        } else {
          waiter.timer = setTimeout(() => {
            cleanupReverseWaiters();
            waiter.reject(new Error('等待对端反向建立数据通道超时'));
          }, 12000);
        }
      }
      laneSockets = await reverseLanesPromise;
      for (const sock of laneSockets) {
        session.dataSockets.add(sock);
      }
    } else {
      laneSockets = await Promise.all(
        Array.from({ length: negotiatedLanes }, async (_, laneId) => {
          const sock = await this._connectTcp(activeDirectIp, session.peer.port, 8000);
          session.dataSockets.add(sock);
          sock.write(buildHandshake(ROLE_DATA_LANE));
          sock.write(buildDataLaneAuth(session.id, laneId));
          return sock;
        })
      );
    }

    if (session.aborted) {
      this._closeSessionSockets(session);
      return;
    }

    // 4. Parallel dynamic work-stealing workers with DOUBLE-BUFFERED READ-AHEAD PREFETCH!
    //    While chunk N flushes over TCP, chunk N+1 is simultaneously read from SSD into RAM.
    let nextTaskIdx = 0;

    const claimAndPrefetch = () => {
      if (session.aborted) return null;
      const idx = nextTaskIdx++;
      if (idx >= tasks.length) return null;
      const task = tasks[idx];
      const readPromise = task.isLarge
        ? session.readPool.readChunk(task.absPath, task.offset, task.length)
        : fsp.readFile(task.absPath);
      return { task, readPromise };
    };

    const runLaneWorker = async (sock) => {
      let current = claimAndPrefetch();

      while (current && !session.aborted) {
        // Kick off reading the NEXT chunk in parallel before awaiting TCP drain!
        const nextPrefetch = claimAndPrefetch();
        let payload;
        try {
          payload = await current.readPromise;
        } catch (err) {
          if (nextPrefetch) nextPrefetch.readPromise.catch(() => {});
          throw err;
        }

        if (session.aborted) {
          if (nextPrefetch) nextPrefetch.readPromise.catch(() => {});
          return;
        }

        if (payload.length !== current.task.length) {
          if (nextPrefetch) nextPrefetch.readPromise.catch(() => {});
          throw new Error('源文件在传输过程中发生大小变化，请重试');
        }

        const crc = fastCrc32(payload);
        const hdr = buildChunkHeader(current.task.fileIndex, current.task.offset, payload.length, crc);

        try {
          await writeSocketWithBackpressure(sock, hdr, payload);
        } catch (err) {
          if (nextPrefetch) nextPrefetch.readPromise.catch(() => {});
          throw err;
        }

        session.bytesDone += payload.length;
        fileRemainingBytes[current.task.fileIndex] -= payload.length;
        if (fileRemainingBytes[current.task.fileIndex] <= 0) {
          session.filesDone++;
        }

        current = nextPrefetch;
      }

      if (current) {
        current.readPromise.catch(() => {});
      }

      if (!session.aborted) {
        await writeSocketWithBackpressure(sock, buildLaneDoneFrame(), null);
        sock.end();
      }
    };

    try {
      await Promise.all(laneSockets.map((sock) => runLaneWorker(sock)));
      await session.readPool.closeAll();

      if (session.aborted) return;

      // Wait for receiver's verified COMPLETE ACK over control channel
      const completeAck = await completePromise;

      session.elapsedMs = Math.max(
        1,
        Number(completeAck?.elapsedMs) || Date.now() - (session.startedAt || session.createdAt)
      );
      session.avgSpeedBps = session.totalBytes / (session.elapsedMs / 1000);
      session.speedBps = 0;
      session.etaSeconds = 0;
      session.verified = true;
      session.status = 'completed';
      this._stopProgressTimer(session);
      this._closeSessionSockets(session);
      this._emitTransfer(session);
    } catch (err) {
      await session.readPool.closeAll().catch(() => {});
      // Give the control channel a brief moment to deliver an in-flight CANCEL/ERROR frame
      // before reporting a peer-reset data lane (ECONNRESET/EPIPE) as an error.
      if (!session.aborted && session.controlSocket && !session.controlSocket.destroyed) {
        await new Promise((r) => setTimeout(r, 40));
      }
      if (session.aborted || session.status === 'cancelled' || session.status === 'rejected') {
        return;
      }
      throw err;
    }
  }

  async _cleanupPartialFiles(session) {
    if (!session || session.direction !== 'receive') return;
    if (session._partialCleanupPromise) return session._partialCleanupPromise;

    session._partialCleanupPromise = (async () => {
      if (session.writePool) {
        await session.writePool.abortAndCloseAll().catch(() => {});
      }
      const saveDir = session.savePath ? path.resolve(session.savePath) : null;
      const targets = Array.isArray(session.createdTopPaths) ? session.createdTopPaths : [];
      if (!saveDir || targets.length === 0) return;

      let removedAny = false;
      for (const p of targets) {
        try {
          const absTarget = path.resolve(p);
          const rel = path.relative(saveDir, absTarget);
          if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
          await fsp.rm(absTarget, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
          removedAny = true;
        } catch {
          // ignore best-effort cleanup errors
        }
      }
      if (removedAny) {
        session.cleanedUp = true;
      }
    })();

    return session._partialCleanupPromise;
  }

  async cancelTransfer(transferId) {
    const session = this.transfers.get(transferId);
    if (!session) return false;
    if (session.status === 'completed' || session.status === 'cancelled' || session.status === 'rejected') {
      return false;
    }

    session.aborted = true;
    session.status = 'cancelled';
    session.speedBps = 0;
    this._stopProgressTimer(session);

    // Abort any pending reverse-connect waiters immediately
    const revCtrl = this.pendingReverseControl.get(transferId);
    if (revCtrl) {
      clearTimeout(revCtrl.timer);
      this.pendingReverseControl.delete(transferId);
      revCtrl.reject(new Error('已取消传输'));
    }
    const revLanes = this.pendingReverseLanes.get(transferId);
    if (revLanes) {
      if (revLanes.timer) clearTimeout(revLanes.timer);
      this.pendingReverseLanes.delete(transferId);
      for (const s of revLanes.sockets) {
        try { s.destroy(); } catch { /* ignore */ }
      }
      revLanes.reject(new Error('已取消传输'));
    }

    // Flush CANCEL cleanly over controlSocket FIRST before resetting data lanes so the peer sees CANCEL cleanly
    const ctrl = session.controlSocket;
    session.controlSocket = null;
    if (ctrl && !ctrl.destroyed) {
      try {
        ctrl.end(encodeControlMessage({ type: 'CANCEL', transferId: session.id }));
        const killTimer = setTimeout(() => {
          try { ctrl.destroy(); } catch { /* ignore */ }
        }, 250);
        if (killTimer.unref) killTimer.unref();
      } catch {
        try { ctrl.destroy(); } catch { /* ignore */ }
      }
    }

    // Halt all data lane traffic immediately
    for (const sock of session.dataSockets) {
      try { sock.destroy(); } catch { /* ignore */ }
    }
    session.dataSockets.clear();

    if (session.direction === 'receive') {
      await this._cleanupPartialFiles(session);
    } else if (session.readPool) {
      await session.readPool.closeAll().catch(() => {});
    }

    this._emitTransfer(session);
    return true;
  }

  clearFinished() {
    for (const [id, session] of this.transfers.entries()) {
      if (['completed', 'rejected', 'cancelled', 'error'].includes(session.status)) {
        this.transfers.delete(id);
      }
    }
    this.emit('transfers-cleared');
  }

  _connectTcp(host, port, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      const sock = net.createConnection({
        host,
        port,
        highWaterMark: SOCKET_HWM,
        noDelay: true,
      });

      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error(`连接 ${host}:${port} 超时`));
      }, timeoutMs);

      sock.once('connect', () => {
        clearTimeout(timer);
        sock.setNoDelay(true);
        sock.setKeepAlive(true, 10000);
        resolve(sock);
      });

      sock.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  _startProgressTimer(session) {
    this._stopProgressTimer(session);
    session.progressTimer = setInterval(() => {
      if (session.status !== 'transferring') {
        this._stopProgressTimer(session);
        return;
      }
      session.tracker.record(session.bytesDone);
      const speed = session.tracker.getInstantSpeed(session.bytesDone);
      session.speedBps = speed;
      session.avgSpeedBps = session.tracker.getAverageSpeed(session.bytesDone);
      const remaining = Math.max(0, session.totalBytes - session.bytesDone);
      session.etaSeconds = speed > 1024 ? Math.ceil(remaining / speed) : null;
      this._emitTransfer(session);
    }, 120);
  }

  _stopProgressTimer(session) {
    if (session.progressTimer) {
      clearInterval(session.progressTimer);
      session.progressTimer = null;
    }
  }

  _closeSessionSockets(session) {
    for (const sock of session.dataSockets) {
      try {
        sock.destroy();
      } catch {
        // ignore
      }
    }
    session.dataSockets.clear();
    if (session.controlSocket) {
      try {
        session.controlSocket.destroy();
      } catch {
        // ignore
      }
    }
  }

  /**
   * Shared firewall-proof control channel connector (Direct + Smart Route Cache + ROLE_SIGNAL Reverse-Connect).
   * Used by both file/folder transfers and instant text/code transfers.
   */
  async _openControlChannel(session) {
    let controlSocket = null;
    let controlLeftover = null;
    let directError = null;
    let activeDirectIp = session.peer.ip;

    const cachedRoute = this.peerRouteCache.get(session.peer.id);
    const preferReverseNow =
      cachedRoute &&
      cachedRoute.mode === 'reverse' &&
      cachedRoute.ip === session.peer.ip &&
      cachedRoute.expiresAt > Date.now() &&
      this.signalSockets.has(session.peer.id);

    const tryDirectConnect = async () => {
      const candidateIps = Array.from(
        new Set([session.peer.ip, ...(session.peer.ips || [])].filter(Boolean))
      );
      for (let i = 0; i < candidateIps.length; i++) {
        const candidateIp = candidateIps[i];
        if (session.aborted) return false;
        try {
          controlSocket = await this._connectTcp(candidateIp, session.peer.port, i === 0 ? 1500 : 900);
          activeDirectIp = candidateIp;
          session.peer.ip = candidateIp;
          this.peerRouteCache.set(session.peer.id, {
            mode: 'direct',
            ip: candidateIp,
            expiresAt: Date.now() + 5 * 60 * 1000,
          });
          return true;
        } catch (err) {
          if (!directError) directError = err;
        }
      }
      return false;
    };

    const tryReverseConnect = async () => {
      const canReverse =
        this.signalSockets.has(session.peer.id) || typeof this.requestReverseConnect === 'function';
      if (!canReverse || session.aborted) return false;

      const revResult = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pendingReverseControl.delete(session.id);
          reject(new Error('反向穿透超时'));
        }, 7000);
        this.pendingReverseControl.set(session.id, { resolve, reject, timer });

        this._sendSignalReverseConnect(session.peer.id, session.id);
        if (typeof this.requestReverseConnect === 'function') {
          this.requestReverseConnect(session.peer, session.id);
        }
      });

      controlSocket = revResult.socket;
      controlLeftover = revResult.leftover;
      session.reverseMode = true;
      this.peerRouteCache.set(session.peer.id, {
        mode: 'reverse',
        ip: session.peer.ip,
        expiresAt: Date.now() + 5 * 60 * 1000,
      });
      if (!session._silent) {
        this._emitTransfer(session);
      }
      return true;
    };

    if (preferReverseNow) {
      try {
        await tryReverseConnect();
      } catch {
        this.peerRouteCache.delete(session.peer.id);
        await tryDirectConnect();
      }
    } else {
      const directOk = await tryDirectConnect();
      if (!directOk && !session.aborted) {
        try {
          await tryReverseConnect();
        } catch {
          if (session.aborted) return { socket: null, leftover: null, activeDirectIp };
          const hostHint = `${session.peer.ip}:${session.peer.port}`;
          throw new Error(
            `连接 ${hostHint} 超时（请确认两端均为最新版 WarpDrop，或在 Windows 设置中点击「一键放行防火墙」）`
          );
        }
      }
    }

    if (!controlSocket) {
      throw directError || new Error(`无法连接到 ${session.peer.ip}:${session.peer.port}`);
    }

    return { socket: controlSocket, leftover: controlLeftover, activeDirectIp };
  }

  /**
   * Sends an encrypted chat packet (CHAT_PACKET or CHAT_KEY_HELLO) over the shared
   * firewall-proof control channel (Direct + Smart Route Cache + ROLE_SIGNAL Reverse-Connect).
   */
  async sendChatPacket(peer, packet) {
    if (!peer || !peer.ip || !peer.port) {
      throw new Error('目标设备地址无效');
    }
    const packetSession = {
      id: crypto.randomBytes(8).toString('hex'),
      _silent: true,
      peer: {
        id: peer.id,
        name: peer.name,
        platform: peer.platform,
        ip: peer.ip,
        ips: Array.isArray(peer.ips) ? peer.ips : [peer.ip],
        port: peer.port,
        discoveryPort: peer.discoveryPort,
      },
      reverseMode: false,
      aborted: false,
      controlSocket: null,
      dataSockets: new Set(),
    };

    const { socket: controlSocket, leftover: controlLeftover } =
      await this._openControlChannel(packetSession);

    if (!controlSocket) {
      throw new Error(`无法连接到 ${peer.ip}:${peer.port}`);
    }
    packetSession.controlSocket = controlSocket;

    try {
      const ackPromise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('等待对端加密聊天确认超时')), 10000);
        const finish = (err, val) => {
          clearTimeout(timer);
          if (err) reject(err);
          else resolve(val);
        };
        attachControlReader(
          controlSocket,
          controlLeftover,
          (msg) => {
            if (!msg) return;
            if (msg.type === 'CHAT_ACK') {
              if (msg.ok === false) {
                finish(new Error(msg.reason || '对端拒收聊天消息'));
              } else {
                finish(null, msg);
              }
            }
          },
          (err) => finish(err)
        );
        controlSocket.once('error', (err) => finish(err));
        controlSocket.once('close', () =>
          finish(new Error('连接提前关闭（请确认对端已升级至 WarpDrop v2.0）'))
        );
      });

      if (!packetSession.reverseMode) {
        controlSocket.write(buildHandshake(ROLE_CONTROL));
      }
      controlSocket.write(encodeControlMessage(packet));

      const ack = await ackPromise;
      return { ...ack, reverseMode: packetSession.reverseMode };
    } finally {
      this._closeSessionSockets(packetSession);
    }
  }

  /**
   * Instant cross-device text/code snippet transfer (Markdown, SQL, JSON, YAML, Shell, Code, URL, Plain Text).
   * Reuses direct + firewall-proof ROLE_SIGNAL Reverse-Connect + CRC32 integrity verification.
   */
  async sendTextToPeer(peer, text, options = {}) {
    if (!peer || !peer.ip || !peer.port) {
      throw new Error('请先选择目标设备');
    }
    if (typeof text !== 'string' || !text.trim()) {
      throw new Error('发送的文本内容不能为空');
    }
    const textBuf = Buffer.from(text, 'utf8');
    if (textBuf.length > 16 * 1024 * 1024) {
      throw new Error('单次文本内容不能超过 16 MB（超大文本建议保存为文件发送）');
    }

    const transferId = crypto.randomBytes(8).toString('hex');
    const format = String(options.format || 'auto');
    const title =
      typeof options.title === 'string' && options.title.trim()
        ? options.title.trim().slice(0, 80)
        : this._buildTextTitle(text);

    const session = {
      id: transferId,
      kind: 'text',
      direction: 'send',
      peer: {
        id: peer.id,
        name: peer.name,
        platform: peer.platform,
        ip: peer.ip,
        ips: Array.isArray(peer.ips) ? peer.ips : [peer.ip],
        port: peer.port,
        discoveryPort: peer.discoveryPort,
      },
      status: 'transferring',
      title,
      text,
      textFormat: format,
      topLevelNames: [],
      totalFiles: 1,
      totalDirs: 0,
      totalBytes: textBuf.length,
      bytesDone: 0,
      filesDone: 0,
      speedBps: 0,
      avgSpeedBps: 0,
      etaSeconds: 0,
      lanes: 1,
      reverseMode: false,
      controlSocket: null,
      dataSockets: new Set(),
      createdAt: Date.now(),
      startedAt: Date.now(),
      elapsedMs: 0,
      verified: false,
      aborted: false,
      cleanedUp: false,
      error: null,
    };

    this.transfers.set(transferId, session);
    this._emitTransfer(session);

    try {
      const { socket: controlSocket, leftover: controlLeftover } =
        await this._openControlChannel(session);

      if (session.aborted || !controlSocket) {
        if (controlSocket) controlSocket.destroy();
        return this._serializeTransfer(session);
      }
      session.controlSocket = controlSocket;

      const ackPromise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('等待对端文本确认超时')), 8000);
        const finish = (err, val) => {
          clearTimeout(timer);
          if (err) reject(err);
          else resolve(val);
        };
        attachControlReader(
          controlSocket,
          controlLeftover,
          (msg) => {
            if (!msg) return;
            if (msg.type === 'TEXT_ACK') finish(null, msg);
            else if (msg.type === 'TEXT_ERR') finish(new Error(msg.reason || '对端拒收文本'));
          },
          (err) => finish(err)
        );
        controlSocket.once('error', (err) => finish(err));
        controlSocket.once('close', () => finish(new Error('连接意外关闭（请确认对端已升级至 WarpDrop v1.5+）')));
      });

      const localInfo = this.getLocalInfo();
      if (!session.reverseMode) {
        controlSocket.write(buildHandshake(ROLE_CONTROL));
      }
      controlSocket.write(
        encodeControlMessage({
          type: 'TEXT_MESSAGE',
          transferId: session.id,
          format,
          title,
          text,
          crc32: fastCrc32(textBuf),
          sender: {
            id: localInfo.id,
            name: localInfo.name,
            platform: localInfo.platform,
            ip: localInfo.primaryIp,
          },
        })
      );

      await ackPromise;

      session.bytesDone = textBuf.length;
      session.filesDone = 1;
      session.elapsedMs = Math.max(1, Date.now() - session.startedAt);
      session.avgSpeedBps = textBuf.length / (session.elapsedMs / 1000);
      session.verified = true;
      session.status = 'completed';
      this._closeSessionSockets(session);
      this._emitTransfer(session);
      return this._serializeTransfer(session);
    } catch (err) {
      if (session.status !== 'cancelled') {
        session.status = 'error';
        session.error = err.message || '发送文本失败';
        this._closeSessionSockets(session);
        this._emitTransfer(session);
      }
      throw err;
    }
  }

  _buildTextTitle(text) {
    const firstLine = String(text || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0);
    if (!firstLine) return '文本片段';
    return firstLine.length > 48 ? `${firstLine.slice(0, 48)}…` : firstLine;
  }

  _buildTransferTitle(topNames, totalFiles, totalDirs) {
    if (topNames.length === 1) {
      if (totalDirs > 0) {
        return `${topNames[0]}（${totalFiles} 个文件）`;
      }
      return topNames[0];
    }
    if (topNames.length > 1) {
      return `${topNames[0]} 等 ${topNames.length} 项（${totalFiles} 个文件）`;
    }
    return `${totalFiles} 个文件`;
  }
}

module.exports = {
  TransferEngine,
};
