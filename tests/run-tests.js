'use strict';

process.env.UV_THREADPOOL_SIZE = '16';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');

const { DiscoveryService } = require('../src/core/discovery');
const { TransferEngine } = require('../src/core/transfer');
const { ChatEngine, LAN_ROOM_ID, dmRoomId } = require('../src/core/chat-engine');
const { ChatCrypto } = require('../src/core/crypto-chat');
const { StickerStore } = require('../src/main/stickers');
const { sanitizeRelativePath, fastCrc32, formatBytes } = require('../src/core/utils');
const textParser = require('../src/renderer/text-parser');

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(filePath);
    rs.on('data', (d) => hash.update(d));
    rs.on('end', () => resolve(hash.digest('hex')));
    rs.on('error', reject);
  });
}

function waitForStatus(engine, transferId, targetStatuses, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const allowed = new Set(Array.isArray(targetStatuses) ? targetStatuses : [targetStatuses]);
    const existing = engine.getAllTransfers().find((t) => t.id === transferId);
    if (existing && allowed.has(existing.status)) return resolve(existing);

    const timer = setTimeout(() => {
      engine.off('transfer-update', handler);
      reject(new Error(`Timeout waiting for transfer ${transferId} -> ${Array.from(allowed).join('|')}`));
    }, timeoutMs);

    const handler = (t) => {
      if (t.id === transferId && allowed.has(t.status)) {
        clearTimeout(timer);
        engine.off('transfer-update', handler);
        resolve(t);
      }
    };
    engine.on('transfer-update', handler);
  });
}

async function createNode(name, platform, saveDir, autoAccept = true) {
  const id = crypto.randomUUID();
  const discovery = new DiscoveryService({
    id,
    name,
    platform,
    arch: platform === 'darwin' ? 'arm64' : 'x64',
    transferPort: 0,
    discoveryPort: 41299, // isolated test UDP port
  });

  const settings = {
    deviceId: id,
    deviceName: name,
    saveDir,
    maxLanes: 6,
    autoAccept,
    trustedDeviceIds: [],
  };

  const engine = new TransferEngine({
    port: 0,
    getLocalInfo: () => discovery.getLocalInfo(),
    getSettings: () => settings,
    requestReverseConnect: (peer, transferId) => discovery.sendReverseConnectRequest(peer, transferId),
  });

  const chat = new ChatEngine({
    getLocalInfo: () => discovery.getLocalInfo(),
    getPeers: () => discovery.getPeers(),
    sendChatPacket: (peer, packet) => engine.sendChatPacket(peer, packet),
  });
  engine.setChatPacketHandler((msg, meta) => chat.handleIncomingPacket(msg, meta));
  discovery.updateChatPubKey(chat.getPublicKeyB64());

  const boundPort = await engine.start();
  discovery.updateTransferPort(boundPort);
  await discovery.start();

  discovery.on('reverse-connect-request', (req) => {
    engine.handleReverseConnectRequest(req);
  });

  discovery.on('peers-changed', (peers) => {
    chat.syncPeers(peers);
  });

  return { id, name, discovery, engine, chat, settings, port: boundPort };
}

