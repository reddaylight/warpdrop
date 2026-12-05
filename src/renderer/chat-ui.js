'use strict';

(function (root) {
  const LAN_ROOM_ID = 'lan-room';
  const QUICK_REACTIONS = ['👍', '❤️', '😂', '🔥', '🎉', '👀'];

  const EMOJI_CATEGORIES = [
    {
      id: 'hot',
      label: '常用',
      icon: '🔥',
      items: [
        '👍', '❤️', '😂', '🤣', '😍', '🔥', '🎉', '👏', '🙏', '👀',
        '👌', '🚀', '💯', '✨', '😎', '🤔', '😅', '😭', '🥳', '🤝',
        '✅', '❌', '⚡', '💡', '📌', '🔒', '🛡️', '💻',
      ],
    },
    {
      id: 'faces',
      label: '表情',
      icon: '😀',
      items: [
        '😀', '😁', '😄', '😆', '🥹', '😊', '🙂', '😉', '😌', '🥰',
        '😘', '😋', '😜', '🤪', '🤨', '🧐', '🤓', '😏', '😒', '🙄',
        '😬', '😮‍💨', '😴', '🤯', '😱', '😳', '🥺', '😤', '😡', '🤬',
        '🫠', '🫡', '🫢', '🫣', '🫥', '🤡', '👻', '💀',
      ],
    },
    {
      id: 'hands',
      label: '手势',
      icon: '👋',
      items: [
        '👋', '🤚', '✋', '🖖', '👌', '🤌', '🤏', '✌️', '🤞', '🤟',
        '🤘', '🤙', '👈', '👉', '👆', '👇', '☝️', '👍', '👎', '✊',
        '👊', '🤛', '🤜', '👏', '🙌', '🫶', '👐', '🤲', '🤝', '🙏',
        '💪', '✍️',
      ],
    },
    {
      id: 'dev',
      label: '开发',
      icon: '💻',
      items: [
        '💻', '🖥️', '⌨️', '🖱️', '📱', '📡', '🔌', '🔋', '💾', '💿',
        '📁', '📂', '📄', '📝', '📊', '📈', '📉', '🔍', '🔎', '🔐',
        '🔑', '🛠️', '⚙️', '🧰', '🧪', '🐛', '🚧', '🚦', '⏱️', '📦',
        '🌐', '☁️',
      ],
    },
    {
      id: 'fun',
      label: '生活',
      icon: '☕',
      items: [
        '☕', '🍵', '🧋', '🍺', '🍻', '🥂', '🍕', '🍔', '🍜', '🍣',
        '🍰', '🍩', '🍎', '🍉', '🍓', '🥑', '🐶', '🐱', '🦊', '🐼',
        '🐸', '🦄', '🐳', '🐙', '🌈', '☀️', '🌙', '⭐', '❄️', '🌸',
        '🎵', '🎮',
      ],
    },
  ];

  // Detects pure 1-3 emoji short messages for Telegram-style jumbo emoji display
  function isJumboEmoji(text) {
    const trimmed = String(text || '').trim();
    if (!trimmed || trimmed.length > 16) return false;
    if (/[A-Za-z0-9\u4e00-\u9fa5]/.test(trimmed)) return false;
    try {
      const stripped = trimmed.replace(/\s+/g, '');
      const segs = Array.from(stripped);
      return segs.length >= 1 && segs.length <= 6 && /\p{Extended_Pictographic}/u.test(stripped);
    } catch {
      return false;
    }
  }

  function formatTimeClock(ts) {
    const d = new Date(ts || Date.now());
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  }

  function formatRemainingTtl(expiresAt) {
    const leftSec = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
    if (leftSec >= 60) {
      const m = Math.floor(leftSec / 60);
      const s = leftSec % 60;
      return `${m}:${String(s).padStart(2, '0')}`;
    }
    return `${leftSec}s`;
  }

  function createChatUI() {
    let ctx = null; // { api, textParser, showToast, openModal, closeModal, escapeHtml, getPeers, getLocal, getSelectedPeerId, onPeerRoomChange, openTextReader }

    const chatState = {
      activeRoomId: LAN_ROOM_ID,
      chatData: {
        localPubKey: '',
        lanRoomId: LAN_ROOM_ID,
        rooms: {},
        peerSecurity: {},
      },
      stickers: [],
      replyToId: null,
      pendingImage: null,
      livePreviewOn: false,
      emojiOpen: false,
      emojiTab: 'emoji', // 'emoji' | 'stickers'
      emojiCatId: 'hot',
      bubbleRawMode: new Set(), // messageId -> show raw text
      bubbleFormatOverride: new Map(), // messageId -> format
      pendingPrivacyAction: null, // { type: 'delete' | 'clear', roomId, messageId }
      lightboxImage: null, // { dataB64, mime, name }
      isVisible: false,
    };

    const el = {};

    function bindDom() {
      const ids = [
        'lanRoomCard',
        'lanRoomUnread',
        'lanRoomSub',
        'chatTotalUnread',
        'chatWorkspace',
        'chatRoomAvatar',
        'chatRoomTitle',
        'chatE2eePill',
        'chatFingerprintPill',
        'chatRoomSub',
        'chatTtlSelect',
        'btnChatClear',
        'chatMessageList',
        'chatReplyBar',
        'chatReplySender',
        'chatReplyPreview',
        'btnCancelReply',
        'chatPendingImage',
        'chatPendingImgThumb',
        'chatPendingImgName',
        'btnCancelPendingImg',
        'emojiPopover',
        'btnTabEmoji',
        'btnTabStickers',
        'btnImportSticker',
        'emojiPanel',
        'emojiCatBar',
        'emojiGrid',
        'stickerPanel',
        'stickerGrid',
        'btnToggleEmoji',
        'btnPickChatImage',
        'chatFormatSelect',
        'chatDetectedBadge',
        'btnChatBeautify',
        'btnChatPreviewToggle',
        'chatLivePreviewPane',
        'chatInput',
        'btnSendChat',
        'chatPrivacyModal',
        'privacyModalTitle',
        'privacyModalDesc',
        'privacyForEveryoneCheck',
        'privacyForEveryoneLabel',
        'btnPrivacyConfirm',
        'imageLightboxModal',
        'lightboxTitle',
        'lightboxImg',
        'btnLightboxFav',
        'btnLightboxCopy',
        'btnLightboxSave',
      ];
      for (const id of ids) {
        el[id] = document.getElementById(id);
      }
    }

    function getActiveRoom() {
      const existing = chatState.chatData.rooms?.[chatState.activeRoomId];
      if (existing) return existing;
      if (chatState.activeRoomId === LAN_ROOM_ID) {
        return {
          id: LAN_ROOM_ID,
          scope: 'lan',
          peerId: null,
          peerName: '局域网全员群聊',
          ttlSeconds: 0,
          unread: 0,
          e2eeReady: true,
          fingerprint: null,
          messages: [],
        };
      }
      const peerId = chatState.activeRoomId.replace(/^dm:/, '');
      const peer = (ctx.getPeers() || []).find((p) => p.id === peerId);
      const sec = chatState.chatData.peerSecurity?.[peerId] || {};
      return {
        id: chatState.activeRoomId,
        scope: 'dm',
        peerId,
        peerName: peer?.name || '局域网设备',
        ttlSeconds: 0,
        unread: 0,
        e2eeReady: Boolean(sec.e2eeReady || peer?.chatPubKey),
        fingerprint: sec.fingerprint || null,
        messages: [],
      };
    }

    function getEffectiveMsgFormat(msg) {
      const override = chatState.bubbleFormatOverride.get(msg.id);
      if (override && override !== 'auto') return override;
      if (msg.format && msg.format !== 'auto') return msg.format;
      return ctx.textParser.detectFormat(msg.text || '');
    }

    function getTotalUnread() {
      let total = 0;
      for (const r of Object.values(chatState.chatData.rooms || {})) {
        total += Number(r.unread) || 0;
      }
      return total;
    }

    function getUnreadForPeer(peerId) {
      const r = chatState.chatData.rooms?.[`dm:${peerId}`];
      return r ? Number(r.unread) || 0 : 0;
    }

    function getLastPreviewForPeer(peerId) {
      const r = chatState.chatData.rooms?.[`dm:${peerId}`];
      return r?.lastMessagePreview || '';
    }

    function renderBadges() {
      const total = getTotalUnread();
      if (el.chatTotalUnread) {
        el.chatTotalUnread.hidden = total <= 0;
        el.chatTotalUnread.textContent = total > 99 ? '99+' : String(total);
      }

      const lanRoom = chatState.chatData.rooms?.[LAN_ROOM_ID];
      const lanUnread = Number(lanRoom?.unread) || 0;
      if (el.lanRoomUnread) {
        el.lanRoomUnread.hidden = lanUnread <= 0;
        el.lanRoomUnread.textContent = lanUnread > 99 ? '99+' : String(lanUnread);
      }

      const peerCount = (ctx.getPeers() || []).length;
      if (el.lanRoomSub) {
        el.lanRoomSub.textContent = lanRoom?.lastMessagePreview
          ? lanRoom.lastMessagePreview
          : `${peerCount} 台在线 · E2EE 无痕`;
      }
      if (el.lanRoomCard) {
        el.lanRoomCard.classList.toggle('selected', chatState.isVisible && chatState.activeRoomId === LAN_ROOM_ID);
      }
    }

    function renderRoomHeader() {
      const room = getActiveRoom();
      const peers = ctx.getPeers() || [];
      const isLan = room.scope === 'lan';

      if (el.chatRoomAvatar) {
        if (isLan) {
          el.chatRoomAvatar.className = 'chat-room-avatar lan';
          el.chatRoomAvatar.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8"/><path d="M12 3a14.5 14.5 0 0 0 0 18 14.5 14.5 0 0 0 0-18"/></svg>';
        } else {
          const peer = peers.find((p) => p.id === room.peerId);
          el.chatRoomAvatar.className = `chat-room-avatar ${peer?.platform === 'darwin' ? 'mac' : peer?.platform === 'win32' ? 'win' : ''}`;
          el.chatRoomAvatar.innerHTML = ctx.getPlatformIcon(peer?.platform);
        }
      }

      if (el.chatRoomTitle) {
        el.chatRoomTitle.textContent = isLan ? '局域网全员加密群聊' : room.peerName;
      }

      if (el.chatE2eePill) {
        el.chatE2eePill.textContent = isLan ? '逐对端 E2EE' : 'X25519 · AES-256';
      }

      const peerSec = room.peerId ? chatState.chatData.peerSecurity?.[room.peerId] : null;
      const fp = room.fingerprint || peerSec?.fingerprint;
      if (el.chatFingerprintPill) {
        if (!isLan && fp) {
          el.chatFingerprintPill.hidden = false;
          el.chatFingerprintPill.textContent = `${fp.emojis} ${fp.code}`;
        } else {
          el.chatFingerprintPill.hidden = true;
        }
      }

      if (el.chatRoomSub) {
        if (isLan) {
          el.chatRoomSub.textContent = `当前 ${peers.length} 台设备在线 · 逐对端端到端加密 · 纯内存无痕（退出即焚）`;
        } else {
          const peer = peers.find((p) => p.id === room.peerId);
          el.chatRoomSub.textContent = peer
            ? `${peer.ip}:${peer.port} · 在线 · 纯内存不落盘，任意消息可双向撤回删除`
            : '对端当前离线 · 本机内存记录可随时删除';
        }
      }

      if (el.chatTtlSelect) {
        el.chatTtlSelect.value = String(room.ttlSeconds || 0);
        el.chatTtlSelect.classList.toggle('ttl-active', (room.ttlSeconds || 0) > 0);
      }

      if (el.btnChatClear) {
        el.btnChatClear.disabled = !room.messages || room.messages.length === 0;
      }
    }

    function buildBubbleContentHtml(msg) {
      const esc = ctx.escapeHtml;

      if (msg.kind === 'sticker' && msg.image) {
        const src = `data:${msg.image.mime};base64,${msg.image.dataB64}`;
        return `<div class="chat-sticker-wrap"><img class="chat-sticker-img" src="${src}" data-img-view="${esc(msg.id)}" alt="${esc(msg.image.name || '表情包')}" /></div>`;
      }

      if (msg.kind === 'image' && msg.image) {
        const src = `data:${msg.image.mime};base64,${msg.image.dataB64}`;
        const caption = msg.text && msg.text.trim()
          ? `<div class="chat-image-caption">${esc(msg.text)}</div>`
          : '';
        return `
          <div class="chat-image-wrap">
            <img class="chat-inline-img" src="${src}" data-img-view="${esc(msg.id)}" alt="${esc(msg.image.name || '图片')}" />
          </div>
          ${caption}
        `;
      }

      const rawText = msg.text || '';
      const fmt = getEffectiveMsgFormat(msg);
      const isRichFormat = fmt !== 'text';

      if (!isRichFormat) {
        if (isJumboEmoji(rawText)) {
          return `<div class="chat-jumbo-emoji">${esc(rawText.trim())}</div>`;
        }
        return `<div class="chat-plain-text">${esc(rawText)}</div>`;
      }

      const isRaw = chatState.bubbleRawMode.has(msg.id);
      const preview = ctx.textParser.renderPreview(rawText, fmt);
      const bodyHtml = isRaw
        ? `<pre class="code-block"><code>${esc(rawText)}</code></pre>`
        : preview.html;

      const beautifyBtn = preview.meta.canFormat
        ? `<button class="mini-pill-btn" data-msg-beautify="${esc(msg.id)}">格式化</button>`
        : '';

      return `
        <div class="chat-rich-card">
          <div class="chat-rich-bar">
            <span class="fmt-badge fmt-${preview.meta.badge}">${esc(preview.meta.label)}</span>
            <div class="chat-rich-actions">
              <button class="mini-pill-btn" data-msg-toggle-raw="${esc(msg.id)}">${isRaw ? '解析' : '源码'}</button>
              ${beautifyBtn}
              <button class="mini-pill-btn" data-msg-save="${esc(msg.id)}">存文件</button>
              <button class="mini-pill-btn" data-msg-expand="${esc(msg.id)}">全屏</button>
              <button class="mini-pill-btn primary" data-msg-copy="${esc(msg.id)}">复制</button>
            </div>
          </div>
          <div class="chat-rich-body">${bodyHtml}</div>
        </div>
      `;
    }

    function buildMessageRowHtml(msg, roomScope) {
      const esc = ctx.escapeHtml;
      const localId = ctx.getLocal()?.id;
      const isOut = msg.direction === 'out';
      const isSticker = msg.kind === 'sticker';

      const senderHeader =
        !isOut && roomScope === 'lan'
          ? `<div class="chat-sender-name">${esc(msg.sender?.name || '设备')} <span class="chat-sender-ip">${esc(msg.sender?.ip || '')}</span></div>`
          : '';

      const replyHtml = msg.replyTo
        ? `<div class="chat-quote-box" data-jump-msg="${esc(msg.replyTo.id)}">
            <strong>${esc(msg.replyTo.senderName || '消息')}</strong>
            <span>${esc(msg.replyTo.preview || '')}</span>
          </div>`
        : '';

      const ttlHtml = msg.expiresAt
        ? `<span class="ttl-badge" data-ttl-expires="${msg.expiresAt}">${formatRemainingTtl(msg.expiresAt)} 后销毁</span>`
        : '';

      let statusHtml = '';
      if (isOut) {
        if (msg.status === 'sending') statusHtml = '<span class="msg-status">发送中…</span>';
        else if (msg.status === 'failed') statusHtml = `<span class="msg-status error" title="${esc(msg.error || '')}">发送失败</span>`;
        else if (roomScope === 'lan') statusHtml = `<span class="msg-status ok">已加密送达 ${msg.deliveredCount || 0} 台</span>`;
        else statusHtml = '<span class="msg-status ok">✓✓</span>';
      }

      const metaExtra = msg.reverseMode ? '<span class="msg-rev-tag">穿透</span>' : '';
      const lockIcon = msg.encrypted
        ? '<span class="msg-lock" title="X25519 + AES-256-GCM 端到端加密"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg></span>'
        : '';

      // Aggregated reactions under bubble
      let reactionsHtml = '';
      const reactEntries = Object.entries(msg.reactions || {}).filter(([, list]) => Array.isArray(list) && list.length > 0);
      if (reactEntries.length > 0) {
        const pills = reactEntries
          .map(([emoji, list]) => {
            const mine = list.some((u) => u.id === localId);
            const names = list.map((u) => u.name).join(', ');
            return `<button class="reaction-pill${mine ? ' mine' : ''}" data-react-msg="${esc(msg.id)}" data-react-emoji="${esc(emoji)}" title="${esc(names)}">${esc(emoji)} <span>${list.length}</span></button>`;
          })
          .join('');
        reactionsHtml = `<div class="chat-reactions">${pills}</div>`;
      }

      // Hover quick bar: Reactions + Reply + Copy/Fav + Delete (ANY message!)
      const quickReacts = QUICK_REACTIONS.map(
        (em) => `<button class="hover-react-btn" data-react-msg="${esc(msg.id)}" data-react-emoji="${em}" title="回应 ${em}">${em}</button>`
      ).join('');
      const favBtn =
        msg.kind === 'image' || msg.kind === 'sticker'
          ? `<button class="hover-act-btn" data-msg-fav="${esc(msg.id)}" title="收藏到贴纸"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg></button>`
          : `<button class="hover-act-btn" data-msg-copy="${esc(msg.id)}" title="复制内容"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button>`;

      return `
        <div class="chat-row ${isOut ? 'out' : 'in'}" data-msg-id="${esc(msg.id)}">
          <div class="chat-bubble-col">
            ${senderHeader}
            <div class="chat-bubble-wrap">
              <div class="bubble-hover-actions">
                <div class="hover-reacts">${quickReacts}</div>
                <span class="hover-sep"></span>
                <button class="hover-act-btn" data-msg-reply="${esc(msg.id)}" title="引用回复"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg></button>
                ${favBtn}
                <button class="hover-act-btn danger" data-msg-delete="${esc(msg.id)}" title="删除消息（可选同时为对方删除）"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg></button>
              </div>
              <div class="chat-bubble${isSticker ? ' sticker-bubble' : ''}${msg.status === 'failed' ? ' failed' : ''}">
                ${replyHtml}
                ${buildBubbleContentHtml(msg)}
                <div class="chat-bubble-meta">
                  ${ttlHtml}
                  ${lockIcon}
                  ${metaExtra}
                  <span class="msg-time">${formatTimeClock(msg.createdAt)}</span>
                  ${statusHtml}
                </div>
              </div>
            </div>
            ${reactionsHtml}
          </div>
        </div>
      `;
    }

    function renderMessages(scrollToBottom = false) {
      if (!el.chatMessageList) return;
      const room = getActiveRoom();
      const msgs = room.messages || [];

      if (msgs.length === 0) {
        const isLan = room.scope === 'lan';
        el.chatMessageList.innerHTML = `
          <div class="chat-empty-state">
            <div class="chat-empty-shield">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                <rect x="9" y="10" width="6" height="5" rx="1" />
                <path d="M10 10V8a2 2 0 1 1 4 0v2" />
              </svg>
            </div>
            <h4>${isLan ? '局域网全员端到端加密群聊' : `与 ${ctx.escapeHtml(room.peerName)} 的无痕私密会话`}</h4>
            <p>
              采用 <strong>X25519 + AES-256-GCM</strong> 逐对端端到端加密，消息<strong>永不落盘</strong>（退出软件即彻底销毁）。
            </p>
            <div class="chat-empty-chips">
              <span>双向撤回销毁</span>
              <span>定时阅后即焚</span>
              <span>截图与 GIF 直传</span>
              <span>Markdown · SQL · JSON 高亮</span>
            </div>
          </div>
        `;
        return;
      }

      const wasNearBottom =
        scrollToBottom ||
        el.chatMessageList.scrollHeight - el.chatMessageList.scrollTop - el.chatMessageList.clientHeight < 120;

      el.chatMessageList.innerHTML = msgs.map((m) => buildMessageRowHtml(m, room.scope)).join('');

      if (wasNearBottom) {
        requestAnimationFrame(() => {
          el.chatMessageList.scrollTop = el.chatMessageList.scrollHeight;
        });
      }
    }

    function updateComposerHints() {
      const raw = el.chatInput?.value || '';
      const selectedFmt = el.chatFormatSelect?.value || 'auto';
      const detected = selectedFmt === 'auto' ? ctx.textParser.detectFormat(raw) : selectedFmt;
      const meta = ctx.textParser.FORMAT_META[detected] || ctx.textParser.FORMAT_META.text;

      if (el.chatDetectedBadge) {
        const showBadge = Boolean(raw.trim()) && (detected !== 'text' || selectedFmt !== 'auto');
        el.chatDetectedBadge.hidden = !showBadge;
        if (showBadge) {
          el.chatDetectedBadge.className = `fmt-badge fmt-${meta.badge}`;
          el.chatDetectedBadge.textContent = selectedFmt === 'auto' ? `识别: ${meta.label}` : meta.label;
        }
      }

      if (el.btnChatBeautify) {
        el.btnChatBeautify.hidden = !raw.trim() || !meta.canFormat;
      }

      if (chatState.livePreviewOn && el.chatLivePreviewPane) {
        el.chatLivePreviewPane.innerHTML = raw.trim()
          ? ctx.textParser.renderPreview(raw, selectedFmt).html
          : `<div class="chat-preview-empty">输入 Markdown / SQL / JSON 或代码即可实时预览</div>`;
      }

      if (el.btnSendChat) {
        el.btnSendChat.disabled = !raw.trim() && !chatState.pendingImage;
      }
    }

    function renderReplyBar() {
      if (!el.chatReplyBar) return;
      if (!chatState.replyToId) {
        el.chatReplyBar.hidden = true;
        return;
      }
      const room = getActiveRoom();
      const target = (room.messages || []).find((m) => m.id === chatState.replyToId);
      if (!target) {
        chatState.replyToId = null;
        el.chatReplyBar.hidden = true;
        return;
      }
      el.chatReplyBar.hidden = false;
      el.chatReplySender.textContent = `回复 ${target.sender?.name || '消息'}`;
      el.chatReplyPreview.textContent =
        target.kind === 'sticker'
          ? '[表情包]'
          : target.kind === 'image'
            ? '[图片]'
            : String(target.text || '').replace(/\s+/g, ' ').slice(0, 70);
    }

    function renderPendingImageBar() {
      if (!el.chatPendingImage) return;
      if (!chatState.pendingImage) {
        el.chatPendingImage.hidden = true;
        return;
      }
      el.chatPendingImage.hidden = false;
      el.chatPendingImgThumb.src = `data:${chatState.pendingImage.mime};base64,${chatState.pendingImage.dataB64}`;
      el.chatPendingImgName.textContent = chatState.pendingImage.name || 'image.png';
      updateComposerHints();
    }

    function renderEmojiPopover() {
      if (!el.emojiPopover) return;
      el.emojiPopover.hidden = !chatState.emojiOpen;
      if (!chatState.emojiOpen) return;

      const isStickerTab = chatState.emojiTab === 'stickers';
      el.btnTabEmoji.classList.toggle('active', !isStickerTab);
      el.btnTabStickers.classList.toggle('active', isStickerTab);
      el.btnImportSticker.hidden = !isStickerTab;
      el.emojiPanel.hidden = isStickerTab;
      el.stickerPanel.hidden = !isStickerTab;

      if (!isStickerTab) {
        el.emojiCatBar.innerHTML = EMOJI_CATEGORIES.map(
          (cat) => `<button class="emoji-cat-btn${cat.id === chatState.emojiCatId ? ' active' : ''}" data-emoji-cat="${cat.id}" type="button" title="${cat.label}">${cat.icon} ${cat.label}</button>`
        ).join('');
        const activeCat = EMOJI_CATEGORIES.find((c) => c.id === chatState.emojiCatId) || EMOJI_CATEGORIES[0];
        el.emojiGrid.innerHTML = activeCat.items
          .map((em) => `<button class="emoji-cell" data-insert-emoji="${em}" type="button">${em}</button>`)
          .join('');
      } else {
        if (!chatState.stickers.length) {
          el.stickerGrid.innerHTML = `
            <div class="sticker-empty">
              <p>还没有收藏自定义表情包</p>
              <span>点击右上角「+ 导入图片/GIF」添加本地表情包，或在聊天图片上点 ⭐ 收藏</span>
            </div>
          `;
        } else {
          el.stickerGrid.innerHTML = chatState.stickers
            .map(
              (st) => `
              <div class="sticker-item" data-send-sticker="${ctx.escapeHtml(st.id)}" title="点击发送 ${ctx.escapeHtml(st.name || '表情包')}">
                <img src="data:${st.mime};base64,${st.dataB64}" alt="${ctx.escapeHtml(st.name || '')}" />
                <button class="sticker-del-btn" data-remove-sticker="${ctx.escapeHtml(st.id)}" type="button" title="移除表情包">✕</button>
              </div>
            `
            )
            .join('');
        }
      }
    }

    async function sendFromComposer() {
      const raw = el.chatInput?.value || '';
      const img = chatState.pendingImage;
      if (!raw.trim() && !img) return;

      const room = getActiveRoom();
      if (room.scope === 'dm') {
        const peerOnline = (ctx.getPeers() || []).some((p) => p.id === room.peerId);
        if (!peerOnline) {
          ctx.showToast('对端设备当前不在线，请刷新局域网探测', true);
          return;
        }
      }

      const payload = {
        roomId: room.id,
        kind: img ? 'image' : 'text',
        text: raw,
        format: el.chatFormatSelect?.value || 'auto',
        image: img || null,
        replyToId: chatState.replyToId || null,
      };

      // Clear composer optimistically for snappy Telegram feel
      el.chatInput.value = '';
      chatState.pendingImage = null;
      chatState.replyToId = null;
      chatState.livePreviewOn = false;
      el.chatLivePreviewPane.hidden = true;
      el.btnChatPreviewToggle.classList.remove('active');
      renderReplyBar();
      renderPendingImageBar();
      updateComposerHints();

      try {
        await ctx.api.sendChatMessage(payload);
      } catch (err) {
        ctx.showToast(err.message || '发送加密消息失败', true);
      }
    }

    async function quickClipboardSend(fallbackPeerId) {
      const targetRoomId = chatState.isVisible
        ? chatState.activeRoomId
        : fallbackPeerId
          ? `dm:${fallbackPeerId}`
          : LAN_ROOM_ID;

      const clipText = await ctx.api.readClipboardText();
      if (clipText && clipText.trim()) {
        await ctx.api.sendChatMessage({
          roomId: targetRoomId,
          kind: 'text',
          text: clipText,
          format: 'auto',
        });
        const fmt = ctx.textParser.detectFormat(clipText);
        const label = ctx.textParser.FORMAT_META[fmt]?.label || '文本';
        ctx.showToast(`已端到端加密秒发剪贴板内容 (${label})`);
        return targetRoomId;
      }

      const clipImg = await ctx.api.readClipboardImage();
      if (clipImg && clipImg.dataB64) {
        await ctx.api.sendChatMessage({
          roomId: targetRoomId,
          kind: 'image',
          text: '',
          image: clipImg,
        });
        ctx.showToast('已端到端加密秒发剪贴板截图');
        return targetRoomId;
      }

      ctx.showToast('系统剪贴板中没有可发送的文本或截图', true);
      return null;
    }

    function openPrivacyModal(action) {
      chatState.pendingPrivacyAction = action;
      const room = getActiveRoom();
      const isLan = room.scope === 'lan';

      if (action.type === 'delete') {
        const target = (room.messages || []).find((m) => m.id === action.messageId);
        const isPeerMsg = target && target.direction === 'in';
        el.privacyModalTitle.textContent = isPeerMsg ? '删除对方发来的消息' : '删除这条消息';
        el.privacyModalDesc.textContent = isPeerMsg
          ? '像 Telegram 私密聊天一样，你可以选择同时抹除对方设备内存中的这条消息，彻底不留痕迹。'
          : '删除后将立即从本机内存中抹除，无法恢复。';
        el.privacyForEveryoneLabel.textContent = isLan
          ? '同时为局域网所有在线设备删除'
          : `同时为 ${room.peerName} 彻底删除`;
      } else {
        el.privacyModalTitle.textContent = isLan ? '清空局域网群聊记录' : `清空与 ${room.peerName} 的全部记录`;
        el.privacyModalDesc.textContent = '将立刻抹除当前会话的所有消息、代码片段与图片缓存。';
        el.privacyForEveryoneLabel.textContent = isLan
          ? '同时清空局域网所有在线设备的群聊记录'
          : `同时清空 ${room.peerName} 侧的全部聊天记录`;
      }
      el.privacyForEveryoneCheck.checked = true;
      ctx.openModal(el.chatPrivacyModal);
    }

    function openImageLightbox(imgObj) {
      if (!imgObj || !imgObj.dataB64) return;
      chatState.lightboxImage = imgObj;
      el.lightboxTitle.textContent = imgObj.name || '图片预览';
      el.lightboxImg.src = `data:${imgObj.mime};base64,${imgObj.dataB64}`;
      ctx.openModal(el.imageLightboxModal);
    }

    function selectRoom(roomId, shouldFocusInput = true) {
      chatState.activeRoomId = roomId || LAN_ROOM_ID;
      chatState.replyToId = null;
      chatState.emojiOpen = false;
      renderEmojiPopover();
      renderReplyBar();
      renderRoomHeader();
      renderMessages(true);
      renderBadges();
      if (chatState.isVisible) {
        ctx.api.markChatRead(chatState.activeRoomId);
        if (shouldFocusInput) setTimeout(() => el.chatInput?.focus(), 30);
      }
      if (typeof ctx.onRoomSelected === 'function') {
        ctx.onRoomSelected(chatState.activeRoomId);
      }
    }

    function setVisible(visible) {
      chatState.isVisible = Boolean(visible);
      if (el.chatWorkspace) el.chatWorkspace.hidden = !chatState.isVisible;
      if (chatState.isVisible) {
        // If user currently selected a peer in Files mode and activeRoom is a stale/offline DM, align nicely
        if (chatState.activeRoomId !== LAN_ROOM_ID) {
          const peerId = chatState.activeRoomId.replace(/^dm:/, '');
          const exists = (ctx.getPeers() || []).some((p) => p.id === peerId);
          if (!exists && ctx.getSelectedPeerId()) {
            chatState.activeRoomId = `dm:${ctx.getSelectedPeerId()}`;
          }
        }
        renderRoomHeader();
        renderMessages(true);
        ctx.api.markChatRead(chatState.activeRoomId);
        setTimeout(() => el.chatInput?.focus(), 30);
      } else {
        chatState.emojiOpen = false;
        renderEmojiPopover();
      }
      renderBadges();
    }

    function bindEvents() {
      // Pinned LAN Room card
      el.lanRoomCard?.addEventListener('click', () => {
        ctx.enterChatMode();
        selectRoom(LAN_ROOM_ID, true);
      });

      // TTL self-destruct selector
      el.chatTtlSelect?.addEventListener('change', async () => {
        const ttl = Number(el.chatTtlSelect.value) || 0;
        try {
          await ctx.api.setChatTtl(chatState.activeRoomId, ttl);
          ctx.showToast(ttl > 0 ? `已开启阅后即焚：新消息将在 ${ttl >= 60 ? `${ttl / 60} 分钟` : `${ttl} 秒`}后双向销毁` : '已关闭定时阅后即焚（退出软件仍自动清空）');
        } catch (err) {
          ctx.showToast(err.message || '设置阅后即焚失败', true);
        }
      });

      // Clear conversation button
      el.btnChatClear?.addEventListener('click', () => {
        openPrivacyModal({ type: 'clear', roomId: chatState.activeRoomId });
      });

      // Privacy Delete / Clear Modal Confirm
      el.btnPrivacyConfirm?.addEventListener('click', async () => {
        const act = chatState.pendingPrivacyAction;
        if (!act) return;
        const forEveryone = Boolean(el.privacyForEveryoneCheck.checked);
        ctx.closeModal(el.chatPrivacyModal);
        chatState.pendingPrivacyAction = null;

        try {
          if (act.type === 'delete') {
            await ctx.api.deleteChatMessage(act.roomId, act.messageId, forEveryone);
            ctx.showToast(forEveryone ? '已从双方内存彻底抹除该消息' : '已在本机删除该消息');
          } else {
            await ctx.api.clearChatRoom(act.roomId, forEveryone);
            ctx.showToast(forEveryone ? '已彻底清空双方聊天记录' : '已清空本机聊天记录');
          }
        } catch (err) {
          ctx.showToast(err.message || '删除操作失败', true);
        }
      });

      // Reply cancel
      el.btnCancelReply?.addEventListener('click', () => {
        chatState.replyToId = null;
        renderReplyBar();
      });

      // Pending image cancel
      el.btnCancelPendingImg?.addEventListener('click', () => {
        chatState.pendingImage = null;
        renderPendingImageBar();
      });

      // Emoji / Stickers popover toggle
      el.btnToggleEmoji?.addEventListener('click', (e) => {
        e.stopPropagation();
        chatState.emojiOpen = !chatState.emojiOpen;
        renderEmojiPopover();
      });

      // Prevent any internal click (including category switches that rebuild innerHTML) from closing the popover
      el.emojiPopover?.addEventListener('click', (e) => {
        e.stopPropagation();
      });

      document.addEventListener('click', (e) => {
        if (!chatState.emojiOpen) return;
        const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
        const insidePopover = path.includes(el.emojiPopover) || el.emojiPopover?.contains(e.target);
        const onToggleBtn = path.includes(el.btnToggleEmoji) || el.btnToggleEmoji?.contains(e.target);
        if (!insidePopover && !onToggleBtn) {
          chatState.emojiOpen = false;
          renderEmojiPopover();
        }
      });

      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && chatState.emojiOpen) {
          chatState.emojiOpen = false;
          renderEmojiPopover();
        }
      });

      el.btnTabEmoji?.addEventListener('click', () => {
        chatState.emojiTab = 'emoji';
        renderEmojiPopover();
      });
      el.btnTabStickers?.addEventListener('click', () => {
        chatState.emojiTab = 'stickers';
        renderEmojiPopover();
      });

      el.btnImportSticker?.addEventListener('click', async () => {
        try {
          const res = await ctx.api.addStickerFiles();
          if (res?.stickers) chatState.stickers = res.stickers;
          renderEmojiPopover();
          if (res?.addedCount > 0) {
            ctx.showToast(`已导入 ${res.addedCount} 个自定义表情包`);
          } else if (res?.error) {
            ctx.showToast(res.error, true);
          }
        } catch (err) {
          ctx.showToast(err.message || '导入表情包失败', true);
        }
      });

      el.emojiCatBar?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-emoji-cat]');
        if (!btn) return;
        chatState.emojiCatId = btn.dataset.emojiCat;
        renderEmojiPopover();
      });

      el.emojiGrid?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-insert-emoji]');
        if (!btn) return;
        const em = btn.dataset.insertEmoji;
        const ta = el.chatInput;
        const start = ta.selectionStart ?? ta.value.length;
        const end = ta.selectionEnd ?? ta.value.length;
        ta.value = `${ta.value.slice(0, start)}${em}${ta.value.slice(end)}`;
        ta.selectionStart = ta.selectionEnd = start + em.length;
        ta.focus();
        updateComposerHints();
      });

      el.stickerGrid?.addEventListener('click', async (e) => {
        const delBtn = e.target.closest('[data-remove-sticker]');
        if (delBtn) {
          e.stopPropagation();
          const res = await ctx.api.removeSticker(delBtn.dataset.removeSticker);
          if (res?.stickers) chatState.stickers = res.stickers;
          renderEmojiPopover();
          ctx.showToast('已从我的表情包移除');
          return;
        }
        const item = e.target.closest('[data-send-sticker]');
        if (!item) return;
        const st = chatState.stickers.find((s) => s.id === item.dataset.sendSticker);
        if (!st) return;
        chatState.emojiOpen = false;
        renderEmojiPopover();
        try {
          await ctx.api.sendChatMessage({
            roomId: chatState.activeRoomId,
            kind: 'sticker',
            text: '',
            image: { mime: st.mime, dataB64: st.dataB64, name: st.name || 'sticker' },
            replyToId: chatState.replyToId || null,
          });
          chatState.replyToId = null;
          renderReplyBar();
        } catch (err) {
          ctx.showToast(err.message || '发送表情包失败', true);
        }
      });

      // Pick image/GIF from disk
      el.btnPickChatImage?.addEventListener('click', async () => {
        try {
          const picked = await ctx.api.pickChatImage();
          if (picked) {
            chatState.pendingImage = picked;
            renderPendingImageBar();
            el.chatInput.focus();
          }
        } catch (err) {
          ctx.showToast(err.message || '读取图片失败', true);
        }
      });

      // Composer format, beautify, preview, paste screenshot, Enter to send
      el.chatInput?.addEventListener('input', updateComposerHints);
      el.chatFormatSelect?.addEventListener('change', updateComposerHints);

      el.btnChatBeautify?.addEventListener('click', () => {
        const raw = el.chatInput.value;
        if (!raw.trim()) return;
        try {
          const res = ctx.textParser.formatText(raw, el.chatFormatSelect.value);
          if (res.ok) {
            el.chatInput.value = res.text;
            updateComposerHints();
            ctx.showToast(`已完成 ${res.format.toUpperCase()} 美化`);
          } else {
            ctx.showToast(res.reason, true);
          }
        } catch (err) {
          ctx.showToast(`美化失败：${err.message}`, true);
        }
      });

      el.btnChatPreviewToggle?.addEventListener('click', () => {
        chatState.livePreviewOn = !chatState.livePreviewOn;
        el.btnChatPreviewToggle.classList.toggle('active', chatState.livePreviewOn);
        el.chatLivePreviewPane.hidden = !chatState.livePreviewOn;
        updateComposerHints();
      });

      el.chatLivePreviewPane?.addEventListener('click', (e) => {
        const ext = e.target.closest('[data-external-url]');
        if (ext) {
          e.preventDefault();
          ctx.api.openExternalUrl(ext.dataset.externalUrl);
        }
      });

      el.chatInput?.addEventListener('paste', async (e) => {
        const items = Array.from(e.clipboardData?.items || []);
        const imgItem = items.find((it) => it.type && it.type.startsWith('image/'));
        if (imgItem) {
          e.preventDefault();
          const file = imgItem.getAsFile();
          if (file) {
            const reader = new FileReader();
            reader.onload = () => {
              const dataUrl = String(reader.result || '');
              const comma = dataUrl.indexOf(',');
              if (comma > 0) {
                chatState.pendingImage = {
                  mime: file.type || 'image/png',
                  dataB64: dataUrl.slice(comma + 1),
                  name: file.name || `paste-${Date.now()}.png`,
                };
                renderPendingImageBar();
              }
            };
            reader.readAsDataURL(file);
            return;
          }
          // Fallback to Electron native clipboard image reader
          const clipImg = await ctx.api.readClipboardImage();
          if (clipImg) {
            chatState.pendingImage = clipImg;
            renderPendingImageBar();
          }
        }
      });

      el.chatInput?.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
          e.preventDefault();
          sendFromComposer();
          return;
        }
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          sendFromComposer();
          return;
        }
        if (e.key === 'Tab') {
          e.preventDefault();
          const s = el.chatInput.selectionStart;
          const end = el.chatInput.selectionEnd;
          el.chatInput.value = `${el.chatInput.value.slice(0, s)}  ${el.chatInput.value.slice(end)}`;
          el.chatInput.selectionStart = el.chatInput.selectionEnd = s + 2;
          updateComposerHints();
        }
      });

      el.btnSendChat?.addEventListener('click', sendFromComposer);

      // Message list delegated actions (reactions, reply, copy, beautify, raw toggle, save, expand, fav, delete, lightbox)
      el.chatMessageList?.addEventListener('click', async (e) => {
        const ext = e.target.closest('[data-external-url]');
        if (ext) {
          e.preventDefault();
          ctx.api.openExternalUrl(ext.dataset.externalUrl);
          return;
        }

        const room = getActiveRoom();
        const findMsg = (id) => (room.messages || []).find((m) => m.id === id);

        const jumpEl = e.target.closest('[data-jump-msg]');
        if (jumpEl) {
          const targetRow = el.chatMessageList.querySelector(`[data-msg-id="${CSS.escape(jumpEl.dataset.jumpMsg)}"]`);
          if (targetRow) {
            targetRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
            targetRow.classList.add('highlight-flash');
            setTimeout(() => targetRow.classList.remove('highlight-flash'), 1200);
          }
          return;
        }

        const reactBtn = e.target.closest('[data-react-msg]');
        if (reactBtn) {
          await ctx.api.toggleChatReaction(room.id, reactBtn.dataset.reactMsg, reactBtn.dataset.reactEmoji);
          return;
        }

        const replyBtn = e.target.closest('[data-msg-reply]');
        if (replyBtn) {
          chatState.replyToId = replyBtn.dataset.msgReply;
          renderReplyBar();
          el.chatInput?.focus();
          return;
        }

        const delBtn = e.target.closest('[data-msg-delete]');
        if (delBtn) {
          openPrivacyModal({ type: 'delete', roomId: room.id, messageId: delBtn.dataset.msgDelete });
          return;
        }

        const copyBtn = e.target.closest('[data-msg-copy]');
        if (copyBtn) {
          const m = findMsg(copyBtn.dataset.msgCopy);
          if (m?.text) {
            await ctx.api.copyText(m.text);
            ctx.showToast('已复制内容到剪贴板');
          }
          return;
        }

        const favBtn = e.target.closest('[data-msg-fav]');
        if (favBtn) {
          const m = findMsg(favBtn.dataset.msgFav);
          if (m?.image) {
            try {
              const res = await ctx.api.addStickerData({
                dataB64: m.image.dataB64,
                mime: m.image.mime,
                name: m.image.name || '表情包',
              });
              if (res?.stickers) chatState.stickers = res.stickers;
              ctx.showToast(res?.duplicate ? '该表情包已在收藏中' : '已收藏到「我的表情包」');
            } catch (err) {
              ctx.showToast(err.message || '收藏失败', true);
            }
          }
          return;
        }

        const rawBtn = e.target.closest('[data-msg-toggle-raw]');
        if (rawBtn) {
          const id = rawBtn.dataset.msgToggleRaw;
          if (chatState.bubbleRawMode.has(id)) chatState.bubbleRawMode.delete(id);
          else chatState.bubbleRawMode.add(id);
          renderMessages(false);
          return;
        }

        const beautifyBtn = e.target.closest('[data-msg-beautify]');
        if (beautifyBtn) {
          const m = findMsg(beautifyBtn.dataset.msgBeautify);
          if (m?.text) {
            try {
              const res = ctx.textParser.formatText(m.text, getEffectiveMsgFormat(m));
              if (res.ok) {
                m.text = res.text;
                renderMessages(false);
                ctx.showToast(`已完成 ${res.format.toUpperCase()} 美化`);
              } else {
                ctx.showToast(res.reason || '当前格式不支持美化', true);
              }
            } catch (err) {
              ctx.showToast(`美化失败：${err.message}`, true);
            }
          }
          return;
        }

        const saveBtn = e.target.closest('[data-msg-save]');
        if (saveBtn) {
          const m = findMsg(saveBtn.dataset.msgSave);
          if (m?.text) {
            const fmt = getEffectiveMsgFormat(m);
            const meta = ctx.textParser.FORMAT_META[fmt] || ctx.textParser.FORMAT_META.text;
            const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
            const res = await ctx.api.saveTextAsFile(m.text, `warpdrop_${stamp}${meta.ext}`);
            if (res?.saved) ctx.showToast(`已保存：${res.filePath}`);
          }
          return;
        }

        const expandBtn = e.target.closest('[data-msg-expand]');
        if (expandBtn) {
          const m = findMsg(expandBtn.dataset.msgExpand);
          if (m && typeof ctx.openTextReader === 'function') {
            ctx.openTextReader({
              id: m.id,
              title: String(m.text || '').split(/\r?\n/)[0]?.slice(0, 60) || '消息详情',
              text: m.text || '',
              format: getEffectiveMsgFormat(m),
              peerName: m.sender?.name || room.peerName,
              onUpdateText: (nextText) => {
                m.text = nextText;
                renderMessages(false);
              },
              onUpdateFormat: (nextFmt) => {
                chatState.bubbleFormatOverride.set(m.id, nextFmt);
                renderMessages(false);
              },
            });
          }
          return;
        }

        const imgEl = e.target.closest('[data-img-view]');
        if (imgEl) {
          const m = findMsg(imgEl.dataset.imgView);
          if (m?.image) openImageLightbox(m.image);
        }
      });

      // Lightbox actions
      el.btnLightboxFav?.addEventListener('click', async () => {
        if (!chatState.lightboxImage) return;
        try {
          const res = await ctx.api.addStickerData(chatState.lightboxImage);
          if (res?.stickers) chatState.stickers = res.stickers;
          ctx.showToast(res?.duplicate ? '已在「我的表情包」中' : '已收藏到「我的表情包」');
        } catch (err) {
          ctx.showToast(err.message || '收藏失败', true);
        }
      });

      el.btnLightboxCopy?.addEventListener('click', async () => {
        if (!chatState.lightboxImage) return;
        const ok = await ctx.api.writeClipboardImage(chatState.lightboxImage.dataB64);
        ctx.showToast(ok ? '图片已复制到剪贴板' : '复制图片失败', !ok);
      });

      el.btnLightboxSave?.addEventListener('click', async () => {
        if (!chatState.lightboxImage) return;
        const img = chatState.lightboxImage;
        const res = await ctx.api.saveImageAsFile(img.dataB64, img.mime, img.name || 'warpdrop-image');
        if (res?.saved) ctx.showToast(`图片已保存：${res.filePath}`);
      });

      // Real-time TTL countdown updater (updates badge text in-place every 1s without DOM rebuild!)
      setInterval(() => {
        if (!chatState.isVisible || !el.chatMessageList) return;
        el.chatMessageList.querySelectorAll('[data-ttl-expires]').forEach((badge) => {
          const exp = Number(badge.dataset.ttlExpires);
          if (exp > 0) {
            badge.textContent = `${formatRemainingTtl(exp)} 后销毁`;
          }
        });
      }, 1000);
    }

    function subscribeBackendEvents() {
      ctx.api.onChatRoomsChanged((nextChatState) => {
        chatState.chatData = nextChatState || chatState.chatData;
        renderBadges();
        if (chatState.isVisible) {
          renderRoomHeader();
        }
        ctx.onPeersDecorateNeeded();
      });

      ctx.api.onChatMessage(({ roomId, message }) => {
        const room = chatState.chatData.rooms?.[roomId];
        if (room) {
          if (!room.messages.some((m) => m.id === message.id)) {
            room.messages.push(message);
          }
        }
        if (chatState.isVisible && roomId === chatState.activeRoomId) {
          renderMessages(true);
          ctx.api.markChatRead(roomId);
        }
        renderBadges();
        ctx.onPeersDecorateNeeded();
      });

      ctx.api.onChatMessageUpdated(({ roomId, message }) => {
        const room = chatState.chatData.rooms?.[roomId];
        if (room) {
          const idx = room.messages.findIndex((m) => m.id === message.id);
          if (idx >= 0) room.messages[idx] = message;
        }
        if (chatState.isVisible && roomId === chatState.activeRoomId) {
          renderMessages(false);
        }
      });

      ctx.api.onChatMessageDeleted(({ roomId, messageId, byRemote, byName }) => {
        const room = chatState.chatData.rooms?.[roomId];
        if (room) {
          room.messages = room.messages.filter((m) => m.id !== messageId);
        }
        if (chatState.isVisible && roomId === chatState.activeRoomId) {
          renderMessages(false);
          renderRoomHeader();
        }
        if (byRemote) {
          ctx.showToast(`${byName || '对方'} 已双向抹除一条消息`);
        }
      });

      ctx.api.onChatRoomCleared(({ roomId, byRemote, byName }) => {
        const room = chatState.chatData.rooms?.[roomId];
        if (room) {
          room.messages = [];
          room.unread = 0;
        }
        if (chatState.isVisible && roomId === chatState.activeRoomId) {
          renderMessages(false);
          renderRoomHeader();
        }
        if (byRemote) {
          ctx.showToast(`${byName || '对方'} 已双向清空该会话记录`);
        }
      });

      ctx.api.onChatMessagesExpired(({ roomId, messageIds }) => {
        const room = chatState.chatData.rooms?.[roomId];
        if (room && Array.isArray(messageIds)) {
          const dead = new Set(messageIds);
          room.messages = room.messages.filter((m) => !dead.has(m.id));
        }
        if (chatState.isVisible && roomId === chatState.activeRoomId) {
          renderMessages(false);
          renderRoomHeader();
        }
      });

      ctx.api.onChatFocusRoom(({ roomId }) => {
        ctx.enterChatMode();
        selectRoom(roomId || LAN_ROOM_ID, true);
      });
    }

    return {
      LAN_ROOM_ID,
      init(options) {
        ctx = options;
        bindDom();
        bindEvents();
        subscribeBackendEvents();
      },
      syncInitial(chatData, stickers) {
        if (chatData) chatState.chatData = chatData;
        if (Array.isArray(stickers)) chatState.stickers = stickers;
        renderBadges();
        renderRoomHeader();
        updateComposerHints();
      },
      onPeersUpdated() {
        renderBadges();
        if (chatState.isVisible) renderRoomHeader();
      },
      setVisible,
      selectRoom,
      getActiveRoomId: () => chatState.activeRoomId,
      quickClipboardSend,
      getUnreadForPeer,
      getLastPreviewForPeer,
      getTotalUnread,
    };
  }

  root.WarpChatUI = createChatUI();
})(window);
