'use strict';

// WarpProto v1 — High-throughput multi-lane binary LAN transfer protocol
const MAGIC = Buffer.from('WDRP', 'ascii'); // 4 bytes
const VERSION = 1;

const ROLE_PROBE = 0x01;
const ROLE_CONTROL = 0x02;
const ROLE_DATA_LANE = 0x03;
const ROLE_REVERSE_CONTROL = 0x04;
const ROLE_REVERSE_DATA_LANE = 0x05;
const ROLE_SIGNAL = 0x06;

const FRAME_CHUNK = 0x10;
const FRAME_LANE_DONE = 0x12;

// [1B type][4B fileIndex][8B uint64 offset][4B payloadLen][4B crc32]
const CHUNK_HEADER_SIZE = 21;
const HANDSHAKE_SIZE = 6; // [4B WDRP][1B version][1B role]
const REVERSE_CONTROL_AUTH_SIZE = 16; // [16B transferId hex/ascii]
const DATA_LANE_AUTH_SIZE = 17; // [16B transferId hex/ascii][1B laneId]

const MAX_CONTROL_MSG_BYTES = 64 * 1024 * 1024; // 64MB (handles 100k+ file folder manifests)
const MAX_CHUNK_PAYLOAD = 16 * 1024 * 1024; // 16MB safety cap per frame

// Throughput tuning constants (v1.3 Turbo Engine)
const DEFAULT_DISCOVERY_PORT = 41234;
const DEFAULT_TRANSFER_PORT = 41235;
const MULTICAST_ADDR = '239.255.77.88';

const DEFAULT_LANES = 8;
const MAX_LANES = 12;
const MEDIUM_FILE_THRESHOLD = 2 * 1024 * 1024;  // 2 MB .. 32 MB -> 1 MB chunks (lights up all 8 lanes fast!)
const LARGE_FILE_THRESHOLD = 32 * 1024 * 1024;  // >= 32 MB -> 4 MB chunks (minimal syscall & framing overhead!)
const MEDIUM_CHUNK_SIZE = 1 * 1024 * 1024;      // 1 MB
const LARGE_CHUNK_SIZE = 4 * 1024 * 1024;       // 4 MB
const CHUNK_SIZE = LARGE_CHUNK_SIZE;
const SOCKET_HWM = 4 * 1024 * 1024;             // 4 MB high-BDP socket buffer

function buildHandshake(role) {
  const buf = Buffer.allocUnsafe(HANDSHAKE_SIZE);
  MAGIC.copy(buf, 0);
  buf[4] = VERSION;
  buf[5] = role;
  return buf;
}

function buildReverseControlAuth(transferId16) {
  const idBuf = Buffer.from(transferId16, 'ascii');
  if (idBuf.length !== 16) {
    throw new Error(`transferId must be 16 ASCII chars, got ${idBuf.length}`);
  }
  return idBuf;
}

function buildDataLaneAuth(transferId16, laneId) {
  const idBuf = Buffer.from(transferId16, 'ascii');
  if (idBuf.length !== 16) {
    throw new Error(`transferId must be 16 ASCII chars, got ${idBuf.length}`);
  }
  const buf = Buffer.allocUnsafe(DATA_LANE_AUTH_SIZE);
  idBuf.copy(buf, 0);
  buf[16] = laneId & 0xff;
  return buf;
}

function buildChunkHeader(fileIndex, offset, payloadLen, crc32) {
  const hdr = Buffer.allocUnsafe(CHUNK_HEADER_SIZE);
  hdr[0] = FRAME_CHUNK;
  hdr.writeUInt32BE(fileIndex >>> 0, 1);
  hdr.writeBigUInt64BE(BigInt(offset), 5);
  hdr.writeUInt32BE(payloadLen >>> 0, 13);
  hdr.writeUInt32BE(crc32 >>> 0, 17);
  return hdr;
}

function buildLaneDoneFrame() {
  const hdr = Buffer.alloc(CHUNK_HEADER_SIZE);
  hdr[0] = FRAME_LANE_DONE;
  return hdr;
}

function encodeControlMessage(obj) {
  const jsonBuf = Buffer.from(JSON.stringify(obj), 'utf8');
  const frame = Buffer.allocUnsafe(4 + jsonBuf.length);
  frame.writeUInt32BE(jsonBuf.length, 0);
  jsonBuf.copy(frame, 4);
  return frame;
}

// O(1)-head-indexed zero-copy-friendly buffer accumulator for high-speed TCP streams
class StreamReader {
  constructor() {
    this.chunks = [];
    this.head = 0;
    this.length = 0;
  }

  push(chunk) {
    if (!chunk || chunk.length === 0) return;
    this.chunks.push(chunk);
    this.length += chunk.length;
  }

  _compactIfNeeded() {
    if (this.head >= this.chunks.length) {
      this.chunks.length = 0;
      this.head = 0;
    } else if (this.head > 64 && this.head * 2 >= this.chunks.length) {
      this.chunks = this.chunks.slice(this.head);
      this.head = 0;
    }
  }

  peekUInt32BE() {
    if (this.length < 4) return null;
    const first = this.chunks[this.head];
    if (first.length >= 4) {
      return first.readUInt32BE(0);
    }
    const tmp = this._consolidatePrefix(4);
    return tmp.readUInt32BE(0);
  }

  consume(n) {
    if (n === 0) return Buffer.alloc(0);
    if (this.length < n) return null;

    const first = this.chunks[this.head];
    if (first.length === n) {
      this.chunks[this.head] = null;
      this.head++;
      this.length -= n;
      this._compactIfNeeded();
      return first;
    }
    if (first.length > n) {
      const out = first.subarray(0, n);
      this.chunks[this.head] = first.subarray(n);
      this.length -= n;
      return out;
    }

    const out = Buffer.allocUnsafe(n);
    let offset = 0;
    while (offset < n) {
      const headBuf = this.chunks[this.head];
      const need = n - offset;
      if (headBuf.length <= need) {
        headBuf.copy(out, offset);
        offset += headBuf.length;
        this.chunks[this.head] = null;
        this.head++;
      } else {
        headBuf.copy(out, offset, 0, need);
        this.chunks[this.head] = headBuf.subarray(need);
        offset += need;
      }
    }
    this.length -= n;
    this._compactIfNeeded();
    return out;
  }

  _consolidatePrefix(n) {
    const out = Buffer.allocUnsafe(n);
    let offset = 0;
    let idx = this.head;
    while (offset < n && idx < this.chunks.length) {
      const c = this.chunks[idx];
      const take = Math.min(c.length, n - offset);
      c.copy(out, offset, 0, take);
      offset += take;
      idx++;
    }
    return out;
  }
}

module.exports = {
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
  DEFAULT_DISCOVERY_PORT,
  DEFAULT_TRANSFER_PORT,
  MULTICAST_ADDR,
  DEFAULT_LANES,
  MAX_LANES,
  MEDIUM_FILE_THRESHOLD,
  LARGE_FILE_THRESHOLD,
  MEDIUM_CHUNK_SIZE,
  LARGE_CHUNK_SIZE,
  CHUNK_SIZE,
  SOCKET_HWM,
  buildHandshake,
  buildReverseControlAuth,
  buildDataLaneAuth,
  buildChunkHeader,
  buildLaneDoneFrame,
  encodeControlMessage,
  StreamReader,
};
