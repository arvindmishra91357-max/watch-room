const { v4: uuidv4 } = require('uuid');
const xss = require('xss');
const fs = require('fs');
const path = require('path');
const store = require('./store');

const UPLOADS_DIR = path.join(__dirname, '..', 'uploads');

// Custom XSS sanitizer configuration
const sanitizeOptions = {
  whiteList: {}, // No HTML tags permitted in chat messages
  stripIgnoreTag: true,
  stripIgnoreTagBody: ['script']
};

function setupSocket(io) {
  io.on('connection', (socket) => {
    // 1. Join room
    socket.on('room:join', ({ roomId, userId, userName }) => {
      try {
        if (!roomId || !userName) {
          return socket.emit('error:message', { message: 'Room ID and user name are required.' });
        }

        const cleanRoomId = String(roomId).trim().toLowerCase();
        const cleanUserName = String(userName).trim().slice(0, 30);
        const cleanUserId = String(userId || uuidv4()).trim();

        // Cleanly exit previous room if already joined to another room
        if (socket.data.roomId && socket.data.roomId !== cleanRoomId) {
          handleUserExit(socket, io);
        } else if (socket.data.roomId === cleanRoomId) {
          // Remove stale entry before re-registering (e.g. reconnect on same room)
          store.removeParticipant(cleanRoomId, socket.id);
        }

        // Ensure room exists in store
        let room = store.getRoom(cleanRoomId);
        if (!room) {
          room = store.createRoom(cleanRoomId, `Room ${cleanRoomId.toUpperCase()}`, cleanUserId, cleanUserName);
        }

        // Store user state on socket
        socket.data.roomId = cleanRoomId;
        socket.data.userId = cleanUserId;
        socket.data.userName = cleanUserName;

        socket.join(cleanRoomId);

        // Register participant
        const participant = store.addParticipant(cleanRoomId, socket.id, {
          userId: cleanUserId,
          userName: cleanUserName
        });

        const participants = store.getParticipants(cleanRoomId);
        const enrichedParticipant = participants.find((p) => p.socketId === socket.id) || participant;
        const isAdmin = store.isUserAdmin(cleanRoomId, cleanUserId);
        const screenSharer = store.getScreenSharer(cleanRoomId);
        const mediaList = store.getMediaList(cleanRoomId);
        const activeMedia = store.getActiveMedia(cleanRoomId);
        const privateRooms = store.getPrivateChatRoomsSummary(cleanRoomId);

        // New joiners do NOT receive prior chat history; join events only appear in Users list
        socket.emit('room:joined', {
          room: {
            id: room.id,
            name: room.name,
            createdAt: room.createdAt,
            isAdmin
          },
          currentUserId: cleanUserId,
          participants,
          messages: [],
          screenSharer,
          mediaList,
          activeMedia,
          privateRooms
        });

        // Notify other room participants (Users list updates live without chat noise)
        socket.to(cleanRoomId).emit('room:participant-joined', enrichedParticipant);
        io.to(cleanRoomId).emit('room:participants-updated', participants);

        console.log(`[Socket] User ${cleanUserName} (${cleanUserId}) joined room ${cleanRoomId} (admin=${isAdmin})`);
      } catch (err) {
        console.error('[Socket] room:join error:', err);
        socket.emit('error:message', { message: 'Failed to join room.' });
      }
    });

    // 2. Chat message
    socket.on('chat:send', ({ text }) => {
      try {
        const { roomId, userId, userName } = socket.data;
        if (!roomId || !userId) {
          return socket.emit('error:message', { message: 'You are not in a room.' });
        }

        if (!text || typeof text !== 'string') {
          return socket.emit('error:message', { message: 'Message cannot be empty.' });
        }

        const rawText = text.trim();
        if (rawText.length === 0) {
          return socket.emit('error:message', { message: 'Message cannot be empty.' });
        }

        // Prevent abnormally huge payloads
        const boundedText = rawText.slice(0, 2000);
        // Strictly sanitize text against XSS attacks
        const cleanText = xss(boundedText, sanitizeOptions);

        const newMsg = store.addMessage(roomId, {
          id: uuidv4(),
          senderId: userId,
          senderName: userName,
          text: cleanText,
          timestamp: new Date().toISOString()
        });

        // Broadcast to everyone in the room (including sender)
        io.to(roomId).emit('chat:message', newMsg);
      } catch (err) {
        console.error('[Socket] chat:send error:', err);
        socket.emit('error:message', { message: 'Failed to send message.' });
      }
    });

    // 2b. Chat message reaction toggle
    socket.on('chat:react', ({ messageId, emoji } = {}) => {
      try {
        const { roomId, userId } = socket.data;
        if (!roomId || !userId || !messageId || !emoji) return;
        const reactions = store.toggleMessageReaction(roomId, messageId, userId, emoji);
        if (!reactions) return;
        io.to(roomId).emit('chat:reaction-updated', { messageId, reactions });
      } catch (err) {
        console.error('[Socket] chat:react error:', err);
      }
    });

    // 3. User updates display name
    socket.on('user:change-name', ({ newName }) => {
      try {
        const { roomId, userId, userName: oldName } = socket.data;
        if (!roomId) return;

        const cleanNewName = String(newName || '').trim().slice(0, 30);
        if (!cleanNewName || cleanNewName === oldName) return;

        socket.data.userName = cleanNewName;
        store.updateParticipantName(roomId, socket.id, cleanNewName);

        const participants = store.getParticipants(roomId);
        io.to(roomId).emit('room:participants-updated', participants);
        io.to(roomId).emit('user:name-changed', {
          socketId: socket.id,
          userId,
          oldName,
          newName: cleanNewName
        });

        // Add system message
        const sysMsg = store.addMessage(roomId, {
          id: uuidv4(),
          senderId: 'system',
          senderName: 'System',
          text: `${oldName} changed their name to ${cleanNewName}`,
          timestamp: new Date().toISOString()
        });
        io.to(roomId).emit('chat:message', sysMsg);

        console.log(`[Socket] ${oldName} renamed to ${cleanNewName} in ${roomId}`);
      } catch (err) {
        console.error('[Socket] user:change-name error:', err);
      }
    });

    // 4. Screen sharing start
    socket.on('screen:start', () => {
      try {
        const { roomId, userId, userName } = socket.data;
        if (!roomId) return;

        const currentSharer = store.getScreenSharer(roomId);
        if (currentSharer && currentSharer.socketId !== socket.id) {
          return socket.emit('screen:error', {
            message: `${currentSharer.userName} is currently sharing their screen.`
          });
        }

        const sharerInfo = {
          socketId: socket.id,
          userId,
          userName,
          startedAt: new Date().toISOString()
        };

        store.setScreenSharer(roomId, sharerInfo);

        // Screen share takes over stage from any presented uploaded media
        if (store.getActiveMedia(roomId)) {
          store.setActiveMedia(roomId, null);
          io.to(roomId).emit('media:closed');
        }

        // Tell all peers in the room that screen sharing has started
        io.to(roomId).emit('screen:started', sharerInfo);

        const participants = store.getParticipants(roomId);
        io.to(roomId).emit('room:participants-updated', participants);

        const sysMsg = store.addMessage(roomId, {
          id: uuidv4(),
          senderId: 'system',
          senderName: 'System',
          text: `${userName} started sharing their screen`,
          timestamp: new Date().toISOString()
        });
        io.to(roomId).emit('chat:message', sysMsg);

        console.log(`[Socket] Screen share started by ${userName} in ${roomId}`);
      } catch (err) {
        console.error('[Socket] screen:start error:', err);
        socket.emit('screen:error', { message: 'Failed to initiate screen share.' });
      }
    });

    // 5. Screen sharing stop
    socket.on('screen:stop', () => {
      try {
        const { roomId, userName } = socket.data;
        if (!roomId) return;

        const currentSharer = store.getScreenSharer(roomId);
        if (currentSharer && currentSharer.socketId === socket.id) {
          store.setScreenSharer(roomId, null);
          io.to(roomId).emit('screen:stopped');

          const participants = store.getParticipants(roomId);
          io.to(roomId).emit('room:participants-updated', participants);

          const sysMsg = store.addMessage(roomId, {
            id: uuidv4(),
            senderId: 'system',
            senderName: 'System',
            text: `${userName} stopped sharing their screen`,
            timestamp: new Date().toISOString()
          });
          io.to(roomId).emit('chat:message', sysMsg);

          console.log(`[Socket] Screen share stopped by ${userName} in ${roomId}`);
        }
      } catch (err) {
        console.error('[Socket] screen:stop error:', err);
      }
    });

    // 6. WebRTC Signaling relay (offers, answers, ICE candidates)
    socket.on('screen:signal', ({ targetSocketId, signalData }) => {
      try {
        if (!targetSocketId || !signalData) return;

        io.to(targetSocketId).emit('screen:signal', {
          fromSocketId: socket.id,
          fromUserId: socket.data.userId,
          fromUserName: socket.data.userName,
          signalData
        });
      } catch (err) {
        console.error('[Socket] screen:signal error:', err);
      }
    });

    // 6b. Viewer requests offer from active screen sharer
    socket.on('screen:request-offer', ({ sharerSocketId, force } = {}) => {
      try {
        const targetId = sharerSocketId || (store.getScreenSharer(socket.data.roomId)?.socketId);
        if (!targetId) return;

        io.to(targetId).emit('screen:offer-requested', {
          viewerSocketId: socket.id,
          viewerUserId: socket.data.userId,
          viewerName: socket.data.userName,
          force: Boolean(force)
        });
      } catch (err) {
        console.error('[Socket] screen:request-offer error:', err);
      }
    });

    // 6c. Relay fallback signaling when direct P2P WebRTC ICE is blocked by NAT/firewall
    socket.on('screen:request-relay', ({ sharerSocketId, supportsMse } = {}) => {
      try {
        const targetId = sharerSocketId || (store.getScreenSharer(socket.data.roomId)?.socketId);
        if (!targetId || targetId === socket.id) return;

        io.to(targetId).emit('screen:relay-requested', {
          viewerSocketId: socket.id,
          viewerName: socket.data.userName,
          supportsMse: Boolean(supportsMse)
        });
      } catch (err) {
        console.error('[Socket] screen:request-relay error:', err);
      }
    });

    socket.on('screen:relay-mse-chunk', ({ targetSocketId, mimeType, gen, seq, sentAt, chunk } = {}) => {
      try {
        if (!targetSocketId || !chunk) return;
        const currentSharer = store.getScreenSharer(socket.data.roomId);
        if (!currentSharer || currentSharer.socketId !== socket.id) return;

        io.to(targetSocketId).emit('screen:relay-mse-chunk', {
          fromSocketId: socket.id,
          mimeType,
          gen: Number.isFinite(gen) ? gen : 0,
          seq,
          sentAt,
          chunk
        });
      } catch (err) {
        console.error('[Socket] screen:relay-mse-chunk error:', err);
      }
    });

    socket.on('screen:relay-mse-ack', ({ sharerSocketId, gen, seq, echoedSentAt, bufferedLagMs, needResync } = {}) => {
      try {
        const targetId = sharerSocketId || (store.getScreenSharer(socket.data.roomId)?.socketId);
        if (!targetId || targetId === socket.id) return;

        io.to(targetId).emit('screen:relay-mse-ack', {
          viewerSocketId: socket.id,
          gen,
          seq,
          echoedSentAt,
          bufferedLagMs,
          needResync: Boolean(needResync)
        });
      } catch (err) {
        console.error('[Socket] screen:relay-mse-ack error:', err);
      }
    });

    socket.on('screen:stop-relay', ({ sharerSocketId } = {}) => {
      try {
        const targetId = sharerSocketId || (store.getScreenSharer(socket.data.roomId)?.socketId);
        if (!targetId || targetId === socket.id) return;

        io.to(targetId).emit('screen:relay-stopped', {
          viewerSocketId: socket.id
        });
      } catch (err) {
        console.error('[Socket] screen:stop-relay error:', err);
      }
    });

    socket.on('screen:relay-frame', ({ targetSocketId, width, height, mimeType, frame } = {}) => {
      try {
        if (!targetSocketId || !frame) return;
        const currentSharer = store.getScreenSharer(socket.data.roomId);
        if (!currentSharer || currentSharer.socketId !== socket.id) return;

        io.to(targetSocketId).emit('screen:relay-frame', {
          fromSocketId: socket.id,
          width,
          height,
          mimeType,
          frame
        });
      } catch (err) {
        console.error('[Socket] screen:relay-frame error:', err);
      }
    });

    socket.on('screen:relay-ack', ({ sharerSocketId } = {}) => {
      try {
        const targetId = sharerSocketId || (store.getScreenSharer(socket.data.roomId)?.socketId);
        if (!targetId || targetId === socket.id) return;

        io.to(targetId).emit('screen:relay-ack', {
          viewerSocketId: socket.id
        });
      } catch (err) {
        console.error('[Socket] screen:relay-ack error:', err);
      }
    });

    // 6d. Shared Uploaded Media Stage Controls (Present, Sync Play/Pause/Seek, Close, Delete)
    socket.on('media:present', ({ mediaId, isPlaying } = {}) => {
      try {
        const { roomId, userId, userName } = socket.data;
        if (!roomId || !mediaId) return;

        const media = store.getMediaById(roomId, mediaId);
        if (!media) {
          return socket.emit('error:message', { message: 'Uploaded media not found.' });
        }

        if (store.getScreenSharer(roomId)) {
          store.setScreenSharer(roomId, null);
          io.to(roomId).emit('screen:stopped');
          io.to(roomId).emit('room:participants-updated', store.getParticipants(roomId));
        }

        const activeMedia = store.setActiveMedia(roomId, {
          mediaId: media.id,
          presenterId: userId,
          presenterSocketId: socket.id,
          presenterName: userName,
          isPlaying: isPlaying !== undefined ? Boolean(isPlaying) : (media.category === 'video' || media.category === 'audio'),
          currentTime: 0,
          playbackRate: 1,
          updatedAt: new Date().toISOString()
        });

        io.to(roomId).emit('media:presented', { media, activeMedia });

        const sysMsg = store.addMessage(roomId, {
          id: uuidv4(),
          senderId: 'system',
          senderName: 'System',
          text: `${userName} is showing ${media.name}`,
          timestamp: new Date().toISOString()
        });
        io.to(roomId).emit('chat:message', sysMsg);
      } catch (err) {
        console.error('[Socket] media:present error:', err);
      }
    });

    socket.on('media:sync', ({ mediaId, action, currentTime, playbackRate } = {}) => {
      try {
        const { roomId, userName } = socket.data;
        if (!roomId || !mediaId) return;

        const active = store.getActiveMedia(roomId);
        if (!active || active.mediaId !== mediaId) return;

        const isPlaying = action === 'play' ? true : action === 'pause' ? false : active.isPlaying;
        const cleanTime = Number.isFinite(Number(currentTime)) ? Math.max(0, Number(currentTime)) : active.currentTime;
        const cleanRate = Number.isFinite(Number(playbackRate)) ? Number(playbackRate) : (active.playbackRate || 1);

        store.updateActiveMediaSync(roomId, {
          isPlaying,
          currentTime: cleanTime,
          playbackRate: cleanRate
        });

        socket.to(roomId).emit('media:synced', {
          mediaId,
          action,
          isPlaying,
          currentTime: cleanTime,
          playbackRate: cleanRate,
          byUserName: userName
        });
      } catch (err) {
        console.error('[Socket] media:sync error:', err);
      }
    });

    socket.on('media:close', () => {
      try {
        const { roomId } = socket.data;
        if (!roomId) return;
        if (store.getActiveMedia(roomId)) {
          store.setActiveMedia(roomId, null);
          io.to(roomId).emit('media:closed');
        }
      } catch (err) {
        console.error('[Socket] media:close error:', err);
      }
    });

    socket.on('media:delete', ({ mediaId } = {}) => {
      try {
        const { roomId } = socket.data;
        if (!roomId || !mediaId) return;

        const wasActive = store.getActiveMedia(roomId)?.mediaId === mediaId;
        const removed = store.removeMedia(roomId, mediaId);
        if (!removed) return;

        const filePath = path.join(UPLOADS_DIR, roomId, removed.storedName);
        if (fs.existsSync(filePath)) {
          fs.unlink(filePath, () => {});
        }

        if (wasActive) {
          io.to(roomId).emit('media:closed');
        }
        io.to(roomId).emit('media:deleted', { mediaId });
      } catch (err) {
        console.error('[Socket] media:delete error:', err);
      }
    });

    // 6e. Password-Protected Private Couple Chat Rooms
    socket.on('private:create', ({ name, password } = {}) => {
      try {
        const { roomId, userId, userName } = socket.data;
        if (!roomId || !userId) {
          return socket.emit('private:error', { message: 'Join a watch room first.' });
        }

        const result = store.createPrivateChatRoom(roomId, {
          name,
          password,
          creatorId: userId,
          creatorName: userName,
          creatorSocketId: socket.id
        });
        if (!result.ok) {
          return socket.emit('private:error', { message: result.error });
        }

        socket.emit('private:unlocked', { privateRoom: result.privateRoom });
        io.to(roomId).emit('private:rooms-updated', store.getPrivateChatRoomsSummary(roomId));
      } catch (err) {
        console.error('[Socket] private:create error:', err);
        socket.emit('private:error', { message: 'Failed to create private room.' });
      }
    });

    socket.on('private:join', ({ privateRoomId, password } = {}) => {
      try {
        const { roomId, userId } = socket.data;
        if (!roomId || !userId || !privateRoomId) {
          return socket.emit('private:error', { message: 'Invalid private room request.' });
        }

        const result = store.joinPrivateChatRoom(roomId, privateRoomId, password, socket.id);
        if (!result.ok) {
          return socket.emit('private:error', { message: result.error });
        }

        socket.emit('private:unlocked', { privateRoom: result.privateRoom });
        io.to(roomId).emit('private:rooms-updated', store.getPrivateChatRoomsSummary(roomId));
      } catch (err) {
        console.error('[Socket] private:join error:', err);
        socket.emit('private:error', { message: 'Failed to unlock private room.' });
      }
    });

    socket.on('private:leave', ({ privateRoomId } = {}) => {
      try {
        const { roomId } = socket.data;
        if (!roomId || !privateRoomId) return;

        store.leavePrivateChatRoom(roomId, privateRoomId, socket.id);
        socket.emit('private:left', { privateRoomId });
        io.to(roomId).emit('private:rooms-updated', store.getPrivateChatRoomsSummary(roomId));
      } catch (err) {
        console.error('[Socket] private:leave error:', err);
      }
    });

    socket.on('private:send', ({ privateRoomId, text } = {}) => {
      try {
        const { roomId, userId, userName } = socket.data;
        if (!roomId || !userId || !privateRoomId) {
          return socket.emit('private:error', { message: 'Private room is locked or inactive.' });
        }
        if (!text || typeof text !== 'string' || text.trim().length === 0) {
          return socket.emit('private:error', { message: 'Message cannot be empty.' });
        }

        const targetInfo = store.getPrivateChatMembersForSender(roomId, privateRoomId, socket.id);
        if (!targetInfo) {
          return socket.emit('private:error', { message: 'You must unlock this private room with the password first.' });
        }

        const cleanText = xss(text.trim().slice(0, 2000), sanitizeOptions);
        const msg = {
          id: uuidv4(),
          privateRoomId,
          senderId: userId,
          senderName: userName,
          text: cleanText,
          timestamp: new Date().toISOString()
        };

        // Deliver ONLY to unlocked members of this password-protected private room
        for (const memberSocketId of targetInfo.memberSockets) {
          io.to(memberSocketId).emit('private:message', msg);
        }
      } catch (err) {
        console.error('[Socket] private:send error:', err);
        socket.emit('private:error', { message: 'Failed to send private message.' });
      }
    });

    socket.on('private:react', ({ privateRoomId, messageId, emoji } = {}) => {
      try {
        const { roomId, userId } = socket.data;
        if (!roomId || !userId || !privateRoomId || !messageId || !emoji) return;

        const res = store.togglePrivateMessageReaction(roomId, privateRoomId, socket.id, messageId, userId, emoji);
        if (!res) return;

        for (const memberSocketId of res.memberSockets) {
          io.to(memberSocketId).emit('private:reaction-updated', {
            privateRoomId,
            messageId,
            reactions: res.reactions
          });
        }
      } catch (err) {
        console.error('[Socket] private:react error:', err);
      }
    });

    // 7. Explicit leave room
    socket.on('room:leave', () => {
      handleUserExit(socket, io);
    });

    // 8. Disconnection handler
    socket.on('disconnect', () => {
      handleUserExit(socket, io);
    });
  });
}

function handleUserExit(socket, io) {
  try {
    const { roomId, userName, userId } = socket.data;
    if (!roomId) return;

    socket.leave(roomId);
    const participant = store.removeParticipant(roomId, socket.id);

    if (participant) {
      // Check if this was the screen sharer
      const currentSharer = store.getScreenSharer(roomId);
      if (currentSharer && currentSharer.socketId === socket.id) {
        store.setScreenSharer(roomId, null);
        io.to(roomId).emit('screen:stopped');
      }

      const privateChanged = store.removeSocketFromAllPrivateChats(roomId, socket.id);
      if (privateChanged) {
        io.to(roomId).emit('private:rooms-updated', store.getPrivateChatRoomsSummary(roomId));
      }

      const participants = store.getParticipants(roomId);
      io.to(roomId).emit('room:participant-left', {
        socketId: socket.id,
        userId,
        userName
      });
      io.to(roomId).emit('room:participants-updated', participants);

      console.log(`[Socket] User ${userName} left room ${roomId}`);
    }

    socket.data.roomId = null;
  } catch (err) {
    console.error('[Socket] handleUserExit error:', err);
  }
}

module.exports = { setupSocket };
