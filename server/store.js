const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, '..', 'data');
const UPLOADS_DIR = path.join(__dirname, '..', 'uploads');
const DB_FILE = path.join(DATA_DIR, 'rooms_db.json');

// Ensure data & uploads directories exist
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

class Store {
  constructor() {
    this.rooms = new Map(); // roomId -> { id, name, createdAt, hostId, hostName, screenSharer: null }
    this.messages = new Map(); // roomId -> Array<Message>
    this.activeParticipants = new Map(); // roomId -> Map<socketId, { socketId, userId, userName, joinedAt, isSharingScreen }>
    this.roomMedia = new Map(); // roomId -> Array<MediaItem>
    this.activeMedia = new Map(); // roomId -> ActiveMediaState | null
    this.messageReactions = new Map(); // roomId -> Map<messageId, { [emoji]: string[] }>
    this.privateChats = new Map(); // roomId -> Map<privateRoomId, PrivateRoom>
    this.loadFromDisk();
  }

  loadFromDisk() {
    try {
      if (fs.existsSync(DB_FILE)) {
        const raw = fs.readFileSync(DB_FILE, 'utf-8');
        const parsed = JSON.parse(raw);
        if (parsed.rooms) {
          for (const [id, room] of Object.entries(parsed.rooms)) {
            this.rooms.set(id, {
              ...room,
              screenSharer: null // reset transient live screen state on restart
            });
          }
        }
        if (parsed.messages) {
          for (const [id, msgs] of Object.entries(parsed.messages)) {
            this.messages.set(id, msgs);
          }
        }
        if (parsed.roomMedia) {
          for (const [id, items] of Object.entries(parsed.roomMedia)) {
            const validItems = Array.isArray(items)
              ? items.filter((item) => item && item.storedName && fs.existsSync(path.join(UPLOADS_DIR, id, item.storedName)))
              : [];
            if (validItems.length > 0) {
              this.roomMedia.set(id, validItems);
            }
          }
        }
        console.log(`[Store] Loaded ${this.rooms.size} rooms and message histories from persistent storage.`);
      }
    } catch (err) {
      console.error('[Store] Error loading from disk:', err);
    }
  }

  saveToDisk() {
    try {
      const serializableRooms = {};
      for (const [id, room] of this.rooms.entries()) {
        serializableRooms[id] = {
          id: room.id,
          name: room.name,
          createdAt: room.createdAt,
          hostId: room.hostId,
          hostName: room.hostName
        };
      }

      const serializableMessages = {};
      for (const [id, msgs] of this.messages.entries()) {
        // Keep last 300 messages per room to prevent unbounded file growth while preserving ample history
        serializableMessages[id] = msgs.slice(-300);
      }

      const serializableMedia = {};
      for (const [id, items] of this.roomMedia.entries()) {
        serializableMedia[id] = items.slice(-50);
      }

      const payload = JSON.stringify({
        rooms: serializableRooms,
        messages: serializableMessages,
        roomMedia: serializableMedia,
        lastSaved: new Date().toISOString()
      }, null, 2);

      const tempFile = `${DB_FILE}.tmp`;
      fs.writeFileSync(tempFile, payload, 'utf-8');
      fs.renameSync(tempFile, DB_FILE);
    } catch (err) {
      console.error('[Store] Error persisting to disk:', err);
    }
  }

  createRoom(roomId, name, hostId, hostName) {
    const cleanId = String(roomId).trim().toLowerCase();
    const cleanName = String(name || `Room ${cleanId}`).trim();

    if (!this.rooms.has(cleanId)) {
      const newRoom = {
        id: cleanId,
        name: cleanName,
        createdAt: new Date().toISOString(),
        hostId: hostId || null,
        hostName: hostName || 'Anonymous',
        screenSharer: null
      };
      this.rooms.set(cleanId, newRoom);
      if (!this.messages.has(cleanId)) {
        this.messages.set(cleanId, []);
      }
      this.saveToDisk();
      return newRoom;
    }
    return this.rooms.get(cleanId);
  }

  getRoom(roomId) {
    if (!roomId) return null;
    return this.rooms.get(String(roomId).trim().toLowerCase()) || null;
  }

  roomExists(roomId) {
    if (!roomId) return false;
    return this.rooms.has(String(roomId).trim().toLowerCase());
  }

