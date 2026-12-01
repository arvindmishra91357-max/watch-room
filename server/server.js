const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const { Server } = require('socket.io');
const store = require('./store');
const { setupSocket } = require('./socketHandler');

const app = express();
const server = http.createServer(app);
const UPLOADS_DIR = path.join(__dirname, '..', 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

// Setup Socket.IO with CORS enabled for any host/origin (required for Render HTTPS & custom domains)
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  },
  pingTimeout: 30000,
  pingInterval: 15000,
  transports: ['websocket', 'polling']
});

// Middlewares
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use('/uploads', express.static(UPLOADS_DIR));

function categorizeMedia(mimeType = '', fileName = '') {
  const mime = String(mimeType).toLowerCase();
  const ext = path.extname(String(fileName)).toLowerCase();
  if (mime.startsWith('video/') || ['.mp4', '.webm', '.mov', '.m4v', '.mkv', '.avi', '.ogv'].includes(ext)) return 'video';
  if (mime.startsWith('audio/') || ['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac'].includes(ext)) return 'audio';
  if (mime.startsWith('image/') || ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp'].includes(ext)) return 'image';
  if (mime === 'application/pdf' || ext === '.pdf') return 'pdf';
  if (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    ['.txt', '.md', '.json', '.csv', '.log', '.js', '.ts', '.py', '.html', '.css', '.xml', '.yml', '.yaml'].includes(ext)
  ) {
    return 'text';
  }
  return 'file';
}

const uploadStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    const cleanRoomId = String(req.params.roomId || 'default').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    const roomDir = path.join(UPLOADS_DIR, cleanRoomId || 'default');
    fs.mkdirSync(roomDir, { recursive: true });
    cb(null, roomDir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').slice(0, 16);
    const base = path.basename(file.originalname || 'file', ext).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60) || 'file';
    cb(null, `${Date.now()}-${uuidv4().slice(0, 8)}-${base}${ext}`);
  }
});

const uploadMiddleware = multer({
  storage: uploadStorage,
  limits: {
    fileSize: 200 * 1024 * 1024 // 200 MB max per file
  }
});

// Generate clean, memorable room code
function generateRoomCode() {
  const adjectives = ['cosmic', 'hyper', 'lunar', 'neon', 'stellar', 'cyber', 'vivid', 'aurora', 'prism', 'nexus'];
  const nouns = ['hub', 'room', 'vault', 'lounge', 'theater', 'stage', 'orbit', 'zone', 'galaxy', 'stream'];
  const randAdj = adjectives[Math.floor(Math.random() * adjectives.length)];
  const randNoun = nouns[Math.floor(Math.random() * nouns.length)];
  const num = Math.floor(100 + Math.random() * 900);
  return `${randAdj}-${randNoun}-${num}`;
}

// Health check endpoint for Render / Uptime monitors
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    platform: process.platform,
    environment: process.env.NODE_ENV || 'production'
  });
});

// WebRTC ICE configuration endpoint (STUN defaults + optional TURN via env vars)
app.get('/api/ice-config', async (req, res) => {
  const defaultIceServers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun3.l.google.com:19302' },
    { urls: 'stun:stun4.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:global.stun.twilio.com:3478' }
  ];

  try {
    if (process.env.ICE_SERVERS_JSON) {
      const custom = JSON.parse(process.env.ICE_SERVERS_JSON);
      if (Array.isArray(custom) && custom.length > 0) {
        return res.json({ iceServers: custom });
      }
    }

    const iceServers = [...defaultIceServers];

    if (process.env.TURN_URL) {
      const turnEntry = { urls: process.env.TURN_URL };
      if (process.env.TURN_USERNAME) turnEntry.username = process.env.TURN_USERNAME;
      if (process.env.TURN_CREDENTIAL) turnEntry.credential = process.env.TURN_CREDENTIAL;
      iceServers.push(turnEntry);
    }

    if (process.env.METERED_APP_NAME && process.env.METERED_API_KEY) {
      const meteredUrl = `https://${process.env.METERED_APP_NAME}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(process.env.METERED_API_KEY)}`;
      const response = await fetch(meteredUrl);
      if (response.ok) {
        const meteredServers = await response.json();
        if (Array.isArray(meteredServers)) {
          iceServers.push(...meteredServers);
        }
      }
    }

    res.json({ iceServers });
  } catch (err) {
    console.warn('[API] /api/ice-config fallback to default STUN:', err.message);
    res.json({ iceServers: defaultIceServers });
  }
});

