const assert = require('assert');
const { io } = require('socket.io-client');

async function runMediaUploadTest() {
  console.log('=== Starting Shared Media Upload & Sync Test ===');
  const serverUrl = 'http://localhost:3000';
  const roomId = 'media-sync-test';

  const user1 = io(serverUrl, { transports: ['websocket'] });
  const user2 = io(serverUrl, { transports: ['websocket'] });

  await Promise.all([
    new Promise((res) => user1.on('connect', res)),
    new Promise((res) => user2.on('connect', res))
  ]);

  await Promise.all([
    new Promise((res) => {
      user1.once('room:joined', res);
      user1.emit('room:join', { roomId, userId: 'u1', userName: 'Arvind' });
    }),
    new Promise((res) => {
      user2.once('room:joined', res);
      user2.emit('room:join', { roomId, userId: 'u2', userName: 'Samir' });
    })
  ]);

  // Upload a text/media file using native FormData + Blob
  const uploadedPromise = new Promise((res) => user2.once('media:uploaded', res));
  const presentedPromise = new Promise((res) => user2.once('media:presented', res));

  const form = new FormData();
  form.append('file', new Blob(['hello watchroom'], { type: 'text/plain' }), 'notes.txt');
  form.append('uploaderId', 'u1');
  form.append('uploaderName', 'Arvind');
  form.append('autoPresent', 'true');

  const res = await fetch(`${serverUrl}/api/rooms/${roomId}/upload`, {
    method: 'POST',
    body: form
  });
  const body = await res.json();
  assert.strictEqual(res.status, 201);
  assert.strictEqual(body.success, true);
  assert.strictEqual(body.media.category, 'text');

  const uploaded = await uploadedPromise;
  const presented = await presentedPromise;
  assert.strictEqual(uploaded.id, body.media.id);
  assert.strictEqual(presented.media.id, body.media.id);

  // Verify text preview endpoint
  const previewRes = await fetch(`${serverUrl}/api/rooms/${roomId}/media/${body.media.id}/text`);
  const previewJson = await previewRes.json();
  assert.strictEqual(previewJson.text, 'hello watchroom');

  // Verify media:sync relays play/seek to user2
  const syncedPromise = new Promise((res) => user2.once('media:synced', res));
  user1.emit('media:sync', { mediaId: body.media.id, action: 'play', currentTime: 42.5, playbackRate: 1 });
  const syncData = await syncedPromise;
  assert.strictEqual(syncData.isPlaying, true);
  assert.strictEqual(syncData.currentTime, 42.5);

  // Cleanup uploaded test file via media:delete
  const deletedPromise = new Promise((res) => user2.once('media:deleted', res));
  user1.emit('media:delete', { mediaId: body.media.id });
  const deleted = await deletedPromise;
  assert.strictEqual(deleted.mediaId, body.media.id);

  user1.disconnect();
  user2.disconnect();
  console.log('✓ ALL SHARED MEDIA UPLOAD & SYNC TESTS PASSED!');
}

runMediaUploadTest().catch((err) => {
  console.error('❌ Media upload test failed:', err);
  process.exit(1);
});
