/**
 * WebRTC Module: Ultra-Low-Latency Screen Sharing, Instant Movie Stream & Pipelined Relay
 * Features:
 * - Fast 2-STUN ICE gathering + optional TURN from /api/ice-config
 * - Parallel offer dispatch to all room viewers simultaneously
 * - Low-latency VP8/H264 codec preference & playoutDelayHint = 0 on receivers
 * - 2s fast fallback to pipelined libjpeg-turbo adaptive relay (window = 2) when NAT blocks P2P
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
      this.localStream = null;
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

      // Presenter pipelined RTT-adaptive relay state
      this.relayViewers = new Map(); // viewerSocketId -> { inFlightTimestamps: number[], rttMs: number }
      this.relayLoopTimer = null;
      this.relayCapturing = false;
      this.relayVideoEl = null;
      this.relayCanvasEl = null;
      this.lastRelayEncodeAt = 0;

      // Callbacks
      this.onStreamActive = null; // callback(stream, sharerInfo, isLocal, meta)
      this.onStreamInactive = null; // callback()
      this.onRelayFrame = null; // callback({ width, height, mimeType, frame, sharerName })
      this.onRelayStatus = null; // callback(sharerName)
      this.onConnectionModeChange = null; // callback('p2p' | 'relay' | 'connecting')
      this.onBeforeStopMediaStream = null;
      this.onError = null; // callback(errorMsg)
    }

    init(socket, { onStreamActive, onStreamInactive, onRelayFrame, onRelayStatus, onConnectionModeChange, onError }) {
      this.onStreamActive = onStreamActive;
      this.onStreamInactive = onStreamInactive;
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
      if (this.iceConfigLoaded) return;
      this.iceConfigLoaded = true;
      try {
        const res = await fetch('/api/ice-config');
        if (!res.ok) return;
        const data = await res.json();
        if (data && Array.isArray(data.iceServers) && data.iceServers.length > 0) {
          this.rtcConfig = {
            ...DEFAULT_RTC_CONFIG,
            iceServers: data.iceServers
          };
        }
      } catch (err) {
        // Silently fall back to default STUN configuration
      }
    }

    /**
     * Check browser screen sharing and camera broadcast capabilities.
     */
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
          this.ensureViewerStream(sharerInfo, { delayMs: 120 });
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
        this.relayViewers.delete(socketId);
        if (this.relayViewers.size === 0) {
          this.stopRelayLoop();
        }
        this.cleanupPeer(socketId);
      };

      const onRelayRequested = ({ viewerSocketId, viewerName }) => {
        if (!this.isBroadcasting || !this.localStream || !viewerSocketId || viewerSocketId === this.socket.id) return;
        console.log(`[Relay] Enabling pipelined JPEG relay for viewer ${viewerName || viewerSocketId}`);
        this.relayViewers.set(viewerSocketId, { inFlightTimestamps: [], rttMs: 90 });
        this.startRelayLoop();
        this.scheduleNextRelayTick(0);
      };

      const onRelayStopped = ({ viewerSocketId }) => {
        if (!viewerSocketId) return;
        this.relayViewers.delete(viewerSocketId);
        if (this.relayViewers.size === 0) {
          this.stopRelayLoop();
        }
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
        'screen:relay-frame': onRelayFrame
      };

      for (const [event, handler] of Object.entries(this.boundListeners)) {
        this.socket.on(event, handler);
      }
    }

    clearViewerTimers() {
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
    }

    /**
     * Called by UI once <video> actually decodes non-zero dimensions on viewer side
     */
    notifyVideoFrameReceived() {
      if (this.isBroadcasting) return;
      this.hasRenderedRemoteVideo = true;
      this.clearViewerTimers();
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

      console.warn(`[WebRTC] P2P video not received from ${sharerId}. Switching to pipelined relay fallback...`);
      this.isRelayActive = true;
      if (this.onConnectionModeChange) {
        this.onConnectionModeChange('relay');
      }
      if (this.onRelayStatus) {
        this.onRelayStatus(this.currentSharerName || 'Presenter');
      }
      this.socket.emit('screen:request-relay', { sharerSocketId: sharerId });
    }

    /**
     * Ensures viewer receives video instantaneously via P2P or falls back in 2s if P2P ICE is blocked
     */
    ensureViewerStream(sharerInfo, { delayMs = 120 } = {}) {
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
      }, 1000);

      // Fast 2s fallback so viewers start seeing screen almost immediately even behind symmetric NAT
      this.viewerRelayFallbackTimer = setTimeout(() => {
        this.viewerRelayFallbackTimer = null;
        if (this.currentSharerSocketId !== sharerId || this.isBroadcasting) return;
        if (!this.hasRenderedRemoteVideo) {
          this.activateRelayFallback(sharerId);
        }
      }, 2000);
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

      try {
        let stream = null;
        const videoConstraints = {
          cursor: 'always',
          width: { max: 1280 },
          height: { max: 720 },
          frameRate: { ideal: 24, max: 30 }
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
     * Stream a local <video> element directly to all room peers at smooth 25 FPS cap
     */
    async startMediaElementStream(videoEl, participantsOrGetter = []) {
      if (!videoEl) throw new Error('Video element missing');
      const captureFn = videoEl.captureStream || videoEl.mozCaptureStream;
      if (typeof captureFn !== 'function') {
        throw new Error('Instant video stream capture is not supported in this browser. Use Fast Upload instead.');
      }

      // Cap capture to 24 FPS to prevent encoder bufferbloat and frame lag on high-FPS movies
      const stream = captureFn.call(videoEl, 24);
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

    async beginBroadcastStream(stream, participantsOrGetter, mode) {
      this.clearViewerTimers();
      this.hasRenderedRemoteVideo = false;
      this.isRelayActive = false;
      this.stopRelayLoop();
      this.relayViewers.clear();
      this.closeAllConnections();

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

      // Dispatch offers to all participants IN PARALLEL for instant multi-viewer start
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
      this.stopRelayLoop();
      this.relayViewers.clear();
      this.closeAllConnections();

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
      if (this.isBroadcasting || this.localStream) {
        this.stopScreenShare();
      }
      if (this.isRelayActive && this.socket && this.currentSharerSocketId) {
        this.socket.emit('screen:stop-relay', { sharerSocketId: this.currentSharerSocketId });
      }
      this.clearViewerTimers();
      this.hasRenderedRemoteVideo = false;
      this.isRelayActive = false;
      this.stopRelayLoop();
      this.relayViewers.clear();
      this.closeAllConnections();
      this.currentSharerSocketId = null;
      this.currentSharerName = null;
    }

    /**
     * Presenter-side pipelined RTT-adaptive JPEG relay loop (window = 2 in-flight frames)
     * Uses SIMD libjpeg-turbo (~5ms encode) instead of slow software WebP (~40ms encode).
     */
    reconnectStream() {
      if (this.isBroadcasting || !this.currentSharerSocketId) return;
      this.hasRenderedRemoteVideo = false;
      if (this.isRelayActive && this.socket) {
        this.socket.emit('screen:stop-relay', { sharerSocketId: this.currentSharerSocketId });
      }
      this.isRelayActive = false;
      this.ensureViewerStream({ socketId: this.currentSharerSocketId, userName: this.currentSharerName }, { delayMs: 50 });
    }

    startRelayLoop() {
      if (this.relayVideoEl || !this.localStream || typeof document === 'undefined') return;

      const videoEl = document.createElement('video');
      videoEl.muted = true;
      videoEl.playsInline = true;
      videoEl.autoplay = true;
      videoEl.srcObject = this.localStream;
      videoEl.play().catch(() => {});

      const canvasEl = document.createElement('canvas');
      const probeCanvas = document.createElement('canvas');
      probeCanvas.width = 16;
      probeCanvas.height = 9;
      this.relayVideoEl = videoEl;
      this.relayCanvasEl = canvasEl;
      this.relayProbeCanvas = probeCanvas;
      this.lastRelayProbeSig = null;
      this.lastRelaySentAt = 0;
      this.lastRelayEncodeAt = 0;

      videoEl.onloadeddata = () => this.scheduleNextRelayTick(0);
    }

    scheduleNextRelayTick(delayMs = 40) {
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
        avgRtt += meta.rttMs || 120;
      }
      avgRtt = avgRtt / Math.max(1, this.relayViewers.size);

      // Keep 1 frame in-flight over WAN/Render to eliminate TCP bufferbloat lag; 2 only on fast LAN
      const maxInFlight = avgRtt < 75 ? 2 : 1;
      const readyViewers = [];
      for (const [viewerId, meta] of this.relayViewers.entries()) {
        meta.inFlightTimestamps = meta.inFlightTimestamps.filter((ts) => now - ts < 550);
        if (meta.inFlightTimestamps.length < maxInFlight) {
          readyViewers.push(viewerId);
        }
      }

      // Lean adaptive resolution & JPEG quality tuned for smooth motion on mobile & Render
      let maxW = 720;
      let quality = 0.48;
      let minGapMs = 62; // ~16 FPS smooth without saturating Render/4G
      if (avgRtt < 80) {
        maxW = 854;
        quality = 0.56;
        minGapMs = 48; // ~20 FPS on fast links
      } else if (avgRtt > 200) {
        maxW = 560;
        quality = 0.40;
        minGapMs = 95; // ~10 FPS on high-latency links
      }

      if (readyViewers.length === 0) {
        this.scheduleNextRelayTick(40);
        return;
      }

      const sinceLast = now - this.lastRelayEncodeAt;
      if (sinceLast < minGapMs) {
        this.scheduleNextRelayTick(minGapMs - sinceLast);
        return;
      }

      // Skip encoding identical static frames (saves ~70% bandwidth when paused/reading)
      if (this.relayProbeCanvas && now - (this.lastRelaySentAt || 0) < 750) {
        try {
          const pCtx = this.relayProbeCanvas.getContext('2d', { willReadFrequently: true });
          pCtx.drawImage(videoEl, 0, 0, 16, 9);
          const pData = pCtx.getImageData(0, 0, 16, 9).data;
          let diff = 0;
          if (this.lastRelayProbeSig) {
            for (let i = 0; i < pData.length; i += 12) {
              diff += Math.abs(pData[i] - this.lastRelayProbeSig[i]) + Math.abs(pData[i + 1] - this.lastRelayProbeSig[i + 1]);
              if (diff > 32) break;
            }
            if (diff <= 32) {
              this.scheduleNextRelayTick(65);
              return;
            }
          }
          this.lastRelayProbeSig = new Uint8Array(pData);
        } catch (e) {}
      }

      this.lastRelaySentAt = now;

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
      this.relayProbeCanvas = null;
      this.lastRelayProbeSig = null;
    }

    /**
     * Prefer hardware-friendly low-latency codecs (VP8 / H264) over slow software AV1/VP9
     */
    preferLowLatencyVideoCodec(pc) {
      try {
        if (typeof RTCRtpSender === 'undefined' || typeof RTCRtpSender.getCapabilities !== 'function') return;
        const caps = RTCRtpSender.getCapabilities('video');
        if (!caps || !Array.isArray(caps.codecs)) return;

        const preferred = [];
        const rest = [];
        for (const codec of caps.codecs) {
          const mime = (codec.mimeType || '').toLowerCase();
          if (mime === 'video/vp8' || mime === 'video/h264') {
            preferred.push(codec);
          } else {
            rest.push(codec);
          }
        }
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
        const pc = this.createPeerConnection(targetSocketId);

        this.localStream.getTracks().forEach((track) => {
          const sender = pc.addTrack(track, this.localStream);
          if (track.kind === 'video' && sender && typeof sender.getParameters === 'function' && typeof sender.setParameters === 'function') {
            try {
              const params = sender.getParameters();
              params.degradationPreference = 'maintain-framerate';
              if (!params.encodings || params.encodings.length === 0) {
                params.encodings = [{}];
              }
              params.encodings[0].maxBitrate = 1800000;
              params.encodings[0].maxFramerate = 24;
              if (this.broadcastMode === 'media') {
                // Keep movie streams smooth without choking mobile/broadband upload links
                params.encodings[0].maxBitrate = 1400000;
              }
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

        // Minimize WebRTC receiver jitter buffer for instant low-latency playback
        if (event.receiver) {
          try {
            if ('playoutDelayHint' in event.receiver) {
              event.receiver.playoutDelayHint = 0;
            }
            if ('jitterBufferTarget' in event.receiver) {
              event.receiver.jitterBufferTarget = 0;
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
        } else if (pc.connectionState === 'closed') {
          this.peerConnections.delete(targetSocketId);
        }
      };

      return pc;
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
})(window);
