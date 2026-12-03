'use strict';

process.env.UV_THREADPOOL_SIZE = '32';

const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');

const { DiscoveryService } = require('../src/core/discovery');
const { TransferEngine } = require('../src/core/transfer');

function waitDone(engine, id, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Benchmark timeout')), timeoutMs);
    const onU = (tr) => {
      if (tr.id === id && (tr.status === 'completed' || tr.status === 'error')) {
        clearTimeout(t);
        engine.off('transfer-update', onU);
        resolve(tr);
      }
    };
    engine.on('transfer-update', onU);
  });
}

async function createNode(name, saveDir, maxLanes) {
  const id = crypto.randomUUID();
  const discovery = new DiscoveryService({ id, name, platform: process.platform, transferPort: 0, discoveryPort: 41311 });
  const settings = { deviceId: id, deviceName: name, saveDir, maxLanes, autoAccept: true, trustedDeviceIds: [] };
  const engine = new TransferEngine({
    port: 0,
    getLocalInfo: () => discovery.getLocalInfo(),
    getSettings: () => settings,
  });
  const port = await engine.start();
  discovery.updateTransferPort(port);
  return { id, name, discovery, engine, port };
}

async function run() {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'warpdrop-bench-'));
  const saveB = path.join(tmp, 'recv');
  await fsp.mkdir(saveB, { recursive: true });

  const lanes = Number(process.argv[2]) || 6;
  const nodeA = await createNode('BenchA', path.join(tmp, 'recvA'), lanes);
  const nodeB = await createNode('BenchB', saveB, lanes);
  const peerB = { id: nodeB.id, name: 'BenchB', platform: process.platform, ip: '127.0.0.1', ips: ['127.0.0.1'], port: nodeB.port };

  try {
    // 1. 256 MB large file benchmark
    const bigFile = path.join(tmp, 'big-256mb.bin');
    const block = crypto.randomBytes(8 * 1024 * 1024);
    const ws = fs.createWriteStream(bigFile);
    for (let i = 0; i < 32; i++) {
      block.writeUInt32BE(i, 0);
      if (!ws.write(Buffer.from(block))) await new Promise((r) => ws.once('drain', r));
    }
    await new Promise((r) => ws.end(r));

    const txBig = await nodeA.engine.sendToPeer(peerB, [bigFile]);
    const resBig = await waitDone(nodeA.engine, txBig.id);
    if (resBig.status !== 'completed') throw new Error(resBig.error);

    // 2. 1,000 small files nested folder benchmark (~16 MB across 10 subdirs)
    const smallRoot = path.join(tmp, 'folder-1000');
    for (let d = 0; d < 10; d++) {
      const sub = path.join(smallRoot, `dir_${d}`);
      await fsp.mkdir(sub, { recursive: true });
      const batch = [];
      for (let f = 0; f < 100; f++) {
        const len = 4096 + ((d * 100 + f) * 521) % 24576;
        batch.push(fsp.writeFile(path.join(sub, `file_${f}.dat`), block.subarray(0, len)));
      }
      await Promise.all(batch);
    }

    const txSmall = await nodeA.engine.sendToPeer(peerB, [smallRoot]);
    const resSmall = await waitDone(nodeA.engine, txSmall.id);
    if (resSmall.status !== 'completed') throw new Error(resSmall.error);

    console.log(`BENCHMARK (lanes=${lanes}):`);
    console.log(`  256 MB single file : ${(resBig.avgSpeedBps / 1048576).toFixed(1)} MB/s (${resBig.elapsedMs} ms)`);
    console.log(`  1,000 small files  : ${(resSmall.avgSpeedBps / 1048576).toFixed(1)} MB/s (${resSmall.elapsedMs} ms, ${Math.round(1000 / (resSmall.elapsedMs / 1000))} files/sec)`);
  } finally {
    await nodeA.engine.stop().catch(() => {});
    await nodeB.engine.stop().catch(() => {});
    await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