  addParticipant(roomId, socketId, user) {
    const cleanId = String(roomId).trim().toLowerCase();
    if (!this.activeParticipants.has(cleanId)) {
      this.activeParticipants.set(cleanId, new Map());
    }
    const roomParts = this.activeParticipants.get(cleanId);
    
    // Check if user is already registered under another socket or updating
    const participant = {
      socketId,
      userId: user.userId,
      userName: user.userName,
      joinedAt: new Date().toISOString(),
      isSharingScreen: false
    };

    roomParts.set(socketId, participant);
    return participant;
  }

  removeParticipant(roomId, socketId) {
    const cleanId = String(roomId).trim().toLowerCase();
    if (!this.activeParticipants.has(cleanId)) return null;
    const roomParts = this.activeParticipants.get(cleanId);
    const participant = roomParts.get(socketId);
    if (participant) {
      roomParts.delete(socketId);
      
      // If this participant was sharing screen, clear it
      const room = this.getRoom(cleanId);
      if (room && room.screenSharer && room.screenSharer.socketId === socketId) {
        room.screenSharer = null;
      }
    }
    return participant || null;
  }

  updateParticipantName(roomId, socketId, newName) {
    const cleanId = String(roomId).trim().toLowerCase();
    if (!this.activeParticipants.has(cleanId)) return null;
    const roomParts = this.activeParticipants.get(cleanId);
    const participant = roomParts.get(socketId);
    if (participant) {
      participant.userName = newName;
      // Also update screenSharer if this user is sharing
      const room = this.getRoom(cleanId);
      if (room && room.screenSharer && room.screenSharer.socketId === socketId) {
        room.screenSharer.userName = newName;
      }
      return participant;
    }
    return null;
  }

  isUserAdmin(roomId, userId) {
    const room = this.getRoom(roomId);
    if (!room || !room.hostId || !userId) return false;
    return String(room.hostId) === String(userId);
  }

  getParticipants(roomId) {
    const cleanId = String(roomId).trim().toLowerCase();
    if (!this.activeParticipants.has(cleanId)) return [];
    const room = this.getRoom(cleanId);
    const hostId = room && room.hostId ? String(room.hostId) : null;
    return Array.from(this.activeParticipants.get(cleanId).values()).map((p) => ({
      ...p,
      isAdmin: Boolean(hostId && String(p.userId) === hostId)
    }));
  }

  getParticipantBySocket(roomId, socketId) {
    const cleanId = String(roomId).trim().toLowerCase();
    if (!this.activeParticipants.has(cleanId)) return null;
    return this.activeParticipants.get(cleanId).get(socketId) || null;
  }

  setScreenSharer(roomId, sharerInfo) {
    const room = this.getRoom(roomId);
    if (!room) return false;
    room.screenSharer = sharerInfo; // { socketId, userId, userName, startedAt } or null

    // Update flag in active participants
    const cleanId = String(roomId).trim().toLowerCase();
    if (this.activeParticipants.has(cleanId)) {
      for (const [sockId, p] of this.activeParticipants.get(cleanId).entries()) {
        p.isSharingScreen = Boolean(sharerInfo && sockId === sharerInfo.socketId);
      }
    }
    return true;
  }

  getScreenSharer(roomId) {
    const room = this.getRoom(roomId);
    return room ? room.screenSharer : null;
  }

  addMessage(roomId, message) {
    const cleanId = String(roomId).trim().toLowerCase();
    if (!this.messages.has(cleanId)) {
      this.messages.set(cleanId, []);
    }
    const msgs = this.messages.get(cleanId);
    const msgRecord = {
      id: message.id,
      roomId: cleanId,
      senderId: message.senderId,
      senderName: message.senderName,
      text: message.text,
      timestamp: message.timestamp || new Date().toISOString()
    };
    msgs.push(msgRecord);
    this.saveToDisk();
    return msgRecord;
  }

  getMessages(roomId) {
    const cleanId = String(roomId).trim().toLowerCase();
    return this.messages.get(cleanId) || [];
  }

  addMedia(roomId, mediaItem) {
    const cleanId = String(roomId).trim().toLowerCase();
    if (!this.roomMedia.has(cleanId)) {
      this.roomMedia.set(cleanId, []);
    }
    const items = this.roomMedia.get(cleanId);
    items.unshift(mediaItem);
    if (items.length > 50) {
      items.length = 50;
    }
    this.saveToDisk();
    return mediaItem;
  }

