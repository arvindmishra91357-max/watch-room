const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const EventEmitter = require('events');

class MockMediaStreamTrack {
  constructor(kind, id) {
    this.kind = kind;
    this.id = id || `${kind}-${Math.random().toString(36).slice(2, 8)}`;
    this.readyState = 'live';
    this.onended = null;
    this.onunmute = null;
  }
  stop() {
    this.readyState = 'ended';
  }
}

class MockMediaStream {
  constructor(tracks = []) {
    this._tracks = [...tracks];
  }
  getTracks() {
    return [...this._tracks];
  }
  getVideoTracks() {
    return this._tracks.filter((t) => t.kind === 'video');
  }
  getAudioTracks() {
    return this._tracks.filter((t) => t.kind === 'audio');
  }
  addTrack(t) {
    this._tracks.push(t);
  }
  removeTrack(t) {
    this._tracks = this._tracks.filter((x) => x !== t);
  }
}

class MockRTCPeerConnection {
  constructor(config) {
    this.config = config;
    this.connectionState = 'new';
    this.iceConnectionState = 'new';
    this.signalingState = 'stable';
    this.localDescription = null;
    this.remoteDescription = null;
    this.addedCandidates = [];
    this.senders = [];
    this.onicecandidate = null;
    this.ontrack = null;
    this.oniceconnectionstatechange = null;
    this.onconnectionstatechange = null;
    MockRTCPeerConnection.instances.push(this);
  }
  addTrack(track, stream) {
    this.senders.push({ track, stream });
  }
  async createOffer() {
    return { type: 'offer', sdp: 'v=0\r\nmock-offer\r\n' };
  }
  async createAnswer() {
    return { type: 'answer', sdp: 'v=0\r\nmock-answer\r\n' };
  }
  async setLocalDescription(desc) {
    this.localDescription = desc;
    this.signalingState = desc.type === 'offer' ? 'have-local-offer' : 'stable';
  }
  async setRemoteDescription(desc) {
    this.remoteDescription = desc;
    this.signalingState = desc.type === 'offer' ? 'have-remote-offer' : 'stable';
  }
  async addIceCandidate(c) {
    this.addedCandidates.push(c);
  }
  close() {
    this.connectionState = 'closed';
    this.iceConnectionState = 'closed';
    // Simulate async connectionstatechange firing after replacement
    setTimeout(() => {
      if (this.onconnectionstatechange) this.onconnectionstatechange();
    }, 5);
  }
}
MockRTCPeerConnection.instances = [];

class MockSocket extends EventEmitter {
  constructor(id) {
    super();
    this.id = id;
    this.emitted = [];
  }
  emit(event, ...args) {
    this.emitted.push({ event, args });
    return EventEmitter.prototype.emit.call(this, event, ...args);
  }
  trigger(event, payload) {
    return EventEmitter.prototype.emit.call(this, event, payload);
  }
}

class MockMediaRecorder {
  constructor(stream, options = {}) {
    this.stream = stream;
    this.options = options;
    this.state = 'inactive';
    this.ondataavailable = null;
    this.onerror = null;
    MockMediaRecorder.instances.push(this);
  }
  start() {
    this.state = 'recording';
    this._timer = setTimeout(() => {
      if (this.state === 'recording' && this.ondataavailable) {
        this.ondataavailable({
          data: {
            size: 16,
            arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer
          }
        });
      }
    }, 10);
  }
  stop() {
    this.state = 'inactive';
    if (this._timer) clearTimeout(this._timer);
  }
}
MockMediaRecorder.instances = [];
MockMediaRecorder.isTypeSupported = (m) => m === 'video/webm;codecs=vp8,opus' || m === 'video/webm;codecs=vp8' || m === 'video/webm';

function loadScreenShareManager() {
  const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'webrtc.js'), 'utf8');
  const mockStream = new MockMediaStream([
    new MockMediaStreamTrack('video', 'vid-1'),
    new MockMediaStreamTrack('audio', 'aud-1')
  ]);

  const sandbox = {
    window: {},
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    fetch: async () => ({ ok: false }),
    navigator: {
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36',
      mediaDevices: {
        getDisplayMedia: async () => mockStream,
        getUserMedia: async () => mockStream
      }
    },
    MediaStream: MockMediaStream,
    MediaRecorder: MockMediaRecorder,
    RTCPeerConnection: MockRTCPeerConnection,
    RTCSessionDescription: function (d) { return d; },
    RTCIceCandidate: function (c) { return c; }
  };
  sandbox.window = sandbox;
  vm.runInNewContext(code, sandbox);
  return sandbox.window.ScreenShareManager;
}