// Create a new room
app.post('/api/rooms', (req, res) => {
  try {
    const { roomName, customCode, hostId, hostName } = req.body;
    let roomId = customCode ? String(customCode).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') : '';
    
    if (!roomId) {
      roomId = generateRoomCode();
    }

    const roomTitle = roomName && String(roomName).trim().length > 0 
      ? String(roomName).trim().slice(0, 50) 
      : `Room ${roomId.toUpperCase()}`;

    const created = store.createRoom(roomId, roomTitle, hostId, hostName);

    res.status(201).json({
      success: true,
      room: {
        id: created.id,
        name: created.name,
        createdAt: created.createdAt
      }
    });
  } catch (err) {
    console.error('[API] /api/rooms error:', err);
    res.status(500).json({ success: false, error: 'Failed to create room' });
  }
});

// Check if room exists
app.get('/api/rooms/:roomId', (req, res) => {
  try {
    const { roomId } = req.params;
    const room = store.getRoom(roomId);
    if (!room) {
      return res.status(404).json({
        exists: false,
        message: 'Room not found'
      });
    }

    const participants = store.getParticipants(roomId);
    res.json({
      exists: true,
      room: {
        id: room.id,
        name: room.name,
        createdAt: room.createdAt,
        participantCount: participants.length,
        hasScreenSharer: Boolean(room.screenSharer)
      }
    });
  } catch (err) {
    console.error('[API] /api/rooms/:roomId error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Upload media or any file to a room (shared finalizer + parallel chunked upload for huge files)
const TMP_UPLOADS_DIR = path.join(UPLOADS_DIR, '_tmp');
if (!fs.existsSync(TMP_UPLOADS_DIR)) {
  fs.mkdirSync(TMP_UPLOADS_DIR, { recursive: true });
}
const activeChunkUploads = new Map();

function sanitizeStoredFileName(originalName = 'file') {
  const ext = path.extname(originalName || '').slice(0, 16);
  const base = path.basename(originalName || 'file', ext).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60) || 'file';
  return `${Date.now()}-${uuidv4().slice(0, 8)}-${base}${ext}`;
}

function finalizeUploadedMedia({ cleanRoomId, originalName, storedName, mimeType, size, uploaderId, uploaderName, autoPresent }) {
  if (!store.getRoom(cleanRoomId)) {
    store.createRoom(cleanRoomId, `Room ${cleanRoomId.toUpperCase()}`, uploaderId, uploaderName);
  }

  const cleanUploaderId = String(uploaderId || 'guest').trim();
  const cleanUploaderName = String(uploaderName || 'Member').trim().slice(0, 30);
  const category = categorizeMedia(mimeType, originalName);

  const mediaItem = {
    id: uuidv4(),
    roomId: cleanRoomId,
    name: String(originalName || 'Uploaded file').slice(0, 140),
    storedName,
    mimeType: mimeType || 'application/octet-stream',
    category,
    size: Number(size) || 0,
    url: `/uploads/${encodeURIComponent(cleanRoomId)}/${encodeURIComponent(storedName)}`,
    uploaderId: cleanUploaderId,
    uploaderName: cleanUploaderName,
    uploadedAt: new Date().toISOString()
  };

  store.addMedia(cleanRoomId, mediaItem);
  io.to(cleanRoomId).emit('media:uploaded', mediaItem);

  const sysMsg = store.addMessage(cleanRoomId, {
    id: uuidv4(),
    senderId: 'system',
    senderName: 'System',
    text: `${cleanUploaderName} uploaded ${mediaItem.name}`,
    timestamp: new Date().toISOString()
  });
  io.to(cleanRoomId).emit('chat:message', sysMsg);

  let activeMedia = store.getActiveMedia(cleanRoomId);
  if (autoPresent) {
    if (store.getScreenSharer(cleanRoomId)) {
      store.setScreenSharer(cleanRoomId, null);
      io.to(cleanRoomId).emit('screen:stopped');
      io.to(cleanRoomId).emit('room:participants-updated', store.getParticipants(cleanRoomId));
    }
    activeMedia = store.setActiveMedia(cleanRoomId, {
      mediaId: mediaItem.id,
      presenterId: cleanUploaderId,
      presenterName: cleanUploaderName,
      isPlaying: category === 'video' || category === 'audio',
      currentTime: 0,
      playbackRate: 1,
      updatedAt: new Date().toISOString()
    });
    io.to(cleanRoomId).emit('media:presented', { media: mediaItem, activeMedia });
  }

  return { mediaItem, activeMedia };
}

app.post('/api/rooms/:roomId/upload', (req, res) => {
  uploadMiddleware.single('file')(req, res, (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE'
        ? 'Single-POST limit exceeded; use chunked upload.'
        : (err.message || 'Upload failed.');
      return res.status(400).json({ success: false, error: msg });
    }

    try {
      const cleanRoomId = String(req.params.roomId || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
      if (!cleanRoomId || !req.file) {
        return res.status(400).json({ success: false, error: 'Room ID and file are required.' });
      }

      const { mediaItem, activeMedia } = finalizeUploadedMedia({
        cleanRoomId,
        originalName: req.file.originalname,
        storedName: req.file.filename,
        mimeType: req.file.mimetype,
        size: req.file.size,
        uploaderId: req.body.uploaderId,
        uploaderName: req.body.uploaderName,
        autoPresent: req.body.autoPresent === 'true'
      });

      res.status(201).json({
        success: true,
        media: mediaItem,
        activeMedia
      });
    } catch (uploadErr) {
      console.error('[API] upload error:', uploadErr);
      res.status(500).json({ success: false, error: 'Failed to process uploaded file.' });
    }
  });
});

// Initialize parallel chunked upload (supports multi-GB files with zero RAM spike)
app.post('/api/rooms/:roomId/upload/init', (req, res) => {
  try {
    const cleanRoomId = String(req.params.roomId || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    const { fileName, fileSize, mimeType, totalChunks, uploaderId, uploaderName, autoPresent } = req.body || {};

    if (!cleanRoomId || !fileName || !Number.isFinite(Number(totalChunks)) || Number(totalChunks) < 1) {
      return res.status(400).json({ success: false, error: 'Invalid upload initialization payload.' });
    }

    const maxBytes = 4 * 1024 * 1024 * 1024; // 4 GB ceiling
    if (Number(fileSize) > maxBytes) {
      return res.status(400).json({ success: false, error: 'File exceeds 4 GB maximum limit.' });
    }

    const uploadId = uuidv4();
    const tmpDir = path.join(TMP_UPLOADS_DIR, uploadId);
    fs.mkdirSync(tmpDir, { recursive: true });

    activeChunkUploads.set(uploadId, {
      uploadId,
      roomId: cleanRoomId,
      fileName: String(fileName).slice(0, 140),
      storedName: sanitizeStoredFileName(fileName),
      mimeType: String(mimeType || 'application/octet-stream'),
      fileSize: Number(fileSize) || 0,
      totalChunks: Number(totalChunks),
      uploaderId: String(uploaderId || 'guest').trim(),
      uploaderName: String(uploaderName || 'Member').trim().slice(0, 30),
      autoPresent: Boolean(autoPresent),
      tmpDir,
      createdAt: Date.now()
    });

    res.status(201).json({ success: true, uploadId });
  } catch (err) {
    console.error('[API] upload/init error:', err);
    res.status(500).json({ success: false, error: 'Failed to initialize upload.' });
  }
});

// Upload individual raw binary chunk (called in parallel from client)
app.put(
  '/api/rooms/:roomId/upload/:uploadId/chunk/:index',
  express.raw({ type: 'application/octet-stream', limit: '16mb' }),
  async (req, res) => {
    try {
      const { uploadId, index } = req.params;
      const session = activeChunkUploads.get(uploadId);
      if (!session) {
        return res.status(404).json({ success: false, error: 'Upload session not found.' });
      }

      const chunkIdx = Number(index);
      if (!Number.isInteger(chunkIdx) || chunkIdx < 0 || chunkIdx >= session.totalChunks) {
        return res.status(400).json({ success: false, error: 'Invalid chunk index.' });
      }

      if (!Buffer.isBuffer(req.body)) {
        return res.status(400).json({ success: false, error: 'Chunk binary payload missing.' });
      }

      const chunkPath = path.join(session.tmpDir, `${chunkIdx}.part`);
      await fs.promises.writeFile(chunkPath, req.body);

      res.json({ success: true, index: chunkIdx, bytes: req.body.length });
    } catch (err) {
      console.error('[API] chunk upload error:', err);
      res.status(500).json({ success: false, error: 'Failed to store chunk.' });
    }
  }
);

// Assemble chunks sequentially via streaming writeStream (low memory, fast I/O)
app.post('/api/rooms/:roomId/upload/:uploadId/complete', async (req, res) => {
  const { uploadId } = req.params;
  const session = activeChunkUploads.get(uploadId);
  if (!session) {
    return res.status(404).json({ success: false, error: 'Upload session not found.' });
  }

  try {
    const roomDir = path.join(UPLOADS_DIR, session.roomId);
    await fs.promises.mkdir(roomDir, { recursive: true });
    const finalPath = path.join(roomDir, session.storedName);

    const writeStream = fs.createWriteStream(finalPath);
    const writeStreamError = new Promise((_, reject) => {
      writeStream.once('error', reject);
    });
    let assembledBytes = 0;

    for (let i = 0; i < session.totalChunks; i++) {
      const chunkPath = path.join(session.tmpDir, `${i}.part`);
      if (!fs.existsSync(chunkPath)) {
        writeStream.destroy();
        if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
        return res.status(400).json({ success: false, error: `Missing chunk ${i}` });
      }

      await Promise.race([
        writeStreamError,
        new Promise((resolve, reject) => {
          const readStream = fs.createReadStream(chunkPath);
          readStream.on('data', (chunk) => {
            assembledBytes += chunk.length;
          });
          readStream.on('error', reject);
          readStream.on('end', resolve);
          readStream.pipe(writeStream, { end: false });
        })
      ]);
    }

    await Promise.race([
      writeStreamError,
      new Promise((resolve) => {
        writeStream.once('finish', resolve);
        writeStream.end();
      })
    ]);

    await fs.promises.rm(session.tmpDir, { recursive: true, force: true });
    activeChunkUploads.delete(uploadId);

    const { mediaItem, activeMedia } = finalizeUploadedMedia({
      cleanRoomId: session.roomId,
      originalName: session.fileName,
      storedName: session.storedName,
      mimeType: session.mimeType,
      size: assembledBytes || session.fileSize,
      uploaderId: session.uploaderId,
      uploaderName: session.uploaderName,
      autoPresent: session.autoPresent
    });

    res.status(201).json({
      success: true,
      media: mediaItem,
      activeMedia
    });
  } catch (err) {
    console.error('[API] upload/complete error:', err);
    res.status(500).json({ success: false, error: 'Failed to assemble uploaded file.' });
  }
});

// Cancel & clean up an in-progress chunked upload
app.delete('/api/rooms/:roomId/upload/:uploadId', async (req, res) => {
  const { uploadId } = req.params;
  const session = activeChunkUploads.get(uploadId);
  if (session) {
    activeChunkUploads.delete(uploadId);
    await fs.promises.rm(session.tmpDir, { recursive: true, force: true }).catch(() => {});
  }
  res.json({ success: true });
});

// List uploaded media in a room
app.get('/api/rooms/:roomId/media', (req, res) => {
  const cleanRoomId = String(req.params.roomId || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  res.json({
    mediaList: store.getMediaList(cleanRoomId),
    activeMedia: store.getActiveMedia(cleanRoomId)
  });
});

// Safe text preview for uploaded text/code files
app.get('/api/rooms/:roomId/media/:mediaId/text', (req, res) => {
  try {
    const cleanRoomId = String(req.params.roomId || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    const media = store.getMediaById(cleanRoomId, req.params.mediaId);
    if (!media) {
      return res.status(404).json({ error: 'File not found' });
    }
    const filePath = path.join(UPLOADS_DIR, cleanRoomId, media.storedName);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'File missing on disk' });
    }
    const maxBytes = 200 * 1024;
    const stat = fs.statSync(filePath);
    const fd = fs.openSync(filePath, 'r');
    const len = Math.min(stat.size, maxBytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, 0);
    fs.closeSync(fd);
    res.json({
      text: buf.toString('utf-8'),
      truncated: stat.size > maxBytes
    });
  } catch (err) {
    res.status(500).json({ error: 'Could not read text preview' });
  }
});

// Direct SPA route for /room/:roomId
app.get('/room/:roomId', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// SPA catch-all fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// Initialize socket handlers
setupSocket(io);

// Host & Port binding compatible with Render, Railway, Fly.io, and Localhost
const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
  console.log(`===============================================`);
  console.log(`  🚀 Watch Room Server running!`);
  console.log(`  👉 Local:   http://localhost:${PORT}`);
  console.log(`  👉 Mode:    ${process.env.NODE_ENV || 'production'}`);
  console.log(`===============================================`);
});

// Graceful shutdown on Render redeploy / restart
function handleShutdown(signal) {
  console.log(`[Server] Received ${signal}. Gracefully closing HTTP and Socket.IO server...`);
  store.saveToDisk();
  server.close(() => {
    console.log('[Server] Server closed successfully.');
    process.exit(0);
  });
  // Force exit if not closed within 5s
  setTimeout(() => {
    console.error('[Server] Forcing shutdown.');
    process.exit(1);
  }, 5000);
}

process.on('SIGTERM', () => handleShutdown('SIGTERM'));
process.on('SIGINT', () => handleShutdown('SIGINT'));

module.exports = { app, server };
