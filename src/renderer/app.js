'use strict';

const api = window.warpdrop;
const textParser = window.WarpTextParser;

const state = {
  local: null,
  settings: null,
  peers: [],
  selectedPeerId: null,
  transfers: new Map(),
  activeMode: 'files', // 'files' | 'text'
  composerPreview: false,
  cardViewMode: new Map(), // transferId -> 'rendered' | 'raw'
  cardFormatOverride: new Map(), // transferId -> format string
  viewerTransferId: null,
  viewerMode: 'rendered', // 'rendered' | 'raw'
};

// Apply OS class for native titlebar spacing
document.body.classList.add(`platform-${api.platform}`);

// DOM references
const el = {
  selfPill: document.getElementById('selfPill'),
  selfName: document.getElementById('selfName'),
  selfIp: document.getElementById('selfIp'),
  btnRefresh: document.getElementById('btnRefresh'),
  refreshIcon: document.getElementById('refreshIcon'),
  btnConnectModal: document.getElementById('btnConnectModal'),
  btnHelp: document.getElementById('btnHelp'),
  btnSettings: document.getElementById('btnSettings'),
  setupBanner: document.getElementById('setupBanner'),
  setupBannerTitle: document.getElementById('setupBannerTitle'),
  setupBannerDesc: document.getElementById('setupBannerDesc'),
  btnBannerAction: document.getElementById('btnBannerAction'),
  btnBannerDismiss: document.getElementById('btnBannerDismiss'),
  helpModal: document.getElementById('helpModal'),
  healthList: document.getElementById('healthList'),
  btnRecheckHealth: document.getElementById('btnRecheckHealth'),
  peerCount: document.getElementById('peerCount'),
  peerList: document.getElementById('peerList'),
  btnOpenSaveDir: document.getElementById('btnOpenSaveDir'),
  saveDirLabel: document.getElementById('saveDirLabel'),
  offersStack: document.getElementById('offersStack'),
  tabModeFiles: document.getElementById('tabModeFiles'),
  tabModeText: document.getElementById('tabModeText'),
  btnQuickClipSend: document.getElementById('btnQuickClipSend'),
  dropzone: document.getElementById('dropzone'),
  dropzoneTitle: document.getElementById('dropzoneTitle'),
  dropzoneSubtitle: document.getElementById('dropzoneSubtitle'),
  btnSendFiles: document.getElementById('btnSendFiles'),
  btnSendFolders: document.getElementById('btnSendFolders'),
  engineSpecs: document.getElementById('engineSpecs'),
  textComposer: document.getElementById('textComposer'),
  composerTarget: document.getElementById('composerTarget'),
  detectedFormatBadge: document.getElementById('detectedFormatBadge'),
  textFormatSelect: document.getElementById('textFormatSelect'),
  btnComposerEdit: document.getElementById('btnComposerEdit'),
  btnComposerPreview: document.getElementById('btnComposerPreview'),
  textInput: document.getElementById('textInput'),
  textLivePreview: document.getElementById('textLivePreview'),
  textCounter: document.getElementById('textCounter'),
  btnPasteClip: document.getElementById('btnPasteClip'),
  btnFormatText: document.getElementById('btnFormatText'),
  btnClearText: document.getElementById('btnClearText'),
  btnSendText: document.getElementById('btnSendText'),
  sendShortcutHint: document.getElementById('sendShortcutHint'),
  btnClearFinished: document.getElementById('btnClearFinished'),
  transferList: document.getElementById('transferList'),
  connectModal: document.getElementById('connectModal'),
  inputPeerIp: document.getElementById('inputPeerIp'),
  btnProbeIp: document.getElementById('btnProbeIp'),
  probeMsg: document.getElementById('probeMsg'),
  btnScanSubnet: document.getElementById('btnScanSubnet'),
  scanProgressWrap: document.getElementById('scanProgressWrap'),
  scanProgressBar: document.getElementById('scanProgressBar'),
  scanProgressText: document.getElementById('scanProgressText'),
  settingsModal: document.getElementById('settingsModal'),
  settingDeviceName: document.getElementById('settingDeviceName'),
  settingSaveDir: document.getElementById('settingSaveDir'),
  btnChooseSaveDir: document.getElementById('btnChooseSaveDir'),
  settingLanes: document.getElementById('settingLanes'),
  lanesValue: document.getElementById('lanesValue'),
  settingAutoAccept: document.getElementById('settingAutoAccept'),
  settingAutoCopyText: document.getElementById('settingAutoCopyText'),
  settingMinimizeTray: document.getElementById('settingMinimizeTray'),
  trustedCountLabel: document.getElementById('trustedCountLabel'),
  btnClearTrusted: document.getElementById('btnClearTrusted'),
  winFirewallRow: document.getElementById('winFirewallRow'),
  btnAllowFirewall: document.getElementById('btnAllowFirewall'),
  btnSaveSettings: document.getElementById('btnSaveSettings'),
  textViewerModal: document.getElementById('textViewerModal'),
  viewerFormatBadge: document.getElementById('viewerFormatBadge'),
  viewerTitle: document.getElementById('viewerTitle'),
  viewerMeta: document.getElementById('viewerMeta'),
  btnViewerRendered: document.getElementById('btnViewerRendered'),
  btnViewerRaw: document.getElementById('btnViewerRaw'),
  viewerFormatSelect: document.getElementById('viewerFormatSelect'),
  btnViewerFormat: document.getElementById('btnViewerFormat'),
  btnViewerSave: document.getElementById('btnViewerSave'),
  btnViewerCopy: document.getElementById('btnViewerCopy'),
  viewerBody: document.getElementById('viewerBody'),
  toastContainer: document.getElementById('toastContainer'),
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

function formatSpeed(bps) {
  if (!Number.isFinite(bps) || bps <= 0) return '0 MB/s';
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(0)} KB/s`;
  const mbps = bps / (1024 * 1024);
  if (mbps >= 1024) return `${(mbps / 1024).toFixed(2)} GB/s`;
  return `${mbps >= 100 ? mbps.toFixed(1) : mbps.toFixed(2)} MB/s`;
}

function formatDuration(ms) {
  const sec = Math.max(0.1, ms / 1000);
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}分${s}秒`;
}