async function runTests() {
  console.log('=== Running ScreenShareManager Unit & Race-Condition Tests ===');

  // Test 1: Idempotent init & no duplicate offer storm
  MockRTCPeerConnection.instances = [];
  const hostMgr = loadScreenShareManager();
  const hostSocket = new MockSocket('host-sock');

  let activeCalls = 0;
  hostMgr.init(hostSocket, {
    onStreamActive: () => { activeCalls += 1; },
    onStreamInactive: () => {},
    onError: () => {}
  });
  // Calling init again on same socket should NOT bind duplicate listeners
  hostMgr.init(hostSocket, {
    onStreamActive: () => { activeCalls += 1; },
    onStreamInactive: () => {},
    onError: () => {}
  });
  assert.strictEqual(hostSocket.listenerCount('screen:offer-requested'), 1, 'Expected single listener on screen:offer-requested');

  const cap = hostMgr.canShareScreen();
  assert.strictEqual(cap.isMobile, true, 'Should detect mobile UA');
  assert.strictEqual(cap.supported, true, 'Should NOT block mobile when getDisplayMedia exists');
  assert.strictEqual(cap.hasCamera, true, 'Should report camera support');

  const participants = [
    { socketId: 'host-sock', userName: 'Host' },
    { socketId: 'viewer-1', userName: 'Viewer1' }
  ];
  await hostMgr.startScreenShare(() => participants);
  assert.strictEqual(activeCalls, 1, 'Local stream should trigger onStreamActive once');
  assert.strictEqual(MockRTCPeerConnection.instances.length, 1, 'Expected exactly 1 RTCPeerConnection created');

  // Simulate duplicate screen:offer-requested (force=false) arriving right after startScreenShare
  hostSocket.trigger('screen:offer-requested', { viewerSocketId: 'viewer-1', viewerName: 'Viewer1', force: false });
  hostSocket.trigger('screen:offer-requested', { viewerSocketId: 'viewer-1', viewerName: 'Viewer1', force: false });
  await new Promise((r) => setTimeout(r, 20));

  assert.strictEqual(MockRTCPeerConnection.instances.length, 1, 'Duplicate non-forced offer request must NOT destroy/recreate PC');
  const offerEmits = hostSocket.emitted.filter((e) => e.event === 'screen:signal' && e.args[0].signalData.type === 'offer');
  assert.strictEqual(offerEmits.length, 1, 'Expected only 1 offer sent to viewer-1');
  console.log('✓ Test 1 passed: Duplicate offer requests do not clobber active peer connection.');

  // Test 2: Old closed PC callback does NOT delete replacement PC
  const pc1 = hostMgr.peerConnections.get('viewer-1');
  await hostMgr.createOfferForPeer('viewer-1', { force: true });
  const pc2 = hostMgr.peerConnections.get('viewer-1');
  assert.notStrictEqual(pc1, pc2, 'Forced offer should create a new peer connection');
  // Wait for pc1 async close event to fire
  await new Promise((r) => setTimeout(r, 25));
  assert.strictEqual(hostMgr.peerConnections.get('viewer-1'), pc2, 'Closing old pc1 must NOT delete replacement pc2');
  console.log('✓ Test 2 passed: Async close of old PC preserves replacement PC in peerConnections.');

  // Test 3: Viewer receives offer + pre-offer ICE candidate + remote tracks
  const viewerMgr = loadScreenShareManager();
  const viewerSocket = new MockSocket('viewer-2');
  let viewerStream = null;
  let viewerSharerName = null;
  viewerMgr.init(viewerSocket, {
    onStreamActive: (stream, info, isLocal) => {
      assert.strictEqual(isLocal, false);
      viewerStream = stream;
      viewerSharerName = info.userName;
    },
    onStreamInactive: () => {},
    onError: () => {}
  });

  viewerMgr.ensureViewerStream({ socketId: 'host-sock', userName: 'Arvind' }, { delayMs: 200 });
  // Candidate arrives BEFORE offer
  viewerSocket.trigger('screen:signal', {
    fromSocketId: 'host-sock',
    signalData: { type: 'candidate', candidate: { candidate: 'cand-1', sdpMid: '0', sdpMLineIndex: 0 } }
  });
  viewerSocket.trigger('screen:signal', {
    fromSocketId: 'host-sock',
    signalData: { type: 'offer', sdp: 'v=0\r\nmock-offer\r\n' }
  });
  await new Promise((r) => setTimeout(r, 30));

  const viewerPc = viewerMgr.peerConnections.get('host-sock');
  assert(viewerPc, 'Viewer should have peer connection for host');
  assert.strictEqual(viewerPc.addedCandidates.length, 1, 'Pre-offer queued candidate should be drained');
  const answerEmits = viewerSocket.emitted.filter((e) => e.event === 'screen:signal' && e.args[0].signalData.type === 'answer');
  assert.strictEqual(answerEmits.length, 1, 'Viewer should send 1 answer');

  // Simulate remote tracks arriving (audio first, then video)
  const remoteVid = new MockMediaStreamTrack('video', 'remote-vid');
  const remoteAud = new MockMediaStreamTrack('audio', 'remote-aud');
  const fakeReceiver = { playoutDelayHint: null };
  viewerStream = null;
  viewerPc.ontrack({ track: remoteAud, receiver: fakeReceiver });
  assert.strictEqual(viewerStream, null, 'Audio-only track should wait for video track before activating video UI');
  viewerPc.ontrack({ track: remoteVid, receiver: fakeReceiver });
  assert(viewerStream, 'Viewer onStreamActive should be called once video track arrives');
  assert.strictEqual(fakeReceiver.playoutDelayHint, 0.05, 'playoutDelayHint should use 50ms jitter smoothing instead of 0');
  assert.strictEqual(viewerStream.getTracks().length, 2, 'Viewer stream should contain both video and audio tracks');
  assert.strictEqual(viewerSharerName, 'Arvind', 'Sharer name should be preserved from ensureViewerStream');

  viewerMgr.reset();
  hostMgr.reset();
  console.log('✓ Test 3 passed: Viewer signaling, pre-offer candidate draining, and track handling work cleanly.');

  // Test 4: MSE relay backpressure & resync steps down bitrate and bumps generation
  MockMediaRecorder.instances = [];
  const relayMgr = loadScreenShareManager();
  const relaySock = new MockSocket('host-sock');
  relayMgr.init(relaySock, {
    onStreamActive: () => {},
    onStreamInactive: () => {},
    onError: () => {}
  });
  await relayMgr.startScreenShare([]);
  relaySock.trigger('screen:relay-requested', {
    viewerSocketId: 'slow-viewer',
    viewerName: 'SlowViewer',
    supportsMse: true
  });
  await new Promise((r) => setTimeout(r, 35));

  const gen1Emits = relaySock.emitted.filter((e) => e.event === 'screen:relay-mse-chunk');
  assert(gen1Emits.length >= 1, 'Expected initial MSE chunk emission');
  assert.strictEqual(gen1Emits[0].args[0].gen, 1, 'First MSE session should use gen=1');
  assert.strictEqual(MockMediaRecorder.instances[0].options.videoBitsPerSecond, 900000, 'Initial MSE bitrate should be 900kbps');

  // Viewer reports high lag / needResync -> host restarts at gen=2 with reduced bitrate
  relaySock.trigger('screen:relay-mse-ack', {
    viewerSocketId: 'slow-viewer',
    gen: 1,
    seq: 0,
    echoedSentAt: Date.now() - 3000,
    bufferedLagMs: 3600,
    needResync: true
  });
  await new Promise((r) => setTimeout(r, 250));

  const gen2Emits = relaySock.emitted.filter((e) => e.event === 'screen:relay-mse-chunk' && e.args[0].gen === 2);
  assert(gen2Emits.length >= 1, 'Resync ACK should bump MSE stream generation to gen=2');
  assert(MockMediaRecorder.instances[1].options.videoBitsPerSecond < 900000, 'Resync should step down MSE bitrate');
  relayMgr.reset();
  console.log('✓ Test 4 passed: MSE relay backpressure ACK triggers bitrate step-down and live generation resync.');
  console.log('\n🎉 ALL SCREEN SHARE MANAGER TESTS PASSED! 🎉\n');
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
