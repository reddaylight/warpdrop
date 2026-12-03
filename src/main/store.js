'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

function getDefaultDeviceName() {
  const raw = os.hostname() || 'WarpDrop Device';
  return raw.replace(/\.local$/i, '').slice(0, 40);
}

class SettingsStore {
  constructor(userDataDir, downloadsDir) {
    this.filePath = path.join(userDataDir, 'settings.json');
    this.defaults = {
      deviceId: crypto.randomUUID(),
      deviceName: getDefaultDeviceName(),
      saveDir: path.join(downloadsDir, 'WarpDrop'),
      maxLanes: 8,
      autoAccept: false,
      autoCopyText: false,
      trustedDeviceIds: [],
      minimizeToTray: true,
      dismissedSetupTip: false,
    };
    this.data = this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        const merged = {
          ...this.defaults,
          ...parsed,
          trustedDeviceIds: Array.isArray(parsed.trustedDeviceIds) ? parsed.trustedDeviceIds : [],
        };
        merged.maxLanes = Math.max(1, Math.min(12, Number(merged.maxLanes) || 8));
        if (!merged.deviceId) merged.deviceId = crypto.randomUUID();
        if (!merged.deviceName) merged.deviceName = getDefaultDeviceName();
        if (!merged.saveDir) merged.saveDir = this.defaults.saveDir;
        return merged;
      }
    } catch {
      // Fall back to defaults if corrupt
    }
    this._save(this.defaults);
    return { ...this.defaults };
  }

  _save(obj) {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(obj, null, 2), 'utf8');
    } catch {
      // Ignore write failures
    }
  }

  getAll() {
    return { ...this.data, trustedDeviceIds: [...this.data.trustedDeviceIds] };
  }

  update(patch) {
    if (!patch || typeof patch !== 'object') return this.getAll();

    if (typeof patch.deviceName === 'string' && patch.deviceName.trim()) {
      this.data.deviceName = patch.deviceName.trim().slice(0, 48);
    }
    if (typeof patch.saveDir === 'string' && patch.saveDir.trim()) {
      this.data.saveDir = path.resolve(patch.saveDir.trim());
    }
    if (patch.maxLanes !== undefined) {
      this.data.maxLanes = Math.max(1, Math.min(12, Number(patch.maxLanes) || 8));
    }
    if (typeof patch.autoAccept === 'boolean') {
      this.data.autoAccept = patch.autoAccept;
    }
    if (typeof patch.autoCopyText === 'boolean') {
      this.data.autoCopyText = patch.autoCopyText;
    }
    if (typeof patch.minimizeToTray === 'boolean') {
      this.data.minimizeToTray = patch.minimizeToTray;
    }
    if (typeof patch.dismissedSetupTip === 'boolean') {
      this.data.dismissedSetupTip = patch.dismissedSetupTip;
    }
    if (Array.isArray(patch.trustedDeviceIds)) {
      this.data.trustedDeviceIds = Array.from(new Set(patch.trustedDeviceIds.map(String)));
    }

    this._save(this.data);
    return this.getAll();
  }

  trustDevice(deviceId) {
    if (!deviceId) return this.getAll();
    const id = String(deviceId);
    if (!this.data.trustedDeviceIds.includes(id)) {
      this.data.trustedDeviceIds.push(id);
      this._save(this.data);
    }
    return this.getAll();
  }

  clearTrustedDevices() {
    this.data.trustedDeviceIds = [];
    this._save(this.data);
    return this.getAll();
  }
}

module.exports = {
  SettingsStore,
};
