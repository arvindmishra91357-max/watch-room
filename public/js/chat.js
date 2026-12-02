/**
 * Chat Module: Real-Time Live Messaging
 * Formats messages with sender name, clean message bubble, and exact local time (e.g. 03:15 AM).
 * Differentiates current user ('me') from other participants.
 */

(function (window) {
  const QUICK_REACTIONS = ['❤️', '😂', '🔥', '👍', '😮', '😢'];

  class ChatManager {
    constructor() {
      this.container = null;
      this.currentUserId = null;
      this.unreadCount = 0;
      this.isTabActive = true;
      this.onUnreadChange = null;
      this.onReact = null;
      this._docListenerBound = false;
    }

    init({ container, currentUserId, onUnreadChange, onReact }) {
      this.container = container;
      this.currentUserId = currentUserId;
      this.onUnreadChange = onUnreadChange;
      this.onReact = onReact || null;
      if (!this._docListenerBound && typeof document !== 'undefined') {
        this._docListenerBound = true;
        document.addEventListener('click', (e) => {
          if (!e.target.closest('.chat-message-row')) {
            this.closeAllReactionPickers();
          }
        });
      }
    }

    closeAllReactionPickers() {
      if (typeof document === 'undefined') return;
      document.querySelectorAll('.reaction-picker-bar').forEach((el) => el.remove());
    }

    bindMessageReactions(row, bubble, messageId, onReact) {
      if (!row || !bubble || !messageId || !onReact) return;
      row.setAttribute('data-message-id', messageId);
      bubble.title = 'Tap to react';
      bubble.addEventListener('click', (e) => {
        e.stopPropagation();
        const existing = row.querySelector('.reaction-picker-bar');
        this.closeAllReactionPickers();
        if (existing) return;

        const bar = document.createElement('div');
        bar.className = 'reaction-picker-bar';
        for (const emoji of QUICK_REACTIONS) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'reaction-picker-btn';
          btn.textContent = emoji;
          btn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            this.closeAllReactionPickers();
            onReact(messageId, emoji);
          });
          bar.appendChild(btn);
        }
        row.appendChild(bar);
      });
    }

    updateContainerReactions(container, messageId, reactions = {}, currentUserId, onReact) {
      if (!container || !messageId) return;
      const rows = container.querySelectorAll('.chat-message-row');
      let targetRow = null;
      for (const r of rows) {
        if (r.getAttribute('data-message-id') === String(messageId)) {
          targetRow = r;
          break;
        }
      }
      if (!targetRow) return;

      let wrap = targetRow.querySelector('.message-reactions');
      const entries = Object.entries(reactions || {}).filter(([, users]) => Array.isArray(users) && users.length > 0);
      if (entries.length === 0) {
        if (wrap) wrap.remove();
        return;
      }

      if (!wrap) {
        wrap = document.createElement('div');
        wrap.className = 'message-reactions';
        targetRow.appendChild(wrap);
      }
      wrap.innerHTML = '';

      for (const [emoji, users] of entries) {
        const pill = document.createElement('button');
        pill.type = 'button';
        const reacted = currentUserId && users.some((u) => String(u) === String(currentUserId));
        pill.className = `reaction-pill${reacted ? ' reacted' : ''}`;
        pill.textContent = `${emoji} ${users.length}`;
        pill.addEventListener('click', (e) => {
          e.stopPropagation();
          if (onReact) onReact(messageId, emoji);
        });
        wrap.appendChild(pill);
      }
    }

    updateReactions(messageId, reactions) {
      this.updateContainerReactions(this.container, messageId, reactions, this.currentUserId, this.onReact);
    }

    setCurrentUserId(userId) {
      this.currentUserId = userId;
    }

    setTabActive(isActive) {
      this.isTabActive = isActive;
      if (isActive) {
        this.unreadCount = 0;
        if (this.onUnreadChange) this.onUnreadChange(this.unreadCount);
      }
    }

    clearMessages() {
      if (!this.container) return;
      this.container.innerHTML = `
        <div class="chat-start-notice">
          <span class="notice-icon">🔒</span>
          <span>Live chat — new joiners only see messages sent after they join.</span>
        </div>
      `;
    }

    /**
     * Format timestamp to user's exact local time (e.g. 03:15 AM)
     * @param {string|Date} timestamp
     * @returns {string}
     */
    formatLocalTime(timestamp) {
      if (!timestamp) {
        return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true });
      }
      const date = new Date(timestamp);
      if (isNaN(date.getTime())) {
        return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true });
      }
      return date.toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        hour12: true
      });
    }

    /**
     * Render message into chat feed
     * @param {Object} message { id, senderId, senderName, text, timestamp }
     */
    appendMessage(message) {
      if (!this.container) return;

      const isSystem = message.senderId === 'system';
      const isMe = !isSystem && String(message.senderId) === String(this.currentUserId);
      const timeStr = this.formatLocalTime(message.timestamp);

      if (isSystem) {
        const sysEl = document.createElement('div');
        sysEl.className = 'chat-system-message';
        sysEl.innerHTML = `
          <span>${this.escapeHTML(message.text)}</span>
          <span class="system-time">${timeStr}</span>
        `;
        this.container.appendChild(sysEl);
      } else {
        const row = document.createElement('div');
        row.className = `chat-message-row ${isMe ? 'me' : 'other'}`;

        // Header: Sender Name & Local Time
        const header = document.createElement('div');
        header.className = 'message-header';

        const nameSpan = document.createElement('span');
        nameSpan.className = 'sender-name';
        nameSpan.textContent = isMe ? 'You' : message.senderName;

        const timeSpan = document.createElement('span');
        timeSpan.className = 'message-time';
        timeSpan.textContent = timeStr;

        header.appendChild(nameSpan);
        header.appendChild(timeSpan);

        // Bubble: Safe text rendering
        const bubble = document.createElement('div');
        bubble.className = 'message-bubble';
        bubble.textContent = message.text; // Text node prevents any script execution / XSS

        row.appendChild(header);
        row.appendChild(bubble);
        if (message.id && this.onReact) {
          this.bindMessageReactions(row, bubble, message.id, this.onReact);
        }

        this.container.appendChild(row);

        // Update unread count if chat tab is hidden
        if (!this.isTabActive && !isMe) {
          this.unreadCount++;
          if (this.onUnreadChange) this.onUnreadChange(this.unreadCount);
          this.playNotificationSound();
        }
      }

      this.scrollToBottom();
    }

    /**
     * Load existing message history into room
     * @param {Array} messages
     */
    loadHistory(messages = []) {
      this.clearMessages();
      for (const msg of messages) {
        this.appendMessage(msg);
      }
    }

    scrollToBottom() {
      if (!this.container) return;
      this.container.scrollTop = this.container.scrollHeight;
    }

    escapeHTML(str) {
      if (!str) return '';
      const div = document.createElement('div');
      div.textContent = str;
      return div.innerHTML;
    }

    /**
     * Web Audio gentle notification pop for incoming messages
     */
    playNotificationSound() {
      try {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (!AudioContext) return;
        const ctx = new AudioContext();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = 'sine';
        osc.frequency.setValueAtTime(587.33, ctx.currentTime); // D5
        osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.1); // A5

        gain.gain.setValueAtTime(0.06, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start();
        osc.stop(ctx.currentTime + 0.18);
      } catch (e) {
        // Audio might be blocked before first user gesture
      }
    }
  }

  window.ChatManager = new ChatManager();
})(window);
