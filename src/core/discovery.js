'use strict';

const dgram = require('dgram');
const net = require('net');
const EventEmitter = require('events');
const {
  DEFAULT_DISCOVERY_PORT,
  DEFAULT_TRANSFER_PORT,
  MULTICAST_ADDR,
  ROLE_PROBE,
  buildHandshake,
  StreamReader,
} = require('./protocol');
const { getLocalInterfaces, pickBestPeerIp, intToIp, ipToInt } = require('./utils');

const BEACON_MAGIC = 'WARPDROP_V1';
const HEARTBEAT_INTERVAL_MS = 2000;
const PEER_TTL_MS = 9500;

class DiscoveryService extends EventEmitter {
  constructor(options) {
    super();
    this.id = options.id;
    this.name = options.name;
    this.platform = options.platform || process.platform;
    this.arch = options.arch || process.arch;
    this.version = options.version || '2.0.0';
    this.chatPubKey = options.chatPubKey || '';
    this.transferPort = options.transferPort || DEFAULT_TRANSFER_PORT;
    this.discoveryPort = options.discoveryPort || DEFAULT_DISCOVERY_PORT;

    this.socket = null;
    this.boundDiscoveryPort = this.discoveryPort;
    this.peers = new Map(); // id -> peer object
    this.manualTargets = new Map(); // "ip:port" -> { host, port }
    this.joinedMulticastIfaces = new Set();
    this.pendingReversePeers = new Map(); // peerId/ip -> { transferId, expiresAt }

    this._heartbeatTimer = null;
    this._sweepTimer = null;
    this._started = false;
  }

  getLocalInfo() {
    const ifaces = getLocalInterfaces();
    const lanIfaces = ifaces.filter((i) => !i.isVirtual);
    const preferred = lanIfaces.length > 0 ? lanIfaces : ifaces;
    return {
      id: this.id,
      name: this.name,
      platform: this.platform,
      arch: this.arch,
      port: this.transferPort,
      ips: preferred.map((i) => i.address),
      allIps: ifaces.map((i) => i.address),
      primaryIp: preferred[0]?.address || '127.0.0.1',
      version: this.version,
      chatPubKey: this.chatPubKey || '',
    };
  }

  updateChatPubKey(pubKeyB64) {
    if (!pubKeyB64 || typeof pubKeyB64 !== 'string') return;
    this.chatPubKey = pubKeyB64;
    if (this._started) {
      this.broadcastBeacon('HELLO');
    }
  }

  updateDeviceName(name) {
    if (!name || typeof name !== 'string') return;
    this.name = name.trim().slice(0, 48) || this.name;
    if (this._started) {
      this.broadcastBeacon('HELLO');
    }
  }

  updateTransferPort(port) {
    this.transferPort = port;
    if (this._started) {
      this.broadcastBeacon('HELLO');
    }
  }

  async start() {
    if (this._started) return;
    this._started = true;

    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.socket = sock;

    sock.on('error', (err) => {
      this.emit('warning', `UDP discovery warning: ${err.message}`);
    });

    sock.on('message', (msg, rinfo) => {
      this._handleDatagram(msg, rinfo);
    });

    await new Promise((resolve) => {
      const onListen = () => {
        sock.off('error', onBindErr);
        try {
          sock.setBroadcast(true);
          sock.setMulticastTTL(2);
          sock.setMulticastLoopback(false);
        } catch {
          // Ignore platform socket option quirks
        }
        this.boundDiscoveryPort = sock.address().port;
        this._joinMulticastGroups();
        resolve();
      };
      const onBindErr = () => {
        // Fallback: bind to ephemeral port so we can still broadcast & receive unicast replies
        sock.off('listening', onListen);
        sock.bind(0, '0.0.0.0', () => {
          try {
            sock.setBroadcast(true);
          } catch {
            // ignore
          }
          this.boundDiscoveryPort = sock.address().port;
          resolve();
        });
      };
      sock.once('listening', onListen);
      sock.once('error', onBindErr);
      sock.bind(this.discoveryPort, '0.0.0.0');
    });

    // Send rapid initial discovery burst so peers appear immediately
    this.broadcastBeacon('HELLO');
    setTimeout(() => {
      if (this._started) this.broadcastBeacon('HELLO');
    }, 350);

    this._heartbeatTimer = setInterval(() => {
      this.broadcastBeacon('HELLO');
    }, HEARTBEAT_INTERVAL_MS);

    this._sweepTimer = setInterval(() => {
      this._sweepExpiredPeers();
    }, 2000);
  }

