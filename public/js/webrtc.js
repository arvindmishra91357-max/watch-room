/**
 * WebRTC Module: Low-Latency Screen Sharing, Mobile Broadcast & Adaptive Relay
 * Handles screen capture, mobile camera fallback, per-peer serialized signaling,
 * sender bitrate/framerate tuning, STUN/TURN ICE config, and RTT-adaptive Socket.IO
 * relay fallback when P2P ICE is blocked by symmetric NAT/firewalls.
 */

(function (window) {
  'use strict';

  const DEFAULT_RTC_CONFIG = {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' },
      { urls: 'stun:stun3.l.google.com:19302' },
      { urls: 'stun:stun4.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'stun:global.stun.twilio.com:3478' }
    ],
    iceCandidatePoolSize: 10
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
      this.broadcastMode = null; // 'screen' | 'camera' | null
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

      // Presenter RTT-adaptive relay state (active only for viewers whose P2P ICE fails/stalls)
      this.relayViewers = new Map(); // viewerSocketId -> { inFlightUntil, lastSentAt, rttMs }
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
      this.onError = null; // callback(errorMsg)
    }

    init(socket, { onStreamActive, onStreamInactive, onRelayFrame, onRelayStatus, onError }) {
      this.onStreamActive = onStreamActive;
      this.onStreamInactive = onStreamInactive;
      this.onRelayFrame = onRelayFrame;
      this.onRelayStatus = onRelayStatus;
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
     * Does not artificially block mobile if the mobile browser exposes getDisplayMedia.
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
          this.ensureViewerStream(sharerInfo, { delayMs: 250 });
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
        console.log(`[Relay] Enabling adaptive stream relay for viewer ${viewerName || viewerSocketId}`);
        this.relayViewers.set(viewerSocketId, { inFlightUntil: 0, lastSentAt: 0, rttMs: 120 });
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
          if (entry.lastSentAt > 0) {
            const sample = Math.max(10, Math.min(2000, now - entry.lastSentAt));
            entry.rttMs = Math.round(entry.rttMs * 0.65 + sample * 0.35);
          }
          entry.inFlightUntil = 0;
          this.scheduleNextRelayTick(0);
        }
      };

      const onRelayFrame = (payload) => {
        if (!payload || !payload.frame) return;
        if (payload.fromSocketId !== this.currentSharerSocketId) return;
        if (this.hasRenderedRemoteVideo) return;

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

      if (this.isRelayActive && this.socket && this.currentSharerSocketId) {
        this.isRelayActive = false;
        this.socket.emit('screen:stop-relay', { sharerSocketId: this.currentSharerSocketId });
      }
    }

    activateRelayFallback(sharerId) {
      if (!this.socket || !sharerId || this.isBroadcasting) return;
      if (this.hasRenderedRemoteVideo || this.isRelayActive) return;

      console.warn(`[WebRTC] P2P video not received from ${sharerId}. Switching to low-latency relay fallback...`);
      this.isRelayActive = true;
      if (this.onRelayStatus) {
        this.onRelayStatus(this.currentSharerName || 'Presenter');
      }
      this.socket.emit('screen:request-relay', { sharerSocketId: sharerId });
    }

    /**
     * Ensures viewer receives video quickly and falls back to relay within 3s if P2P ICE stalls
     */
    ensureViewerStream(sharerInfo, { delayMs = 200 } = {}) {
      if (!this.socket || !sharerInfo || !sharerInfo.socketId) return;
      if (sharerInfo.socketId === this.socket.id) return;

      this.currentSharerSocketId = sharerInfo.socketId;
      this.currentSharerName = sharerInfo.userName || 'Presenter';
      this.hasRenderedRemoteVideo = false;
      this.isRelayActive = false;
      this.clearViewerTimers();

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
      }, 1500);

      // Faster 3s relay fallback so viewers don't wait 6s staring at a loading screen
      this.viewerRelayFallbackTimer = setTimeout(() => {
        this.viewerRelayFallbackTimer = null;
        if (this.currentSharerSocketId !== sharerId || this.isBroadcasting) return;
        if (!this.hasRenderedRemoteVideo) {
          this.activateRelayFallback(sharerId);
        }
      }, 3000);
    }

    requestOfferFromSharer(sharerSocketId, { force = false } = {}) {
      if (!this.socket) return;
      const targetId = sharerSocketId || this.currentSharerSocketId;
      if (!targetId || targetId === this.socket.id) return;

      console.log(`[WebRTC] Emitting screen:request-offer to sharer: ${targetId} (force=${force})`);
      this.socket.emit('screen:request-offer', { sharerSocketId: targetId, force });
    }

    /**
     * Capture screen media immediately (without awaiting network calls before getDisplayMedia)
     * and broadcast to all room members.
     */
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
          width: { max: 1920 },
          height: { max: 1080 },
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

    /**
     * Mobile-friendly live camera + mic broadcast (supports front/rear camera switching)
     */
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

    /**
     * Switch front/back camera while broadcasting in camera mode
     */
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

      // Replace track on every active peer connection seamlessly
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
     * Stream a local <video> element directly to all room peers without uploading the file
     */
    async startMediaElementStream(videoEl, participantsOrGetter = []) {
      if (!videoEl) throw new Error('Video element missing');
      const captureFn = videoEl.captureStream || videoEl.mozCaptureStream;
      if (typeof captureFn !== 'function') {
        throw new Error('Instant video stream capture is not supported in this browser. Use Fast Upload instead.');
      }

      const stream = captureFn.call(videoEl);
      // Wait briefly if tracks populate on the next frame after play()
      if (stream && stream.getVideoTracks().length === 0) {
        await new Promise((resolve) => {
          let checks = 0;
          const poll = () => {
            if (stream.getVideoTracks().length > 0 || checks >= 10) {
              resolve();
            } else {
              checks++;
              setTimeout(poll, 50);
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

      if (Array.isArray(latestParticipants)) {
        for (const p of latestParticipants) {
          if (p && p.socketId && p.socketId !== this.socket.id) {
            await this.createOfferForPeer(p.socketId);
          }
        }
      }
    }

    /**
     * Stop screen/camera sharing, close peers, and notify room
     */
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

    /**
     * Full reset when leaving a room
     */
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
     * Presenter-side RTT-adaptive canvas frame relay loop (ack-driven, zero buffer queue)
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

    scheduleNextRelayTick(delayMs = 55) {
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
        this.scheduleNextRelayTick(60);
        return;
      }

      const now = Date.now();
      const readyViewers = [];
      let avgRtt = 0;
      for (const [viewerId, meta] of this.relayViewers.entries()) {
        if (now >= meta.inFlightUntil) {
          readyViewers.push(viewerId);
        }
        avgRtt += meta.rttMs || 120;
      }
      avgRtt = avgRtt / Math.max(1, this.relayViewers.size);

      // Adaptive FPS & resolution based on live measured RTT
      let maxW = 960;
      let quality = 0.56;
      let minGapMs = 60;
      if (avgRtt < 110) {
        maxW = 1152;
        quality = 0.62;
        minGapMs = 50; // ~18-20 FPS on fast connections
      } else if (avgRtt > 250) {
        maxW = 680;
        quality = 0.44;
        minGapMs = 110; // ~9 FPS on high-latency links to avoid lag spikes
      }

      if (readyViewers.length === 0) {
        this.scheduleNextRelayTick(80);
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

      const ctx = canvasEl.getContext('2d');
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
              entry.lastSentAt = sendTime;
              entry.inFlightUntil = sendTime + 450;
              this.socket.emit('screen:relay-frame', {
                targetSocketId: viewerId,
                width: targetW,
                height: targetH,
                mimeType: blob.type || 'image/webp',
                frame: buffer
              });
            }
          }
        }).catch(() => {}).finally(() => {
          this.relayCapturing = false;
          if (this.relayViewers.size > 0 && this.isBroadcasting) {
            this.scheduleNextRelayTick(minGapMs);
          }
        });
      };

      canvasEl.toBlob((blob) => {
        if (blob) {
          sendBlob(blob);
        } else {
          canvasEl.toBlob(sendBlob, 'image/jpeg', quality);
        }
      }, 'image/webp', quality);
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
     * Create WebRTC connection and send offer to viewer peer
     */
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
              params.encodings[0].maxBitrate = 2500000;
              params.encodings[0].maxFramerate = 30;
              sender.setParameters(params).catch(() => {});
            } catch (e) {}
          }
        });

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

    /**
     * Setup an RTCPeerConnection with ICE candidates forwarding and track handler
     */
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
