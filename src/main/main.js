'use strict';

// Boost libuv disk I/O thread pool BEFORE any fs operations so 8+ lanes × 4 pipelined writes never stall on disk threads
process.env.UV_THREADPOOL_SIZE = '32';

const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  ipcMain,
  dialog,
  shell,
  clipboard,
  nativeImage,
  Notification,
} = require('electron');

const { SettingsStore } = require('./store');
const { StickerStore, detectImageMimeFromHeader, MIME_TO_EXT } = require('./stickers');
const { DiscoveryService } = require('../core/discovery');
const { TransferEngine } = require('../core/transfer');
const { ChatEngine } = require('../core/chat-engine');
const { DEFAULT_TRANSFER_PORT } = require('../core/protocol');
const { formatBytes } = require('../core/utils');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const ASSETS_DIR = path.join(ROOT_DIR, 'assets');

let mainWindow = null;
let tray = null;
let store = null;
let stickerStore = null;
let discovery = null;
let transferEngine = null;
let chatEngine = null;
let isQuitting = false;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function showMainWindow() {
  if (!mainWindow) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createMainWindow() {
  const isMac = process.platform === 'darwin';

  mainWindow = new BrowserWindow({
    width: 980,
    height: 680,
    minWidth: 780,
    minHeight: 540,
    title: 'WarpDrop',
    backgroundColor: '#f6f7fa',
    show: false,
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: isMac ? { x: 16, y: 16 } : undefined,
    autoHideMenuBar: !isMac,
    icon: path.join(ASSETS_DIR, 'logo.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting && store?.getAll().minimizeToTray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function createTray() {
  const isMac = process.platform === 'darwin';
  let icon;
  if (isMac) {
    const templatePath = path.join(ASSETS_DIR, 'trayTemplate.png');
    icon = nativeImage.createFromPath(templatePath);
    icon.setTemplateImage(true);
  } else {
    icon = nativeImage.createFromPath(path.join(ASSETS_DIR, 'tray-color.png'));
  }

  tray = new Tray(icon);
  tray.setToolTip('WarpDrop 极速局域网快传');

  tray.on('click', () => {
    if (!mainWindow) {
      showMainWindow();
      return;
    }
    if (mainWindow.isVisible() && mainWindow.isFocused()) {
      if (!isMac) mainWindow.hide();
    } else {
      showMainWindow();
    }
  });

  updateTrayMenu();
}

function updateTrayMenu() {
  if (!tray || !store || !discovery) return;
  const settings = store.getAll();
  const local = discovery.getLocalInfo();
  const peerCount = discovery.getPeers().length;

  const menu = Menu.buildFromTemplate([
    { label: `WarpDrop · ${settings.deviceName}`, enabled: false },
    { label: `本机地址: ${local.primaryIp}:${local.port} (${peerCount} 台在线)`, enabled: false },
    { type: 'separator' },
    {
      label: '显示主窗口',
      click: () => showMainWindow(),
    },
    {
      label: '打开接收文件夹',
      click: () => {
        fs.mkdirSync(settings.saveDir, { recursive: true });
        shell.openPath(settings.saveDir);
      },
    },
    {
      label: '刷新局域网探测',
      click: () => discovery.refresh(),
    },
    { type: 'separator' },
    {
      label: '自动接收所有传入文件',
      type: 'checkbox',
      checked: Boolean(settings.autoAccept),
      click: (item) => {
        const next = store.update({ autoAccept: item.checked });
        sendToRenderer('settings:changed', next);
        updateTrayMenu();
      },
    },
    { type: 'separator' },
    {
      label: '退出 WarpDrop',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
}

function showSystemNotification(title, body, onClick) {
  if (!Notification.isSupported()) return;
  try {
    const n = new Notification({ title, body, silent: false });
    if (typeof onClick === 'function') {
      n.on('click', onClick);
    }
    n.show();
  } catch {
    // Ignore OS notification permission issues
  }
}

async function initCoreServices() {
  store = new SettingsStore(app.getPath('userData'), app.getPath('downloads'));
  stickerStore = new StickerStore(app.getPath('userData'));
  const settings = store.getAll();
  fs.mkdirSync(settings.saveDir, { recursive: true });

  discovery = new DiscoveryService({
    id: settings.deviceId,
    name: settings.deviceName,
    platform: process.platform,
    arch: process.arch,
    version: app.getVersion(),
    transferPort: DEFAULT_TRANSFER_PORT,
  });

  transferEngine = new TransferEngine({
    port: DEFAULT_TRANSFER_PORT,
    getLocalInfo: () => discovery.getLocalInfo(),
    getSettings: () => store.getAll(),
    requestReverseConnect: (peer, transferId) => discovery.sendReverseConnectRequest(peer, transferId),
  });

  chatEngine = new ChatEngine({
    getLocalInfo: () => discovery.getLocalInfo(),
    getPeers: () => discovery.getPeers(),
    sendChatPacket: (peer, packet) => transferEngine.sendChatPacket(peer, packet),
  });

  transferEngine.setChatPacketHandler((msg, meta) => chatEngine.handleIncomingPacket(msg, meta));
  discovery.updateChatPubKey(chatEngine.getPublicKeyB64());

  const boundPort = await transferEngine.start();
  discovery.updateTransferPort(boundPort);
  await discovery.start();

  discovery.on('reverse-connect-request', (req) => {
    transferEngine.handleReverseConnectRequest(req);
  });

  discovery.on('peers-changed', (peers) => {
    transferEngine.syncPeerSignals(peers);
    chatEngine.syncPeers(peers);
    sendToRenderer('peers:changed', peers);
    updateTrayMenu();
  });

  // Periodically heal persistent TCP signal channels if network interfaces change
  const signalHealTimer = setInterval(() => {
    if (discovery && transferEngine) {
      transferEngine.syncPeerSignals(discovery.getPeers());
    }
  }, 8000);
  if (signalHealTimer.unref) signalHealTimer.unref();

  transferEngine.on('transfer-update', (t) => {
    sendToRenderer('transfer:update', t);
    if (t.status === 'completed' && t.direction === 'receive') {
      if (!mainWindow || !mainWindow.isVisible() || !mainWindow.isFocused()) {
        const mbps = (t.avgSpeedBps / (1024 * 1024)).toFixed(1);
        showSystemNotification(
          `已接收来自 ${t.peer.name} 的文件`,
          `${t.title} (${formatBytes(t.totalBytes)} · 均速 ${mbps} MB/s)`,
          () => {
            if (t.revealPath) shell.showItemInFolder(t.revealPath);
            else showMainWindow();
          }
        );
      }
    }
  });

  transferEngine.on('transfers-cleared', () => {
    sendToRenderer('transfer:cleared', {});
  });

  transferEngine.on('incoming-offer', (offer) => {
    sendToRenderer('transfer:incoming-offer', offer);
    if (!mainWindow || !mainWindow.isVisible() || !mainWindow.isFocused()) {
      showSystemNotification(
        `${offer.peer.name} 请求发送文件`,
        `${offer.title} (${formatBytes(offer.totalBytes)})，点击查看`,
        () => showMainWindow()
      );
    }
  });

  transferEngine.on('incoming-text', (item) => {
    const settings = store.getAll();
    if (settings.autoCopyText && typeof item.text === 'string') {
      clipboard.writeText(item.text);
    }
    chatEngine.ingestLegacyTextTransfer(item);
    sendToRenderer('transfer:incoming-text', item);
    if (!mainWindow || !mainWindow.isVisible() || !mainWindow.isFocused()) {
      const extra = settings.autoCopyText ? '（已自动复制到剪贴板）' : '，点击查看或复制';
      showSystemNotification(
        `收到来自 ${item.peer.name} 的文本`,
        `${item.title}${extra}`,
        () => showMainWindow()
      );
    }
  });

  // Ephemeral E2EE Chat Events
  chatEngine.on('chat-message', (ev) => sendToRenderer('chat:message', ev));
  chatEngine.on('chat-message-updated', (ev) => sendToRenderer('chat:message-updated', ev));
  chatEngine.on('chat-message-deleted', (ev) => sendToRenderer('chat:message-deleted', ev));
  chatEngine.on('chat-room-cleared', (ev) => sendToRenderer('chat:room-cleared', ev));
  chatEngine.on('chat-messages-expired', (ev) => sendToRenderer('chat:messages-expired', ev));
  chatEngine.on('chat-rooms-changed', (ev) => sendToRenderer('chat:rooms-changed', ev));

  chatEngine.on('chat-incoming-notify', ({ roomId, roomName, message }) => {
    const settings = store.getAll();
    if (
      settings.autoCopyText &&
      message.kind === 'text' &&
      !message.ttlSeconds &&
      typeof message.text === 'string' &&
      message.text.trim()
    ) {
      clipboard.writeText(message.text);
    }
    if (!mainWindow || !mainWindow.isVisible() || !mainWindow.isFocused()) {
      const title =
        message.scope === 'lan'
          ? `[局域网群聊] ${message.sender?.name || '设备'}`
          : `${message.sender?.name || roomName} 发来加密消息`;
      let body;
      if (message.ttlSeconds > 0) {
        body = `🔥 收到一条阅后即焚加密消息（${message.ttlSeconds}秒销毁），点击查看`;
      } else if (message.kind === 'sticker') {
        body = '[表情包]';
      } else if (message.kind === 'image') {
        body = '[图片]';
      } else {
        const preview = String(message.text || '').replace(/\s+/g, ' ').trim().slice(0, 70);
        body = settings.autoCopyText ? `${preview}（已自动复制）` : preview;
      }
      showSystemNotification(title, body, () => {
        showMainWindow();
        sendToRenderer('chat:focus-room', { roomId });
      });
    }
  });
}

function registerIpcHandlers() {
  ipcMain.handle('app:get-state', () => {
    return {
      local: discovery.getLocalInfo(),
      settings: store.getAll(),
      peers: discovery.getPeers(),
      transfers: transferEngine.getAllTransfers(),
      chat: chatEngine.getState(),
      stickers: stickerStore.list(),
    };
  });

  ipcMain.handle('discovery:refresh', () => {
    discovery.refresh();
    return {
      local: discovery.getLocalInfo(),
      peers: discovery.getPeers(),
    };
  });

  ipcMain.handle('discovery:probe-host', async (_event, { host, port }) => {
    const cleanHost = String(host || '').trim();
    if (!cleanHost) throw new Error('请输入有效的局域网 IP 地址');
    let targetHost = cleanHost;
    let targetPort = Number(port) || DEFAULT_TRANSFER_PORT;
    if (cleanHost.includes(':')) {
      const [h, p] = cleanHost.split(':');
      targetHost = h.trim();
      const parsedPort = Number(p);
      if (parsedPort > 0 && parsedPort <= 65535) targetPort = parsedPort;
    }
    return await discovery.probeHost(targetHost, targetPort, 2500, true);
  });

  ipcMain.handle('discovery:scan-subnet', async () => {
    return await discovery.scanSubnet(DEFAULT_TRANSFER_PORT, (progress) => {
      sendToRenderer('discovery:scan-progress', progress);
    });
  });

  ipcMain.handle('dialog:pick-files', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择要高速发送的文件',
      properties: ['openFile', 'multiSelections'],
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('dialog:pick-folders', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择要高速发送的文件夹',
      properties: ['openDirectory', 'multiSelections'],
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('transfer:send', async (_event, { peerId, paths }) => {
    const peer = discovery.getPeers().find((p) => p.id === peerId);
    if (!peer) throw new Error('目标设备已离线，请刷新探测');
    return await transferEngine.sendToPeer(peer, paths);
  });

  ipcMain.handle('transfer:send-text', async (_event, { peerId, text, format, title }) => {
    const peer = discovery.getPeers().find((p) => p.id === peerId);
    if (!peer) throw new Error('目标设备已离线，请刷新探测');
    return await transferEngine.sendTextToPeer(peer, text, { format, title });
  });

  ipcMain.handle('transfer:accept', async (_event, { transferId, trustSender }) => {
    const all = transferEngine.getAllTransfers();
    const target = all.find((t) => t.id === transferId);
    if (trustSender && target?.peer?.id) {
      const next = store.trustDevice(target.peer.id);
      sendToRenderer('settings:changed', next);
    }
    return await transferEngine.acceptTransfer(transferId);
  });

  ipcMain.handle('transfer:reject', async (_event, { transferId }) => {
    return await transferEngine.rejectTransfer(transferId);
  });

  ipcMain.handle('transfer:cancel', async (_event, { transferId }) => {
    return await transferEngine.cancelTransfer(transferId);
  });

  ipcMain.handle('transfer:clear-finished', () => {
    transferEngine.clearFinished();
    return true;
  });

  ipcMain.handle('shell:reveal', (_event, targetPath) => {
    if (targetPath && fs.existsSync(targetPath)) {
      shell.showItemInFolder(targetPath);
      return true;
    }
    const saveDir = store.getAll().saveDir;
    fs.mkdirSync(saveDir, { recursive: true });
    shell.openPath(saveDir);
    return true;
  });

  ipcMain.handle('shell:open-save-dir', () => {
    const saveDir = store.getAll().saveDir;
    fs.mkdirSync(saveDir, { recursive: true });
    shell.openPath(saveDir);
    return true;
  });

  ipcMain.handle('settings:choose-save-dir', async () => {
    const current = store.getAll().saveDir;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择文件接收保存目录',
      defaultPath: current,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const updated = store.update({ saveDir: res.filePaths[0] });
    sendToRenderer('settings:changed', updated);
    updateTrayMenu();
    return updated;
  });

  ipcMain.handle('settings:update', (_event, patch) => {
    const updated = store.update(patch);
    if (patch?.deviceName) {
      discovery.updateDeviceName(updated.deviceName);
    }
    sendToRenderer('settings:changed', updated);
    updateTrayMenu();
    return {
      settings: updated,
      local: discovery.getLocalInfo(),
    };
  });

  ipcMain.handle('settings:clear-trusted', () => {
    const updated = store.clearTrustedDevices();
    sendToRenderer('settings:changed', updated);
    return updated;
  });

  ipcMain.handle('clipboard:write', (_event, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });

  ipcMain.handle('clipboard:read', () => {
    return clipboard.readText() || '';
  });

  ipcMain.handle('clipboard:read-image', () => {
    try {
      const img = clipboard.readImage();
      if (!img || img.isEmpty()) return null;
      const pngBuf = img.toPNG();
      if (!pngBuf || pngBuf.length === 0 || pngBuf.length > 12 * 1024 * 1024) return null;
      const sz = img.getSize();
      return {
        mime: 'image/png',
        dataB64: pngBuf.toString('base64'),
        width: sz.width,
        height: sz.height,
        name: `clipboard-${Date.now()}.png`,
      };
    } catch {
      return null;
    }
  });

  ipcMain.handle('clipboard:write-image', (_event, { dataB64 }) => {
    try {
      const buf = Buffer.from(String(dataB64 || ''), 'base64');
      const img = nativeImage.createFromBuffer(buf);
      if (img.isEmpty()) return false;
      clipboard.writeImage(img);
      return true;
    } catch {
      return false;
    }
  });

  // ==================== Ephemeral E2EE Chat & Sticker Pack IPC ====================

  ipcMain.handle('chat:get-state', () => chatEngine.getState());

  ipcMain.handle('chat:send-message', async (_event, payload) => {
    return await chatEngine.sendMessage(payload || {});
  });

  ipcMain.handle('chat:delete-message', async (_event, payload) => {
    return await chatEngine.deleteMessage(payload || {});
  });

  ipcMain.handle('chat:clear-room', async (_event, payload) => {
    return await chatEngine.clearRoom(payload || {});
  });

  ipcMain.handle('chat:toggle-reaction', async (_event, payload) => {
    return await chatEngine.toggleReaction(payload || {});
  });

  ipcMain.handle('chat:set-ttl', async (_event, { roomId, ttlSeconds }) => {
    return await chatEngine.setRoomTtl(roomId, ttlSeconds, true);
  });

  ipcMain.handle('chat:mark-read', (_event, { roomId }) => {
    chatEngine.markRead(roomId);
    return true;
  });

  ipcMain.handle('chat:pick-image', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择图片或 GIF 表情包',
      properties: ['openFile'],
      filters: [{ name: '图片与 GIF 表情包', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const fp = res.filePaths[0];
    const stat = fs.statSync(fp);
    if (stat.size === 0 || stat.size > 12 * 1024 * 1024) {
      throw new Error('单张图片或 GIF 大小不能超过 12 MB');
    }
    const buf = fs.readFileSync(fp);
    const mime = detectImageMimeFromHeader(buf, path.extname(fp));
    if (!mime || !MIME_TO_EXT[mime]) {
      throw new Error('仅支持 PNG / JPG / GIF / WebP 格式');
    }
    return {
      mime,
      dataB64: buf.toString('base64'),
      name: path.basename(fp),
    };
  });

  ipcMain.handle('shell:save-image-file', async (_event, { dataB64, mime, defaultName }) => {
    const saveDir = store.getAll().saveDir;
    fs.mkdirSync(saveDir, { recursive: true });
    const ext = MIME_TO_EXT[mime] || '.png';
    let safeName = String(defaultName || `warpdrop-image${ext}`).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
    if (!safeName.toLowerCase().endsWith(ext)) safeName += ext;
    const res = await dialog.showSaveDialog(mainWindow, {
      title: '保存图片 / 表情包',
      defaultPath: path.join(saveDir, safeName),
    });
    if (res.canceled || !res.filePath) return { saved: false };
    await fs.promises.writeFile(res.filePath, Buffer.from(String(dataB64 || ''), 'base64'));
    return { saved: true, filePath: res.filePath };
  });

  ipcMain.handle('stickers:list', () => stickerStore.list());

  ipcMain.handle('stickers:add-file', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '导入图片 / GIF 到我的表情包',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '表情包图片与 GIF', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }],
    });
    if (res.canceled || !res.filePaths.length) return { addedCount: 0, stickers: stickerStore.list() };
    let addedCount = 0;
    let lastErr = null;
    for (const fp of res.filePaths) {
      try {
        const r = stickerStore.addFromFile(fp);
        if (r.added) addedCount++;
      } catch (err) {
        lastErr = err.message;
      }
    }
    return { addedCount, error: lastErr, stickers: stickerStore.list() };
  });

  ipcMain.handle('stickers:add-data', (_event, payload) => {
    return stickerStore.addFromBuffer(payload || {});
  });

  ipcMain.handle('stickers:remove', (_event, { id }) => {
    return stickerStore.remove(id);
  });

  ipcMain.handle('shell:save-text-file', async (_event, { text, defaultName }) => {
    const saveDir = store.getAll().saveDir;
    fs.mkdirSync(saveDir, { recursive: true });
    const safeName = String(defaultName || 'snippet.txt').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
    const res = await dialog.showSaveDialog(mainWindow, {
      title: '将文本保存为文件',
      defaultPath: path.join(saveDir, safeName),
    });
    if (res.canceled || !res.filePath) {
      return { saved: false };
    }
    await fs.promises.writeFile(res.filePath, String(text ?? ''), 'utf8');
    return { saved: true, filePath: res.filePath };
  });

  ipcMain.handle('shell:open-external', async (_event, rawUrl) => {
    const url = String(rawUrl || '').trim();
    if (!/^https?:\/\/[^\s<>"]+$/i.test(url)) return false;
    await shell.openExternal(url);
    return true;
  });

  ipcMain.handle('system:check-readiness', async () => {
    const local = discovery.getLocalInfo();
    const settings = store.getAll();
    const hasLanIp = Boolean(local.primaryIp && local.primaryIp !== '127.0.0.1');
    let windowsFirewallAllowed = null;

    if (process.platform === 'win32') {
      windowsFirewallAllowed = await new Promise((resolve) => {
        execFile(
          'netsh',
          ['advfirewall', 'firewall', 'show', 'rule', 'name=WarpDrop TCP'],
          { windowsHide: true },
          (err) => resolve(!err)
        );
      });
    }

    return {
      platform: process.platform,
      hasLanIp,
      primaryIp: local.primaryIp,
      allLanIps: local.ips || [],
      transferPort: transferEngine?.port || DEFAULT_TRANSFER_PORT,
      discoveryPort: discovery?.boundDiscoveryPort || 41234,
      windowsFirewallAllowed,
      dismissedSetupTip: Boolean(settings.dismissedSetupTip),
    };
  });

  ipcMain.handle('system:open-macos-local-network', async () => {
    if (process.platform !== 'darwin') return false;
    try {
      await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork');
      return true;
    } catch {
      await shell.openExternal('x-apple.systempreferences:com.apple.preference.security');
      return true;
    }
  });

  ipcMain.handle('system:allow-windows-firewall', async () => {
    if (process.platform !== 'win32') {
      return { ok: false, message: '仅 Windows 系统需要放行防火墙规则' };
    }
    const tcpPort = transferEngine?.port || DEFAULT_TRANSFER_PORT;
    const exePath = process.execPath.replace(/"/g, '');
    const innerCmd =
      `netsh advfirewall firewall delete rule name="WarpDrop TCP" & ` +
      `netsh advfirewall firewall delete rule name="WarpDrop UDP" & ` +
      `netsh advfirewall firewall delete rule name="WarpDrop App" & ` +
      `netsh advfirewall firewall add rule name="WarpDrop TCP" dir=in action=allow protocol=TCP localport=${tcpPort} profile=any & ` +
      `netsh advfirewall firewall add rule name="WarpDrop UDP" dir=in action=allow protocol=UDP localport=41234 profile=any & ` +
      `netsh advfirewall firewall add rule name="WarpDrop App" dir=in action=allow program="${exePath}" profile=any`;
    const psCmd = `Start-Process cmd.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '/c','${innerCmd.replace(/'/g, "''")}'`;
    return await new Promise((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCmd], { windowsHide: true }, (err) => {
        if (err) {
          resolve({ ok: false, message: '未获取管理员授权或已取消，可在系统提示中点击「是」完成放行' });
        } else {
          resolve({ ok: true, message: `已一次性放行 TCP ${tcpPort}、UDP 41234 与 WarpDrop 程序` });
        }
      });
    });
  });
}

app.whenReady().then(async () => {
  await initCoreServices();
  registerIpcHandlers();
  createMainWindow();
  createTray();

  app.on('activate', () => {
    showMainWindow();
  });
});

app.on('before-quit', async () => {
  isQuitting = true;
  try {
    if (chatEngine) chatEngine.stop();
    if (discovery) await discovery.stop();
    if (transferEngine) await transferEngine.stop();
  } catch {
    // Ignore cleanup errors on exit
  }
});

app.on('window-all-closed', () => {
  // Stay alive in tray unless quitting or minimizeToTray is disabled
  if (!store?.getAll().minimizeToTray && process.platform !== 'darwin') {
    app.quit();
  }
});
