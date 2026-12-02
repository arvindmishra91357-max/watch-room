const { io } = require('socket.io-client');

async function runTest() {
  console.log('--- Starting Multi-User Real-time Socket & Chat Test ---');

  const serverUrl = 'http://localhost:3000';
  const roomId = 'cinema-101';

  const clientArvind = io(serverUrl, { transports: ['websocket'] });
  const clientRahul = io(serverUrl, { transports: ['websocket'] });

  await Promise.all([
    new Promise(res => clientArvind.on('connect', res)),
    new Promise(res => clientRahul.on('connect', res))
  ]);
  console.log('✓ Both Arvind and Rahul connected to Socket.IO server.');

  // Join room as Arvind
  const arvindJoined = new Promise((resolve) => {
    clientArvind.on('room:joined', (data) => {
      console.log('✓ Arvind joined room:', data.room.id);
      resolve(data);
    });
  });

  clientArvind.emit('room:join', {
    roomId,
    userId: 'user-arvind-uuid',
    userName: 'Arvind'
  });
  await arvindJoined;

  // Join room as Rahul (check NO join system message in chat & isAdmin=false)
  let rahulGotJoinSystemChat = false;
  let arvindGotJoinSystemChat = false;
  clientArvind.on('chat:message', (msg) => {
    if (msg.senderId === 'system' && /joined the room/i.test(msg.text)) {
      arvindGotJoinSystemChat = true;
    }
  });
  clientRahul.on('chat:message', (msg) => {
    if (msg.senderId === 'system' && /joined the room/i.test(msg.text)) {
      rahulGotJoinSystemChat = true;
    }
  });

  const rahulJoined = new Promise((resolve) => {
    clientRahul.on('room:joined', (data) => {
      console.log('✓ Rahul joined room. Participants count:', data.participants.length);
      if (!data.room || data.room.id !== roomId) throw new Error('Wrong room id');
      if (data.room.isAdmin !== false) throw new Error('Expected non-admin Rahul to have isAdmin=false');
      if (!Array.isArray(data.messages) || data.messages.length !== 0) {
        throw new Error('New joiner MUST NOT receive past messages');
      }
      resolve(data);
    });
  });

  clientRahul.emit('room:join', {
    roomId,
    userId: 'user-rahul-uuid',
    userName: 'Rahul'
  });
  await rahulJoined;
  await new Promise((r) => setTimeout(r, 80));
  if (arvindGotJoinSystemChat || rahulGotJoinSystemChat) {
    throw new Error('Join notice must NOT appear in chat messages');
  }
  console.log('✓ Verified join notifications are hidden from chat and shown only in participants.');

  // Verify Sneha joining AFTER Arvind & Rahul chatted gets 0 prior messages
  // Wait until after Arvind+Rahul send messages below, then join Sneha!

  // Arvind sends chat: "Hello everyone!"
  const rahulReceivedArvindMsg = new Promise((resolve) => {
    clientRahul.on('chat:message', (msg) => {
      if (msg.senderName === 'Arvind' && msg.text === 'Hello everyone!') {
        console.log(`✓ Rahul received message from Arvind: "${msg.text}" at ${msg.timestamp}`);
        resolve(msg);
      }
    });
  });

  clientArvind.emit('chat:send', { text: 'Hello everyone!' });
  const arvindMsg = await rahulReceivedArvindMsg;

  // Test chat message reaction toggle
  const reactionAddPromise = new Promise((resolve) => {
    clientArvind.once('chat:reaction-updated', (payload) => resolve(payload));
  });
  clientRahul.emit('chat:react', { messageId: arvindMsg.id, emoji: '🔥' });
  const addedReact = await reactionAddPromise;
  if (!addedReact || addedReact.messageId !== arvindMsg.id || !Array.isArray(addedReact.reactions['🔥'])) {
    throw new Error('Expected chat reaction update');
  }
  const reactionToggleOffPromise = new Promise((resolve) => {
    clientArvind.once('chat:reaction-updated', (payload) => resolve(payload));
  });
  clientRahul.emit('chat:react', { messageId: arvindMsg.id, emoji: '🔥' });
  const removedReact = await reactionToggleOffPromise;
  if (removedReact.reactions['🔥']) {
    throw new Error('Expected toggling same emoji reaction to remove it');
  }
  console.log('✓ Public chat tap-reaction add & toggle-off synced cleanly.');

  // Rahul sends chat: "Hi bro!"
  const arvindReceivedRahulMsg = new Promise((resolve) => {
    clientArvind.on('chat:message', (msg) => {
      if (msg.senderName === 'Rahul' && msg.text === 'Hi bro!') {
        console.log(`✓ Arvind received message from Rahul: "${msg.text}" at ${msg.timestamp}`);
        resolve(msg);
      }
    });
  });

  clientRahul.emit('chat:send', { text: 'Hi bro!' });
  await arvindReceivedRahulMsg;

  // Test Name change: Rahul changes name to "Rahul Sharma"
  const nameChangedPromise = new Promise((resolve) => {
    clientArvind.on('user:name-changed', (data) => {
      console.log(`✓ Arvind received name change: ${data.oldName} -> ${data.newName}`);
      resolve(data);
    });
  });

  clientRahul.emit('user:change-name', { newName: 'Rahul Sharma' });
  await nameChangedPromise;

  // Test screen sharing signaling: Arvind starts sharing
  const screenStartPromise = new Promise((resolve) => {
    clientRahul.on('screen:started', (sharer) => {
      console.log(`✓ Rahul notified that screen share started by: ${sharer.userName}`);
      resolve(sharer);
    });
  });

  clientArvind.emit('screen:start');
  await screenStartPromise;

  // Rahul receives screen stopped
  const screenStopPromise = new Promise((resolve) => {
    clientRahul.on('screen:stopped', () => {
      console.log('✓ Rahul notified that screen share stopped.');
      resolve();
    });
  });

  clientArvind.emit('screen:stop');
  await screenStopPromise;

  // Test 2: New joiner (Sneha) must NOT see prior chat messages
  const clientSneha = io(serverUrl, { transports: ['websocket'] });
  await new Promise((res) => clientSneha.on('connect', res));
  const snehaJoined = await new Promise((resolve) => {
    clientSneha.once('room:joined', resolve);
    clientSneha.emit('room:join', { roomId, userId: 'user-sneha-uuid', userName: 'Sneha' });
  });
  if (snehaJoined.messages.length !== 0) {
    throw new Error(`Expected 0 prior messages for Sneha, got ${snehaJoined.messages.length}`);
  }
  console.log('✓ New joiner Sneha received 0 previous chat messages.');

  // Test 3: Any user can create password-protected Private Couple Chat; Admin cannot peek without password
  let arvindReceivedPrivateMsg = false;
  clientArvind.on('private:message', () => {
    arvindReceivedPrivateMsg = true;
  });

  const unlockedSnehaPromise = new Promise((resolve) => clientSneha.once('private:unlocked', resolve));
  clientSneha.emit('private:create', { name: 'Couple Talk', password: 'secret-789' });
  const { privateRoom } = await unlockedSnehaPromise;
  if (!privateRoom || !privateRoom.id) throw new Error('Private room creation failed');

  // Admin tries wrong password -> rejected
  const arvindErrPromise = new Promise((resolve) => clientArvind.once('private:error', resolve));
  clientArvind.emit('private:join', { privateRoomId: privateRoom.id, password: 'wrong-password' });
  const arvindErr = await arvindErrPromise;
  if (!arvindErr || !/incorrect/i.test(arvindErr.message)) {
    throw new Error('Expected wrong password rejection for unauthorized user');
  }
  console.log('✓ Wrong password blocked unauthorized admin from private couple room.');

  // Partner (Rahul) enters right password -> unlocked
  const unlockedRahulPromise = new Promise((resolve) => clientRahul.once('private:unlocked', resolve));
  clientRahul.emit('private:join', { privateRoomId: privateRoom.id, password: 'secret-789' });
  await unlockedRahulPromise;

  const rahulPrivateMsgPromise = new Promise((resolve) => {
    clientRahul.once('private:message', (m) => resolve(m));
  });
  clientSneha.emit('private:send', { privateRoomId: privateRoom.id, text: 'Secret couple hello!' });
  const privMsg = await rahulPrivateMsgPromise;
  if (!privMsg || privMsg.text !== 'Secret couple hello!') {
    throw new Error('Partner did not receive private couple message');
  }

  // Test Private Couple Chat reaction stays strictly inside couple room
  let arvindGotPrivateReaction = false;
  clientArvind.on('private:reaction-updated', () => {
    arvindGotPrivateReaction = true;
  });
  const snehaPrivReactPromise = new Promise((resolve) => {
    clientSneha.once('private:reaction-updated', resolve);
  });
  clientRahul.emit('private:react', { privateRoomId: privateRoom.id, messageId: privMsg.id, emoji: '❤️' });
  const privReact = await snehaPrivReactPromise;
  if (!privReact || !Array.isArray(privReact.reactions['❤️'])) {
    throw new Error('Partner did not receive private chat reaction');
  }
  await new Promise((r) => setTimeout(r, 80));
  if (arvindReceivedPrivateMsg || arvindGotPrivateReaction) {
    throw new Error('Admin/outsider must NEVER receive private couple messages or reactions!');
  }
  console.log('✓ Private couple room message & reactions delivered ONLY to password-verified couple.');

  // Cleanup
  clientSneha.disconnect();
  clientArvind.disconnect();
  clientRahul.disconnect();

  console.log('🎉 ALL MULTI-USER SOCKET & REAL-TIME TESTS PASSED SUCCESSFULLY! 🎉');
  process.exit(0);
}

runTest().catch((err) => {
  console.error('❌ Test failed with error:', err);
  process.exit(1);
});
