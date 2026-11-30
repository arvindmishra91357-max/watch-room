/**
 * WebRTC Module: Screen Sharing & Peer-to-Peer Media Streaming
 * Handles screen capture, mobile browser capability detection, candidate queuing,
 * per-peer serialized signaling, STUN/TURN ICE config, and automatic Socket.IO
 * canvas relay fallback when P2P ICE is blocked by symmetric NAT/firewalls.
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

      // Presenter relay encoder state (active only when a viewer's P2P ICE fails)
      this.relayViewers = new Map(); // viewerSocketId -> { inFlightUntil }
      this.relayInterval = null;
      this.relayCapturing = false;
      this.relayVideoEl = null;
      this.relayCanvasEl = null;

      // Callbacks
      this.onStreamActive = null; // callback(stream, sharerInfo, isLocal)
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
     * Check if current browser supports screen sharing
     */
    canShareScreen() {
      const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
      const hasAPI = Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function');
      return {
        supported: hasAPI && !isMobile,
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

        // If I am NOT the sharer, ensure stream arrives (P2P + relay fallback if NAT blocks P2P)
        if (sharerInfo.socketId !== this.socket.id) {
          console.log(`[WebRTC] ${sharerInfo.userName} started sharing. Preparing viewer stream...`);
          this.ensureViewerStream(sharerInfo, { delayMs: 450 });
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
        console.log(`[Relay] Enabling stream relay fallback for viewer ${viewerName || viewerSocketId}`);
        this.relayViewers.set(viewerSocketId, { inFlightUntil: 0 });
        this.startRelayLoop();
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
          entry.inFlightUntil = 0;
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

      console.warn(`[WebRTC] P2P video not received from ${sharerId}. Switching to Socket.IO relay fallback...`);
      this.isRelayActive = true;
      if (this.onRelayStatus) {
        this.onRelayStatus(this.currentSharerName || 'Presenter');
      }
      this.socket.emit('screen:request-relay', { sharerSocketId: sharerId });
    }

    /**
     * Ensures viewer receives video from the active sharer without duplicate offer storms,
     * and falls back automatically to relay if P2P ICE is blocked.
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

      // Step 1: Request offer if sharer hasn't already initiated one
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

      // Step 2: At 2.5s, only retry if no offer arrived at all or connection failed
      this.viewerRetryTimer = setTimeout(() => {
        this.viewerRetryTimer = null;
        if (this.currentSharerSocketId !== sharerId || this.isBroadcasting) return;
        if (this.hasRenderedRemoteVideo || this.isRelayActive) return;

        const pc = this.peerConnections.get(sharerId);
        if (!pc || pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed') {
          this.requestOfferFromSharer(sharerId, { force: true });
        }
      }, 2500);

      // Step 3: At 5s, if P2P still hasn't rendered any video frame (NAT/Firewall/no TURN), enable relay fallback
      this.viewerRelayFallbackTimer = setTimeout(() => {
        this.viewerRelayFallbackTimer = null;
        if (this.currentSharerSocketId !== sharerId || this.isBroadcasting) return;
        if (!this.hasRenderedRemoteVideo) {
          this.activateRelayFallback(sharerId);
        }
      }, 5000);
    }

    /**
     * Request a WebRTC offer from the active screen sharer
     */
    requestOfferFromSharer(sharerSocketId, { force = false } = {}) {
      if (!this.socket) return;
      const targetId = sharerSocketId || this.currentSharerSocketId;
      if (!targetId || targetId === this.socket.id) return;

      console.log(`[WebRTC] Emitting screen:request-offer to sharer: ${targetId} (force=${force})`);
      this.socket.emit('screen:request-offer', { sharerSocketId: targetId, force });
    }

    /**
     * Start capturing screen media and broadcast to all current room members
     * @param {Array|Function} participantsOrGetter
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
        await this.loadIceConfig();

        // Request display media (try with audio first, fallback to video-only if not permitted)
        try {
          this.localStream = await navigator.mediaDevices.getDisplayMedia({
            video: {
              cursor: 'always',
              displaySurface: 'monitor'
            },
            audio: {
              echoCancellation: true,
              noiseSuppression: true
            }
          });
        } catch (audioErr) {
          console.warn('[WebRTC] Capture with audio failed, falling back to video-only capture:', audioErr);
          this.localStream = await navigator.mediaDevices.getDisplayMedia({
            video: {
              cursor: 'always',
              displaySurface: 'monitor'
            }
          });
        }

        // Clear any leftover viewer connections/timers before starting broadcast
        this.clearViewerTimers();
        this.hasRenderedRemoteVideo = false;
        this.isRelayActive = false;
        this.stopRelayLoop();
        this.relayViewers.clear();
        this.closeAllConnections();

        this.isBroadcasting = true;
        this.currentSharerSocketId = this.socket.id;
        this.currentSharerName = 'You';

        // Handle user stopping stream from native browser floating banner
        const videoTrack = this.localStream.getVideoTracks()[0];
        if (videoTrack) {
          videoTrack.onended = () => {
            console.log('[WebRTC] User ended screen share from browser banner.');
            this.stopScreenShare();
          };
        }

        // Notify server that screen sharing has started
        this.socket.emit('screen:start');

        // Immediately show local stream on presenter's screen
        if (this.onStreamActive) {
          this.onStreamActive(this.localStream, { userName: 'You' }, true);
        }

        // Resolve latest participants AFTER getDisplayMedia dialog closes
        const latestParticipants = typeof participantsOrGetter === 'function'
          ? participantsOrGetter()
          : participantsOrGetter;

        // Send WebRTC offer to all existing participants in the room
        if (Array.isArray(latestParticipants)) {
          for (const p of latestParticipants) {
            if (p && p.socketId && p.socketId !== this.socket.id) {
              await this.createOfferForPeer(p.socketId);
            }
          }
        }

        return this.localStream;
      } catch (err) {
        if (err.name === 'NotAllowedError') {
          console.warn('[WebRTC] Screen share permission cancelled or denied by user.');
          throw new Error('PERMISSION_DENIED');
        }
        console.error('[WebRTC] getDisplayMedia error:', err);
        throw err;
      }
    }

    /**
     * Stop screen sharing, close peers, and notify room
     */
    stopScreenShare() {
      if (!this.isBroadcasting && !this.localStream) return;

      this.isBroadcasting = false;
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
     * Presenter-side adaptive canvas frame relay loop (only runs while relayViewers.size > 0)
     */
    startRelayLoop() {
      if (this.relayInterval || !this.localStream || typeof document === 'undefined') return;

      const videoEl = document.createElement('video');
      videoEl.muted = true;
      videoEl.playsInline = true;
      videoEl.autoplay = true;
      videoEl.srcObject = this.localStream;
      videoEl.play().catch(() => {});

      const canvasEl = document.createElement('canvas');
      const ctx = canvasEl.getContext('2d');
      this.relayVideoEl = videoEl;
      this.relayCanvasEl = canvasEl;

      const encodeFrame = () => {
        if (!this.isBroadcasting || !this.localStream || this.relayViewers.size === 0) {
          this.stopRelayLoop();
          return;
        }
        if (this.relayCapturing || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
          return;
        }

        const now = Date.now();
        const readyViewers = [];
        for (const [viewerId, meta] of this.relayViewers.entries()) {
          if (now >= meta.inFlightUntil) {
            readyViewers.push(viewerId);
          }
        }
        if (readyViewers.length === 0) return;

        const maxW = 1280;
        const scale = videoEl.videoWidth > maxW ? maxW / videoEl.videoWidth : 1;
        const targetW = Math.max(2, Math.round(videoEl.videoWidth * scale));
        const targetH = Math.max(2, Math.round(videoEl.videoHeight * scale));

        if (canvasEl.width !== targetW || canvasEl.height !== targetH) {
          canvasEl.width = targetW;
          canvasEl.height = targetH;
        }

        ctx.drawImage(videoEl, 0, 0, targetW, targetH);
        this.relayCapturing = true;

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
                entry.inFlightUntil = sendTime + 700;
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
          });
        };

        canvasEl.toBlob((blob) => {
          if (blob) {
            sendBlob(blob);
          } else {
            canvasEl.toBlob(sendBlob, 'image/jpeg', 0.72);
          }
        }, 'image/webp', 0.72);
      };

      this.relayInterval = setInterval(encodeFrame, 90);
    }

    stopRelayLoop() {
      if (this.relayInterval) {
        clearInterval(this.relayInterval);
        this.relayInterval = null;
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

        // Add local stream tracks to connection
        this.localStream.getTracks().forEach((track) => {
          pc.addTrack(track, this.localStream);
        });

        // Create and set local offer
        const offer = await pc.createOffer();
        if (this.peerConnections.get(targetSocketId) !== pc) return;

        await pc.setLocalDescription(offer);
        if (this.peerConnections.get(targetSocketId) !== pc) return;

        // Send offer through socket signaling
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

      // Handle local ICE candidates and forward to remote peer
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

      // Handle incoming remote media tracks (viewer side)
      pc.ontrack = (event) => {
        if (this.peerConnections.get(targetSocketId) !== pc) return;
        console.log(`[WebRTC] Received remote track (${event.track.kind}) from: ${targetSocketId}`);

        if (!this.remoteStream) {
          this.remoteStream = new MediaStream();
        }

        // Remove old track of the same kind if any to avoid stream conflicts
        const existingTracks = this.remoteStream.getTracks().filter((t) => t.kind === event.track.kind);
        existingTracks.forEach((oldTrack) => {
          if (oldTrack.id !== event.track.id) {
            this.remoteStream.removeTrack(oldTrack);
          }
        });

        // Add the incoming track if not already present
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

    /**
     * Handle incoming signals: offer, answer, or ice candidate
     */
    async handleIncomingSignal(fromSocketId, signalData) {
      if (!signalData || !fromSocketId) return;

      let pc = this.peerConnections.get(fromSocketId);

      if (signalData.type === 'offer') {
        // Viewer receives offer from presenter
        console.log(`[WebRTC] Received offer from ${fromSocketId}. Preparing answer...`);

        // Clear any stale remote stream when starting a fresh viewer peer connection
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

        // Drain any ICE candidates received before remoteDescription was ready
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
        // Presenter receives answer from viewer
        if (pc && pc.signalingState === 'have-local-offer') {
          console.log(`[WebRTC] Received answer from ${fromSocketId}. Finalizing connection...`);
          const sdpString = typeof signalData.sdp === 'string' ? signalData.sdp : (signalData.sdp?.sdp || '');
          await pc.setRemoteDescription(new RTCSessionDescription({
            type: 'answer',
            sdp: sdpString
          }));
          if (this.peerConnections.get(fromSocketId) !== pc) return;

          // Drain any ICE candidates received before remoteDescription was set
          await this.drainCandidateQueue(fromSocketId, pc);
        }

      } else if (signalData.type === 'candidate') {
        // ICE Candidate received
        const candidateData = signalData.candidate;
        if (!candidateData) return;

        // If peer connection exists and remote description is established, add directly
        if (pc && pc.remoteDescription && pc.remoteDescription.type) {
          try {
            await pc.addIceCandidate(new RTCIceCandidate(candidateData));
          } catch (err) {
            console.warn('[WebRTC] Failed to add ICE candidate directly:', err);
          }
        } else {
          // Queue the candidate until remoteDescription is set
          if (!this.candidateQueues.has(fromSocketId)) {
            this.candidateQueues.set(fromSocketId, []);
          }
          this.candidateQueues.get(fromSocketId).push(candidateData);
        }
      }
    }

    /**
     * Drains and applies all queued ICE candidates for a peer once remote description is set
     */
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