async function run() {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'warpdrop-test-'));
  console.log(`Test workspace: ${tmpRoot}`);

  let nodeA = null;
  let nodeB = null;

  try {
    // ===== 1. Path sanitization & CRC32 tests =====
    console.log('\n[1/11] Testing path sanitization & CRC32...');
    assert.throws(() => sanitizeRelativePath('../../etc/passwd'));
    assert.throws(() => sanitizeRelativePath('foo/../../bar'));
    assert.strictEqual(sanitizeRelativePath('设计稿/最终版/file:1*2?.txt'), '设计稿/最终版/file_1_2_.txt');
    assert.strictEqual(sanitizeRelativePath('CON/NUL.txt'), '_CON/_NUL.txt');
    assert.strictEqual(sanitizeRelativePath('folder/trailing. '), 'folder/trailing');

    const sampleBuf = crypto.randomBytes(1024 * 1024);
    const crc1 = fastCrc32(sampleBuf);
    const crc2 = fastCrc32(sampleBuf);
    assert.strictEqual(crc1, crc2);
    sampleBuf[500] ^= 0xff;
    assert.notStrictEqual(crc1, fastCrc32(sampleBuf));
    console.log('  ✓ Path security & CRC32 passed');

    // ===== 2. Two-Node Discovery & Direct TCP Probe =====
    console.log('\n[2/11] Testing cross-platform discovery & TCP direct probe...');
    const saveA = path.join(tmpRoot, 'recv-mac');
    const saveB = path.join(tmpRoot, 'recv-win');
    await fsp.mkdir(saveA, { recursive: true });
    await fsp.mkdir(saveB, { recursive: true });

    nodeA = await createNode('MacBook-Air', 'darwin', saveA, true);
    nodeB = await createNode('Windows-Desktop', 'win32', saveB, true);

    // Wait briefly for UDP broadcast beacon discovery between the two nodes
    const udpDiscovered = await new Promise((resolve) => {
      const check = () => {
        const found = nodeA.discovery.getPeers().find((p) => p.id === nodeB.id);
        if (found) {
          clearTimeout(t);
          nodeA.discovery.off('peers-changed', check);
          resolve(found);
        }
      };
      const t = setTimeout(() => {
        nodeA.discovery.off('peers-changed', check);
        resolve(null);
      }, 2500);
      nodeA.discovery.on('peers-changed', check);
      nodeB.discovery.refresh();
      check();
    });
    if (udpDiscovered) {
      console.log(`  ✓ Live UDP LAN broadcast discovery succeeded: ${udpDiscovered.name} @ ${udpDiscovered.ip}:${udpDiscovered.port}`);
    } else {
      console.log('  ℹ UDP self-host loopback broadcast not echoed by OS; verifying TCP probe fallback...');
    }

    const probed = await nodeA.discovery.probeHost('127.0.0.1', nodeB.port, 2000, true);
    assert.strictEqual(probed.id, nodeB.id);
    assert.strictEqual(probed.name, 'Windows-Desktop');
    assert.strictEqual(probed.platform, 'win32');
    console.log(`  ✓ Direct TCP probe succeeded (${probed.latencyMs}ms): ${probed.name} @ 127.0.0.1:${probed.port}`);

    // ===== 3. Complex Folder Transfer (300 small files + empty dirs + 0B file + 6MB file + collision test) =====
    console.log('\n[3/11] Testing nested folder transfer + small-file pipeline + duplicate naming...');
    const srcFolder = path.join(tmpRoot, '项目素材_Project');
    await fsp.mkdir(path.join(srcFolder, 'subA', 'deep'), { recursive: true });
    await fsp.mkdir(path.join(srcFolder, 'empty-dir', 'nested-empty'), { recursive: true });
    await fsp.mkdir(path.join(srcFolder, 'batch-small'), { recursive: true });

    // 0-byte file
    await fsp.writeFile(path.join(srcFolder, 'empty.txt'), Buffer.alloc(0));
    // 6 MB file (crosses 4MB multi-lane split threshold)
    const mediumBuf = crypto.randomBytes(6 * 1024 * 1024 + 1337);
    const mediumSrc = path.join(srcFolder, 'subA', 'deep', 'video_clip.bin');
    await fsp.writeFile(mediumSrc, mediumBuf);
    const mediumHash = crypto.createHash('sha256').update(mediumBuf).digest('hex');

    // 300 small files (pipelined over warm TCP lanes)
    const smallHashes = new Map();
    for (let i = 0; i < 300; i++) {
      const len = 1024 + ((i * 997) % 24000);
      const buf = crypto.randomBytes(len);
      const name = `素材_${String(i).padStart(3, '0')}.dat`;
      const p = path.join(srcFolder, 'batch-small', name);
      await fsp.writeFile(p, buf);
      if (i % 30 === 0) {
        smallHashes.set(name, crypto.createHash('sha256').update(buf).digest('hex'));
      }
    }

    const folderTx = await nodeA.engine.sendToPeer(probed, [srcFolder]);
    const doneFolder = await waitForStatus(nodeA.engine, folderTx.id, ['completed', 'error']);
    assert.strictEqual(doneFolder.status, 'completed', `Folder transfer failed: ${doneFolder.error}`);
    assert.strictEqual(doneFolder.verified, true);
    assert.strictEqual(doneFolder.totalFiles, 302);

    const destFolder = path.join(saveB, '项目素材_Project');
    assert.strictEqual(fs.existsSync(path.join(destFolder, 'empty-dir', 'nested-empty')), true, 'Empty directory must be preserved');
    assert.strictEqual(fs.statSync(path.join(destFolder, 'empty.txt')).size, 0, '0-byte file must be preserved');
    assert.strictEqual(await sha256File(path.join(destFolder, 'subA', 'deep', 'video_clip.bin')), mediumHash);
    for (const [name, expectedHash] of smallHashes.entries()) {
      assert.strictEqual(await sha256File(path.join(destFolder, 'batch-small', name)), expectedHash);
    }
    console.log(
      `  ✓ Folder transfer verified (302 files, ${formatBytes(doneFolder.totalBytes)} in ${doneFolder.elapsedMs}ms, avg ${(doneFolder.avgSpeedBps / 1048576).toFixed(1)} MB/s)`
    );

    // Send exact same folder again to verify collision auto-rename
    const dupTx = await nodeA.engine.sendToPeer(probed, [srcFolder]);
    const dupDone = await waitForStatus(nodeA.engine, dupTx.id, ['completed', 'error']);
    assert.strictEqual(dupDone.status, 'completed');
    assert.strictEqual(fs.existsSync(path.join(saveB, '项目素材_Project (1)', 'empty.txt')), true);
    console.log('  ✓ Duplicate folder auto-renamed cleanly to "项目素材_Project (1)"');

    // ===== 4. High-Speed 128 MB Multi-Lane Disk-to-Disk Benchmark =====
    console.log('\n[4/11] Benchmarking 128 MB file across 6 parallel TCP lanes (disk -> TCP -> CRC32 -> disk)...');
    const bigFile = path.join(tmpRoot, 'benchmark-128mb.bin');
    const chunk8 = crypto.randomBytes(8 * 1024 * 1024);
    const bigHash = crypto.createHash('sha256');
    const ws = fs.createWriteStream(bigFile);
    for (let i = 0; i < 16; i++) {
      // Vary first 4 bytes per block so every block is distinct
      chunk8.writeUInt32BE(i, 0);
      bigHash.update(chunk8);
      if (!ws.write(Buffer.from(chunk8))) {
        await new Promise((r) => ws.once('drain', r));
      }
    }
    await new Promise((r) => ws.end(r));
    const expectedBigHash = bigHash.digest('hex');

    const bigTx = await nodeA.engine.sendToPeer(probed, [bigFile]);
    const bigDone = await waitForStatus(nodeA.engine, bigTx.id, ['completed', 'error'], 60000);
    assert.strictEqual(bigDone.status, 'completed', `128MB benchmark failed: ${bigDone.error}`);
    assert.strictEqual(bigDone.verified, true);
    assert.strictEqual(bigDone.lanes, 6);

    const recvBigFile = path.join(saveB, 'benchmark-128mb.bin');
    assert.strictEqual(await sha256File(recvBigFile), expectedBigHash, '128MB file SHA-256 mismatch!');
    const mbps = (bigDone.avgSpeedBps / (1024 * 1024)).toFixed(1);
    console.log(`  ✓ 128 MB bit-exact transfer verified! Throughput: ${mbps} MB/s (${bigDone.elapsedMs}ms, 6 lanes)`);

    // ===== 5. Reject Flow Test =====
    console.log('\n[5/11] Testing manual offer reject flow...');
    nodeB.settings.autoAccept = false;
    const offerPromise = new Promise((resolve) => nodeB.engine.once('incoming-offer', resolve));
    const rejTx = await nodeA.engine.sendToPeer(probed, [path.join(srcFolder, 'empty.txt')]);
    const incomingOffer = await offerPromise;
    await nodeB.engine.rejectTransfer(incomingOffer.id);
    const senderRej = await waitForStatus(nodeA.engine, rejTx.id, ['rejected', 'error']);
    assert.strictEqual(senderRej.status, 'rejected');
    console.log('  ✓ Manual reject flow verified cleanly');

    // ===== 6. True TCP ROLE_SIGNAL Reverse-Connect (ZERO UDP + Simulated Blocked Inbound Windows Firewall) =====
    console.log('\n[6/11] Testing persistent TCP ROLE_SIGNAL reverse-connect (ZERO UDP, blocked inbound TCP)...');
    nodeB.settings.autoAccept = true;
    const revFile = path.join(tmpRoot, 'reverse-32mb.bin');
    const revBuf = crypto.randomBytes(32 * 1024 * 1024 + 512);
    await fsp.writeFile(revFile, revBuf);
    const expectedRevHash = crypto.createHash('sha256').update(revBuf).digest('hex');

    // Disable UDP reverse-connect completely so we strictly verify the firewall-proof TCP ROLE_SIGNAL path!
    const origReq = nodeA.engine.requestReverseConnect;
    nodeA.engine.requestReverseConnect = null;

    // Windows (nodeB) establishes outbound persistent ROLE_SIGNAL to Mac (nodeA) — the path that ALWAYS works!
    nodeB.engine.syncPeerSignals([
      { id: nodeA.id, ip: '127.0.0.1', port: nodeA.port },
    ]);

    // Wait up to 2s for signal link to establish on Mac (nodeA)
    const signalReady = await new Promise((resolve) => {
      const start = Date.now();
      const poll = () => {
        if (nodeA.engine.signalSockets.has(nodeB.id)) return resolve(true);
        if (Date.now() - start > 2000) return resolve(false);
        setTimeout(poll, 20);
      };
      poll();
    });
    assert.strictEqual(signalReady, true, 'Persistent TCP ROLE_SIGNAL link should be established');

    const firewalledPeer = {
      ...probed,
      ip: '127.0.0.1',
      ips: ['127.0.0.1'],
      port: 1, // unreachable inbound TCP port on Windows!
    };

    const revTx = await nodeA.engine.sendToPeer(firewalledPeer, [revFile]);
    const revDone = await waitForStatus(nodeA.engine, revTx.id, ['completed', 'error'], 30000);
    nodeA.engine.requestReverseConnect = origReq;

    assert.strictEqual(revDone.status, 'completed', `TCP signal Reverse-Connect failed: ${revDone.error}`);
    assert.strictEqual(revDone.reverseMode, true, 'Transfer must engage Reverse-Connect mode');
    assert.strictEqual(revDone.verified, true);
    assert.strictEqual(revDone.lanes, 6);
    assert.strictEqual(await sha256File(path.join(saveB, 'reverse-32mb.bin')), expectedRevHash);
    const revMbps = (revDone.avgSpeedBps / (1024 * 1024)).toFixed(1);
    console.log(`  ✓ TCP ROLE_SIGNAL Reverse-Connect verified! Throughput: ${revMbps} MB/s (${revDone.elapsedMs}ms, 6 reverse lanes, ZERO UDP)`);

    // ===== 7. Mid-Transfer Receiver Cancel + Automatic Partial File & Folder Deletion =====
    console.log('\n[7/11] Testing mid-transfer cancel & partial file/folder deletion on receiver...');
    nodeB.settings.autoAccept = true;

    // Use the already-generated 128 MB benchmark file so even fast CI runners are mid-transfer when cancelled
    const cancelDestPath = path.join(saveB, 'benchmark-128mb (1).bin');
    const cancelTx = await nodeA.engine.sendToPeer(probed, [bigFile]);

    // Wait until receiver starts receiving, then immediately cancel from receiver side
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Receiver never entered transferring state')), 10000);
      const onUpdate = (tr) => {
        if (tr.id === cancelTx.id && tr.direction === 'receive' && tr.status === 'transferring') {
          clearTimeout(t);
          nodeB.engine.off('transfer-update', onUpdate);
          resolve();
        }
      };
      nodeB.engine.on('transfer-update', onUpdate);
    });

    // Give 5ms for partial chunks to start writing to disk, then cancel from receiver!
    await new Promise((r) => setTimeout(r, 5));
    const cancelledOk = await nodeB.engine.cancelTransfer(cancelTx.id);
    assert.strictEqual(cancelledOk, true, 'cancelTransfer should succeed');

    const recvCancelled = await waitForStatus(nodeB.engine, cancelTx.id, ['cancelled', 'completed', 'error']);
    const sendCancelled = await waitForStatus(nodeA.engine, cancelTx.id, ['cancelled', 'completed', 'error']);
    assert.strictEqual(recvCancelled.status, 'cancelled', `Expected receiver cancelled, got ${recvCancelled.status}`);
    assert.strictEqual(sendCancelled.status, 'cancelled', `Expected sender cancelled cleanly, got ${sendCancelled.status} (${sendCancelled.error})`);
    assert.strictEqual(fs.existsSync(cancelDestPath), false, 'Partially received file MUST be deleted after cancel!');
    console.log('  ✓ Mid-transfer receiver cancel stopped both sides cleanly & deleted partial file from disk!');

    // ===== 8. Instant Text / Code Transfer (Direct + Firewall-Blocked TCP ROLE_SIGNAL Reverse-Connect) =====
    console.log('\n[8/11] Testing instant text transfer (Direct & TCP ROLE_SIGNAL Reverse-Connect)...');
    const sampleMd = [
      '# WarpDrop v1.5 发布检查清单',
      '',
      '- [x] 支持跨电脑文本秒传',
      '- [x] 支持 Markdown / SQL / JSON 解析与美化',
      '',
      '```sql',
      'SELECT id, name FROM users WHERE status = 1 ORDER BY created_at DESC;',
      '```',
      '',
      '```json',
      '{"version":"1.5.0","crc32":true}',
      '```',
    ].join('\n');

    const incomingDirectPromise = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Timeout waiting for direct incoming-text')), 5000);
      nodeB.engine.once('incoming-text', (item) => {
        clearTimeout(t);
        resolve(item);
      });
    });

    const sentDirectText = await nodeA.engine.sendTextToPeer(probed, sampleMd, { format: 'markdown' });
    const receivedDirectText = await incomingDirectPromise;
    assert.strictEqual(sentDirectText.status, 'completed', `Direct text send failed: ${sentDirectText.error}`);
    assert.strictEqual(sentDirectText.kind, 'text');
    assert.strictEqual(sentDirectText.verified, true);
    assert.strictEqual(receivedDirectText.kind, 'text');
    assert.strictEqual(receivedDirectText.status, 'completed');
    assert.strictEqual(receivedDirectText.verified, true);
    assert.strictEqual(receivedDirectText.text, sampleMd);
    assert.strictEqual(receivedDirectText.textFormat, 'markdown');
    console.log(`  ✓ Direct text transfer verified (${receivedDirectText.totalBytes} B, CRC32 OK)`);

    // Now test text transfer across blocked inbound TCP via persistent ROLE_SIGNAL reverse-connect (ZERO UDP)
    const sampleSql = "select u.id, u.email, count(o.id) as orders from users u left join orders o on o.user_id = u.id where u.note <> 'select from where' group by u.id order by orders desc limit 20;";
    const origReq2 = nodeA.engine.requestReverseConnect;
    nodeA.engine.requestReverseConnect = null;

    const incomingRevPromise = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Timeout waiting for reverse-connect incoming-text')), 8000);
      nodeB.engine.once('incoming-text', (item) => {
        clearTimeout(t);
        resolve(item);
      });
    });

    const sentRevText = await nodeA.engine.sendTextToPeer(firewalledPeer, sampleSql, { format: 'sql' });
    nodeA.engine.requestReverseConnect = origReq2;
    const receivedRevText = await incomingRevPromise;

    assert.strictEqual(sentRevText.status, 'completed', `Reverse text send failed: ${sentRevText.error}`);
    assert.strictEqual(sentRevText.reverseMode, true, 'Firewalled text send must engage Reverse-Connect');
    assert.strictEqual(sentRevText.verified, true);
    assert.strictEqual(receivedRevText.text, sampleSql);
    assert.strictEqual(receivedRevText.textFormat, 'sql');
    assert.strictEqual(receivedRevText.reverseMode, true);
    console.log('  ✓ Firewall-proof TCP ROLE_SIGNAL Reverse-Connect text transfer verified (ZERO UDP)');

    // ===== 9. Format Auto-Detection, SQL/JSON Formatting, Markdown Rendering & XSS Safety =====
    console.log('\n[9/11] Testing text format auto-detection, SQL/JSON beautifiers, Markdown renderer & XSS defense...');
    assert.strictEqual(textParser.detectFormat(sampleMd), 'markdown');
    assert.strictEqual(textParser.detectFormat(sampleSql), 'sql');
    assert.strictEqual(textParser.detectFormat('{"name":"WarpDrop","lanes":8,"features":["md","sql"]}'), 'json');
    assert.strictEqual(textParser.detectFormat('name: warpdrop\nversion: 1.5.0\nports:\n  tcp: 41235\n  udp: 41234'), 'yaml');
    assert.strictEqual(textParser.detectFormat('#!/bin/bash\ncurl -fsSL https://example.com/install.sh | bash\n'), 'shell');
    assert.strictEqual(textParser.detectFormat('https://github.com/reddaylight/warpdrop\nhttps://reddaylight.github.io'), 'url');
    assert.strictEqual(textParser.detectFormat('async function transfer(a, b) {\n  const res = await fetch(a);\n  return res.json();\n}'), 'code');
    assert.strictEqual(textParser.detectFormat('今天下午三点在会议室同步一下局域网快传的发布进度'), 'text');

    // SQL formatter preserves string literal contents while formatting SQL clauses
    const formattedSql = textParser.formatSql(sampleSql);
    assert.ok(formattedSql.includes('SELECT'), 'SQL keywords should be uppercased');
    assert.ok(formattedSql.includes('\nFROM '), 'FROM should start on a new line');
    assert.ok(formattedSql.includes('\nLEFT JOIN '), 'LEFT JOIN should start on a new line');
    assert.ok(formattedSql.includes("'select from where'"), 'SQL string literal must remain intact');

    // JSON formatter pretty-prints cleanly
    const formattedJson = textParser.formatJson('{"a":1,"b":[2,3]}');
    assert.strictEqual(formattedJson, '{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}');

    // Markdown rendering + strict XSS sanitization
    const xssMd = [
      '# 标题 <script>alert(1)</script>',
      '',
      '<img src=x onerror="alert(2)">',
      '',
      '[恶意链接](javascript:alert(3)) 和 [合法链接](https://github.com/reddaylight/warpdrop)',
      '',
      '| 字段 | 说明 |',
      '| --- | --- |',
      '| `id` | 主键 |',
      '',
      '- [x] 已完成任务',
      '- [ ] 待办任务',
      '',
      '```sql',
      'SELECT * FROM orders WHERE total > 100;',
      '```',
    ].join('\n');

    const mdPreview = textParser.renderPreview(xssMd, 'markdown');
    assert.strictEqual(mdPreview.format, 'markdown');
    assert.ok(mdPreview.html.includes('<h1>'), 'Heading should render');
    assert.ok(mdPreview.html.includes('<table>') && mdPreview.html.includes('<td>'), 'Table should render');
    assert.ok(mdPreview.html.includes('md-task checked'), 'Task list should render');
    assert.ok(mdPreview.html.includes('tok-keyword'), 'Nested SQL code block should be syntax highlighted');
    assert.ok(mdPreview.html.includes('data-external-url="https://github.com/reddaylight/warpdrop"'), 'HTTPS link should be preserved');
    assert.ok(!mdPreview.html.includes('<script>'), 'Raw <script> tag MUST be escaped');
    assert.ok(!mdPreview.html.includes('<img '), 'Raw <img> tag MUST be escaped');
    assert.ok(!/javascript:/i.test(mdPreview.html), 'javascript: URI MUST be blocked');
    console.log('  ✓ Format auto-detection, SQL/JSON beautifiers, Markdown rendering & XSS defense verified');

    // ===== 10. Ephemeral E2EE Private Chat (X25519 + AES-256-GCM, Reactions, Stickers, Telegram Delete-for-Both, Clear-for-Both & Key Rotation) =====
    console.log('\n[10/11] Testing E2EE private chat (X25519+AES-256-GCM, stickers, reactions, Telegram delete-for-both & key rotation)...');
    // Ensure nodeB knows nodeA over loopback as well
    const probedA = await nodeB.discovery.probeHost('127.0.0.1', nodeA.port, 2000, true);
    assert.strictEqual(probedA.id, nodeA.id);
    assert.ok(probedA.chatPubKey && probed.chatPubKey, 'Both peers must advertise ephemeral X25519 public keys');

    // 10a. Verify symmetric Safety Fingerprint + AES-GCM tamper resistance
    const fpA = nodeA.chat.crypto.getSafetyFingerprint(nodeB.id, probed.chatPubKey);
    const fpB = nodeB.chat.crypto.getSafetyFingerprint(nodeA.id, probedA.chatPubKey);
    assert.deepStrictEqual(fpA, fpB, 'Safety fingerprints must match identically on both devices');

    const sealed = nodeA.chat.crypto.encryptJson(nodeB.id, probed.chatPubKey, { secret: 'hello-warp' }, 'aad-1');
    const opened = nodeB.chat.crypto.decryptJson(nodeA.id, probedA.chatPubKey, sealed, 'aad-1');
    assert.strictEqual(opened.secret, 'hello-warp');
    // Tampering AAD or ciphertext MUST throw
    assert.throws(() => nodeB.chat.crypto.decryptJson(nodeA.id, probedA.chatPubKey, sealed, 'aad-wrong'));
    const tampered = { ...sealed, ct: Buffer.from('tampered-ciphertext').toString('base64') };
    assert.throws(() => nodeB.chat.crypto.decryptJson(nodeA.id, probedA.chatPubKey, tampered, 'aad-1'));

    // 10b. Send encrypted DM text + encrypted GIF sticker from nodeA -> nodeB
    const dmToB = dmRoomId(nodeB.id);
    const dmToA = dmRoomId(nodeA.id);

    const waitChatMsg = (chatEng, expectedId) =>
      new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`Timeout waiting for chat message ${expectedId || ''}`)), 6000);
        const h = (ev) => {
          if (!expectedId || ev.message?.id === expectedId) {
            clearTimeout(t);
            chatEng.off('chat-message', h);
            resolve(ev);
          }
        };
        chatEng.on('chat-message', h);
      });

    const msg1Wait = waitChatMsg(nodeB.chat);
    const sentMsg1 = await nodeA.chat.sendMessage({
      roomId: dmToB,
      kind: 'text',
      text: 'SELECT * FROM secrets WHERE encrypted = true;',
      format: 'sql',
    });
    const recvMsg1Ev = await msg1Wait;
    assert.strictEqual(sentMsg1.status, 'sent');
    assert.strictEqual(recvMsg1Ev.roomId, dmToA);
    assert.strictEqual(recvMsg1Ev.message.encrypted, true);
    assert.strictEqual(recvMsg1Ev.message.text, sentMsg1.text);

    // Tiny valid 1x1 GIF89a binary sticker
    const gif1x1B64 = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    const stickerWait = waitChatMsg(nodeB.chat);
    const sentSticker = await nodeA.chat.sendMessage({
      roomId: dmToB,
      kind: 'sticker',
      image: { mime: 'image/gif', dataB64: gif1x1B64, name: 'party.gif' },
      replyToId: sentMsg1.id,
    });
    const recvStickerEv = await stickerWait;
    assert.strictEqual(recvStickerEv.message.kind, 'sticker');
    assert.strictEqual(recvStickerEv.message.image.dataB64, gif1x1B64);
    assert.strictEqual(recvStickerEv.message.replyTo?.id, sentMsg1.id);

    // 10c. Reaction sync (nodeB reacts 🔥 on sentMsg1 -> nodeA sees it)
    const reactWait = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Timeout waiting for reaction sync')), 5000);
      nodeA.chat.once('chat-message-updated', (ev) => {
        clearTimeout(t);
        resolve(ev);
      });
    });
    await nodeB.chat.toggleReaction({ roomId: dmToA, messageId: sentMsg1.id, emoji: '🔥' });
    const reactEv = await reactWait;
    assert.strictEqual(reactEv.message.reactions['🔥']?.length, 1);

    // 10d. Telegram Privacy: nodeB deletes nodeA's message FOR EVERYONE -> wiped from BOTH RAMs!
    const delWait = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Timeout waiting for remote delete sync')), 5000);
      nodeA.chat.once('chat-message-deleted', (ev) => {
        clearTimeout(t);
        resolve(ev);
      });
    });
    await nodeB.chat.deleteMessage({ roomId: dmToA, messageId: sentMsg1.id, forEveryone: true });
    const delEv = await delWait;
    assert.strictEqual(delEv.messageId, sentMsg1.id);
    assert.strictEqual(delEv.byRemote, true);
    assert.strictEqual(
      nodeA.chat.getState().rooms[dmToB].messages.some((m) => m.id === sentMsg1.id),
      false,
      'Deleted message MUST be wiped from sender RAM too'
    );

    // 10e. Telegram Privacy: nodeA clears entire chat FOR EVERYONE -> wiped from BOTH RAMs!
    const clearWait = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Timeout waiting for remote clear sync')), 5000);
      nodeB.chat.once('chat-room-cleared', (ev) => {
        clearTimeout(t);
        resolve(ev);
      });
    });
    await nodeA.chat.clearRoom({ roomId: dmToB, forEveryone: true });
    const clearEv = await clearWait;
    assert.strictEqual(clearEv.byRemote, true);
    assert.strictEqual(nodeB.chat.getState().rooms[dmToA].messages.length, 0);

    // 10f. Ephemeral Key Rotation Auto-Heal: nodeB rotates X25519 key while nodeA still holds stale key!
    nodeB.chat.crypto = new ChatCrypto(nodeB.id);
    const healedWait = waitChatMsg(nodeB.chat);
    const sentAfterRotate = await nodeA.chat.sendMessage({
      roomId: dmToB,
      kind: 'text',
      text: 'Auto-healed after peer restart key rotation!',
    });
    const recvAfterRotate = await healedWait;
    assert.strictEqual(sentAfterRotate.status, 'sent');
    assert.strictEqual(recvAfterRotate.message.text, 'Auto-healed after peer restart key rotation!');
    console.log(`  ✓ E2EE chat verified (${fpA.emojis} ${fpA.code}, tamper check, stickers, reactions, delete-for-both, clear-for-both & key rotation!)`);

    // ===== 11. LAN-Wide Encrypted Group Room, Self-Destruct TTL & Custom Sticker Pack Store =====
    console.log('\n[11/11] Testing LAN-wide E2EE group room, self-destruct burn-after-reading TTL & sticker store...');
    // Also test firewall-proof ROLE_SIGNAL reverse-connect inside LAN room!
    const lanMsgWait = waitChatMsg(nodeB.chat);
    const lanSent = await nodeA.chat.sendMessage({
      roomId: LAN_ROOM_ID,
      kind: 'text',
      text: '大家好！这是一条阅后即焚的局域网加密群聊消息 🔥',
      ttlSeconds: 15,
    });
    const lanRecv = await lanMsgWait;
    assert.strictEqual(lanSent.status, 'sent');
    assert.ok(lanSent.deliveredCount >= 1);
    assert.strictEqual(lanRecv.roomId, LAN_ROOM_ID);
    assert.strictEqual(lanRecv.message.scope, 'lan');
    assert.strictEqual(lanRecv.message.ttlSeconds, 15);
    assert.ok(lanRecv.message.expiresAt > Date.now());

    // Simulate expiration sweep on both nodes -> message must vanish cleanly from RAM!
    const lanRoomA = nodeA.chat.rooms.get(LAN_ROOM_ID);
    const lanRoomB = nodeB.chat.rooms.get(LAN_ROOM_ID);
    lanRoomA.messages.find((m) => m.id === lanSent.id).expiresAt = Date.now() - 10;
    lanRoomB.messages.find((m) => m.id === lanSent.id).expiresAt = Date.now() - 10;
    nodeA.chat._sweepExpiredMessages();
    nodeB.chat._sweepExpiredMessages();
    assert.strictEqual(lanRoomA.messages.some((m) => m.id === lanSent.id), false, 'Expired TTL message must vanish on sender');
    assert.strictEqual(lanRoomB.messages.some((m) => m.id === lanSent.id), false, 'Expired TTL message must vanish on receiver');

    // Custom Sticker Pack Store verification (add, dedupe, invalid MIME reject, remove)
    const stickerDir = path.join(tmpRoot, 'stickers-user-data');
    const stickerStore = new StickerStore(stickerDir);
    const add1 = stickerStore.addFromBuffer({ dataB64: gif1x1B64, mime: 'image/gif', name: 'party' });
    assert.strictEqual(add1.added, true);
    assert.strictEqual(add1.stickers.length, 1);
    const addDup = stickerStore.addFromBuffer({ dataB64: gif1x1B64, mime: 'image/gif', name: 'party-dup' });
    assert.strictEqual(addDup.duplicate, true);
    assert.strictEqual(addDup.stickers.length, 1);
    assert.throws(() => stickerStore.addFromBuffer({ dataB64: Buffer.from('not-an-image').toString('base64'), mime: 'text/plain' }));
    const rem = stickerStore.remove(add1.sticker.id);
    assert.strictEqual(rem.removed, true);
    assert.strictEqual(rem.stickers.length, 0);
    console.log('  ✓ LAN E2EE group room, self-destruct TTL sweep & custom sticker pack store verified');

    console.log('\nALL TESTS PASSED!');
  } finally {
    if (nodeA) {
      nodeA.chat.stop();
      await nodeA.discovery.stop().catch(() => {});
      await nodeA.engine.stop().catch(() => {});
    }
    if (nodeB) {
      nodeB.chat.stop();
      await nodeB.discovery.stop().catch(() => {});
      await nodeB.engine.stop().catch(() => {});
    }
    await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

run().catch((err) => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});
