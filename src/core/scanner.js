'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const JUNK_FILES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini', '._ds_store']);

/**
 * Recursively scans dropped/selected files and folders with bounded concurrency.
 * Preserves full directory structure (including empty directories & 0-byte files).
 */
async function scanPaths(inputPaths, options = {}) {
  const skipJunk = options.skipJunk !== false;
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

  const uniqueInputs = [];
  const seenInputs = new Set();
  for (const p of inputPaths) {
    if (!p || typeof p !== 'string') continue;
    const resolved = path.resolve(p);
    if (!seenInputs.has(resolved)) {
      seenInputs.add(resolved);
      uniqueInputs.push(resolved);
    }
  }

  const items = []; // { index, absPath, relPath, size, mtimeMs }
  const dirs = [];  // relative dir paths (POSIX '/' separated)
  const topLevel = []; // { name, isDir }
  const visitedInodes = new Set();

  let totalBytes = 0;
  let lastReport = Date.now();

  // Deduplicate top-level names in case user selects two files with same name from different dirs
  const usedTopNames = new Set();
  function claimTopName(baseName, isDir) {
    let candidate = baseName || 'untitled';
    if (!usedTopNames.has(candidate)) {
      usedTopNames.add(candidate);
      return candidate;
    }
    const ext = isDir ? '' : path.extname(candidate);
    const stem = ext ? candidate.slice(0, -ext.length) : candidate;
    let i = 1;
    while (usedTopNames.has(`${stem} (${i})${ext}`)) i++;
    const finalName = `${stem} (${i})${ext}`;
    usedTopNames.add(finalName);
    return finalName;
  }

  async function walkDir(absDir, relDir) {
    let entries;
    try {
      entries = await fsp.readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }

    // Sort entries for predictable ordering
    entries.sort((a, b) => a.name.localeCompare(b.name));

    const subDirs = [];
    for (const entry of entries) {
      if (skipJunk && JUNK_FILES.has(entry.name.toLowerCase())) {
        continue;
      }
      const childAbs = path.join(absDir, entry.name);
      const childRel = relDir ? `${relDir}/${entry.name}` : entry.name;

      let stat;
      try {
        stat = entry.isSymbolicLink() ? await fsp.stat(childAbs) : await fsp.lstat(childAbs);
      } catch {
        continue; // skip broken symlink or unreadable file
      }

      if (stat.isDirectory()) {
        const inodeKey = stat.ino ? `${stat.dev}:${stat.ino}` : null;
        if (inodeKey) {
          if (visitedInodes.has(inodeKey)) continue; // break symlink cycles
          visitedInodes.add(inodeKey);
        }
        dirs.push(childRel);
        subDirs.push({ abs: childAbs, rel: childRel });
      } else if (stat.isFile()) {
        items.push({
          index: items.length,
          absPath: childAbs,
          relPath: childRel,
          size: stat.size,
          mtimeMs: Math.floor(stat.mtimeMs || Date.now()),
        });
        totalBytes += stat.size;
      }

      if (onProgress && Date.now() - lastReport > 120) {
        lastReport = Date.now();
        onProgress({ files: items.length, dirs: dirs.length, totalBytes });
      }
    }

    // Bounded concurrent traversal of child directories
    const CONCURRENCY = 8;
    for (let i = 0; i < subDirs.length; i += CONCURRENCY) {
      const batch = subDirs.slice(i, i + CONCURRENCY);
      await Promise.all(batch.map((d) => walkDir(d.abs, d.rel)));
    }
  }

  for (const absPath of uniqueInputs) {
    let stat;
    try {
      stat = await fsp.stat(absPath);
    } catch {
      continue;
    }
    const baseName = path.basename(absPath);

    if (stat.isDirectory()) {
      const topName = claimTopName(baseName, true);
      topLevel.push({ name: topName, isDir: true });
      dirs.push(topName);
      const inodeKey = stat.ino ? `${stat.dev}:${stat.ino}` : null;
      if (inodeKey) visitedInodes.add(inodeKey);
      await walkDir(absPath, topName);
    } else if (stat.isFile()) {
      const topName = claimTopName(baseName, false);
      topLevel.push({ name: topName, isDir: false });
      items.push({
        index: items.length,
        absPath,
        relPath: topName,
        size: stat.size,
        mtimeMs: Math.floor(stat.mtimeMs || Date.now()),
      });
      totalBytes += stat.size;
    }
  }

  // Re-index items sequentially (ensures 0..N-1)
  for (let i = 0; i < items.length; i++) {
    items[i].index = i;
  }

  return {
    items,
    dirs,
    topLevel,
    totalFiles: items.length,
    totalDirs: dirs.length,
    totalBytes,
  };
}

module.exports = {
  scanPaths,
};
