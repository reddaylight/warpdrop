'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAX_STICKERS = 60;
const MAX_STICKER_BYTES = 8 * 1024 * 1024; // 8 MB (supports rich animated GIFs)

const MIME_TO_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
};

const EXT_TO_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

function detectImageMimeFromHeader(buf, fallbackExt = '') {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return EXT_TO_MIME[fallbackExt.toLowerCase()] || null;
  // PNG: 89 50 4E 47
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  // GIF: GIF87a / GIF89a
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'image/gif';
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  // WEBP: RIFF....WEBP
  if (
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  return EXT_TO_MIME[fallbackExt.toLowerCase()] || null;
}

/**
 * Local Favorite Stickers Pack Store.
 * Stores ONLY user-favorited sticker/GIF templates in `<userData>/stickers/` — never chat messages.
 */
class StickerStore {
  constructor(userDataDir) {
    this.dir = path.join(userDataDir, 'stickers');
    this.indexFile = path.join(this.dir, 'index.json');
    fs.mkdirSync(this.dir, { recursive: true });
    this.items = this._loadIndex();
  }

  _loadIndex() {
    try {
      if (!fs.existsSync(this.indexFile)) return [];
      const parsed = JSON.parse(fs.readFileSync(this.indexFile, 'utf8'));
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((it) => it && it.id && it.file && fs.existsSync(path.join(this.dir, it.file)));
    } catch {
      return [];
    }
  }

  _saveIndex() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.indexFile, JSON.stringify(this.items, null, 2), 'utf8');
    } catch {
      // ignore disk errors
    }
  }

  list() {
    const out = [];
    for (const item of this.items) {
      try {
        const buf = fs.readFileSync(path.join(this.dir, item.file));
        out.push({
          id: item.id,
          name: item.name,
          mime: item.mime,
          dataB64: buf.toString('base64'),
          createdAt: item.createdAt,
        });
      } catch {
        // skip missing file
      }
    }
    return out;
  }

  addFromBuffer({ dataB64, mime, name = 'sticker' }) {
    if (typeof dataB64 !== 'string' || !dataB64) {
      throw new Error('表情包数据为空');
    }
    const buf = Buffer.from(dataB64, 'base64');
    if (buf.length === 0 || buf.length > MAX_STICKER_BYTES) {
      throw new Error('表情包大小不能超过 8 MB');
    }
    const detectedMime = detectImageMimeFromHeader(buf) || mime;
    const ext = MIME_TO_EXT[detectedMime];
    if (!ext) {
      throw new Error('仅支持 PNG / JPG / GIF / WebP 格式表情包');
    }

    const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
    const existing = this.items.find((it) => it.id === hash);
    if (existing) {
      return {
        added: false,
        duplicate: true,
        sticker: {
          id: existing.id,
          name: existing.name,
          mime: existing.mime,
          dataB64: buf.toString('base64'),
          createdAt: existing.createdAt,
        },
        stickers: this.list(),
      };
    }

    if (this.items.length >= MAX_STICKERS) {
      throw new Error(`最多收藏 ${MAX_STICKERS} 个自定义表情包，请先移除不常用的`);
    }

    const file = `${hash}${ext}`;
    fs.writeFileSync(path.join(this.dir, file), buf);
    const entry = {
      id: hash,
      name: String(name || '表情包').slice(0, 48),
      mime: detectedMime,
      file,
      createdAt: Date.now(),
    };
    this.items.unshift(entry);
    this._saveIndex();

    return {
      added: true,
      duplicate: false,
      sticker: {
        id: entry.id,
        name: entry.name,
        mime: entry.mime,
        dataB64: buf.toString('base64'),
        createdAt: entry.createdAt,
      },
      stickers: this.list(),
    };
  }

  addFromFile(filePath) {
    if (!filePath || !fs.existsSync(filePath)) {
      throw new Error('找不到所选图片文件');
    }
    const stat = fs.statSync(filePath);
    if (stat.size === 0 || stat.size > MAX_STICKER_BYTES) {
      throw new Error('表情包文件大小不能超过 8 MB');
    }
    const buf = fs.readFileSync(filePath);
    const ext = path.extname(filePath);
    const mime = detectImageMimeFromHeader(buf, ext);
    if (!mime || !MIME_TO_EXT[mime]) {
      throw new Error('仅支持 PNG / JPG / GIF / WebP 格式图片');
    }
    return this.addFromBuffer({
      dataB64: buf.toString('base64'),
      mime,
      name: path.basename(filePath, ext),
    });
  }

  remove(id) {
    const idx = this.items.findIndex((it) => it.id === id);
    if (idx < 0) return { removed: false, stickers: this.list() };
    const [removed] = this.items.splice(idx, 1);
    try {
      fs.rmSync(path.join(this.dir, removed.file), { force: true });
    } catch {
      // ignore
    }
    this._saveIndex();
    return { removed: true, stickers: this.list() };
  }
}

module.exports = {
  StickerStore,
  detectImageMimeFromHeader,
  MIME_TO_EXT,
};