function formatEta(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return `剩余 ${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `剩余 ${m}分${s}秒`;
}

function showToast(msg, isError = false) {
  const node = document.createElement('div');
  node.className = `toast${isError ? ' error' : ''}`;
  node.textContent = msg;
  el.toastContainer.appendChild(node);
  setTimeout(() => {
    node.style.opacity = '0';
    node.style.transition = 'opacity 0.2s';
    setTimeout(() => node.remove(), 220);
  }, 2600);
}

function getPlatformIcon(platform) {
  if (platform === 'darwin') {
    return `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.97 6.33c.64-.78 1.08-1.86.96-2.94-.93.04-2.06.62-2.72 1.4-.58.68-1.1 1.78-.96 2.84 1.04.08 2.09-.52 2.72-1.3z"/></svg>`;
  }
  if (platform === 'win32') {
    return `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 5.55 10.35 4.5v7.1H3V5.55zm8.2-1.18L21 3v8.6h-9.8V4.37zM3 12.45h7.35v7.05L3 18.45v-6zm8.2 0H21V21l-9.8-1.37v-7.18z"/></svg>`;
  }
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>`;
}

function getPlatformLabel(platform) {
  if (platform === 'darwin') return 'macOS';
  if (platform === 'win32') return 'Windows';
  return 'LAN';
}

function extractDroppedPaths(dataTransfer) {
  const files = Array.from(dataTransfer?.files || []);
  const paths = [];
  for (const f of files) {
    const p = api.getPathForFile(f);
    if (p) paths.push(p);
  }
  return paths;
}

async function startTransferToPeer(peerId, paths) {
  if (!paths || paths.length === 0) return;
  const targetPeer = state.peers.find((p) => p.id === peerId);
  if (!targetPeer) {
    showToast('目标设备未在线，请先选择可用设备', true);
    return;
  }
  try {
    const transfer = await api.sendPaths(targetPeer.id, paths);
    if (transfer) {
      state.transfers.set(transfer.id, transfer);
      renderTransfers();
    }
  } catch (err) {
    showToast(err.message || '发起传输失败', true);
  }
}

// ==================== Rendering ====================

function renderLocalHeader() {
  if (!state.local || !state.settings) return;
  el.selfName.textContent = state.settings.deviceName || state.local.name;
  el.selfIp.textContent = `${state.local.primaryIp}:${state.local.port}`;
  el.saveDirLabel.textContent = state.settings.saveDir;
  el.engineSpecs.innerHTML = `
    <span>${state.settings.maxLanes} 通道并行 TCP</span>
    <span>·</span>
    <span>小文件零握手流水线</span>
    <span>·</span>
    <span>CRC32 实时校验</span>
  `;
}

function ensureValidSelection() {
  const exists = state.peers.some((p) => p.id === state.selectedPeerId);
  if (!exists) {
    state.selectedPeerId = state.peers.length > 0 ? state.peers[0].id : null;
  }
}

function renderPeers() {
  ensureValidSelection();
  el.peerCount.textContent = String(state.peers.length);

  if (state.peers.length === 0) {
    el.peerList.innerHTML = `
      <div class="empty-peers">
        <div class="empty-peers-icon">
          <svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M5 12.55a11 11 0 0 1 14.08 0" />
            <path d="M1.42 9a16 16 0 0 1 21.16 0" />
            <path d="M8.53 16.11a6 6 0 0 1 6.95 0" />
            <line x1="12" y1="20" x2="12.01" y2="20" />
          </svg>
        </div>
        <h4>正在自动探测同 Wi-Fi 设备...</h4>
        <p>
          请在另一台 Mac 或 Windows 上也打开 WarpDrop。<br/>
          若路由器隔离广播，可点击右上角「连接 IP」直连或一键扫描网段。
        </p>
      </div>
    `;
    renderDropzoneState();
    return;
  }

  el.peerList.innerHTML = '';
  for (const peer of state.peers) {
    const isSelected = peer.id === state.selectedPeerId;
    const card = document.createElement('div');
    card.className = `peer-card${isSelected ? ' selected' : ''}`;
    card.dataset.peerId = peer.id;

    const osClass = peer.platform === 'darwin' ? 'mac' : peer.platform === 'win32' ? 'win' : '';
    const tagClass = peer.source === 'manual' ? 'manual' : '';
    const tagText = peer.source === 'manual' ? '直连' : getPlatformLabel(peer.platform);

    card.innerHTML = `
      <div class="peer-avatar ${osClass}">${getPlatformIcon(peer.platform)}</div>
      <div class="peer-info">
        <div class="peer-name-row">
          <span class="peer-name">${escapeHtml(peer.name)}</span>
        </div>
        <div class="peer-meta">
          <span class="peer-ip">${escapeHtml(peer.ip)}</span>
          <span class="peer-tag ${tagClass}">${escapeHtml(tagText)}</span>
        </div>
      </div>
      <div class="peer-drop-hint">松开立即发送至此设备</div>
    `;

    card.addEventListener('click', () => {
      state.selectedPeerId = peer.id;
      renderPeers();
    });

    // Direct drag-and-drop onto any peer card!
    card.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      card.classList.add('drag-over');
    });
    card.addEventListener('dragleave', (e) => {
      if (!card.contains(e.relatedTarget)) {
        card.classList.remove('drag-over');
      }
    });
    card.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      card.classList.remove('drag-over');
      state.selectedPeerId = peer.id;
      renderPeers();
      const paths = extractDroppedPaths(e.dataTransfer);
      startTransferToPeer(peer.id, paths);
    });

    el.peerList.appendChild(card);
  }

  renderDropzoneState();
}

function renderDropzoneState() {
  const peer = state.peers.find((p) => p.id === state.selectedPeerId);
  const ready = Boolean(peer);

  el.dropzone.classList.toggle('ready', ready);
  el.btnSendFiles.disabled = !ready;
  el.btnSendFolders.disabled = !ready;
  if (el.btnQuickClipSend) el.btnQuickClipSend.disabled = !ready;
  if (el.btnSendText) el.btnSendText.disabled = !ready || !el.textInput?.value.trim();

  if (peer) {
    el.dropzoneTitle.innerHTML = `拖拽文件或文件夹，极速发送给 <span class="target-highlight">${escapeHtml(peer.name)}</span>`;
    el.dropzoneSubtitle.textContent = `目标地址 ${peer.ip}:${peer.port} · 完整保留目录结构，大文件自动多通道并行分片`;
    if (el.composerTarget) {
      el.composerTarget.innerHTML = `发送文本给 <span class="target-highlight">${escapeHtml(peer.name)}</span> (${escapeHtml(peer.ip)})`;
    }
  } else {
    el.dropzoneTitle.textContent = '等待发现同一 Wi-Fi 下的设备';
    el.dropzoneSubtitle.textContent = '在另一台 Mac / Windows 上启动 WarpDrop 后将自动出现，也可点击右上角「连接 IP」直连';
    if (el.composerTarget) {
      el.composerTarget.textContent = '等待发现同一 Wi-Fi 下的设备';
    }
  }
}

function buildTransferRightHtml(t, isSend) {
  if (t.status === 'transferring') {
    return `
      <span class="speed-readout ${isSend ? 'send' : 'receive'}">${formatSpeed(t.speedBps)}</span>
      <button class="btn-danger-ghost" data-cancel="${escapeHtml(t.id)}">取消</button>
    `;
  }
  if (t.status === 'scanning') {
    return `
      <span class="status-pill waiting">正在扫描目录</span>
      <button class="btn-danger-ghost" data-cancel="${escapeHtml(t.id)}">取消</button>
    `;
  }
  if (t.status === 'waiting_accept') {
    return `
      <span class="status-pill waiting">等待对方确认</span>
      <button class="btn-danger-ghost" data-cancel="${escapeHtml(t.id)}">取消</button>
    `;
  }
  if (t.status === 'completed') {
    const openBtn = !isSend
      ? `<button class="btn-ghost-sm" data-reveal="${escapeHtml(t.revealPath || t.savePath || '')}">打开位置</button>`
      : '';
    return `
      <span class="status-pill completed">已完成${t.verified ? ' · CRC32✓' : ''}</span>
      ${openBtn}
    `;
  }
  if (t.status === 'rejected') return `<span class="status-pill rejected">已拒绝</span>`;
  if (t.status === 'cancelled') return `<span class="status-pill cancelled">已取消</span>`;
  return `<span class="status-pill error">传输失败</span>`;
}

function buildTransferStats(t, pct) {
  let statsLeft = `${formatBytes(t.bytesDone)} / ${formatBytes(t.totalBytes)}`;
  if (t.totalFiles > 1) {
    statsLeft += ` · ${t.filesDone} / ${t.totalFiles} 个文件`;
  }

  let statsRight = '';
  const revTag = t.reverseMode ? ' · 反向穿透' : '';
  if (t.status === 'transferring') {
    const eta = formatEta(t.etaSeconds);
    statsRight = `${pct}% · ${t.lanes} 通道${revTag}${eta ? ` · ${eta}` : ''}`;
  } else if (t.status === 'completed') {
    statsRight = `均速 ${formatSpeed(t.avgSpeedBps)} · 用时 ${formatDuration(t.elapsedMs)}${revTag}`;
  } else if (t.status === 'waiting_accept') {
    statsRight = t.reverseMode ? '反向穿透已建连 · 等待确认' : '已发起请求';
  } else if (t.status === 'cancelled') {
    statsRight = t.cleanedUp ? '已取消 · 已删除未完成文件' : '已取消';
  }
  return { statsLeft, statsRight };
}

function getEffectiveTextFormat(t) {
  const override = state.cardFormatOverride.get(t.id);
  const hint = override || t.textFormat || 'auto';
  return hint === 'auto' ? textParser.detectFormat(t.text || '') : hint;
}

function buildTextCardHtml(t) {
  const isSend = t.direction === 'send';
  const peerPrefix = isSend ? '发送给' : '接收自';
  const mode = state.cardViewMode.get(t.id) || 'rendered';
  const fmt = getEffectiveTextFormat(t);
  const preview = textParser.renderPreview(t.text || '', fmt);
  const lineCount = String(t.text || '').split(/\r?\n/).length;
  const charCount = String(t.text || '').length;

  let rightHtml = '';
  if (t.status === 'transferring') {
    rightHtml = `<span class="status-pill waiting">发送中...</span>`;
  } else if (t.status === 'error') {
    rightHtml = `<span class="status-pill error">发送失败</span>`;
  } else {
    const fmtBtn = preview.meta.canFormat
      ? `<button class="btn-ghost-sm" data-text-format="${escapeHtml(t.id)}" title="格式化 ${escapeHtml(preview.meta.label)}">美化</button>`
      : '';
    rightHtml = `
      <button class="btn-ghost-sm" data-text-toggle="${escapeHtml(t.id)}">${mode === 'rendered' ? '源码' : '解析'}</button>
      ${fmtBtn}
      <button class="btn-ghost-sm" data-text-save="${escapeHtml(t.id)}">存为文件</button>
      <button class="btn-ghost-sm" data-text-expand="${escapeHtml(t.id)}">展开</button>
      <button class="btn-trust" data-text-copy="${escapeHtml(t.id)}">复制</button>
    `;
  }

  const bodyHtml =
    mode === 'raw'
      ? `<pre class="code-block"><code>${escapeHtml(t.text || '')}</code></pre>`
      : preview.html;

  const revTag = t.reverseMode ? ' · 反向穿透' : '';
  const statsLeft = `${charCount} 字符 · ${lineCount} 行 · ${formatBytes(t.totalBytes)}`;
  const statsRight =
    t.status === 'completed'
      ? `${isSend ? '已秒达' : '已接收'} · CRC32✓${revTag}`
      : t.status === 'transferring'
      ? '正在发送...'
      : '';

  return `
    <div class="transfer-top">
      <div class="transfer-left">
        <div class="dir-badge ${isSend ? 'text-send' : 'text-receive'}">文</div>
        <div class="transfer-title-wrap">
          <div class="text-card-title-row">
            <span class="fmt-badge fmt-${escapeHtml(preview.meta.badge)}">${escapeHtml(preview.meta.label)}</span>
            <div class="transfer-title" title="${escapeHtml(t.title)}">${escapeHtml(t.title)}</div>
          </div>
          <div class="transfer-peer">${peerPrefix} ${escapeHtml(t.peer?.name || '未知设备')} (${escapeHtml(t.peer?.ip || '')})</div>
        </div>
      </div>
      <div class="transfer-right">${rightHtml}</div>
    </div>
    <div class="text-card-body">${bodyHtml}</div>
    <div class="transfer-stats">
      <span class="stats-left">${escapeHtml(statsLeft)}</span>
      <span class="stats-right">${escapeHtml(statsRight)}</span>
    </div>
    <div class="transfer-error-text" ${t.error ? '' : 'hidden'}>${t.error ? `原因：${escapeHtml(t.error)}` : ''}</div>
  `;
}

function renderTransfers() {
  const list = Array.from(state.transfers.values()).sort((a, b) => b.createdAt - a.createdAt);

  // Separate pending incoming offers for top action banners
  const pendingOffers = list.filter((t) => t.direction === 'receive' && t.status === 'waiting_accept');
  renderPendingOffers(pendingOffers);

  const visible = list.filter((t) => !(t.direction === 'receive' && t.status === 'waiting_accept'));
  const hasFinished = visible.some((t) => ['completed', 'rejected', 'cancelled', 'error'].includes(t.status));
  el.btnClearFinished.style.display = hasFinished ? 'inline-block' : 'none';

  if (visible.length === 0) {
    el.transferList.innerHTML = `<div class="empty-transfers">暂无传输记录 — 拖入文件/文件夹或切换到「传文本 / 代码」即可秒传</div>`;
    return;
  }

  const emptyEl = el.transferList.querySelector('.empty-transfers');
  if (emptyEl) emptyEl.remove();

  // Map existing DOM cards by transfer id so we update progress IN-PLACE without destroying Cancel buttons mid-click!
  const existingCards = new Map();
  el.transferList.querySelectorAll('.transfer-card[data-transfer-id]').forEach((node) => {
    existingCards.set(node.dataset.transferId, node);
  });

  const visibleIds = new Set(visible.map((t) => t.id));
  for (const [id, node] of existingCards.entries()) {
    if (!visibleIds.has(id)) {
      node.remove();
      existingCards.delete(id);
    }
  }

  visible.forEach((t, idx) => {
    const isSend = t.direction === 'send';
    const isActive = t.status === 'transferring' || t.status === 'scanning' || t.status === 'waiting_accept';

    // Handle Text/Code snippet cards cleanly
    if (t.kind === 'text') {
      const renderSig = `${t.status}:${state.cardViewMode.get(t.id) || 'rendered'}:${getEffectiveTextFormat(t)}:${(t.text || '').length}:${t.error || ''}`;
      let card = existingCards.get(t.id);
      if (!card) {
        card = document.createElement('div');
        card.dataset.transferId = t.id;
        card.dataset.kind = 'text';
        card.dataset.renderSig = renderSig;
        card.className = `transfer-card text-transfer-card${isActive ? ' active' : ''}`;
        card.innerHTML = buildTextCardHtml(t);
      } else if (card.dataset.renderSig !== renderSig) {
        card.dataset.renderSig = renderSig;
        card.className = `transfer-card text-transfer-card${isActive ? ' active' : ''}`;
        card.innerHTML = buildTextCardHtml(t);
      }
      const currentAtIdx = el.transferList.children[idx];
      if (currentAtIdx !== card) {
        el.transferList.insertBefore(card, currentAtIdx || null);
      }
      return;
    }

    const pct = Math.round((t.progress || 0) * 100);
    const barClass = t.status === 'completed' ? 'completed' : isSend ? 'send' : 'receive';
    const { statsLeft, statsRight } = buildTransferStats(t, pct);

    let card = existingCards.get(t.id);
    if (!card) {
      card = document.createElement('div');
      card.dataset.transferId = t.id;
      card.dataset.status = t.status;
      card.className = `transfer-card${isActive ? ' active' : ''}`;
      const dirArrow = isSend ? '↑' : '↓';
      const peerPrefix = isSend ? '发送给' : '接收自';

      card.innerHTML = `
        <div class="transfer-top">
          <div class="transfer-left">
            <div class="dir-badge ${isSend ? 'send' : 'receive'}">${dirArrow}</div>
            <div class="transfer-title-wrap">
              <div class="transfer-title" title="${escapeHtml(t.title)}">${escapeHtml(t.title)}</div>
              <div class="transfer-peer">${peerPrefix} ${escapeHtml(t.peer?.name || '未知设备')} (${escapeHtml(t.peer?.ip || '')})</div>
            </div>
          </div>
          <div class="transfer-right">${buildTransferRightHtml(t, isSend)}</div>
        </div>
        <div class="progress-track">
          <div class="progress-bar ${barClass}" style="width: ${t.status === 'completed' ? 100 : pct}%"></div>
        </div>
        <div class="transfer-stats">
          <span class="stats-left">${escapeHtml(statsLeft)}</span>
          <span class="stats-right">${escapeHtml(statsRight)}</span>
        </div>
        <div class="transfer-error-text" ${t.error ? '' : 'hidden'}>${t.error ? `原因：${escapeHtml(t.error)}` : ''}</div>
      `;
    } else {
      // In-place surgical patch — preserves button DOM nodes so clicks NEVER get swallowed by 120ms ticks!
      card.className = `transfer-card${isActive ? ' active' : ''}`;
      const titleEl = card.querySelector('.transfer-title');
      if (titleEl && titleEl.textContent !== t.title) {
        titleEl.textContent = t.title;
        titleEl.title = t.title;
      }

      if (card.dataset.status !== t.status) {
        card.dataset.status = t.status;
        const rightEl = card.querySelector('.transfer-right');
        if (rightEl) rightEl.innerHTML = buildTransferRightHtml(t, isSend);
      } else if (t.status === 'transferring') {
        const speedEl = card.querySelector('.speed-readout');
        if (speedEl) speedEl.textContent = formatSpeed(t.speedBps);
      }

      const barEl = card.querySelector('.progress-bar');
      if (barEl) {
        barEl.className = `progress-bar ${barClass}`;
        barEl.style.width = `${t.status === 'completed' ? 100 : pct}%`;
      }

      const sl = card.querySelector('.stats-left');
      const sr = card.querySelector('.stats-right');
      if (sl) sl.textContent = statsLeft;
      if (sr) sr.textContent = statsRight;

      const errEl = card.querySelector('.transfer-error-text');
      if (errEl) {
        if (t.error) {
          errEl.hidden = false;
          errEl.textContent = `原因：${t.error}`;
        } else {
          errEl.hidden = true;
          errEl.textContent = '';
        }
      }
    }

    // Keep descending createdAt ordering without detaching node if already in right position
    const currentAtIdx = el.transferList.children[idx];
    if (currentAtIdx !== card) {
      el.transferList.insertBefore(card, currentAtIdx || null);
    }
  });
}

let lastOfferSignature = '';
function renderPendingOffers(offers) {
  const sig = offers.map((o) => `${o.id}:${o.totalFiles}:${o.totalBytes}`).join('|');
  if (sig === lastOfferSignature) return;
  lastOfferSignature = sig;

  el.offersStack.innerHTML = '';
  for (const offer of offers) {
    const card = document.createElement('div');
    card.className = 'offer-card';
    card.innerHTML = `
      <div class="offer-info">
        <div class="offer-title">${escapeHtml(offer.peer?.name || '局域网设备')} 请求发送：${escapeHtml(offer.title)}</div>
        <div class="offer-sub">
          共 ${offer.totalFiles} 个文件${offer.totalDirs > 0 ? `（含 ${offer.totalDirs} 个目录）` : ''} · 总大小 ${formatBytes(offer.totalBytes)} · ${offer.lanes} 通道并行
        </div>
      </div>
      <div class="offer-actions">
        <button class="btn-success" data-accept="${escapeHtml(offer.id)}">立即接收</button>
        <button class="btn-trust" data-accept-trust="${escapeHtml(offer.id)}" title="接收并记住该设备，下次互传自动接收">信任并接收</button>
        <button class="btn-danger-ghost" data-reject="${escapeHtml(offer.id)}">拒绝</button>
      </div>
    `;
    el.offersStack.appendChild(card);
  }
}

// ==================== Event Bindings ====================

// Global drag protection (prevent Electron navigating to dropped file)
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());

// Main dropzone drag-and-drop
let dropDepth = 0;
el.dropzone.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dropDepth++;
  el.dropzone.classList.add('drag-over');
});
el.dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
});
el.dropzone.addEventListener('dragleave', (e) => {
  e.preventDefault();
  dropDepth = Math.max(0, dropDepth - 1);
  if (dropDepth === 0) {
    el.dropzone.classList.remove('drag-over');
  }
});
el.dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropDepth = 0;
  el.dropzone.classList.remove('drag-over');
  const paths = extractDroppedPaths(e.dataTransfer);
  if (paths.length === 0) return;
  if (!state.selectedPeerId) {
    showToast('当前尚未发现可发送的目标设备，请先确认对端已启动或手动连接 IP', true);
    return;
  }
  startTransferToPeer(state.selectedPeerId, paths);
});

// Pick files / folders buttons
el.btnSendFiles.addEventListener('click', async () => {
  if (!state.selectedPeerId) return;
  const paths = await api.pickFiles();
  if (paths && paths.length > 0) {
    startTransferToPeer(state.selectedPeerId, paths);
  }
});

el.btnSendFolders.addEventListener('click', async () => {
  if (!state.selectedPeerId) return;
  const paths = await api.pickFolders();
  if (paths && paths.length > 0) {
    startTransferToPeer(state.selectedPeerId, paths);
  }
});

// Copy local IP
el.selfPill.addEventListener('click', async () => {
  if (!state.local) return;
  const addr = `${state.local.primaryIp}:${state.local.port}`;
  await api.copyText(addr);
  showToast(`已复制本机地址：${addr}`);
});

// Refresh LAN discovery
el.btnRefresh.addEventListener('click', async () => {
  el.refreshIcon.classList.add('spin');
  const res = await api.refreshPeers();
  if (res?.local) state.local = res.local;
  if (res?.peers) state.peers = res.peers;
  renderLocalHeader();
  renderPeers();
  setTimeout(() => el.refreshIcon.classList.remove('spin'), 600);
});

// Open save directory
el.btnOpenSaveDir.addEventListener('click', () => {
  api.openSaveDir();
});

// Transfer actions via event delegation
el.transferList.addEventListener('click', async (e) => {
  const extLink = e.target.closest('[data-external-url]');
  if (extLink) {
    e.preventDefault();
    api.openExternalUrl(extLink.dataset.externalUrl);
    return;
  }
  const cancelBtn = e.target.closest('[data-cancel]');
  if (cancelBtn && !cancelBtn.disabled) {
    cancelBtn.disabled = true;
    cancelBtn.textContent = '取消中...';
    await api.cancelTransfer(cancelBtn.dataset.cancel);
    return;
  }
  const revealBtn = e.target.closest('[data-reveal]');
  if (revealBtn) {
    await api.revealInFolder(revealBtn.dataset.reveal);
    return;
  }
  const copyBtn = e.target.closest('[data-text-copy]');
  if (copyBtn) {
    const t = state.transfers.get(copyBtn.dataset.textCopy);
    if (t?.text) {
      await api.copyText(t.text);
      showToast('已复制文本内容到剪贴板');
    }
    return;
  }
  const toggleBtn = e.target.closest('[data-text-toggle]');
  if (toggleBtn) {
    const id = toggleBtn.dataset.textToggle;
    const cur = state.cardViewMode.get(id) || 'rendered';
    state.cardViewMode.set(id, cur === 'rendered' ? 'raw' : 'rendered');
    renderTransfers();
    return;
  }
  const fmtBtn = e.target.closest('[data-text-format]');
  if (fmtBtn) {
    const t = state.transfers.get(fmtBtn.dataset.textFormat);
    if (t?.text) {
      try {
        const res = textParser.formatText(t.text, getEffectiveTextFormat(t));
        if (res.ok) {
          t.text = res.text;
          renderTransfers();
          showToast(`已完成 ${res.format.toUpperCase()} 美化`);
        } else {
          showToast(res.reason || '当前格式不支持美化', true);
        }
      } catch (err) {
        showToast(`美化失败：${err.message}`, true);
      }
    }
    return;
  }
  const saveBtn = e.target.closest('[data-text-save]');
  if (saveBtn) {
    const t = state.transfers.get(saveBtn.dataset.textSave);
    if (t?.text) {
      await saveTransferTextToFile(t);
    }
    return;
  }
  const expandBtn = e.target.closest('[data-text-expand]');
  if (expandBtn) {
    openTextViewer(expandBtn.dataset.textExpand);
  }
});

// ==================== Text / Code Composer & Fullscreen Reader ====================

if (el.sendShortcutHint) {
  el.sendShortcutHint.textContent = api.platform === 'darwin' ? '⌘↵' : 'Ctrl↵';
}

function setActiveMode(mode) {
  state.activeMode = mode === 'text' ? 'text' : 'files';
  const isText = state.activeMode === 'text';
  el.tabModeFiles?.classList.toggle('active', !isText);
  el.tabModeText?.classList.toggle('active', isText);
  el.tabModeFiles?.setAttribute('aria-selected', String(!isText));
  el.tabModeText?.setAttribute('aria-selected', String(isText));
  el.dropzone.hidden = isText;
  el.textComposer.hidden = !isText;
  if (isText) {
    updateComposerStatus();
    if (!state.composerPreview) setTimeout(() => el.textInput?.focus(), 30);
  }
}

function updateComposerStatus() {
  const raw = el.textInput?.value || '';
  const selectedFmt = el.textFormatSelect?.value || 'auto';
  const effectiveFmt = selectedFmt === 'auto' ? textParser.detectFormat(raw) : selectedFmt;
  const meta = textParser.FORMAT_META[effectiveFmt] || textParser.FORMAT_META.text;

  if (el.detectedFormatBadge) {
    el.detectedFormatBadge.className = `fmt-badge fmt-${meta.badge}`;
    el.detectedFormatBadge.textContent = raw.trim()
      ? (selectedFmt === 'auto' ? `已识别: ${meta.label}` : meta.label)
      : '自动识别';
  }

  const lines = raw ? raw.split(/\r?\n/).length : 0;
  if (el.textCounter) {
    el.textCounter.textContent = `${raw.length} 字符 · ${lines} 行`;
  }
  if (el.btnFormatText) {
    el.btnFormatText.disabled = !raw.trim() || !meta.canFormat;
  }
  if (el.btnSendText) {
    el.btnSendText.disabled = !state.selectedPeerId || !raw.trim();
  }
  if (state.composerPreview && el.textLivePreview) {
    el.textLivePreview.innerHTML = raw.trim()
      ? textParser.renderPreview(raw, selectedFmt).html
      : `<div class="empty-transfers">暂无内容可预览</div>`;
  }
}

function setComposerPreview(previewOn) {
  state.composerPreview = Boolean(previewOn);
  el.btnComposerEdit?.classList.toggle('active', !state.composerPreview);
  el.btnComposerPreview?.classList.toggle('active', state.composerPreview);
  el.textInput.hidden = state.composerPreview;
  el.textLivePreview.hidden = !state.composerPreview;
  updateComposerStatus();
}

async function sendCurrentText() {
  const raw = el.textInput?.value || '';
  if (!raw.trim()) {
    showToast('请先输入或粘贴要发送的文本内容', true);
    return;
  }
  if (!state.selectedPeerId) {
    showToast('当前尚未发现可发送的目标设备', true);
    return;
  }
  const format = el.textFormatSelect?.value || 'auto';
  el.btnSendText.disabled = true;
  try {
    const res = await api.sendText(state.selectedPeerId, raw, format);
    if (res) {
      state.transfers.set(res.id, res);
      renderTransfers();
      el.textInput.value = '';
      setComposerPreview(false);
      showToast('文本已秒传至对方设备');
    }
  } catch (err) {
    showToast(err.message || '发送文本失败', true);
  } finally {
    updateComposerStatus();
  }
}

async function saveTransferTextToFile(t) {
  const fmt = getEffectiveTextFormat(t);
  const meta = textParser.FORMAT_META[fmt] || textParser.FORMAT_META.text;
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const defaultName = `warpdrop_${stamp}${meta.ext}`;
  const res = await api.saveTextAsFile(t.text || '', defaultName);
  if (res?.saved) {
    showToast(`已保存文件：${res.filePath}`);
  }
}

function renderTextViewer() {
  const t = state.transfers.get(state.viewerTransferId);
  if (!t) return;
  const fmt = getEffectiveTextFormat(t);
  const preview = textParser.renderPreview(t.text || '', fmt);
  const lines = String(t.text || '').split(/\r?\n/).length;

  el.viewerFormatBadge.className = `fmt-badge fmt-${preview.meta.badge}`;
  el.viewerFormatBadge.textContent = preview.meta.label;
  el.viewerTitle.textContent = t.title || '文本详情';
  el.viewerMeta.textContent = `${String(t.text || '').length} 字符 · ${lines} 行 · ${t.peer?.name || ''}`;
  el.viewerFormatSelect.value = state.cardFormatOverride.get(t.id) || t.textFormat || 'auto';
  el.btnViewerFormat.disabled = !preview.meta.canFormat;
  el.btnViewerRendered.classList.toggle('active', state.viewerMode === 'rendered');
  el.btnViewerRaw.classList.toggle('active', state.viewerMode === 'raw');

  el.viewerBody.innerHTML =
    state.viewerMode === 'raw'
      ? `<pre class="code-block"><code>${escapeHtml(t.text || '')}</code></pre>`
      : preview.html;
}

function openTextViewer(transferId) {
  const t = state.transfers.get(transferId);
  if (!t || t.kind !== 'text') return;
  state.viewerTransferId = transferId;
  state.viewerMode = state.cardViewMode.get(transferId) || 'rendered';
  renderTextViewer();
  openModal(el.textViewerModal);
}

el.tabModeFiles?.addEventListener('click', () => setActiveMode('files'));
el.tabModeText?.addEventListener('click', () => setActiveMode('text'));

el.btnQuickClipSend?.addEventListener('click', async () => {
  if (!state.selectedPeerId) {
    showToast('请先选择目标设备', true);
    return;
  }
  const clip = await api.readClipboardText();
  if (!clip || !clip.trim()) {
    showToast('系统剪贴板中没有文本内容', true);
    return;
  }
  el.btnQuickClipSend.disabled = true;
  try {
    const res = await api.sendText(state.selectedPeerId, clip, 'auto');
    if (res) {
      state.transfers.set(res.id, res);
      renderTransfers();
      const fmt = textParser.detectFormat(clip);
      const label = textParser.FORMAT_META[fmt]?.label || '文本';
      showToast(`已将剪贴板内容 (${label}) 秒传给对方`);
    }
  } catch (err) {
    showToast(err.message || '剪贴板发送失败', true);
  } finally {
    el.btnQuickClipSend.disabled = !state.selectedPeerId;
  }
});

el.textInput?.addEventListener('input', updateComposerStatus);
el.textFormatSelect?.addEventListener('change', updateComposerStatus);
el.btnComposerEdit?.addEventListener('click', () => setComposerPreview(false));
el.btnComposerPreview?.addEventListener('click', () => setComposerPreview(true));

el.textInput?.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    sendCurrentText();
    return;
  }
  if (e.key === 'Tab') {
    e.preventDefault();
    const start = el.textInput.selectionStart;
    const end = el.textInput.selectionEnd;
    el.textInput.value = `${el.textInput.value.slice(0, start)}  ${el.textInput.value.slice(end)}`;
    el.textInput.selectionStart = el.textInput.selectionEnd = start + 2;
    updateComposerStatus();
  }
});

el.btnPasteClip?.addEventListener('click', async () => {
  const clip = await api.readClipboardText();
  if (!clip) {
    showToast('剪贴板为空', true);
    return;
  }
  el.textInput.value = clip;
  updateComposerStatus();
  showToast('已粘贴系统剪贴板内容');
});

el.btnFormatText?.addEventListener('click', () => {
  const raw = el.textInput.value;
  if (!raw.trim()) return;
  try {
    const res = textParser.formatText(raw, el.textFormatSelect.value);
    if (res.ok) {
      el.textInput.value = res.text;
      updateComposerStatus();
      showToast(`已完成 ${res.format.toUpperCase()} 格式化`);
    } else {
      showToast(res.reason, true);
    }
  } catch (err) {
    showToast(`格式化失败：${err.message}`, true);
  }
});

el.btnClearText?.addEventListener('click', () => {
  el.textInput.value = '';
  setComposerPreview(false);
});

el.btnSendText?.addEventListener('click', sendCurrentText);

// Fullscreen Viewer Events
el.btnViewerRendered?.addEventListener('click', () => {
  state.viewerMode = 'rendered';
  renderTextViewer();
});
el.btnViewerRaw?.addEventListener('click', () => {
  state.viewerMode = 'raw';
  renderTextViewer();
});
el.viewerFormatSelect?.addEventListener('change', () => {
  if (!state.viewerTransferId) return;
  state.cardFormatOverride.set(state.viewerTransferId, el.viewerFormatSelect.value);
  renderTextViewer();
  renderTransfers();
});
el.btnViewerFormat?.addEventListener('click', () => {
  const t = state.transfers.get(state.viewerTransferId);
  if (!t?.text) return;
  try {
    const res = textParser.formatText(t.text, getEffectiveTextFormat(t));
    if (res.ok) {
      t.text = res.text;
      renderTextViewer();
      renderTransfers();
      showToast(`已完成 ${res.format.toUpperCase()} 美化`);
    }
  } catch (err) {
    showToast(`美化失败：${err.message}`, true);
  }
});
el.btnViewerSave?.addEventListener('click', async () => {
  const t = state.transfers.get(state.viewerTransferId);
  if (t?.text) await saveTransferTextToFile(t);
});
el.btnViewerCopy?.addEventListener('click', async () => {
  const t = state.transfers.get(state.viewerTransferId);
  if (t?.text) {
    await api.copyText(t.text);
    showToast('已复制全文到剪贴板');
  }
});
el.viewerBody?.addEventListener('click', (e) => {
  const extLink = e.target.closest('[data-external-url]');
  if (extLink) {
    e.preventDefault();
    api.openExternalUrl(extLink.dataset.externalUrl);
  }
});
el.textLivePreview?.addEventListener('click', (e) => {
  const extLink = e.target.closest('[data-external-url]');
  if (extLink) {
    e.preventDefault();
    api.openExternalUrl(extLink.dataset.externalUrl);
  }
});

el.offersStack.addEventListener('click', async (e) => {
  const acceptBtn = e.target.closest('[data-accept]');
  if (acceptBtn) {
    await api.acceptTransfer(acceptBtn.dataset.accept, false);
    return;
  }
  const trustBtn = e.target.closest('[data-accept-trust]');
  if (trustBtn) {
    await api.acceptTransfer(trustBtn.dataset.acceptTrust, true);
    showToast('已信任该设备，后续发来文件将自动高速接收');
    return;
  }
  const rejectBtn = e.target.closest('[data-reject]');
  if (rejectBtn) {
    await api.rejectTransfer(rejectBtn.dataset.reject);
  }
});

el.btnClearFinished.addEventListener('click', async () => {
  await api.clearFinished();
});

// Modals open / close
function openModal(modalEl) {
  modalEl.hidden = false;
}
function closeModal(modalEl) {
  modalEl.hidden = true;
}

document.querySelectorAll('[data-close]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const id = btn.dataset.close;
    const modal = document.getElementById(id);
    if (modal) closeModal(modal);
  });
});

document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeModal(backdrop);
  });
});

// Connect IP / Subnet Scan Modal
el.btnConnectModal.addEventListener('click', () => {
  el.probeMsg.textContent = '';
  el.probeMsg.className = 'field-msg';
  openModal(el.connectModal);
  setTimeout(() => el.inputPeerIp.focus(), 40);
});

async function runProbeIp() {
  const raw = el.inputPeerIp.value.trim();
  if (!raw) {
    el.probeMsg.textContent = '请输入局域网 IP 地址';
    el.probeMsg.className = 'field-msg err';
    return;
  }
  el.btnProbeIp.disabled = true;
  el.probeMsg.textContent = '正在直连探测...';
  el.probeMsg.className = 'field-msg';
  try {
    const peer = await api.probeHost(raw);
    el.probeMsg.textContent = `连接成功：${peer.name} (${peer.ip}:${peer.port} · ${peer.latencyMs}ms)`;
    el.probeMsg.className = 'field-msg ok';
    state.selectedPeerId = peer.id;
    showToast(`已连接设备 ${peer.name}`);
    setTimeout(() => closeModal(el.connectModal), 700);
  } catch (err) {
    el.probeMsg.textContent = `无法连接：${err.message || '请检查目标设备是否打开 WarpDrop 及防火墙设置'}`;
    el.probeMsg.className = 'field-msg err';
  } finally {
    el.btnProbeIp.disabled = false;
  }
}

el.btnProbeIp.addEventListener('click', runProbeIp);
el.inputPeerIp.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') runProbeIp();
});

el.btnScanSubnet.addEventListener('click', async () => {
  el.btnScanSubnet.disabled = true;
  el.scanProgressWrap.hidden = false;
  el.scanProgressBar.style.width = '0%';
  el.scanProgressText.textContent = '正在扫描当前局域网...';
  try {
    const found = await api.scanSubnet();
    el.scanProgressBar.style.width = '100%';
    el.scanProgressText.textContent =
      found.length > 0 ? `扫描完成，发现 ${found.length} 台设备！` : '扫描完成，未发现其他在线的 WarpDrop 设备';
    if (found.length > 0) {
      showToast(`网段扫描发现 ${found.length} 台设备`);
    }
  } catch (err) {
    el.scanProgressText.textContent = `扫描失败：${err.message}`;
  } finally {
    el.btnScanSubnet.disabled = false;
  }
});

// Settings Modal
function syncSettingsForm() {
  if (!state.settings) return;
  el.settingDeviceName.value = state.settings.deviceName || '';
  el.settingSaveDir.value = state.settings.saveDir || '';
  el.settingLanes.value = String(state.settings.maxLanes || 8);
  el.lanesValue.textContent = `${state.settings.maxLanes || 8} 通道`;
  el.settingAutoAccept.checked = Boolean(state.settings.autoAccept);
  if (el.settingAutoCopyText) {
    el.settingAutoCopyText.checked = Boolean(state.settings.autoCopyText);
  }
  el.settingMinimizeTray.checked = Boolean(state.settings.minimizeToTray);
  const count = (state.settings.trustedDeviceIds || []).length;
  el.trustedCountLabel.textContent = `当前已信任 ${count} 台设备（来自信任设备的文件会自动接收）`;
}

el.btnSettings.addEventListener('click', () => {
  syncSettingsForm();
  openModal(el.settingsModal);
});

el.settingLanes.addEventListener('input', () => {
  el.lanesValue.textContent = `${el.settingLanes.value} 通道`;
});

el.btnChooseSaveDir.addEventListener('click', async () => {
  const updated = await api.chooseSaveDir();
  if (updated) {
    state.settings = updated;
    syncSettingsForm();
    renderLocalHeader();
  }
});

el.btnClearTrusted.addEventListener('click', async () => {
  const updated = await api.clearTrustedDevices();
  state.settings = updated;
  syncSettingsForm();
  showToast('已清空信任设备列表');
});

if (api.platform === 'win32' && el.winFirewallRow) {
  el.winFirewallRow.hidden = false;
  el.btnAllowFirewall?.addEventListener('click', async () => {
    el.btnAllowFirewall.disabled = true;
    try {
      const res = await api.allowWindowsFirewall();
      showToast(res.message, !res.ok);
    } catch (err) {
      showToast(err.message || '执行失败', true);
    } finally {
      el.btnAllowFirewall.disabled = false;
    }
  });
}

el.btnSaveSettings.addEventListener('click', async () => {
  const res = await api.updateSettings({
    deviceName: el.settingDeviceName.value.trim(),
    maxLanes: Number(el.settingLanes.value),
    autoAccept: el.settingAutoAccept.checked,
    autoCopyText: el.settingAutoCopyText ? el.settingAutoCopyText.checked : false,
    minimizeToTray: el.settingMinimizeTray.checked,
  });
  if (res?.settings) state.settings = res.settings;
  if (res?.local) state.local = res.local;
  renderLocalHeader();
  closeModal(el.settingsModal);
  showToast('设置已保存');
});

// ==================== IPC Live Subscriptions ====================

api.onPeersChanged((peers) => {
  state.peers = peers || [];
  renderPeers();
});

api.onTransferUpdate((t) => {
  if (!t || !t.id) return;
  state.transfers.set(t.id, t);
  renderTransfers();
});

api.onTransfersCleared(() => {
  for (const [id, t] of state.transfers.entries()) {
    if (['completed', 'rejected', 'cancelled', 'error'].includes(t.status)) {
      state.transfers.delete(id);
    }
  }
  renderTransfers();
});

api.onIncomingOffer((offer) => {
  if (offer?.id) {
    state.transfers.set(offer.id, offer);
    renderTransfers();
  }
});

api.onIncomingText((item) => {
  if (item?.id) {
    state.transfers.set(item.id, item);
    renderTransfers();
    const copiedHint = state.settings?.autoCopyText ? '（已自动复制到剪贴板）' : '';
    showToast(`收到来自 ${item.peer?.name || '设备'} 的文本${copiedHint}`);
  }
});

api.onScanProgress(({ scanned, total, found }) => {
  const pct = total > 0 ? Math.round((scanned / total) * 100) : 100;
  el.scanProgressBar.style.width = `${pct}%`;
  el.scanProgressText.textContent = `正在扫描 ${scanned} / ${total}（已发现 ${found} 台）...`;
});

api.onSettingsChanged((settings) => {
  state.settings = settings;
  renderLocalHeader();
  if (!el.settingsModal.hidden) syncSettingsForm();
});

// ==================== Readiness Banner & Network Doctor ====================

let latestReadiness = null;

async function refreshReadiness(renderModal = false) {
  try {
    latestReadiness = await api.checkReadiness();
  } catch {
    return;
  }
  renderSetupBanner(latestReadiness);
  if (renderModal || !el.helpModal.hidden) {
    renderHealthModal(latestReadiness);
  }
}

function renderSetupBanner(r) {
  if (!r || !el.setupBanner) return;

  if (!r.hasLanIp) {
    el.setupBanner.className = 'setup-banner warn';
    el.setupBannerTitle.textContent = '未检测到有效局域网 IP';
    el.setupBannerDesc.textContent = '请确认本机已连接同一 Wi-Fi 或局域网网线，然后点击右上角「刷新」。';
    el.btnBannerAction.textContent = '重新检测';
    el.btnBannerAction.hidden = false;
    el.btnBannerAction.onclick = () => {
      api.refreshPeers();
      refreshReadiness(false);
    };
    el.setupBanner.hidden = false;
    return;
  }

  if (r.dismissedSetupTip) {
    el.setupBanner.hidden = true;
    return;
  }

  if (r.platform === 'win32' && r.windowsFirewallAllowed === false) {
    el.setupBanner.className = 'setup-banner';
    el.setupBannerTitle.textContent = '建议一键放行 Windows 防火墙';
    el.setupBannerDesc.textContent = '检测到当前为便携版或尚未配置防火墙规则，点击右侧一键放行可获得最佳双向满速体验。';
    el.btnBannerAction.textContent = '一键放行';
    el.btnBannerAction.hidden = false;
    el.btnBannerAction.onclick = async () => {
      el.btnBannerAction.disabled = true;
      const res = await api.allowWindowsFirewall();
      el.btnBannerAction.disabled = false;
      showToast(res.message, !res.ok);
      await refreshReadiness(false);
    };
    el.setupBanner.hidden = false;
    return;
  }

  if (r.platform === 'darwin') {
    el.setupBanner.className = 'setup-banner';
    el.setupBannerTitle.textContent = '首次在 Mac 使用提示';
    el.setupBannerDesc.textContent = '若弹出「查找本地网络设备」请点允许；如左侧未发现 Windows 设备，可一键打开系统本地网络权限检查。';
    el.btnBannerAction.textContent = '打开本地网络设置';
    el.btnBannerAction.hidden = false;
    el.btnBannerAction.onclick = () => api.openMacLocalNetworkSettings();
    el.setupBanner.hidden = false;
    return;
  }

  el.setupBanner.hidden = true;
}

function renderHealthModal(r) {
  if (!r || !el.healthList) return;
  const rows = [];

  rows.push({
    ok: r.hasLanIp,
    title: '局域网 Wi-Fi / 有线网卡',
    desc: r.hasLanIp
      ? `正常 · 本机局域网地址 ${r.primaryIp}`
      : '未检测到局域网 IP，请检查 Wi-Fi 是否连接或关闭全局 VPN 接管',
    actionHtml: '',
  });

  rows.push({
    ok: true,
    title: '高速传输与发现服务',
    desc: `正常监听中 · TCP ${r.transferPort} / UDP ${r.discoveryPort}（支持自动反向穿透）`,
    actionHtml: '',
  });

  if (r.platform === 'win32') {
    rows.push({
      ok: Boolean(r.windowsFirewallAllowed),
      title: 'Windows 防火墙放行规则',
      desc: r.windowsFirewallAllowed
        ? '已配置公用+专用网络放行规则（TCP 41235 / UDP 41234）'
        : '尚未检测到放行规则（仍支持反向穿透，但放行后双向直连更稳更快）',
      actionHtml: r.windowsFirewallAllowed
        ? ''
        : `<button class="btn-trust" id="btnHealthWinFw">一键放行</button>`,
    });
  } else if (r.platform === 'darwin') {
    rows.push({
      ok: true,
      title: 'macOS 本地网络权限',
      desc: '若无法探测同 Wi-Fi 的 Windows，请在「隐私与安全性 → 本地网络」确认已勾选 WarpDrop',
      actionHtml: `<button class="btn-ghost-sm" id="btnHealthMacLn">打开系统设置</button>`,
    });
  }

  el.healthList.innerHTML = rows
    .map(
      (item) => `
      <div class="health-item">
        <div class="health-left">
          <span class="health-dot ${item.ok ? 'ok' : 'warn'}"></span>
          <div class="health-info">
            <strong>${escapeHtml(item.title)}</strong>
            <span>${escapeHtml(item.desc)}</span>
          </div>
        </div>
        ${item.actionHtml}
      </div>
    `
    )
    .join('');

  const fwBtn = document.getElementById('btnHealthWinFw');
  if (fwBtn) {
    fwBtn.addEventListener('click', async () => {
      fwBtn.disabled = true;
      const res = await api.allowWindowsFirewall();
      fwBtn.disabled = false;
      showToast(res.message, !res.ok);
      await refreshReadiness(true);
    });
  }
  const macBtn = document.getElementById('btnHealthMacLn');
  if (macBtn) {
    macBtn.addEventListener('click', () => api.openMacLocalNetworkSettings());
  }
}

el.btnBannerDismiss?.addEventListener('click', async () => {
  el.setupBanner.hidden = true;
  await api.updateSettings({ dismissedSetupTip: true });
});

el.btnHelp?.addEventListener('click', async () => {
  openModal(el.helpModal);
  await refreshReadiness(true);
});

el.btnRecheckHealth?.addEventListener('click', async () => {
  await api.refreshPeers();
  await refreshReadiness(true);
  showToast('已完成局域网状态重新体检');
});

// ==================== Bootstrap ====================

async function bootstrap() {
  const initial = await api.getState();
  state.local = initial.local;
  state.settings = initial.settings;
  state.peers = initial.peers || [];
  state.transfers.clear();
  for (const t of initial.transfers || []) {
    state.transfers.set(t.id, t);
  }
  renderLocalHeader();
  renderPeers();
  renderTransfers();
  refreshReadiness(false);
}

bootstrap();
