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

  // Test parallel chunked upload (5 MB split across 3 parallel binary chunks)
  const totalSize = 5 * 1024 * 1024;
  const chunkSize = 2 * 1024 * 1024;
  const bigBuf = Buffer.alloc(totalSize);
  for (let i = 0; i < totalSize; i += 4096) {
    bigBuf[i] = (i / 4096) & 0xff;
  }
  const totalChunks = Math.ceil(totalSize / chunkSize);

  const initRes = await fetch(`${serverUrl}/api/rooms/${roomId}/upload/init`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fileName: 'big_movie.mkv',
      fileSize: totalSize,
      mimeType: 'video/x-matroska',
      totalChunks,
      uploaderId: 'u1',
      uploaderName: 'Arvind',
      autoPresent: true
    })
  });
  const initJson = await initRes.json();
  assert.strictEqual(initRes.status, 201);
  assert.strictEqual(initJson.success, true);

  // Upload chunks out-of-order in parallel to prove concurrency safety
  await Promise.all([2, 0, 1].map(async (idx) => {
    const slice = bigBuf.subarray(idx * chunkSize, Math.min(totalSize, (idx + 1) * chunkSize));
    const putRes = await fetch(`${serverUrl}/api/rooms/${roomId}/upload/${initJson.uploadId}/chunk/${idx}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: slice
    });
    const putJson = await putRes.json();
    assert.strictEqual(putJson.success, true);
  }));

  const chunkPresented = new Promise((res) => user2.once('media:presented', res));
  const compRes = await fetch(`${serverUrl}/api/rooms/${roomId}/upload/${initJson.uploadId}/complete`, { method: 'POST' });
  const compJson = await compRes.json();
  assert.strictEqual(compRes.status, 201);
  assert.strictEqual(compJson.success, true);
  assert.strictEqual(compJson.media.category, 'video');
  assert.strictEqual(compJson.media.size, totalSize);

  const presentedBig = await chunkPresented;
  assert.strictEqual(presentedBig.media.id, compJson.media.id);

  // Verify downloaded assembled bytes match byte-for-byte
  const dlRes = await fetch(`${serverUrl}${compJson.media.url}`);
  const dlBuf = Buffer.from(await dlRes.arrayBuffer());
  assert.strictEqual(Buffer.compare(bigBuf, dlBuf), 0, 'Assembled chunked file must match original byte-for-byte');

  // Cleanup chunked test file
  const deletedBig = new Promise((res) => user2.once('media:deleted', res));
  user1.emit('media:delete', { mediaId: compJson.media.id });
  await deletedBig;

  // Test 6 simultaneous multi-file uploads in parallel
  const batchIds = [];
  await Promise.all(
    Array.from({ length: 6 }, (_, i) => i).map(async (i) => {
      const f = new FormData();
      f.append('file', new Blob([`batch-file-${i}`], { type: 'text/plain' }), `batch_${i}.txt`);
      f.append('uploaderId', 'u1');
      f.append('uploaderName', 'Arvind');
      f.append('autoPresent', i === 0 ? 'true' : 'false');
      const r = await fetch(`${serverUrl}/api/rooms/${roomId}/upload`, { method: 'POST', body: f });
      const j = await r.json();
      assert.strictEqual(r.status, 201);
      assert.strictEqual(j.success, true);
      batchIds.push(j.media.id);
    })
  );

  const listRes = await fetch(`${serverUrl}/api/rooms/${roomId}/media`);
  const listJson = await listRes.json();
  assert.strictEqual(listJson.mediaList.length, 6, 'All 6 uploaded files must appear in room mediaList');

  for (const id of batchIds) {
    user1.emit('media:delete', { mediaId: id });
  }
  await new Promise((r) => setTimeout(r, 200));

  user1.disconnect();
  user2.disconnect();
  console.log('✓ ALL SHARED MEDIA, 6-FILE BATCH & PARALLEL CHUNKED UPLOAD TESTS PASSED!');
}

runMediaUploadTest().catch((err) => {
  console.error('❌ Media upload test failed:', err);
  process.exit(1);
});
