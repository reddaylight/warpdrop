'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const targetDir = path.resolve(process.argv[2] || path.join(__dirname, '..', 'dist'));
const RELEASE_EXTS = new Set(['.dmg', '.exe', '.zip']);

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(filePath);
    rs.on('data', (chunk) => hash.update(chunk));
    rs.on('end', () => resolve(hash.digest('hex')));
    rs.on('error', reject);
  });
}

async function main() {
  if (!fs.existsSync(targetDir)) {
    throw new Error(`Directory not found: ${targetDir}`);
  }
  const files = fs
    .readdirSync(targetDir)
    .filter((f) => RELEASE_EXTS.has(path.extname(f).toLowerCase()))
    .sort();

  const lines = [];
  for (const name of files) {
    const full = path.join(targetDir, name);
    const stat = fs.statSync(full);
    if (!stat.isFile()) continue;
    const digest = await sha256File(full);
    lines.push(`${digest}  ${name}`);
  }

  const outFile = path.join(targetDir, 'SHA256SUMS.txt');
  fs.writeFileSync(outFile, lines.join('\n') + (lines.length ? '\n' : ''), 'utf8');
  console.log(`Generated ${outFile} (${lines.length} files):`);
  for (const l of lines) console.log(`  ${l}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
