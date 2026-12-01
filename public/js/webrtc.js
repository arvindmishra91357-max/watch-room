/**
 * WebRTC Module: Google-Meet-Grade 30 FPS Screen Sharing, Instant Watch & MSE Relay
 * Features:
 * - Fast 2-STUN ICE gathering + optional TURN from /api/ice-config
 * - Parallel offer dispatch to all room viewers simultaneously
 * - 30 FPS hardware-friendly H264/VP8 codec preference & playoutDelayHint = 0
 * - Automatic MediaRecorder (VP8/Opus WebM) -> MediaSource (MSE) live relay fallback
 *   for 30 FPS + audio even behind strict CG-NAT/firewalls (with JPEG fallback for iOS)
 */

(function (window) {
  'use strict';

  const DEFAULT_RTC_CONFIG = {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' }
    ],
    iceCandidatePoolSize: 4
  };

  class ScreenShareManager {
    constructor() {
      this.socket = null;
      this.boundListeners = null;
      this.rtcConfig = DEFAULT_RTC_CONFIG;
      this.iceConfigLoaded = false;
      this.iceConfigPromise = null;
      this.localStream = null;
      this.rawAudioTracks = [];
      this.micEnabled = false;
      this.micStream = null;
      this.micMixCtx = null;
      this.remoteStream = null;
      this.isBroadcasting = false;
      this.broadcastMode = null; // 'screen' | 'camera' | 'media' | null
      this.currentFacingMode = 'environment';
      this.currentSharerSocketId = null;
      this.currentSharerName = null;
      this.peerConnections = new Map(); // targetSocketId -> RTCPeerConnection
      this.candidateQueues = new Map(); // targetSocketId -> Array<candidateInit>
      this.pendingOffers = new Set(); // targetSocketId currently creating offer
      this.signalQueues = new Map(); // peerSocketId -> Promise chain

      // Viewer frame verification & fallback timers
      this.hasRenderedRemoteVideo = false;
      this.isRelayActive = false;
      this.viewerOfferCheckTimer = null;
      this.viewerRetryTimer = null;
      this.viewerRelayFallbackTimer = null;
      this.viewerHealthTimer = null;
      this.viewerDisconnectTicks = 0;

      // Presenter MSE MediaRecorder relay (30fps + audio) & JPEG fallback state
      this.mseRecorders = new Map(); // viewerSocketId -> session { rec, gen, seq, bitrate, ... }
      this.mseGenerations = new Map(); // viewerSocketId -> integer generation counter
      this.p2pPromotionTimers = new Map(); // targetSocketId -> timerId
      this.relayViewers = new Map(); // viewerSocketId -> { inFlightTimestamps: number[], rttMs: number }
      this.relayLoopTimer = null;
      this.relayCapturing = false;
      this.relayVideoEl = null;
      this.relayCanvasEl = null;
      this.lastRelayEncodeAt = 0;

      // Callbacks
      this.onStreamActive = null; // callback(stream, sharerInfo, isLocal, meta)
      this.onStreamInactive = null; // callback()
      this.onMseRelayChunk = null; // callback({ fromSocketId, mimeType, seq, chunk, sharerName })
      this.onRelayFrame = null; // callback({ width, height, mimeType, frame, sharerName })
      this.onRelayStatus = null; // callback(sharerName)
      this.onConnectionModeChange = null; // callback('p2p' | 'relay' | 'connecting')
      this.onBeforeStopMediaStream = null;
      this.onError = null; // callback(errorMsg)
    }

    init(socket, { onStreamActive, onStreamInactive, onMseRelayChunk, onRelayFrame, onRelayStatus, onConnectionModeChange, onError }) {
      this.onStreamActive = onStreamActive;
      this.onStreamInactive = onStreamInactive;
      this.onMseRelayChunk = onMseRelayChunk;
      this.onRelayFrame = onRelayFrame;
      this.onRelayStatus = onRelayStatus;
      this.onConnectionModeChange = onConnectionModeChange;
      this.onError = onError;

      this.loadIceConfig();

      if (this.socket === socket && this.boundListeners) {
        return;
      }

      this.unbindSocketListeners();
      this.socket = socket;
      this.setupSocketListeners();
    }

    async loadIceConfig() {
      if (this.iceConfigLoaded) return this.rtcConfig;
      if (this.iceConfigPromise) return this.iceConfigPromise;

      this.iceConfigPromise = (async () => {
        try {
          if (typeof fetch !== 'function') return this.rtcConfig;
          const timeoutPromise = new Promise((res) => setTimeout(() => res(null), 1200));
          const res = await Promise.race([fetch('/api/ice-config'), timeoutPromise]);
          if (res && res.ok) {
            const data = await res.json();
            if (data && Array.isArray(data.iceServers) && data.iceServers.length > 0) {
              this.rtcConfig = {
                ...DEFAULT_RTC_CONFIG,
                iceServers: data.iceServers
              };
            }
          }
        } catch (err) {
          // Silently fall back to default STUN configuration
        } finally {
          this.iceConfigLoaded = true;
        }
        return this.rtcConfig;
      })();

      return this.iceConfigPromise;
    }

    canShareScreen() {
      const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
      const hasDisplayAPI = Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function');
      const hasCameraAPI = Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');
      return {
        supported: hasDisplayAPI,
        hasCamera: hasCameraAPI,
        isMobile
      };
    }

    canUseMseRelay() {
      return (
        typeof MediaSource !== 'undefined' &&
        (MediaSource.isTypeSupported('video/webm;codecs=vp8') || MediaSource.isTypeSupported('video/webm'))
      );
    }

    pickRecorderMimeType(stream) {
      if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return null;
      const hasAudio = stream && stream.getAudioTracks().length > 0;
      const candidates = hasAudio
        ? ['video/webm;codecs=vp8,opus', 'video/webm;codecs=h264,opus', 'video/webm']
        : ['video/webm;codecs=vp8', 'video/webm;codecs=h264', 'video/webm'];
      for (const mime of candidates) {
        if (MediaRecorder.isTypeSupported(mime)) return mime;
      }
      return null;
    }

    unbindSocketListeners() {
      if (!this.socket || !this.boundListeners) return;
      for (const [event, handler] of Object.entries(this.boundListeners)) {
        this.socket.off(event, handler);
      }
      this.boundListeners = null;
    }

    setupSocketListeners() {
      if (!this.socket) return;

      const onScreenStarted = (sharerInfo) => {
        if (!sharerInfo) return;
        this.currentSharerSocketId = sharerInfo.socketId;
        this.currentSharerName = sharerInfo.userName;

        if (sharerInfo.socketId !== this.socket.id) {
          console.log(`[WebRTC] ${sharerInfo.userName} started sharing. Preparing viewer stream...`);
          this.ensureViewerStream(sharerInfo, { delayMs: 100 });
        }
      };

      const onScreenStopped = () => {
        console.log('[WebRTC] Screen sharing stopped.');
        this.clearViewerTimers();
        this.hasRenderedRemoteVideo = false;
        this.isRelayActive = false;
        this.closeAllConnections();
        this.currentSharerSocketId = null;
        this.currentSharerName = null;
        if (this.onStreamInactive) {
          this.onStreamInactive();
        }
      };

      const onScreenSignal = ({ fromSocketId, signalData }) => {
        if (!fromSocketId || !signalData) return;
        const prev = this.signalQueues.get(fromSocketId) || Promise.resolve();
        const next = prev
          .then(() => this.handleIncomingSignal(fromSocketId, signalData))
          .catch((err) => {
            console.error('[WebRTC] Error handling incoming signal:', err);
          });
        this.signalQueues.set(fromSocketId, next);
      };

      const onOfferRequested = async ({ viewerSocketId, viewerName, force }) => {
        if (this.isBroadcasting && this.localStream && viewerSocketId && viewerSocketId !== this.socket.id) {
          console.log(`[WebRTC] Offer requested by viewer ${viewerName || viewerSocketId} (force=${Boolean(force)}).`);
          await this.createOfferForPeer(viewerSocketId, { force: Boolean(force) });
        }
      };

      const onParticipantJoined = async (participant) => {
        if (this.isBroadcasting && this.localStream && participant && participant.socketId !== this.socket.id) {
          console.log(`[WebRTC] New viewer ${participant.userName} joined. Initiating WebRTC offer...`);
          await this.createOfferForPeer(participant.socketId);
        }
      };

      const onParticipantLeft = ({ socketId }) => {
        if (!socketId) return;
        this.stopRelayForViewer(socketId);
        this.cleanupPeer(socketId);
      };

      const onRelayRequested = ({ viewerSocketId, viewerName, supportsMse }) => {
        if (!this.isBroadcasting || !this.localStream || !viewerSocketId || viewerSocketId === this.socket.id) return;

        const mimeType = supportsMse ? this.pickRecorderMimeType(this.localStream) : null;
        if (mimeType) {
          console.log(`[Relay] Starting 30fps MSE MediaRecorder (${mimeType}) for ${viewerName || viewerSocketId}`);
          this.startMseRelayForViewer(viewerSocketId, mimeType);
        } else {
          console.log(`[Relay] Starting JPEG canvas relay for ${viewerName || viewerSocketId}`);
          this.relayViewers.set(viewerSocketId, { inFlightTimestamps: [], rttMs: 90 });
          this.startRelayLoop();
          this.scheduleNextRelayTick(0);
        }
      };

      const onRelayStopped = ({ viewerSocketId }) => {
        if (!viewerSocketId) return;
        this.stopRelayForViewer(viewerSocketId);
      };

      const onRelayAck = ({ viewerSocketId }) => {
        const entry = this.relayViewers.get(viewerSocketId);
        if (entry) {
          const now = Date.now();
          const sentAt = entry.inFlightTimestamps.shift();
          if (sentAt) {
            const sample = Math.max(8, Math.min(1500, now - sentAt));
            entry.rttMs = Math.round(entry.rttMs * 0.65 + sample * 0.35);
          }
          this.scheduleNextRelayTick(0);
        }
      };

      const onMseAck = (payload) => {
        if (!payload || !payload.viewerSocketId || !this.isBroadcasting) return;
        this.handleMseAck(payload);
      };

      const onMseChunk = (payload) => {
        if (!payload || !payload.chunk) return;
        if (payload.fromSocketId !== this.currentSharerSocketId) return;
        if (this.hasRenderedRemoteVideo) return;

        if (!this.isRelayActive && this.onConnectionModeChange) {
          this.onConnectionModeChange('relay');
        }
        this.isRelayActive = true;
        if (this.onMseRelayChunk) {
          this.onMseRelayChunk({
            ...payload,
            sharerName: this.currentSharerName || 'Presenter'
          });
        }
      };

      const onRelayFrame = (payload) => {
        if (!payload || !payload.frame) return;
        if (payload.fromSocketId !== this.currentSharerSocketId) return;
        if (this.hasRenderedRemoteVideo) return;

        if (!this.isRelayActive && this.onConnectionModeChange) {
          this.onConnectionModeChange('relay');
        }
        this.isRelayActive = true;
        if (this.onRelayFrame) {
          this.onRelayFrame({
            ...payload,
            sharerName: this.currentSharerName || 'Presenter'
          });
        }
        if (this.socket) {
          this.socket.emit('screen:relay-ack', { sharerSocketId: payload.fromSocketId });
        }
      };

      this.boundListeners = {
        'screen:started': onScreenStarted,
        'screen:stopped': onScreenStopped,
        'screen:signal': onScreenSignal,
        'screen:offer-requested': onOfferRequested,
        'room:participant-joined': onParticipantJoined,
        'room:participant-left': onParticipantLeft,
        'screen:relay-requested': onRelayRequested,
        'screen:relay-stopped': onRelayStopped,
        'screen:relay-ack': onRelayAck,
        'screen:relay-mse-ack': onMseAck,
        'screen:relay-mse-chunk': onMseChunk,
        'screen:relay-frame': onRelayFrame
      };

      for (const [event, handler] of Object.entries(this.boundListeners)) {
        this.socket.on(event, handler);
      }
    }

    getSocketBufferedAmount() {
      try {
        const ws = this.socket && this.socket.io && this.socket.io.engine && this.socket.io.engine.transport && this.socket.io.engine.transport.ws;
        if (ws && typeof ws.bufferedAmount === 'number') {
          return ws.bufferedAmount;
        }
      } catch (e) {}
      return 0;
    }

    ensureHostAudioContext() {
      const AudioCtx = (typeof window !== 'undefined') && (window.AudioContext || window.webkitAudioContext);
      if (!AudioCtx) return null;
      if (!this.hostKeepaliveCtx || this.hostKeepaliveCtx.state === 'closed') {
        this.hostKeepaliveCtx = new AudioCtx();
      }
      if (this.hostKeepaliveCtx.state === 'suspended') {
        this.hostKeepaliveCtx.resume().catch(() => {});
      }
      return this.hostKeepaliveCtx;
    }

    buildMseKeepaliveStream(sourceStream) {
      const videoTracks = sourceStream.getVideoTracks();
      const audioTracks = sourceStream.getAudioTracks();
      const ctx = this.ensureHostAudioContext();
      if (!ctx || audioTracks.length === 0) {
        return { stream: sourceStream, cleanup: null };
      }

      try {
        if (ctx.state === 'suspended') {
          ctx.resume().catch(() => {});
        }
        const dest = ctx.createMediaStreamDestination();
        const src = ctx.createMediaStreamSource(new MediaStream(audioTracks));
        src.connect(dest);

        // Keep an inaudible -94dB pulse flowing so Opus DTX never starves MediaRecorder chunk 0
        const osc = ctx.createOscillator();
        osc.frequency.value = 2;
        const quietGain = ctx.createGain();
        quietGain.gain.value = 0.00002;
        osc.connect(quietGain);
        quietGain.connect(dest);
        osc.start();

        const outTracks = [...videoTracks, ...dest.stream.getAudioTracks()];
        return {
          stream: new MediaStream(outTracks),
          cleanup: () => {
            try { osc.stop(); } catch (e) {}
            try { osc.disconnect(); } catch (e) {}
            try { quietGain.disconnect(); } catch (e) {}
            try { src.disconnect(); } catch (e) {}
          }
        };
      } catch (err) {
        return { stream: sourceStream, cleanup: null };
      }
    }

    startMseRelayForViewer(viewerSocketId, mimeType, videoOnlyFallback = false, bitrateOverride = 900000) {
      this.stopMseRecorderForViewer(viewerSocketId);
      if (!this.localStream || !this.isBroadcasting) return;

      const videoTracks = this.localStream.getVideoTracks();
      if (videoTracks.length === 0) return;

      const useVideoOnly = videoOnlyFallback || this.localStream.getAudioTracks().length === 0;
      const keepalive = useVideoOnly
        ? { stream: new MediaStream(videoTracks), cleanup: null }
        : this.buildMseKeepaliveStream(this.localStream);
      const recordStream = keepalive.stream;
      const effectiveMime = useVideoOnly
        ? (this.pickRecorderMimeType(recordStream) || 'video/webm')
        : (this.pickRecorderMimeType(recordStream) || mimeType);

      const targetBitrate = Math.max(320000, Math.min(1400000, bitrateOverride || 900000));
      const gen = (this.mseGenerations.get(viewerSocketId) || 0) + 1;
      this.mseGenerations.set(viewerSocketId, gen);

      try {
        const rec = new MediaRecorder(recordStream, {
          mimeType: effectiveMime,
          videoBitsPerSecond: targetBitrate
        });
        let gotFirstChunk = false;

        const session = {
          viewerSocketId,
          rec,
          gen,
          seq: 0,
          bitrate: targetBitrate,
          videoOnly: useVideoOnly,
          mimeType: effectiveMime,
          sentTimestamps: new Map(),
          pipeRttMs: 0,
          startedAt: Date.now(),
          healthySince: Date.now(),
          keepaliveCleanup: keepalive.cleanup,
          stallTimer: null,
          restartTimer: null,
          disposed: false
        };

        // Safety fallback to video-only after 1400ms ONLY if Audio+Video fails to produce clusters
        const stallTimer = setTimeout(() => {
          if (gotFirstChunk || session.disposed || !this.isBroadcasting || this.mseRecorders.get(viewerSocketId) !== session) return;
          if (!useVideoOnly) {
            console.warn('[Relay] Audio+Video MediaRecorder stalled (audio unavailable); switching to video-only 30fps MSE.');
            this.startMseRelayForViewer(viewerSocketId, effectiveMime, true, targetBitrate);
          } else {
            console.warn('[Relay] MSE MediaRecorder stalled; switching to JPEG canvas relay.');
            this.stopMseRecorderForViewer(viewerSocketId);
            this.relayViewers.set(viewerSocketId, { inFlightTimestamps: [], rttMs: 90 });
            this.startRelayLoop();
            this.scheduleNextRelayTick(0);
          }
        }, 1400);

        session.stallTimer = stallTimer;

        rec.ondataavailable = async (event) => {
          if (session.disposed || !this.isBroadcasting || !this.socket || this.mseRecorders.get(viewerSocketId) !== session) return;
          if (!event.data || event.data.size === 0) return;
          if (!gotFirstChunk) {
            gotFirstChunk = true;
            clearTimeout(stallTimer);
          }

          // Check real-time backpressure BEFORE queueing another chunk onto TCP WebSocket
          const now = Date.now();
          let oldestAgeMs = 0;
          for (const ts of session.sentTimestamps.values()) {
            oldestAgeMs = now - ts;
            break;
          }
          const wsBuffered = this.getSocketBufferedAmount();
          const upTimeMs = now - session.startedAt;

          if (
            upTimeMs > 2200 &&
            (session.sentTimestamps.size >= 18 || (session.sentTimestamps.size >= 5 && oldestAgeMs > 2400) || wsBuffered > 512 * 1024)
          ) {
            const nextBitrate = Math.max(320000, Math.round(session.bitrate * 0.65));
            console.warn(`[Relay] MSE backpressure detected (unacked=${session.sentTimestamps.size}, oldest=${oldestAgeMs}ms, wsBuf=${wsBuffered}B). Resetting stream at ${Math.round(nextBitrate / 1000)}kbps so viewer stays live.`);
            this.scheduleMseGenerationRestart(viewerSocketId, nextBitrate, useVideoOnly);
            return;
          }

          try {
            const buffer = await event.data.arrayBuffer();
            if (session.disposed || !this.isBroadcasting || this.mseRecorders.get(viewerSocketId) !== session) return;
            const seq = session.seq++;
            const sentAt = Date.now();
            session.sentTimestamps.set(seq, sentAt);
            this.socket.emit('screen:relay-mse-chunk', {
              targetSocketId: viewerSocketId,
              mimeType: effectiveMime,
              gen: session.gen,
              seq,
              sentAt,
              chunk: buffer
            });
          } catch (err) {}
        };

        rec.onerror = () => {
          clearTimeout(stallTimer);
          this.stopMseRecorderForViewer(viewerSocketId);
        };

        this.mseRecorders.set(viewerSocketId, session);
        rec.start(100);
      } catch (err) {
        console.warn('[Relay] MediaRecorder failed, falling back to JPEG relay:', err);
        this.relayViewers.set(viewerSocketId, { inFlightTimestamps: [], rttMs: 90 });
        this.startRelayLoop();
        this.scheduleNextRelayTick(0);
      }
    }

    handleMseAck({ viewerSocketId, gen, seq, echoedSentAt, bufferedLagMs, needResync }) {
      const session = this.mseRecorders.get(viewerSocketId);
      if (!session || session.disposed || session.gen !== gen) return;

      const now = Date.now();
      for (const s of session.sentTimestamps.keys()) {
        if (s <= seq) {
          session.sentTimestamps.delete(s);
        } else {
          break;
        }
      }

      if (echoedSentAt) {
        const sampleRtt = Math.max(5, now - Number(echoedSentAt));
        session.pipeRttMs = session.pipeRttMs ? Math.round(session.pipeRttMs * 0.6 + sampleRtt * 0.4) : sampleRtt;
      }

      const upTimeMs = now - session.startedAt;
      const lagMs = Number(bufferedLagMs) || 0;

      if (needResync || (upTimeMs > 2800 && (lagMs > 2500 || session.pipeRttMs > 2400))) {
        const nextBitrate = needResync
          ? Math.max(320000, Math.round(session.bitrate * 0.7))
          : Math.max(320000, Math.round(session.bitrate * 0.75));
        console.warn(`[Relay] Viewer ${viewerSocketId} requested catch-up/resync (lag=${lagMs}ms, rtt=${session.pipeRttMs}ms). Snapping stream to live @ ${Math.round(nextBitrate / 1000)}kbps.`);
        this.scheduleMseGenerationRestart(viewerSocketId, nextBitrate, session.videoOnly);
        return;
      }

      if (lagMs < 550 && session.pipeRttMs < 400) {
        if (session.bitrate < 650000 && now - session.healthySince > 15000) {
          const recovered = Math.min(900000, Math.round(session.bitrate * 1.35));
          console.log(`[Relay] Network recovered for ${viewerSocketId}; upgrading MSE bitrate to ${Math.round(recovered / 1000)}kbps.`);
          this.scheduleMseGenerationRestart(viewerSocketId, recovered, session.videoOnly);
        }
      } else {
        session.healthySince = now;
      }
    }

    scheduleMseGenerationRestart(viewerSocketId, nextBitrate, videoOnly) {
      const session = this.mseRecorders.get(viewerSocketId);
      if (!session || session.disposed || session.restartTimer) return;
      const mime = session.mimeType;

      session.disposed = true;
      if (session.stallTimer) clearTimeout(session.stallTimer);
      try {
        if (session.rec && session.rec.state !== 'inactive') session.rec.stop();
      } catch (e) {}

      let attempts = 0;
      const waitDrainAndRestart = () => {
        if (!this.isBroadcasting || !this.localStream) {
          this.stopMseRecorderForViewer(viewerSocketId);
          return;
        }
        if (this.mseRecorders.get(viewerSocketId) !== session) return;

        const wsBuffered = this.getSocketBufferedAmount();
        if (wsBuffered > 98304 && attempts < 10) {
          attempts++;
          session.restartTimer = setTimeout(waitDrainAndRestart, 120);
          return;
        }

        session.restartTimer = null;
        this.mseRecorders.delete(viewerSocketId);
        this.startMseRelayForViewer(viewerSocketId, mime, videoOnly, nextBitrate);
      };

      session.restartTimer = setTimeout(waitDrainAndRestart, 180);
    }

    stopMseRecorderForViewer(viewerSocketId) {
      const session = this.mseRecorders.get(viewerSocketId);
      if (session) {
        session.disposed = true;
        this.mseRecorders.delete(viewerSocketId);
        if (session.stallTimer) clearTimeout(session.stallTimer);
        if (session.restartTimer) clearTimeout(session.restartTimer);
        if (typeof session.keepaliveCleanup === 'function') {
          try { session.keepaliveCleanup(); } catch (e) {}
        }
        session.sentTimestamps.clear();
        try {
          if (session.rec && session.rec.state !== 'inactive') session.rec.stop();
        } catch (e) {}
      }
    }

    stopAllMseRecorders() {
      for (const viewerId of Array.from(this.mseRecorders.keys())) {
        this.stopMseRecorderForViewer(viewerId);
      }
    }

    stopRelayForViewer(viewerSocketId) {
      this.stopMseRecorderForViewer(viewerSocketId);
      this.relayViewers.delete(viewerSocketId);
      if (this.relayViewers.size === 0) {
        this.stopRelayLoop();
      }
    }

    clearViewerTimers({ keepHealthWatchdog = false } = {}) {
      if (this.viewerOfferCheckTimer) {
        clearTimeout(this.viewerOfferCheckTimer);
        this.viewerOfferCheckTimer = null;
      }
      if (this.viewerRetryTimer) {
        clearTimeout(this.viewerRetryTimer);
        this.viewerRetryTimer = null;
      }
      if (this.viewerRelayFallbackTimer) {
        clearTimeout(this.viewerRelayFallbackTimer);
        this.viewerRelayFallbackTimer = null;
      }
      if (!keepHealthWatchdog && this.viewerHealthTimer) {
        clearInterval(this.viewerHealthTimer);
        this.viewerHealthTimer = null;
      }
      this.viewerDisconnectTicks = 0;
      for (const timer of this.p2pPromotionTimers.values()) {
        clearTimeout(timer);
      }
      this.p2pPromotionTimers.clear();
    }

    startViewerHealthWatchdog(sharerId) {
      if (this.viewerHealthTimer && typeof clearInterval === 'function') {
        clearInterval(this.viewerHealthTimer);
        this.viewerHealthTimer = null;
      }
      if (typeof setInterval !== 'function') return;
      this.viewerDisconnectTicks = 0;
      this.viewerHealthTimer = setInterval(() => {
        if (this.isBroadcasting || this.currentSharerSocketId !== sharerId) {
          clearInterval(this.viewerHealthTimer);
          this.viewerHealthTimer = null;
          return;
        }
        const pc = this.peerConnections.get(sharerId);
        if (this.hasRenderedRemoteVideo && !this.isRelayActive) {
          const broken = !pc || pc.iceConnectionState === 'failed' || pc.connectionState === 'failed' || pc.connectionState === 'closed';
          const disconnected = pc && pc.iceConnectionState === 'disconnected';
          if (disconnected) {
            this.viewerDisconnectTicks++;
          } else {
            this.viewerDisconnectTicks = 0;
          }
          if (broken || this.viewerDisconnectTicks >= 2) {
            console.warn('[WebRTC] Active P2P connection dropped; auto-recovering stream...');
            this.hasRenderedRemoteVideo = false;
            this.viewerDisconnectTicks = 0;
            this.requestOfferFromSharer(sharerId, { force: true });
            this.activateRelayFallback(sharerId);
          }
        }
      }, 2500);
    }

    /**
     * Called by UI once P2P WebRTC <video> decodes real frames
     */
    notifyVideoFrameReceived() {
      if (this.isBroadcasting) return;
      this.hasRenderedRemoteVideo = true;
      this.clearViewerTimers({ keepHealthWatchdog: true });
      if (this.onConnectionModeChange) {
        this.onConnectionModeChange('p2p');
      }

      if (this.isRelayActive && this.socket && this.currentSharerSocketId) {
        this.isRelayActive = false;
        this.socket.emit('screen:stop-relay', { sharerSocketId: this.currentSharerSocketId });
      }
    }

    activateRelayFallback(sharerId) {
      if (!this.socket || !sharerId || this.isBroadcasting) return;
      if (this.hasRenderedRemoteVideo || this.isRelayActive) return;

      const supportsMse = this.canUseMseRelay();
      console.warn(`[WebRTC] P2P video not connected from ${sharerId}. Activating ${supportsMse ? '30fps MSE' : 'JPEG'} relay...`);
      this.isRelayActive = true;
      if (this.onConnectionModeChange) {
        this.onConnectionModeChange('relay');
      }
      if (this.onRelayStatus) {
        this.onRelayStatus(this.currentSharerName || 'Presenter');
      }
      this.socket.emit('screen:request-relay', { sharerSocketId: sharerId, supportsMse });
    }

    /**
     * Give WebRTC P2P 4.5s to establish direct ICE (or trigger immediately on ICE failed)
     */
    ensureViewerStream(sharerInfo, { delayMs = 100 } = {}) {
      if (!this.socket || !sharerInfo || !sharerInfo.socketId) return;
      if (sharerInfo.socketId === this.socket.id) return;

      this.currentSharerSocketId = sharerInfo.socketId;
      this.currentSharerName = sharerInfo.userName || 'Presenter';
      this.hasRenderedRemoteVideo = false;
      this.isRelayActive = false;
      this.clearViewerTimers();
      if (this.onConnectionModeChange) {
        this.onConnectionModeChange('connecting');
      }

      const sharerId = sharerInfo.socketId;

      this.viewerOfferCheckTimer = setTimeout(() => {
        this.viewerOfferCheckTimer = null;
        if (this.currentSharerSocketId !== sharerId || this.isBroadcasting) return;

        const existingPc = this.peerConnections.get(sharerId);
        const alreadyNegotiating =
          existingPc &&
          existingPc.connectionState !== 'failed' &&
          existingPc.connectionState !== 'closed';

        if (!alreadyNegotiating) {
          this.requestOfferFromSharer(sharerId, { force: false });
        }
      }, delayMs);

      this.viewerRetryTimer = setTimeout(() => {
        this.viewerRetryTimer = null;
        if (this.currentSharerSocketId !== sharerId || this.isBroadcasting) return;
        if (this.hasRenderedRemoteVideo || this.isRelayActive) return;

        const pc = this.peerConnections.get(sharerId);
        if (!pc || pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed') {
          this.requestOfferFromSharer(sharerId, { force: true });
        }
      }, 1800);

      // Wait 4.5s so real WAN WebRTC P2P gets full chance to connect before activating MSE/JPEG relay
      this.viewerRelayFallbackTimer = setTimeout(() => {
        this.viewerRelayFallbackTimer = null;
        if (this.currentSharerSocketId !== sharerId || this.isBroadcasting) return;
        if (!this.hasRenderedRemoteVideo) {
          this.activateRelayFallback(sharerId);
        }
      }, 4500);

      this.startViewerHealthWatchdog(sharerId);
    }

    requestOfferFromSharer(sharerSocketId, { force = false } = {}) {
      if (!this.socket) return;
      const targetId = sharerSocketId || this.currentSharerSocketId;
      if (!targetId || targetId === this.socket.id) return;

      console.log(`[WebRTC] Emitting screen:request-offer to sharer: ${targetId} (force=${force})`);
      this.socket.emit('screen:request-offer', { sharerSocketId: targetId, force });
    }

    async startScreenShare(participantsOrGetter = []) {
      const check = this.canShareScreen();
      if (!check.supported) {
        if (check.isMobile) {
          throw new Error('MOBILE_NOT_SUPPORTED');
        }
        throw new Error('Screen sharing is not supported by your current browser.');
      }

      this.ensureHostAudioContext();

      try {
        let stream = null;
        const videoConstraints = {
          cursor: 'always',
          width: { ideal: 1920, max: 1920 },
          height: { ideal: 1080, max: 1080 },
          frameRate: { ideal: 30, max: 30 }
        };

        try {
          stream = await navigator.mediaDevices.getDisplayMedia({
            video: videoConstraints,
            audio: {
              echoCancellation: true,
              noiseSuppression: true
            }
          });
        } catch (audioErr) {
          if (audioErr && audioErr.name === 'NotAllowedError') {
            throw audioErr;
          }
          try {
            stream = await navigator.mediaDevices.getDisplayMedia({ video: videoConstraints });
          } catch (constraintErr) {
            if (constraintErr && constraintErr.name === 'NotAllowedError') {
              throw constraintErr;
            }
            stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
          }
        }

        await this.beginBroadcastStream(stream, participantsOrGetter, 'screen');
        return this.localStream;
      } catch (err) {
        if (err && err.name === 'NotAllowedError') {
          console.warn('[WebRTC] Screen share permission cancelled or denied by user.');
          throw new Error('PERMISSION_DENIED');
        }
        console.error('[WebRTC] getDisplayMedia error:', err);
        throw err;
      }
    }

    async startCameraShare(participantsOrGetter = [], facingMode = 'environment') {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        throw new Error('Camera streaming is not supported in this browser.');
      }

      try {
        let stream = null;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: facingMode },
              width: { ideal: 1280, max: 1920 },
              height: { ideal: 720, max: 1080 },
              frameRate: { ideal: 30, max: 30 }
            },
            audio: {
              echoCancellation: true,
              noiseSuppression: true
            }
          });
        } catch (audioErr) {
          if (audioErr && audioErr.name === 'NotAllowedError') {
            throw audioErr;
          }
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: facingMode } }
          });
        }

        this.currentFacingMode = facingMode;
        await this.beginBroadcastStream(stream, participantsOrGetter, 'camera');
        return this.localStream;
      } catch (err) {
        if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
          throw new Error('PERMISSION_DENIED');
        }
        console.error('[WebRTC] Camera broadcast error:', err);
        throw err;
      }
    }

    async switchCamera() {
      if (!this.isBroadcasting || this.broadcastMode !== 'camera' || !this.localStream) return;
      const nextFacing = this.currentFacingMode === 'environment' ? 'user' : 'environment';

      const newCamStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: nextFacing },
          width: { ideal: 1280, max: 1920 },
          height: { ideal: 720, max: 1080 },
          frameRate: { ideal: 30, max: 30 }
        }
      });

      const newVideoTrack = newCamStream.getVideoTracks()[0];
      if (!newVideoTrack) return;

      this.currentFacingMode = nextFacing;
      const oldVideoTrack = this.localStream.getVideoTracks()[0];

      for (const pc of this.peerConnections.values()) {
        const sender = pc.getSenders().find((s) => s.track && s.track.kind === 'video');
        if (sender && typeof sender.replaceTrack === 'function') {
          await sender.replaceTrack(newVideoTrack);
        }
      }

      if (oldVideoTrack) {
        this.localStream.removeTrack(oldVideoTrack);
        try { oldVideoTrack.stop(); } catch (e) {}
      }
      this.localStream.addTrack(newVideoTrack);

      if (this.relayVideoEl) {
        this.relayVideoEl.srcObject = this.localStream;
      }

      if (this.onStreamActive) {
        this.onStreamActive(this.localStream, { userName: 'You', mode: 'camera' }, true);
      }
    }

    /**
     * Stream a local <video> element directly to all room peers at smooth 30 FPS
     */
    async startMediaElementStream(videoEl, participantsOrGetter = []) {
      if (!videoEl) throw new Error('Video element missing');
      this.ensureHostAudioContext();
      const captureFn = videoEl.captureStream || videoEl.mozCaptureStream;
      if (typeof captureFn !== 'function') {
        throw new Error('Instant video stream capture is not supported in this browser. Use Fast Upload instead.');
      }

      const stream = captureFn.call(videoEl, 30);
      if (stream && stream.getVideoTracks().length === 0) {
        await new Promise((resolve) => {
          let checks = 0;
          const poll = () => {
            if (stream.getVideoTracks().length > 0 || checks >= 10) {
              resolve();
            } else {
              checks++;
              setTimeout(poll, 40);
            }
          };
          poll();
        });
      }

      if (!stream || stream.getVideoTracks().length === 0) {
        throw new Error('Could not capture video stream from this file format. Try Fast Upload instead.');
      }

      await this.beginBroadcastStream(stream, participantsOrGetter, 'media');
      return this.localStream;
    }

    cleanupMicMixer() {
      if (this.micMixCtx) {
        try { this.micMixCtx.close(); } catch (e) {}
        this.micMixCtx = null;
      }
    }

    stopMicrophoneTrack() {
      if (this.micStream) {
        this.micStream.getTracks().forEach((t) => {
          try { t.stop(); } catch (e) {}
        });
        this.micStream = null;
      }
    }

    async toggleMicrophone() {
      if (this.micEnabled) {
        this.micEnabled = false;
        this.stopMicrophoneTrack();
        this.cleanupMicMixer();
        if (this.isBroadcasting && this.localStream) {
          await this.syncBroadcastAudioTrack();
        }
        return false;
      }

      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        throw new Error('Microphone is not supported in this browser.');
      }

      try {
        this.micStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
          }
        });
      } catch (err) {
        if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
          throw new Error('PERMISSION_DENIED');
        }
        throw err;
      }

      this.micEnabled = true;
      if (this.isBroadcasting && this.localStream) {
        await this.syncBroadcastAudioTrack();
      }
      return true;
    }

    buildMixedAudioTrack() {
      const sysTracks = (this.rawAudioTracks || []).filter((t) => t && t.readyState === 'live');
      const micTracks = (this.micEnabled && this.micStream)
        ? this.micStream.getAudioTracks().filter((t) => t && t.readyState === 'live')
        : [];

      if (micTracks.length === 0) {
        return sysTracks[0] || null;
      }
      if (sysTracks.length === 0) {
        return micTracks[0];
      }

      const AudioCtx = (typeof window !== 'undefined') && (window.AudioContext || window.webkitAudioContext);
      if (!AudioCtx) {
        return micTracks[0];
      }

      this.cleanupMicMixer();
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      const dest = ctx.createMediaStreamDestination();
      const sysSrc = ctx.createMediaStreamSource(new MediaStream([sysTracks[0]]));
      const micSrc = ctx.createMediaStreamSource(new MediaStream([micTracks[0]]));
      sysSrc.connect(dest);
      micSrc.connect(dest);
      this.micMixCtx = ctx;
      return dest.stream.getAudioTracks()[0] || micTracks[0];
    }

    async syncBroadcastAudioTrack() {
      if (!this.isBroadcasting || !this.localStream) return;

      const targetTrack = this.buildMixedAudioTrack();
      const currentAudioTracks = this.localStream.getAudioTracks();
      const hadAudio = currentAudioTracks.length > 0;
      for (const oldT of currentAudioTracks) {
        if (oldT !== targetTrack) {
          this.localStream.removeTrack(oldT);
        }
      }
      if (targetTrack && !this.localStream.getAudioTracks().includes(targetTrack)) {
        this.localStream.addTrack(targetTrack);
      }

      // Update active WebRTC peer connections cleanly (renegotiate only if audio track was newly added)
      let needsRenegotiate = false;
      for (const [peerId, pc] of this.peerConnections.entries()) {
        const audioSender = pc.getSenders().find((s) => s.track && s.track.kind === 'audio');
        if (audioSender && typeof audioSender.replaceTrack === 'function') {
          await audioSender.replaceTrack(targetTrack).catch(() => {});
        } else if (targetTrack && !hadAudio) {
          needsRenegotiate = true;
        }
        if (needsRenegotiate) {
          this.createOfferForPeer(peerId, { force: true }).catch(() => {});
        }
      }

      // Restart active MSE recorders so they include/exclude live mixed audio cleanly
      for (const [viewerId, session] of this.mseRecorders.entries()) {
        if (!session.disposed) {
          this.scheduleMseGenerationRestart(viewerId, session.bitrate, !targetTrack);
        }
      }
    }

    async beginBroadcastStream(stream, participantsOrGetter, mode) {
      this.clearViewerTimers();
      this.hasRenderedRemoteVideo = false;
      this.isRelayActive = false;
      this.stopAllMseRecorders();
      this.stopRelayLoop();
      this.relayViewers.clear();
      this.closeAllConnections();
      this.cleanupMicMixer();

      this.rawAudioTracks = stream.getAudioTracks().slice();
      if (this.micEnabled) {
        const mixedAudio = this.buildMixedAudioTrack();
        for (const t of stream.getAudioTracks()) {
          if (t !== mixedAudio) stream.removeTrack(t);
        }
        if (mixedAudio && !stream.getAudioTracks().includes(mixedAudio)) {
          stream.addTrack(mixedAudio);
        }
      }

      this.localStream = stream;
      this.broadcastMode = mode;
      this.isBroadcasting = true;
      this.currentSharerSocketId = this.socket.id;
      this.currentSharerName = 'You';

      const videoTrack = this.localStream.getVideoTracks()[0];
      if (videoTrack) {
        try {
          if ('contentHint' in videoTrack) {
            videoTrack.contentHint = 'motion';
          }
        } catch (e) {}
        videoTrack.onended = () => {
          console.log('[WebRTC] Local media track ended.');
          this.stopScreenShare();
        };
      }

      this.socket.emit('screen:start');

      if (this.onStreamActive) {
        this.onStreamActive(this.localStream, { userName: 'You', mode }, true);
      }

      const latestParticipants = typeof participantsOrGetter === 'function'
        ? participantsOrGetter()
        : participantsOrGetter;

      if (Array.isArray(latestParticipants)) {
        const targets = latestParticipants.filter((p) => p && p.socketId && p.socketId !== this.socket.id);
        await Promise.all(targets.map((p) => this.createOfferForPeer(p.socketId)));
      }
    }

    stopScreenShare() {
      if (!this.isBroadcasting && !this.localStream) return;

      this.isBroadcasting = false;
      this.broadcastMode = null;
      this.currentSharerSocketId = null;
      this.currentSharerName = null;
      this.stopAllMseRecorders();
      this.stopRelayLoop();
      this.relayViewers.clear();
      this.closeAllConnections();
      this.cleanupMicMixer();

      if (this.rawAudioTracks && this.rawAudioTracks.length > 0) {
        this.rawAudioTracks.forEach((track) => {
          try { track.stop(); } catch (e) {}
        });
        this.rawAudioTracks = [];
      }

      if (this.localStream) {
        this.localStream.getTracks().forEach((track) => {
          try {
            track.stop();
          } catch (e) {}
        });
        this.localStream = null;
      }

      if (this.onBeforeStopMediaStream) {
        try { this.onBeforeStopMediaStream(); } catch (e) {}
      }

      if (this.socket) {
        this.socket.emit('screen:stop');
      }

      if (this.onStreamInactive) {
        this.onStreamInactive();
      }
    }

    reset() {
      this.micEnabled = false;
      this.stopMicrophoneTrack();
      this.cleanupMicMixer();
      if (this.isBroadcasting || this.localStream) {
        this.stopScreenShare();
      }
      if (this.isRelayActive && this.socket && this.currentSharerSocketId) {
        this.socket.emit('screen:stop-relay', { sharerSocketId: this.currentSharerSocketId });
      }
      this.clearViewerTimers();
      this.hasRenderedRemoteVideo = false;
      this.isRelayActive = false;
      this.stopAllMseRecorders();
      this.stopRelayLoop();
      this.relayViewers.clear();
      this.closeAllConnections();
      this.currentSharerSocketId = null;
      this.currentSharerName = null;
    }

    reconnectStream() {
      if (this.isBroadcasting || !this.currentSharerSocketId) return;
      this.hasRenderedRemoteVideo = false;
      if (this.isRelayActive && this.socket) {
        this.socket.emit('screen:stop-relay', { sharerSocketId: this.currentSharerSocketId });
      }
      this.isRelayActive = false;
      this.ensureViewerStream({ socketId: this.currentSharerSocketId, userName: this.currentSharerName }, { delayMs: 50 });
    }

    /**
     * JPEG Canvas Fallback (only for older browsers without WebM MSE) — NO synchronous getImageData GPU stall
     */
    startRelayLoop() {
      if (this.relayVideoEl || !this.localStream || typeof document === 'undefined') return;

      const videoEl = document.createElement('video');
      videoEl.muted = true;
      videoEl.playsInline = true;
      videoEl.autoplay = true;
      videoEl.srcObject = this.localStream;
      videoEl.play().catch(() => {});

      const canvasEl = document.createElement('canvas');
      this.relayVideoEl = videoEl;
      this.relayCanvasEl = canvasEl;
      this.lastRelayEncodeAt = 0;

      videoEl.onloadeddata = () => this.scheduleNextRelayTick(0);
    }

    scheduleNextRelayTick(delayMs = 45) {
      if (!this.isBroadcasting || !this.localStream || this.relayViewers.size === 0) {
        this.stopRelayLoop();
        return;
      }
      if (this.relayLoopTimer) return;

      this.relayLoopTimer = setTimeout(() => {
        this.relayLoopTimer = null;
        this.encodeAndSendRelayFrame();
      }, delayMs);
    }

    encodeAndSendRelayFrame() {
      if (!this.isBroadcasting || !this.localStream || this.relayViewers.size === 0) {
        this.stopRelayLoop();
        return;
      }

      const videoEl = this.relayVideoEl;
      const canvasEl = this.relayCanvasEl;
      if (!videoEl || !canvasEl) return;

      if (this.relayCapturing || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
        this.scheduleNextRelayTick(45);
        return;
      }

      const now = Date.now();
      let avgRtt = 0;
      for (const [, meta] of this.relayViewers.entries()) {
        avgRtt += meta.rttMs || 100;
      }
      avgRtt = avgRtt / Math.max(1, this.relayViewers.size);

      const maxInFlight = avgRtt < 100 ? 2 : 1;
      const readyViewers = [];
      for (const [viewerId, meta] of this.relayViewers.entries()) {
        meta.inFlightTimestamps = meta.inFlightTimestamps.filter((ts) => now - ts < 550);
        if (meta.inFlightTimestamps.length < maxInFlight) {
          readyViewers.push(viewerId);
        }
      }

      let maxW = 854;
      let quality = 0.55;
      let minGapMs = 45;
      if (avgRtt < 90) {
        maxW = 960;
        quality = 0.62;
        minGapMs = 36;
      } else if (avgRtt > 220) {
        maxW = 640;
        quality = 0.45;
        minGapMs = 75;
      }

      if (readyViewers.length === 0) {
        this.scheduleNextRelayTick(35);
        return;
      }

      const sinceLast = now - this.lastRelayEncodeAt;
      if (sinceLast < minGapMs) {
        this.scheduleNextRelayTick(minGapMs - sinceLast);
        return;
      }

      const scale = videoEl.videoWidth > maxW ? maxW / videoEl.videoWidth : 1;
      const targetW = Math.max(2, Math.round(videoEl.videoWidth * scale));
      const targetH = Math.max(2, Math.round(videoEl.videoHeight * scale));

      if (canvasEl.width !== targetW || canvasEl.height !== targetH) {
        canvasEl.width = targetW;
        canvasEl.height = targetH;
      }

      const ctx = canvasEl.getContext('2d', { alpha: false, desynchronized: true }) || canvasEl.getContext('2d');
      ctx.drawImage(videoEl, 0, 0, targetW, targetH);
      this.relayCapturing = true;
      this.lastRelayEncodeAt = now;

      const sendBlob = (blob) => {
        if (!blob || !this.isBroadcasting || !this.socket || this.relayViewers.size === 0) {
          this.relayCapturing = false;
          return;
        }
        blob.arrayBuffer().then((buffer) => {
          const sendTime = Date.now();
          for (const viewerId of readyViewers) {
            const entry = this.relayViewers.get(viewerId);
            if (entry) {
              entry.inFlightTimestamps.push(sendTime);
              this.socket.emit('screen:relay-frame', {
                targetSocketId: viewerId,
                width: targetW,
                height: targetH,
                mimeType: blob.type || 'image/jpeg',
                frame: buffer
              });
            }
          }
        }).catch(() => {}).finally(() => {
          this.relayCapturing = false;
          if (this.relayViewers.size > 0 && this.isBroadcasting) {
            const elapsed = Date.now() - this.lastRelayEncodeAt;
            this.scheduleNextRelayTick(Math.max(10, minGapMs - elapsed));
          }
        });
      };

      canvasEl.toBlob(sendBlob, 'image/jpeg', quality);
    }

    stopRelayLoop() {
      if (this.relayLoopTimer) {
        clearTimeout(this.relayLoopTimer);
        this.relayLoopTimer = null;
      }
      this.relayCapturing = false;
      if (this.relayVideoEl) {
        try {
          this.relayVideoEl.srcObject = null;
        } catch (e) {}
        this.relayVideoEl = null;
      }
      this.relayCanvasEl = null;
    }

    /**
     * Prefer Chrome/Edge's battle-tested VP8 screen-share codec first (and H264 next),
     * while deprioritizing heavy software AV1 so mixed viewer PCs never choke decoding.
     */
    preferLowLatencyVideoCodec(pc) {
      try {
        if (typeof RTCRtpSender === 'undefined' || typeof RTCRtpSender.getCapabilities !== 'function') return;
        const caps = RTCRtpSender.getCapabilities('video');
        if (!caps || !Array.isArray(caps.codecs)) return;

        const vp8 = [];
        const h264 = [];
        const rest = [];
        for (const codec of caps.codecs) {
          const mime = (codec.mimeType || '').toLowerCase();
          if (mime === 'video/vp8') {
            vp8.push(codec);
          } else if (mime === 'video/h264') {
            h264.push(codec);
          } else {
            rest.push(codec);
          }
        }
        const preferred = [...vp8, ...h264];
        if (preferred.length === 0) return;

        for (const transceiver of pc.getTransceivers()) {
          if (transceiver.sender && transceiver.sender.track && transceiver.sender.track.kind === 'video') {
            if (typeof transceiver.setCodecPreferences === 'function') {
              transceiver.setCodecPreferences([...preferred, ...rest]);
            }
          }
        }
      } catch (e) {}
    }

    async createOfferForPeer(targetSocketId, { force = false } = {}) {
      if (!this.isBroadcasting || !this.localStream || !targetSocketId) return;

      if (this.pendingOffers.has(targetSocketId) && !force) {
        console.log(`[WebRTC] Offer creation already in flight for ${targetSocketId}; skipping duplicate.`);
        return;
      }

      const existingPc = this.peerConnections.get(targetSocketId);
      if (
        !force &&
        existingPc &&
        existingPc.connectionState !== 'failed' &&
        existingPc.connectionState !== 'closed' &&
        existingPc.iceConnectionState !== 'failed'
      ) {
        console.log(`[WebRTC] Active/pending connection already exists for ${targetSocketId} (${existingPc.connectionState}); skipping duplicate offer.`);
        return;
      }

      this.pendingOffers.add(targetSocketId);
      try {
        await this.loadIceConfig();
        if (!this.isBroadcasting || !this.localStream) return;
        const pc = this.createPeerConnection(targetSocketId);
        const peerCount = Math.max(1, this.peerConnections.size);
        const targetBitrate = Math.max(850000, Math.floor(2000000 / peerCount));

        this.localStream.getTracks().forEach((track) => {
          const sender = pc.addTrack(track, this.localStream);
          if (track.kind === 'video' && sender && typeof sender.getParameters === 'function' && typeof sender.setParameters === 'function') {
            try {
              const params = sender.getParameters();
              params.degradationPreference = 'maintain-framerate';
              if (!params.encodings || params.encodings.length === 0) {
                params.encodings = [{}];
              }
              params.encodings[0].maxBitrate = targetBitrate;
              params.encodings[0].maxFramerate = 30;
              sender.setParameters(params).catch(() => {});
            } catch (e) {}
          }
        });

        this.preferLowLatencyVideoCodec(pc);

        const offer = await pc.createOffer();
        if (this.peerConnections.get(targetSocketId) !== pc) return;

        await pc.setLocalDescription(offer);
        if (this.peerConnections.get(targetSocketId) !== pc) return;

        this.socket.emit('screen:signal', {
          targetSocketId,
          signalData: {
            type: 'offer',
            sdp: pc.localDescription.sdp
          }
        });
        console.log(`[WebRTC] Sent offer to viewer: ${targetSocketId}`);
      } catch (err) {
        console.error(`[WebRTC] Error creating offer for peer ${targetSocketId}:`, err);
      } finally {
        this.pendingOffers.delete(targetSocketId);
      }
    }

    createPeerConnection(targetSocketId) {
      if (this.peerConnections.has(targetSocketId)) {
        try {
          this.peerConnections.get(targetSocketId).close();
        } catch (e) {}
        this.peerConnections.delete(targetSocketId);
        this.candidateQueues.delete(targetSocketId);
      }

      const pc = new RTCPeerConnection(this.rtcConfig);
      this.peerConnections.set(targetSocketId, pc);

      pc.onicecandidate = (event) => {
        if (this.peerConnections.get(targetSocketId) !== pc) return;
        if (event.candidate) {
          const candidateData = event.candidate.toJSON ? event.candidate.toJSON() : event.candidate;
          this.socket.emit('screen:signal', {
            targetSocketId,
            signalData: {
              type: 'candidate',
              candidate: candidateData
            }
          });
        }
      };

      pc.ontrack = (event) => {
        if (this.peerConnections.get(targetSocketId) !== pc) return;
        console.log(`[WebRTC] Received remote track (${event.track.kind}) from: ${targetSocketId}`);

        if (event.receiver) {
          try {
            // Keep a modest 50ms jitter buffer so real-world WAN packet variance doesn't stutter frames
            if ('playoutDelayHint' in event.receiver) {
              event.receiver.playoutDelayHint = 0.05;
            }
          } catch (e) {}
        }

        if (!this.remoteStream) {
          this.remoteStream = new MediaStream();
        }

        const existingTracks = this.remoteStream.getTracks().filter((t) => t.kind === event.track.kind);
        existingTracks.forEach((oldTrack) => {
          if (oldTrack.id !== event.track.id) {
            this.remoteStream.removeTrack(oldTrack);
          }
        });

        if (!this.remoteStream.getTracks().some((t) => t.id === event.track.id)) {
          this.remoteStream.addTrack(event.track);
        }

        const notifyActive = () => {
          if (this.peerConnections.get(targetSocketId) !== pc) return;
          if (!this.remoteStream || this.remoteStream.getVideoTracks().length === 0) return;
          if (this.onStreamActive) {
            this.onStreamActive(
              this.remoteStream,
              { userName: this.currentSharerName || 'Presenter' },
              false,
              { trackKind: event.track.kind }
            );
          }
        };

        event.track.onunmute = () => {
          notifyActive();
        };

        event.track.onended = () => {
          console.log(`[WebRTC] Remote track ended (${event.track.kind})`);
        };

        notifyActive();
      };

      pc.oniceconnectionstatechange = () => {
        if (this.peerConnections.get(targetSocketId) !== pc) return;
        console.log(`[WebRTC] Peer ${targetSocketId} ICE connection state: ${pc.iceConnectionState}`);
        if (pc.iceConnectionState === 'failed') {
          console.warn(`[WebRTC] ICE connection failed with ${targetSocketId}.`);
          if (!this.isBroadcasting && this.currentSharerSocketId === targetSocketId && !this.hasRenderedRemoteVideo) {
            this.activateRelayFallback(targetSocketId);
          }
        } else if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
          if (!this.isBroadcasting && this.currentSharerSocketId === targetSocketId && this.isRelayActive && !this.hasRenderedRemoteVideo) {
            this.verifyP2PAndPromote(targetSocketId, pc);
          }
        }
      };

      pc.onconnectionstatechange = () => {
        if (this.peerConnections.get(targetSocketId) !== pc) return;
        console.log(`[WebRTC] Peer ${targetSocketId} connection state: ${pc.connectionState}`);
        if (pc.connectionState === 'failed') {
          this.peerConnections.delete(targetSocketId);
          if (!this.isBroadcasting && this.currentSharerSocketId === targetSocketId && !this.hasRenderedRemoteVideo) {
            this.activateRelayFallback(targetSocketId);
          }
        } else if (pc.connectionState === 'connected') {
          if (!this.isBroadcasting && this.currentSharerSocketId === targetSocketId && this.isRelayActive && !this.hasRenderedRemoteVideo) {
            this.verifyP2PAndPromote(targetSocketId, pc);
          }
        } else if (pc.connectionState === 'closed') {
          this.peerConnections.delete(targetSocketId);
        }
      };

      return pc;
    }

    verifyP2PAndPromote(sharerSocketId, pc) {
      if (this.isBroadcasting || this.hasRenderedRemoteVideo || !this.isRelayActive) return;
      if (this.p2pPromotionTimers.has(sharerSocketId)) return;
      if (typeof pc.getStats !== 'function') return;

      let checks = 0;
      let prevBytes = 0;
      const poll = async () => {
        this.p2pPromotionTimers.delete(sharerSocketId);
        if (this.isBroadcasting || this.hasRenderedRemoteVideo || !this.isRelayActive) return;
        if (this.peerConnections.get(sharerSocketId) !== pc || this.currentSharerSocketId !== sharerSocketId) return;

        try {
          const stats = await pc.getStats();
          let hasFrames = false;
          let bytesNow = 0;
          stats.forEach((report) => {
            if (report.type === 'inbound-rtp' && (report.kind === 'video' || report.mediaType === 'video')) {
              if (report.bytesReceived) bytesNow += report.bytesReceived;
              if (report.framesDecoded && report.framesDecoded > 0) {
                hasFrames = true;
              }
            }
          });

          const flowing = hasFrames || (prevBytes > 0 && bytesNow - prevBytes >= 2048);
          prevBytes = bytesNow;

          if (flowing && pc.connectionState === 'connected' && this.remoteStream && this.remoteStream.getVideoTracks().length > 0 && this.onStreamActive) {
            console.log(`[WebRTC] Late P2P stream active from ${sharerSocketId}; upgrading from relay to direct P2P HD!`);
            this.onStreamActive(
              this.remoteStream,
              { userName: this.currentSharerName || 'Presenter' },
              false,
              { trackKind: 'video', forceRebind: true }
            );
            return;
          }
        } catch (e) {}

        checks++;
        if (checks < 10) {
          this.p2pPromotionTimers.set(sharerSocketId, setTimeout(poll, 450));
        }
      };

      this.p2pPromotionTimers.set(sharerSocketId, setTimeout(poll, 250));
    }

    async handleIncomingSignal(fromSocketId, signalData) {
      if (!signalData || !fromSocketId) return;

      let pc = this.peerConnections.get(fromSocketId);

      if (signalData.type === 'offer') {
        console.log(`[WebRTC] Received offer from ${fromSocketId}. Preparing answer...`);

        if (this.remoteStream) {
          this.remoteStream.getTracks().forEach((track) => {
            try {
              track.stop();
            } catch (e) {}
          });
          this.remoteStream = null;
        }

        await this.loadIceConfig();
        pc = this.createPeerConnection(fromSocketId);

        const sdpString = typeof signalData.sdp === 'string' ? signalData.sdp : (signalData.sdp?.sdp || '');
        await pc.setRemoteDescription(new RTCSessionDescription({
          type: 'offer',
          sdp: sdpString
        }));
        if (this.peerConnections.get(fromSocketId) !== pc) return;

        await this.drainCandidateQueue(fromSocketId, pc);
        if (this.peerConnections.get(fromSocketId) !== pc) return;

        const answer = await pc.createAnswer();
        if (this.peerConnections.get(fromSocketId) !== pc) return;

        await pc.setLocalDescription(answer);
        if (this.peerConnections.get(fromSocketId) !== pc) return;

        this.socket.emit('screen:signal', {
          targetSocketId: fromSocketId,
          signalData: {
            type: 'answer',
            sdp: pc.localDescription.sdp
          }
        });
        console.log(`[WebRTC] Sent answer to presenter: ${fromSocketId}`);

      } else if (signalData.type === 'answer') {
        if (pc && pc.signalingState === 'have-local-offer') {
          console.log(`[WebRTC] Received answer from ${fromSocketId}. Finalizing connection...`);
          const sdpString = typeof signalData.sdp === 'string' ? signalData.sdp : (signalData.sdp?.sdp || '');
          await pc.setRemoteDescription(new RTCSessionDescription({
            type: 'answer',
            sdp: sdpString
          }));
          if (this.peerConnections.get(fromSocketId) !== pc) return;

          await this.drainCandidateQueue(fromSocketId, pc);
        }

      } else if (signalData.type === 'candidate') {
        const candidateData = signalData.candidate;
        if (!candidateData) return;

        if (pc && pc.remoteDescription && pc.remoteDescription.type) {
          try {
            await pc.addIceCandidate(new RTCIceCandidate(candidateData));
          } catch (err) {
            console.warn('[WebRTC] Failed to add ICE candidate directly:', err);
          }
        } else {
          if (!this.candidateQueues.has(fromSocketId)) {
            this.candidateQueues.set(fromSocketId, []);
          }
          this.candidateQueues.get(fromSocketId).push(candidateData);
        }
      }
    }

    async drainCandidateQueue(socketId, pc) {
      const queue = this.candidateQueues.get(socketId);
      if (queue && queue.length > 0) {
        console.log(`[WebRTC] Draining ${queue.length} queued ICE candidate(s) for ${socketId}`);
        while (queue.length > 0) {
          if (this.peerConnections.get(socketId) !== pc) break;
          const candidateData = queue.shift();
          try {
            await pc.addIceCandidate(new RTCIceCandidate(candidateData));
          } catch (err) {
            console.warn('[WebRTC] Error adding queued ICE candidate:', err);
          }
        }
      }
      this.candidateQueues.delete(socketId);
    }

    cleanupPeer(socketId) {
      if (this.p2pPromotionTimers.has(socketId)) {
        clearTimeout(this.p2pPromotionTimers.get(socketId));
        this.p2pPromotionTimers.delete(socketId);
      }
      if (this.peerConnections.has(socketId)) {
        try {
          this.peerConnections.get(socketId).close();
        } catch (e) {}
        this.peerConnections.delete(socketId);
      }
      this.candidateQueues.delete(socketId);
      this.pendingOffers.delete(socketId);
      this.signalQueues.delete(socketId);
    }

    closeAllConnections() {
      for (const [, pc] of this.peerConnections.entries()) {
        try {
          pc.close();
        } catch (e) {}
      }
      this.peerConnections.clear();
      this.candidateQueues.clear();
      this.pendingOffers.clear();
      this.signalQueues.clear();

      if (this.remoteStream) {
        this.remoteStream.getTracks().forEach((track) => {
          try {
            track.stop();
          } catch (e) {}
        });
        this.remoteStream = null;
      }
    }
  }

  window.ScreenShareManager = new ScreenShareManager();
  window.ScreenShareManager.loadIceConfig();
})(window);