  getMediaList(roomId) {
    const cleanId = String(roomId).trim().toLowerCase();
    return this.roomMedia.get(cleanId) || [];
  }

  getMediaById(roomId, mediaId) {
    const cleanId = String(roomId).trim().toLowerCase();
    const list = this.roomMedia.get(cleanId) || [];
    return list.find((m) => m.id === mediaId) || null;
  }

  removeMedia(roomId, mediaId) {
    const cleanId = String(roomId).trim().toLowerCase();
    const list = this.roomMedia.get(cleanId);
    if (!list) return null;
    const idx = list.findIndex((m) => m.id === mediaId);
    if (idx === -1) return null;
    const [removed] = list.splice(idx, 1);
    const active = this.activeMedia.get(cleanId);
    if (active && active.mediaId === mediaId) {
      this.activeMedia.set(cleanId, null);
    }
    this.saveToDisk();
    return removed;
  }

  setActiveMedia(roomId, activeState) {
    const cleanId = String(roomId).trim().toLowerCase();
    this.activeMedia.set(cleanId, activeState || null);
    return activeState || null;
  }

  getActiveMedia(roomId) {
    const cleanId = String(roomId).trim().toLowerCase();
    return this.activeMedia.get(cleanId) || null;
  }

  updateActiveMediaSync(roomId, patch = {}) {
    const cleanId = String(roomId).trim().toLowerCase();
    const current = this.activeMedia.get(cleanId);
    if (!current) return null;
    const updated = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString()
    };
    this.activeMedia.set(cleanId, updated);
    return updated;
  }

  // =========================================================================
  // Password-Protected Private Couple Chat Rooms (In-Memory Only, Never Logged)
  // =========================================================================
  hashPrivatePassword(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(String(password), salt, 32).toString('hex');
    return `${salt}:${derived}`;
  }

  verifyPrivatePassword(password, storedHash) {
    if (!storedHash || typeof storedHash !== 'string' || !storedHash.includes(':')) return false;
    const [salt, expectedHex] = storedHash.split(':');
    if (!salt || !expectedHex) return false;
    const derived = crypto.scryptSync(String(password), salt, 32);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  }

  sanitizePrivateRoom(pr) {
    return {
      id: pr.id,
      name: pr.name,
      creatorName: pr.creatorName,
      memberCount: pr.memberSockets.size,
      createdAt: pr.createdAt
    };
  }

  createPrivateChatRoom(roomId, { name, password, creatorId, creatorName, creatorSocketId }) {
    const cleanId = String(roomId).trim().toLowerCase();
    const cleanName = String(name || '').trim().slice(0, 40);
    const rawPass = String(password || '');
    if (cleanName.length < 1) {
      return { ok: false, error: 'Please enter a private room name.' };
    }
    if (rawPass.length < 1) {
      return { ok: false, error: 'Please set a password for the private room.' };
    }

    if (!this.privateChats.has(cleanId)) {
      this.privateChats.set(cleanId, new Map());
    }
    const map = this.privateChats.get(cleanId);
    for (const existing of map.values()) {
      if (existing.name.toLowerCase() === cleanName.toLowerCase()) {
        return { ok: false, error: 'A private room with this name already exists. Join it or pick another name.' };
      }
    }

    const privateRoomId = `priv-${crypto.randomUUID().slice(0, 8)}`;
    const pr = {
      id: privateRoomId,
      name: cleanName,
      creatorId: String(creatorId || ''),
      creatorName: String(creatorName || 'User'),
      passwordHash: this.hashPrivatePassword(rawPass),
      memberSockets: new Set(creatorSocketId ? [creatorSocketId] : []),
      reactions: new Map(),
      createdAt: new Date().toISOString()
    };
    map.set(privateRoomId, pr);
    return { ok: true, privateRoom: this.sanitizePrivateRoom(pr) };
  }

  joinPrivateChatRoom(roomId, privateRoomId, password, socketId) {
    const cleanId = String(roomId).trim().toLowerCase();
    const map = this.privateChats.get(cleanId);
    const pr = map && map.get(privateRoomId);
    if (!pr) {
      return { ok: false, error: 'Private room not found or has closed.' };
    }
    if (!this.verifyPrivatePassword(password, pr.passwordHash)) {
      return { ok: false, error: 'Incorrect password. Access denied.' };
    }
    if (socketId) {
      pr.memberSockets.add(socketId);
    }
    return { ok: true, privateRoom: this.sanitizePrivateRoom(pr) };
  }

  leavePrivateChatRoom(roomId, privateRoomId, socketId) {
    const cleanId = String(roomId).trim().toLowerCase();
    const map = this.privateChats.get(cleanId);
    if (!map) return null;
    const pr = map.get(privateRoomId);
    if (!pr) return null;
    pr.memberSockets.delete(socketId);
    if (pr.memberSockets.size === 0) {
      map.delete(privateRoomId);
      return null;
    }
    return this.sanitizePrivateRoom(pr);
  }

  removeSocketFromAllPrivateChats(roomId, socketId) {
    const cleanId = String(roomId).trim().toLowerCase();
    const map = this.privateChats.get(cleanId);
    if (!map) return false;
    let changed = false;
    for (const [privId, pr] of Array.from(map.entries())) {
      if (pr.memberSockets.delete(socketId)) {
        changed = true;
        if (pr.memberSockets.size === 0) {
          map.delete(privId);
        }
      }
    }
    return changed;
  }

  getPrivateChatRoomsSummary(roomId) {
    const cleanId = String(roomId).trim().toLowerCase();
    const map = this.privateChats.get(cleanId);
    if (!map) return [];
    return Array.from(map.values()).map((pr) => this.sanitizePrivateRoom(pr));
  }

  getPrivateChatMembersForSender(roomId, privateRoomId, senderSocketId) {
    const cleanId = String(roomId).trim().toLowerCase();
    const map = this.privateChats.get(cleanId);
    const pr = map && map.get(privateRoomId);
    if (!pr || !pr.memberSockets.has(senderSocketId)) {
      return null;
    }
    return {
      privateRoom: this.sanitizePrivateRoom(pr),
      memberSockets: Array.from(pr.memberSockets)
    };
  }

  toggleReactionInMap(reactionMap, messageId, userId, emoji) {
    const ALLOWED = new Set(['❤️', '😂', '🔥', '👍', '😮', '😢', '🎉', '👀']);
    const cleanMsgId = String(messageId || '').trim();
    const cleanUserId = String(userId || '').trim();
    const cleanEmoji = String(emoji || '').trim();
    if (!cleanMsgId || !cleanUserId || !ALLOWED.has(cleanEmoji)) return null;

    let entry = reactionMap.get(cleanMsgId);
    if (!entry) {
      entry = {};
      reactionMap.set(cleanMsgId, entry);
      if (reactionMap.size > 300) {
        const oldestKey = reactionMap.keys().next().value;
        reactionMap.delete(oldestKey);
      }
    }

    const users = Array.isArray(entry[cleanEmoji]) ? [...entry[cleanEmoji]] : [];
    const idx = users.indexOf(cleanUserId);
    if (idx >= 0) {
      users.splice(idx, 1);
    } else {
      users.push(cleanUserId);
    }
    if (users.length === 0) {
      delete entry[cleanEmoji];
    } else {
      entry[cleanEmoji] = users;
    }
    return { ...entry };
  }

  toggleMessageReaction(roomId, messageId, userId, emoji) {
    const cleanId = String(roomId || '').trim().toLowerCase();
    if (!cleanId) return null;
    if (!this.messageReactions.has(cleanId)) {
      this.messageReactions.set(cleanId, new Map());
    }
    return this.toggleReactionInMap(this.messageReactions.get(cleanId), messageId, userId, emoji);
  }

  togglePrivateMessageReaction(roomId, privateRoomId, socketId, messageId, userId, emoji) {
    const cleanId = String(roomId || '').trim().toLowerCase();
    const map = this.privateChats.get(cleanId);
    const pr = map && map.get(privateRoomId);
    if (!pr || !pr.memberSockets.has(socketId)) return null;
    const reactions = this.toggleReactionInMap(pr.reactions, messageId, userId, emoji);
    if (!reactions) return null;
    return {
      reactions,
      memberSockets: Array.from(pr.memberSockets)
    };
  }
}

module.exports = new Store();