  _joinMulticastGroups() {
    if (!this.socket) return;
    const ifaces = getLocalInterfaces();
    for (const iface of ifaces) {
      if (iface.isVirtual) continue;
      if (this.joinedMulticastIfaces.has(iface.address)) continue;
      try {
        this.socket.addMembership(MULTICAST_ADDR, iface.address);
        this.joinedMulticastIfaces.add(iface.address);
      } catch {
        // Some interfaces reject multicast membership; directed broadcast still works
      }
    }
    if (this.joinedMulticastIfaces.size === 0) {
      try {
        this.socket.addMembership(MULTICAST_ADDR);
      } catch {
        // ignore
      }
    }
  }

  _buildBeaconBuffer(type) {
    const info = this.getLocalInfo();
    const payload = {
      magic: BEACON_MAGIC,
      type,
      id: info.id,
      name: info.name,
      platform: info.platform,
      arch: info.arch,
      port: info.port,
      ips: info.ips,
      version: info.version,
      chatPubKey: info.chatPubKey || '',
      ts: Date.now(),
    };
    return Buffer.from(JSON.stringify(payload), 'utf8');
  }

  broadcastBeacon(type = 'HELLO') {
    if (!this.socket || !this._started) return;
    const buf = this._buildBeaconBuffer(type);
    const ifaces = getLocalInterfaces();

    const targets = new Set();
    // 1. Directed subnet broadcast for every active interface (crucial on Windows with virtual adapters!)
    for (const iface of ifaces) {
      if (iface.broadcast) {
        targets.add(iface.broadcast);
      }
    }
    // 2. Global broadcast + Multicast group
    targets.add('255.255.255.255');
    targets.add(MULTICAST_ADDR);

    // 3. Direct unicast keep-alive to known peers (survives flaky Wi-Fi multicast/broadcast)
    for (const peer of this.peers.values()) {
      if (peer.ip) targets.add(peer.ip);
    }
    for (const m of this.manualTargets.values()) {
      if (m.host) targets.add(m.host);
    }

    for (const addr of targets) {
      try {
        this.socket.send(buf, 0, buf.length, this.discoveryPort, addr, () => {});
      } catch {
        // Ignore transient ENETUNREACH / EHOSTUNREACH on sleeping interfaces
      }
    }
  }

  /**
   * Sends a UDP reverse-connect trigger to a peer whose inbound TCP port may be blocked by a firewall.
   * The peer then opens an outbound TCP connection back to our listening transferPort.
   */
  sendReverseConnectRequest(peerOrIp, transferId) {
    if (!this.socket || !this._started || !peerOrIp) return;
    const peer = typeof peerOrIp === 'string' ? { ip: peerOrIp } : peerOrIp;
    const targetIp = peer.ip;
    const targetPort = peer.discoveryPort || this.discoveryPort;
    if (!targetIp) return;

    const info = this.getLocalInfo();
    const packet = Buffer.from(
      JSON.stringify({
        magic: BEACON_MAGIC,
        type: 'REV_CONNECT',
        id: info.id,
        targetId: peer.id || '',
        transferId,
        requesterPort: info.port,
        requesterIps: info.ips,
        ts: Date.now(),
      }),
      'utf8'
    );

    // Also cache briefly so if the peer sends a HELLO heartbeat under a strict stateful firewall,
    // we immediately reply with REV_CONNECT inside its outbound reply hole.
    const key = peer.id || targetIp;
    this.pendingReversePeers.set(key, { packet, expiresAt: Date.now() + 8000 });

    // Send over unicast + directed subnet broadcast + global broadcast + multicast
    // so whichever UDP path the peer originally used to discover us delivers REV_CONNECT too!
    const targets = new Set([targetIp, '255.255.255.255', MULTICAST_ADDR]);
    for (const iface of getLocalInterfaces()) {
      if (iface.broadcast) targets.add(iface.broadcast);
    }

    const sendOnce = () => {
      if (!this.socket || !this._started) return;
      for (const addr of targets) {
        try {
          this.socket.send(packet, 0, packet.length, this.discoveryPort, addr, () => {});
          if (addr === targetIp && targetPort !== this.discoveryPort) {
            this.socket.send(packet, 0, packet.length, targetPort, addr, () => {});
          }
        } catch {
          // ignore transient errors
        }
      }
    };
    sendOnce();
    const t1 = setTimeout(sendOnce, 300);
    const t2 = setTimeout(sendOnce, 800);
    if (t1.unref) t1.unref();
    if (t2.unref) t2.unref();
  }

