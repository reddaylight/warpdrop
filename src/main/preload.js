'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribe(channel, callback) {
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('warpdrop', {
  platform: process.platform,
  arch: process.arch,

  getState: () => ipcRenderer.invoke('app:get-state'),
  refreshPeers: () => ipcRenderer.invoke('discovery:refresh'),
  probeHost: (host, port) => ipcRenderer.invoke('discovery:probe-host', { host, port }),
  scanSubnet: () => ipcRenderer.invoke('discovery:scan-subnet'),

  pickFiles: () => ipcRenderer.invoke('dialog:pick-files'),
  pickFolders: () => ipcRenderer.invoke('dialog:pick-folders'),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return file?.path || '';
    }
  },

  sendPaths: (peerId, paths) => ipcRenderer.invoke('transfer:send', { peerId, paths }),
  sendText: (peerId, text, format = 'auto', title = '') =>
    ipcRenderer.invoke('transfer:send-text', { peerId, text, format, title }),
  acceptTransfer: (transferId, trustSender = false) =>
    ipcRenderer.invoke('transfer:accept', { transferId, trustSender }),
  rejectTransfer: (transferId) => ipcRenderer.invoke('transfer:reject', { transferId }),
  cancelTransfer: (transferId) => ipcRenderer.invoke('transfer:cancel', { transferId }),
  clearFinished: () => ipcRenderer.invoke('transfer:clear-finished'),

  revealInFolder: (targetPath) => ipcRenderer.invoke('shell:reveal', targetPath),
  openSaveDir: () => ipcRenderer.invoke('shell:open-save-dir'),
  chooseSaveDir: () => ipcRenderer.invoke('settings:choose-save-dir'),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  clearTrustedDevices: () => ipcRenderer.invoke('settings:clear-trusted'),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  readClipboardText: () => ipcRenderer.invoke('clipboard:read'),
  readClipboardImage: () => ipcRenderer.invoke('clipboard:read-image'),
  writeClipboardImage: (dataB64) => ipcRenderer.invoke('clipboard:write-image', { dataB64 }),
  saveTextAsFile: (text, defaultName) =>
    ipcRenderer.invoke('shell:save-text-file', { text, defaultName }),
  saveImageAsFile: (dataB64, mime, defaultName) =>
    ipcRenderer.invoke('shell:save-image-file', { dataB64, mime, defaultName }),
  openExternalUrl: (url) => ipcRenderer.invoke('shell:open-external', url),
  checkReadiness: () => ipcRenderer.invoke('system:check-readiness'),
  openMacLocalNetworkSettings: () => ipcRenderer.invoke('system:open-macos-local-network'),
  allowWindowsFirewall: () => ipcRenderer.invoke('system:allow-windows-firewall'),

  // Ephemeral E2EE Chat & Custom Stickers API
  getChatState: () => ipcRenderer.invoke('chat:get-state'),
  sendChatMessage: (payload) => ipcRenderer.invoke('chat:send-message', payload),
  deleteChatMessage: (roomId, messageId, forEveryone = true) =>
    ipcRenderer.invoke('chat:delete-message', { roomId, messageId, forEveryone }),
  clearChatRoom: (roomId, forEveryone = true) =>
    ipcRenderer.invoke('chat:clear-room', { roomId, forEveryone }),
  toggleChatReaction: (roomId, messageId, emoji) =>
    ipcRenderer.invoke('chat:toggle-reaction', { roomId, messageId, emoji }),
  setChatTtl: (roomId, ttlSeconds) =>
    ipcRenderer.invoke('chat:set-ttl', { roomId, ttlSeconds }),
  markChatRead: (roomId) => ipcRenderer.invoke('chat:mark-read', { roomId }),
  pickChatImage: () => ipcRenderer.invoke('chat:pick-image'),
  listStickers: () => ipcRenderer.invoke('stickers:list'),
  addStickerFiles: () => ipcRenderer.invoke('stickers:add-file'),
  addStickerData: (payload) => ipcRenderer.invoke('stickers:add-data', payload),
  removeSticker: (id) => ipcRenderer.invoke('stickers:remove', { id }),

  onPeersChanged: (cb) => subscribe('peers:changed', cb),
  onTransferUpdate: (cb) => subscribe('transfer:update', cb),
  onTransfersCleared: (cb) => subscribe('transfer:cleared', cb),
  onIncomingOffer: (cb) => subscribe('transfer:incoming-offer', cb),
  onIncomingText: (cb) => subscribe('transfer:incoming-text', cb),
  onScanProgress: (cb) => subscribe('discovery:scan-progress', cb),
  onSettingsChanged: (cb) => subscribe('settings:changed', cb),
  onChatMessage: (cb) => subscribe('chat:message', cb),
  onChatMessageUpdated: (cb) => subscribe('chat:message-updated', cb),
  onChatMessageDeleted: (cb) => subscribe('chat:message-deleted', cb),
  onChatRoomCleared: (cb) => subscribe('chat:room-cleared', cb),
  onChatMessagesExpired: (cb) => subscribe('chat:messages-expired', cb),
  onChatRoomsChanged: (cb) => subscribe('chat:rooms-changed', cb),
  onChatFocusRoom: (cb) => subscribe('chat:focus-room', cb),
});
