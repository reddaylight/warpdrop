'use strict';

const os = require('os');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Fast hardware-accelerated CRC32 (Node 22.2+ native zlib.crc32) with JS fallback
let crcTable = null;
function initCrcTable() {
  crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    crcTable[n] = c >>> 0;
  }
}

function fastCrc32(buf, prev = 0) {
  if (typeof zlib.crc32 === 'function') {
    return zlib.crc32(buf, prev) >>> 0;
  }
  if (!crcTable) initCrcTable();
  let c = (prev ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function ipToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) {
    return null;
  }
  return (((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0);
}

function intToIp(num) {
  return [
    (num >>> 24) & 255,
    (num >>> 16) & 255,
    (num >>> 8) & 255,
    num & 255,
  ].join('.');
}

function computeBroadcast(address, netmask) {
  const ip = ipToInt(address);
  const mask = ipToInt(netmask);
  if (ip === null || mask === null) return '255.255.255.255';
  const bcast = ((ip & mask) | (~mask >>> 0)) >>> 0;
  return intToIp(bcast);
}

function isSameSubnet(ipA, ipB, netmask) {
  const a = ipToInt(ipA);
  const b = ipToInt(ipB);
  const m = ipToInt(netmask);
  if (a === null || b === null || m === null) return false;
  return ((a & m) >>> 0) === ((b & m) >>> 0);
}

const VIRTUAL_IFACE_RE = /^(lo|utun|tun|tap|awdl|llw|bridge|docker|veth|br-|virbr|vmnet|vboxnet|tailscale|wg|zt|ppp|anpi|ap\d|gif|stf)/i;
const VIRTUAL_WIN_RE = /(vEthernet|WSL|Hyper-V|VMware|VirtualBox|Loopback|ZeroTier|Tailscale|WireGuard|TAP-|Npcap|Bluetooth|Radmin|Hamachi|Docker)/i;
const PREFERRED_IFACE_RE = /^(en0|en1|eth0|wlan0|Wi-Fi|WLAN|Ethernet|以太网|本地连接)/i;

function getLocalInterfaces() {
  const raw = os.networkInterfaces();
  const list = [];

  for (const [name, entries] of Object.entries(raw)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family !== 'IPv4' && info.family !== 4) continue;
      if (info.internal) continue;
      if (!info.address || info.address.startsWith('169.254.')) continue; // skip link-local APIPA

      const isVirtual = VIRTUAL_IFACE_RE.test(name) || VIRTUAL_WIN_RE.test(name);
      const isPrivateLan =
        info.address.startsWith('192.168.') ||
        info.address.startsWith('10.') ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(info.address);
      const isPreferred = PREFERRED_IFACE_RE.test(name);

      let priority = 50;
      if (isPreferred) priority += 40;
      if (isPrivateLan) priority += 20;
      if (isVirtual) priority -= 80;

      list.push({
        name,
        address: info.address,
        netmask: info.netmask || '255.255.255.0',
        broadcast: computeBroadcast(info.address, info.netmask || '255.255.255.0'),
        mac: info.mac || '',
        isVirtual,
        isPrivateLan,
        priority,
      });
    }
  }

  list.sort((a, b) => b.priority - a.priority);
  return list;
}

function pickBestPeerIp(peerIps, fallbackIp, localIfaces) {
  const candidates = [];
  if (Array.isArray(peerIps)) {
    for (const ip of peerIps) {
      if (typeof ip === 'string' && ipToInt(ip) !== null && !candidates.includes(ip)) {
        candidates.push(ip);
      }
    }
  }
  if (fallbackIp && ipToInt(fallbackIp) !== null && !candidates.includes(fallbackIp)) {
    candidates.push(fallbackIp);
  }
  if (candidates.length === 0) return fallbackIp || '127.0.0.1';

  // Prefer the peer IP that lies in the same subnet as our highest-priority LAN interface
  for (const iface of localIfaces) {
    if (iface.isVirtual) continue;
    for (const ip of candidates) {
      if (isSameSubnet(iface.address, ip, iface.netmask)) {
        return ip;
      }
    }
  }
  // Secondary check including virtual interfaces (e.g., VPN / Tailscale / ZeroTier LAN)
  for (const iface of localIfaces) {
    for (const ip of candidates) {
      if (isSameSubnet(iface.address, ip, iface.netmask)) {
        return ip;
      }
    }
  }
  return fallbackIp || candidates[0];
}

// Windows reserved device filenames
const WIN_RESERVED_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;

function sanitizeSegment(seg) {
  let s = seg
    .replace(/[<>:"|?*\x00-\x1f]/g, '_')
    .replace(/[. ]+$/g, ''); // Windows disallows trailing dots/spaces
  if (!s || s === '.' || s === '..') s = '_';
  if (WIN_RESERVED_RE.test(s)) s = `_${s}`;
  return s;
}

function sanitizeRelativePath(relPath) {
  if (typeof relPath !== 'string' || !relPath.trim()) {
    throw new Error('Empty relative path');
  }
  // Normalize slashes and strip leading drive letters or root slashes
  const cleaned = relPath.replace(/\\/g, '/').replace(/^[a-zA-Z]:/, '');
  const parts = cleaned
    .split('/')
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && p !== '.');

  if (parts.length === 0) {
    throw new Error(`Invalid relative path: ${relPath}`);
  }
  for (const p of parts) {
    if (p === '..') {
      throw new Error(`Path traversal rejected: ${relPath}`);
    }
  }
  return parts.map(sanitizeSegment).join('/');
}

function safeJoinUnder(baseDir, sanitizedRelPath) {
  const absBase = path.resolve(baseDir);
  const full = path.resolve(absBase, ...sanitizedRelPath.split('/'));
  const rel = path.relative(absBase, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Resolved path escapes destination directory: ${sanitizedRelPath}`);
  }
  return full;
}

function resolveUniqueName(destDir, rawName, isFile) {
  const safeName = sanitizeSegment(rawName);
  const candidate = path.join(destDir, safeName);
  if (!fs.existsSync(candidate)) {
    return safeName;
  }

  let stem = safeName;
  let ext = '';
  if (isFile) {
    const dotIdx = safeName.lastIndexOf('.');
    if (dotIdx > 0) {
      stem = safeName.slice(0, dotIdx);
      ext = safeName.slice(dotIdx);
    }
  }

  for (let i = 1; i < 10000; i++) {
    const next = `${stem} (${i})${ext}`;
    if (!fs.existsSync(path.join(destDir, next))) {
      return next;
    }
  }
  return `${stem}_${Date.now()}${ext}`;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[u]}`;
}

module.exports = {
  fastCrc32,
  ipToInt,
  intToIp,
  computeBroadcast,
  isSameSubnet,
  getLocalInterfaces,
  pickBestPeerIp,
  sanitizeSegment,
  sanitizeRelativePath,
  safeJoinUnder,
  resolveUniqueName,
  formatBytes,
};