  refresh() {
    if (!this._started) return;
    this._joinMulticastGroups();
    this.broadcastBeacon('HELLO');

    // Re-probe any manually connected peers over TCP so they stay fresh even if UDP is blocked
    for (const m of this.manualTargets.values()) {
      this.probeHost(m.host, m.port, 800).catch(() => {});
    }
  }

  _handleDatagram(msg, rinfo) {
    if (!msg || msg.length > 4096) return;
    let data;
    try {
      data = JSON.parse(msg.toString('utf8'));
    } catch {
      return;
    }

    if (!data || data.magic !== BEACON_MAGIC || !data.id) return;
    if (data.id === this.id) return; // ignore our own broadcasts

    if (data.type === 'BYE') {
      if (this.peers.delete(data.id)) {
        this._emitPeersChanged();
      }
      return;
    }

    if (data.type === 'REV_CONNECT') {
      if (data.targetId && data.targetId !== this.id) return;
      if (data.transferId && data.requesterPort) {
        const localIfaces = getLocalInterfaces();
        const requesterIp = pickBestPeerIp(data.requesterIps, rinfo.address, localIfaces);
        this.emit('reverse-connect-request', {
          transferId: String(data.transferId),
          requesterId: String(data.id),
          host: requesterIp,
          port: Number(data.requesterPort),
        });
      }
      return;
    }

    if (data.type !== 'HELLO' && data.type !== 'REPLY') return;

    const localIfaces = getLocalInterfaces();
    const bestIp = pickBestPeerIp(data.ips, rinfo.address, localIfaces);
    const now = Date.now();
    const existing = this.peers.get(data.id);

    const peer = {
      id: String(data.id),
      name: String(data.name || bestIp).slice(0, 64),
      platform: String(data.platform || 'unknown'),
      arch: String(data.arch || ''),
      ip: bestIp,
      ips: Array.isArray(data.ips) ? data.ips : [bestIp],
      port: Number(data.port) || DEFAULT_TRANSFER_PORT,
      discoveryPort: rinfo.port || this.discoveryPort,
      version: String(data.version || '1.0.0'),
      chatPubKey: String(data.chatPubKey || existing?.chatPubKey || ''),
      lastSeen: now,
      source: existing?.source === 'manual' ? 'manual' : 'lan',
      latencyMs: existing?.latencyMs ?? null,
    };

    const changed =
      !existing ||
      existing.name !== peer.name ||
      existing.ip !== peer.ip ||
      existing.port !== peer.port ||
      existing.platform !== peer.platform ||
      existing.chatPubKey !== peer.chatPubKey;

    this.peers.set(peer.id, peer);

    // Reply immediately via unicast when receiving HELLO so peer discovery completes in < 50ms
    if (data.type === 'HELLO' && this.socket) {
      const reply = this._buildBeaconBuffer('REPLY');
      try {
        this.socket.send(reply, 0, reply.length, rinfo.port || this.discoveryPort, rinfo.address, () => {});
      } catch {
        // ignore
      }
      // If a reverse-connect transfer is waiting on this peer, echo REV_CONNECT inside its reply hole
      const pending = this.pendingReversePeers.get(peer.id) || this.pendingReversePeers.get(rinfo.address);
      if (pending) {
        if (Date.now() < pending.expiresAt) {
          try {
            this.socket.send(pending.packet, 0, pending.packet.length, rinfo.port || this.discoveryPort, rinfo.address, () => {});
          } catch {
            // ignore
          }
        } else {
          this.pendingReversePeers.delete(peer.id);
          this.pendingReversePeers.delete(rinfo.address);
        }
      }
    }

    if (changed) {
      this._emitPeersChanged();
    }
  }

  _sweepExpiredPeers() {
    const now = Date.now();
    let removed = false;
    for (const [id, peer] of this.peers.entries()) {
      const ttl = peer.source === 'manual' ? PEER_TTL_MS * 3 : PEER_TTL_MS;
      if (now - peer.lastSeen > ttl) {
        this.peers.delete(id);
        removed = true;
      }
    }
    if (removed) {
      this._emitPeersChanged();
    }
  }

  /**
   * Direct TCP probe to a host:port — works even when Wi-Fi routers block UDP broadcast/multicast!
   */
  probeHost(host, port = DEFAULT_TRANSFER_PORT, timeoutMs = 1000, markManual = false) {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const socket = net.createConnection({ host, port });
      socket.setNoDelay(true);

      let settled = false;
      const reader = new StreamReader();

      const timer = setTimeout(() => {
        finish(new Error(`连接超时 (${host}:${port})`));
      }, timeoutMs);

      const finish = (err, peer) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        if (err) reject(err);
        else resolve(peer);
      };

      socket.once('error', (err) => finish(err));

      socket.once('connect', () => {
        socket.write(buildHandshake(ROLE_PROBE));
      });

      socket.on('data', (chunk) => {
        reader.push(chunk);
        if (reader.length < 4) return;
        const msgLen = reader.peekUInt32BE();
        if (msgLen === null || msgLen > 65536) {
          finish(new Error('Invalid probe response'));
          return;
        }
        if (reader.length < 4 + msgLen) return;
        reader.consume(4);
        const body = reader.consume(msgLen);
        let data;
        try {
          data = JSON.parse(body.toString('utf8'));
        } catch (err) {
          finish(err);
          return;
        }

        if (!data || !data.id || data.id === this.id) {
          finish(new Error('Same device or invalid response'));
          return;
        }

        const latencyMs = Math.max(1, Date.now() - started);
        const peer = {
          id: String(data.id),
          name: String(data.name || host).slice(0, 64),
          platform: String(data.platform || 'unknown'),
          arch: String(data.arch || ''),
          ip: host,
          ips: Array.isArray(data.ips) && data.ips.length > 0 ? data.ips : [host],
          port: Number(data.port) || port,
          version: String(data.version || '1.0.0'),
          chatPubKey: String(data.chatPubKey || ''),
          lastSeen: Date.now(),
          source: markManual ? 'manual' : 'scan',
          latencyMs,
        };

        if (markManual) {
          this.manualTargets.set(`${host}:${peer.port}`, { host, port: peer.port });
        }
        this.peers.set(peer.id, peer);
        this._emitPeersChanged();
        finish(null, peer);
      });
    });
  }

  /**
   * Active TCP /24 subnet scanner fallback when router blocks UDP broadcast & multicast.
   */
  async scanSubnet(port = DEFAULT_TRANSFER_PORT, onProgress = null) {
    const ifaces = getLocalInterfaces().filter((i) => !i.isVirtual);
    const selfIps = new Set(getLocalInterfaces().map((i) => i.address));
    const candidateIps = [];
    const seenSubnets = new Set();

    for (const iface of ifaces) {
      const ipInt = ipToInt(iface.address);
      if (ipInt === null) continue;
      const base24 = (ipInt & 0xffffff00) >>> 0;
      if (seenSubnets.has(base24)) continue;
      seenSubnets.add(base24);

      for (let hostPart = 1; hostPart <= 254; hostPart++) {
        const targetIp = intToIp((base24 | hostPart) >>> 0);
        if (!selfIps.has(targetIp)) {
          candidateIps.push(targetIp);
        }
      }
    }

    const found = [];
    const total = candidateIps.length;
    let scanned = 0;
    const BATCH_SIZE = 48;

    for (let i = 0; i < total; i += BATCH_SIZE) {
      const batch = candidateIps.slice(i, i + BATCH_SIZE);
      const results = await Promise.all(
        batch.map((ip) => this.probeHost(ip, port, 320, false).catch(() => null))
      );
      for (const peer of results) {
        if (peer) found.push(peer);
      }
      scanned += batch.length;
      if (typeof onProgress === 'function') {
        onProgress({ scanned, total, found: found.length });
      }
    }

    return found;
  }

  getPeers() {
    return Array.from(this.peers.values()).sort((a, b) => {
      if (a.name !== b.name) return a.name.localeCompare(b.name);
      return a.ip.localeCompare(b.ip);
    });
  }

  _emitPeersChanged() {
    this.emit('peers-changed', this.getPeers());
  }

  async stop() {
    if (!this._started) return;
    this._started = false;

    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
    if (this._sweepTimer) {
      clearInterval(this._sweepTimer);
      this._sweepTimer = null;
    }

    if (this.socket) {
      // Broadcast BYE quickly before closing
      const byeBuf = this._buildBeaconBuffer('BYE');
      const ifaces = getLocalInterfaces();
      const targets = new Set(['255.255.255.255', MULTICAST_ADDR]);
      for (const iface of ifaces) {
        if (iface.broadcast) targets.add(iface.broadcast);
      }
      for (const peer of this.peers.values()) {
        if (peer.ip) targets.add(peer.ip);
      }
      for (const addr of targets) {
        try {
          this.socket.send(byeBuf, 0, byeBuf.length, this.discoveryPort, addr);
        } catch {
          // ignore
        }
      }

      const sock = this.socket;
      this.socket = null;
      await new Promise((resolve) => {
        try {
          sock.close(() => resolve());
        } catch {
          resolve();
        }
      });
    }
  }
}

module.exports = {
  DiscoveryService,
};
