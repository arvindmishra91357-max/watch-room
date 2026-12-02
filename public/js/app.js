/**
 * Main Application Orchestrator
 * Connects UserStorage, ScreenShareManager, ChatManager, and Socket.IO.
 */

(function () {
  'use strict';

  // State
  let socket = null;
  let currentRoomId = null;
  let currentRoomName = null;
  let isRoomAdmin = false;
  let currentParticipants = [];
  let isSharingLocalScreen = false;
  let roomMediaList = [];
  let currentActiveMedia = null;
  let isApplyingRemoteSync = false;
  let activeUploadState = null;
  let localInstantMovieUrl = null;
  let isLocalInstantMovie = false;
  let bigScreenChatMinimized = false;
  let bigScreenUnreadCount = 0;
  let roomPrivateList = [];
  let activePrivateRoom = null;
  let currentChatMode = 'public';

  // DOM Elements - Global & Header
  const lobbyView = document.getElementById('lobbyView');
  const roomView = document.getElementById('roomView');
  const brandLogoLink = document.getElementById('brandLogoLink');
  const headerRoomInfo = document.getElementById('headerRoomInfo');
  const headerRoomName = document.getElementById('headerRoomName');
  const headerRoomCodeText = document.getElementById('headerRoomCodeText');
  const headerRoomBadge = document.getElementById('headerRoomBadge');
  const headerRoomActions = document.getElementById('headerRoomActions');
  const headerCopyLinkBtn = document.getElementById('headerCopyLinkBtn');
  const headerLeaveRoomBtn = document.getElementById('headerLeaveRoomBtn');
  const headerUserAvatar = document.getElementById('headerUserAvatar');
  const headerUserName = document.getElementById('headerUserName');
  const btnOpenChangeName = document.getElementById('btnOpenChangeName');

  // DOM Elements - Lobby
  const lobbyUserAvatar = document.getElementById('lobbyUserAvatar');
  const lobbyUserName = document.getElementById('lobbyUserName');
  const lobbyChangeNameBtn = document.getElementById('lobbyChangeNameBtn');
  const createRoomForm = document.getElementById('createRoomForm');
  const createRoomNameInput = document.getElementById('createRoomNameInput');
  const createCustomCodeInput = document.getElementById('createCustomCodeInput');
  const joinRoomForm = document.getElementById('joinRoomForm');
  const joinRoomCodeInput = document.getElementById('joinRoomCodeInput');

  // DOM Elements - Watch Room Stage
  const roomStageName = document.getElementById('roomStageName');
  const roomStageCode = document.getElementById('roomStageCode');
  const stageCopyCodePill = document.getElementById('stageCopyCodePill');
  const presenceCountText = document.getElementById('presenceCountText');
  const sharingLiveBadge = document.getElementById('sharingLiveBadge');
  const sharingBadgeText = document.getElementById('sharingBadgeText');
  const theaterWrapper = document.getElementById('theaterWrapper');
  const mainScreenVideo = document.getElementById('mainScreenVideo');
  const relayScreenCanvas = document.getElementById('relayScreenCanvas');
  const sharedMediaContainer = document.getElementById('sharedMediaContainer');
  const sharedMediaBadge = document.getElementById('sharedMediaBadge');
  const sharedMediaTitle = document.getElementById('sharedMediaTitle');
  const btnSharedMediaFullscreen = document.getElementById('btnSharedMediaFullscreen');
  const sharedMediaDownloadBtn = document.getElementById('sharedMediaDownloadBtn');
  const btnCloseSharedMedia = document.getElementById('btnCloseSharedMedia');
  const sharedMediaVideo = document.getElementById('sharedMediaVideo');
  const sharedMediaCodecFallback = document.getElementById('sharedMediaCodecFallback');
  const codecFallbackTitle = document.getElementById('codecFallbackTitle');
  const codecFallbackDesc = document.getElementById('codecFallbackDesc');
  const btnCodecFallbackShareScreen = document.getElementById('btnCodecFallbackShareScreen');
  const codecFallbackDownloadBtn = document.getElementById('codecFallbackDownloadBtn');
  const sharedMediaAudioBox = document.getElementById('sharedMediaAudioBox');
  const sharedMediaAudioName = document.getElementById('sharedMediaAudioName');
  const sharedMediaAudio = document.getElementById('sharedMediaAudio');
  const sharedMediaImage = document.getElementById('sharedMediaImage');
  const sharedMediaFrame = document.getElementById('sharedMediaFrame');
  const sharedMediaText = document.getElementById('sharedMediaText');
  const sharedMediaFileCard = document.getElementById('sharedMediaFileCard');
  const sharedMediaFileName = document.getElementById('sharedMediaFileName');
  const sharedMediaFileInfo = document.getElementById('sharedMediaFileInfo');
  const sharedMediaFileCardDownload = document.getElementById('sharedMediaFileCardDownload');
  const stageDropOverlay = document.getElementById('stageDropOverlay');
  const presenterOverlay = document.getElementById('presenterOverlay');
  const presenterOverlayText = document.getElementById('presenterOverlayText');
  const noStreamPlaceholder = document.getElementById('noStreamPlaceholder');
  const emptyStateShareBtn = document.getElementById('emptyStateShareBtn');
  const emptyStateShareBtnText = document.getElementById('emptyStateShareBtnText');
  const emptyStateUploadBtn = document.getElementById('emptyStateUploadBtn');
  const emptyStateInstantBtn = document.getElementById('emptyStateInstantBtn');
  const emptyMobileNote = document.getElementById('emptyMobileNote');
  const roomFileInput = document.getElementById('roomFileInput');
  const instantMovieInput = document.getElementById('instantMovieInput');
  const videoFloatingControls = document.getElementById('videoFloatingControls');
  const btnSwitchCamera = document.getElementById('btnSwitchCamera');
  const btnToggleFullscreen = document.getElementById('btnToggleFullscreen');
  const btnToggleTheater = document.getElementById('btnToggleTheater');
  const theaterIconExpand = document.getElementById('theaterIconExpand');
  const theaterIconRestore = document.getElementById('theaterIconRestore');
  const btnFloatingChatPill = document.getElementById('btnFloatingChatPill');
  const floatingChatBadge = document.getElementById('floatingChatBadge');
  const floatingChatDot = document.getElementById('floatingChatDot');
  const bigScreenChatOverlay = document.getElementById('bigScreenChatOverlay');
  const bigScreenChatFeed = document.getElementById('bigScreenChatFeed');
  const bigScreenChatForm = document.getElementById('bigScreenChatForm');
  const bigScreenChatInput = document.getElementById('bigScreenChatInput');
  const btnMinimizeBigChat = document.getElementById('btnMinimizeBigChat');
  const btnRestoreFromBigChat = document.getElementById('btnRestoreFromBigChat');
  const btnReconnectStream = document.getElementById('btnReconnectStream');
  const btnTogglePip = document.getElementById('btnTogglePip');
  const btnToggleAudio = document.getElementById('btnToggleAudio');
  const audioIconOn = document.getElementById('audioIconOn');
  const audioIconMuted = document.getElementById('audioIconMuted');
  const unmuteBannerBtn = document.getElementById('unmuteBannerBtn');

  // DOM Elements - Stage Bottom Dock
  const btnToggleShareScreen = document.getElementById('btnToggleShareScreen');
  const shareIconStart = document.getElementById('shareIconStart');
  const shareIconStop = document.getElementById('shareIconStop');
  const shareBtnLabel = document.getElementById('shareBtnLabel');
  const btnToggleMic = document.getElementById('btnToggleMic');
  const micIconOff = document.getElementById('micIconOff');
  const micIconOn = document.getElementById('micIconOn');
  const micBtnLabel = document.getElementById('micBtnLabel');
  const btnDockUploadMedia = document.getElementById('btnDockUploadMedia');
  const btnDockCopyLink = document.getElementById('btnDockCopyLink');
  const btnDockLeaveRoom = document.getElementById('btnDockLeaveRoom');
  const btnMobileToggleSidebar = document.getElementById('btnMobileToggleSidebar');
  const mobileUnreadBadge = document.getElementById('mobileUnreadBadge');

  // DOM Elements - Sidebar & Chat & Media
  const roomSidebar = document.getElementById('roomSidebar');
  const tabBtnChat = document.getElementById('tabBtnChat');
  const tabBtnMedia = document.getElementById('tabBtnMedia');
  const tabBtnParticipants = document.getElementById('tabBtnParticipants');
  const chatTab = document.getElementById('chatTab');
  const mediaTab = document.getElementById('mediaTab');
  const participantsTab = document.getElementById('participantsTab');
  const chatTabUnreadBadge = document.getElementById('chatTabUnreadBadge');
  const mediaTabCount = document.getElementById('mediaTabCount');
  const btnTabUploadFile = document.getElementById('btnTabUploadFile');
  const btnTabInstantMovie = document.getElementById('btnTabInstantMovie');
  const uploadProgressWrap = document.getElementById('uploadProgressWrap');
  const uploadProgressName = document.getElementById('uploadProgressName');
  const uploadProgressPct = document.getElementById('uploadProgressPct');
  const uploadProgressBar = document.getElementById('uploadProgressBar');
  const uploadProgressStats = document.getElementById('uploadProgressStats');
  const btnCancelUpload = document.getElementById('btnCancelUpload');
  const uploadBatchList = document.getElementById('uploadBatchList');
  const mediaEmptyNotice = document.getElementById('mediaEmptyNotice');
  const mediaFilesList = document.getElementById('mediaFilesList');
  const participantsTabCount = document.getElementById('participantsTabCount');
  const participantsTotalNum = document.getElementById('participantsTotalNum');
  const participantsList = document.getElementById('participantsList');
  const stageContainer = document.getElementById('stageContainer');
  const btnMobileToggleStage = document.getElementById('btnMobileToggleStage');
  const iconCollapseStage = document.getElementById('iconCollapseStage');
  const iconExpandStage = document.getElementById('iconExpandStage');
  const btnMobileCloseSidebar = document.getElementById('btnMobileCloseSidebar');
  const chatMessagesContainer = document.getElementById('chatMessagesContainer');
  const chatForm = document.getElementById('chatForm');
  const chatInput = document.getElementById('chatInput');
  const btnChatModePublic = document.getElementById('btnChatModePublic');
  const btnChatModePrivate = document.getElementById('btnChatModePrivate');
  const privateChatCountBadge = document.getElementById('privateChatCountBadge');
  const privateChatUnreadDot = document.getElementById('privateChatUnreadDot');
  const publicChatPane = document.getElementById('publicChatPane');
  const privateChatPane = document.getElementById('privateChatPane');
  const privateLobbyView = document.getElementById('privateLobbyView');
  const createPrivateRoomForm = document.getElementById('createPrivateRoomForm');
  const privateRoomNameInput = document.getElementById('privateRoomNameInput');
  const privateRoomPasswordInput = document.getElementById('privateRoomPasswordInput');
  const privateRoomsCountNum = document.getElementById('privateRoomsCountNum');
  const privateRoomsEmptyNotice = document.getElementById('privateRoomsEmptyNotice');
  const privateRoomsList = document.getElementById('privateRoomsList');
  const privateActiveChatView = document.getElementById('privateActiveChatView');
  const privateActiveRoomName = document.getElementById('privateActiveRoomName');
  const privateActiveRoomSub = document.getElementById('privateActiveRoomSub');
  const btnLeavePrivateRoom = document.getElementById('btnLeavePrivateRoom');
  const privateMessagesContainer = document.getElementById('privateMessagesContainer');
  const privateChatForm = document.getElementById('privateChatForm');
  const privateChatInput = document.getElementById('privateChatInput');

  // DOM Elements - Modals & Toasts
  const nameOnboardingModal = document.getElementById('nameOnboardingModal');
  const onboardingNameForm = document.getElementById('onboardingNameForm');
  const onboardingNameInput = document.getElementById('onboardingNameInput');
  const changeNameModal = document.getElementById('changeNameModal');
  const changeNameForm = document.getElementById('changeNameForm');
  const changeNameInput = document.getElementById('changeNameInput');
  const btnCancelChangeName = document.getElementById('btnCancelChangeName');
  const mobileWarningModal = document.getElementById('mobileWarningModal');
  const btnMobileStreamCamera = document.getElementById('btnMobileStreamCamera');
  const btnMobileUploadMedia = document.getElementById('btnMobileUploadMedia');
  const btnDismissMobileWarning = document.getElementById('btnDismissMobileWarning');
  const toastContainer = document.getElementById('toastContainer');

  // ==========================================================================
  // Initialization Flow
  // ==========================================================================
  function initApp() {
    setupVisualViewportHandling();
    setupChatManager();
    setupEventListeners();
    refreshUserIdentityUI();
    detectMobileCapabilities();

    // Check if user has already set a name
    if (!UserStorage.hasSavedUsername()) {
      showOnboardingModal();
    } else {
      checkUrlForRoom();
    }
  }

  function detectMobileCapabilities() {
    const check = ScreenShareManager.canShareScreen();
    if (check.isMobile) {
      if (emptyMobileNote) emptyMobileNote.classList.remove('hidden');
      if (emptyStateShareBtnText) {
        emptyStateShareBtnText.textContent = check.supported ? 'Share Screen' : 'Broadcast / Camera';
      }
      if (shareBtnLabel && !isSharingLocalScreen) {
        shareBtnLabel.textContent = check.supported ? 'Share Screen' : 'Broadcast';
      }
    }
  }

  function setupVisualViewportHandling() {
    if (window.visualViewport) {
      const handleVisualViewport = () => {
        const vh = window.visualViewport.height;
        document.documentElement.style.setProperty('--visual-viewport-height', `${vh}px`);
        const isKeyboard = (window.innerHeight - vh) > 120;
        if (isKeyboard) {
          document.body.classList.add('keyboard-open');
          if (document.activeElement === chatInput) {
            setTimeout(() => {
              ChatManager.scrollToBottom();
            }, 100);
          }
        } else {
          document.body.classList.remove('keyboard-open');
        }
      };

      window.visualViewport.addEventListener('resize', handleVisualViewport);
      window.visualViewport.addEventListener('scroll', handleVisualViewport);
      handleVisualViewport();
    }
  }

  function setupChatManager() {
    ChatManager.init({
      container: chatMessagesContainer,
      currentUserId: UserStorage.getUserId(),
      onReact: (messageId, emoji) => {
        if (!socket || !currentRoomId || !messageId || !emoji) return;
        socket.emit('chat:react', { messageId, emoji });
      },
      onUnreadChange: (count) => {
        if (count > 0) {
          chatTabUnreadBadge.textContent = count;
          chatTabUnreadBadge.classList.remove('hidden');
          mobileUnreadBadge.textContent = count;
          mobileUnreadBadge.classList.remove('hidden');
          if (floatingChatBadge) {
            floatingChatBadge.textContent = count;
            floatingChatBadge.classList.remove('hidden');
          }
        } else {
          chatTabUnreadBadge.classList.add('hidden');
          mobileUnreadBadge.classList.add('hidden');
          if (floatingChatBadge) {
            floatingChatBadge.classList.add('hidden');
          }
        }
      }
    });
  }

  // ==========================================================================
  // User Identity UI Sync
  // ==========================================================================
  function refreshUserIdentityUI() {
    const savedName = UserStorage.getSavedUsername() || 'Friend';
    const initials = UserStorage.getInitials(savedName);
    const colorGradient = UserStorage.getUserColor(savedName);

    // Update Header Avatar & Name
    headerUserName.textContent = savedName;
    headerUserAvatar.textContent = initials;
    headerUserAvatar.style.background = colorGradient;

    // Update Lobby Avatar & Name
    lobbyUserName.textContent = savedName;
    lobbyUserAvatar.textContent = initials;
    lobbyUserAvatar.style.background = colorGradient;

    // Sync ChatManager
    ChatManager.setCurrentUserId(UserStorage.getUserId());
  }

  function showOnboardingModal() {
    nameOnboardingModal.classList.remove('hidden');
    setTimeout(() => onboardingNameInput.focus(), 100);
  }

  function hideOnboardingModal() {
    nameOnboardingModal.classList.add('hidden');
  }

  function openChangeNameModal() {
    const current = UserStorage.getSavedUsername() || '';
    changeNameInput.value = current;
    changeNameModal.classList.remove('hidden');
    setTimeout(() => changeNameInput.focus(), 100);
  }

  function closeChangeNameModal() {
    changeNameModal.classList.add('hidden');
  }

  // ==========================================================================
  // URL Routing & Room Query Detection
  // ==========================================================================
  function checkUrlForRoom() {
    const params = new URLSearchParams(window.location.search);
    const roomFromQuery = params.get('room');

    if (roomFromQuery) {
      joinRoom(roomFromQuery);
      return;
    }

    // Check pathname: /room/:id
    const pathParts = window.location.pathname.split('/').filter(Boolean);
    if (pathParts[0] === 'room' && pathParts[1]) {
      joinRoom(pathParts[1]);
      return;
    }

    // Support browser refresh when URL bar was masked for non-admin viewers
    try {
      const savedTabRoom = sessionStorage.getItem('watchroom_active_room');
      if (savedTabRoom) {
        joinRoom(savedTabRoom);
      }
    } catch (e) {}
  }

  function updateBrowserUrl(roomId, showCodeInUrl = false) {
    if (roomId && showCodeInUrl) {
      const newUrl = `${window.location.origin}/?room=${encodeURIComponent(roomId)}`;
      window.history.replaceState({ roomId }, '', newUrl);
    } else {
      window.history.replaceState({}, '', window.location.origin + '/');
    }
  }

  // ==========================================================================
  // Socket Connection & Room Lifecycle
  // ==========================================================================
  function connectSocket() {
    if (socket) return socket;

    socket = io({ transports: ['websocket', 'polling'] });
    setupWebRTC(socket);

    socket.on('connect', () => {
      console.log('[Socket] Connected to server with ID:', socket.id);
      if (currentRoomId) {
        socket.emit('room:join', {
          roomId: currentRoomId,
          userId: UserStorage.getUserId(),
          userName: UserStorage.getSavedUsername()
        });
      }
    });

    socket.on('disconnect', () => {
      console.warn('[Socket] Disconnected from server');
      showToast('Connection lost. Reconnecting...', 'error');
    });

    socket.on('connect_error', (err) => {
      console.error('[Socket] Connection error:', err);
    });

    socket.on('error:message', ({ message }) => {
      showToast(message, 'error');
    });

    socket.on('screen:error', ({ message }) => {
      showToast(message || 'Screen sharing error.', 'error');
    });

    // Room joined response
    socket.on('room:joined', (data) => {
      currentRoomName = data.room.name;
      isRoomAdmin = Boolean(data.room && data.room.isAdmin);
      currentParticipants = data.participants;

      // Keep room code visible in URL & badges ONLY for Admin
      updateBrowserUrl(data.room.id, isRoomAdmin);
      updateRoomHeaderUI(data.room.id, data.room.name);
      renderParticipantsList(data.participants);

      // New joiners never see past messages (only live messages sent after joining)
      ChatManager.loadHistory([]);
      if (bigScreenChatFeed) {
        bigScreenChatFeed.innerHTML = '';
      }
      roomMediaList = Array.isArray(data.mediaList) ? data.mediaList : [];
      renderMediaFilesList();

      roomPrivateList = Array.isArray(data.privateRooms) ? data.privateRooms : [];
      activePrivateRoom = null;
      resetPrivateChatUI();
      renderPrivateRoomsList();

      // If someone is already sharing screen, show live banner and ensure WebRTC stream
      if (data.screenSharer) {
        hideSharedMediaStage();
        if (data.screenSharer.socketId !== socket.id) {
          resetMsePlayer();
          handleRemoteScreenActive(data.screenSharer.userName);
          ScreenShareManager.ensureViewerStream(data.screenSharer, { delayMs: 60 });
        }
      } else if (data.activeMedia) {
        const mediaItem = roomMediaList.find((m) => m.id === data.activeMedia.mediaId);
        if (mediaItem) {
          showSharedMediaStage(mediaItem, data.activeMedia);
        } else {
          handleScreenInactive();
        }
      } else {
        handleScreenInactive();
      }

      showToast(`Welcome to ${data.room.name}!`, 'success');
    });

    // Private Couple Chat events
    socket.on('private:rooms-updated', (list) => {
      roomPrivateList = Array.isArray(list) ? list : [];
      if (activePrivateRoom) {
        const latest = roomPrivateList.find((r) => r.id === activePrivateRoom.id);
        if (latest) {
          activePrivateRoom = latest;
          if (privateActiveRoomSub) {
            privateActiveRoomSub.textContent = `${latest.memberCount} inside • Password protected`;
          }
        }
      }
      renderPrivateRoomsList();
    });

    socket.on('private:unlocked', ({ privateRoom }) => {
      if (!privateRoom) return;
      activePrivateRoom = privateRoom;
      clearPrivateMessages();
      if (privateActiveRoomName) privateActiveRoomName.textContent = privateRoom.name;
      if (privateActiveRoomSub) {
        privateActiveRoomSub.textContent = `${privateRoom.memberCount} inside • Password protected`;
      }
      if (privateLobbyView) privateLobbyView.classList.add('hidden');
      if (privateActiveChatView) privateActiveChatView.classList.remove('hidden');
      switchChatMode('private');
      if (privateChatInput) privateChatInput.focus();
      showToast(`Unlocked private room "${privateRoom.name}"! 🔒`, 'success');
    });

    socket.on('private:left', () => {
      resetPrivateChatUI();
      showToast('Locked & exited private chat.', 'info');
    });

    socket.on('private:message', (msg) => {
      if (!msg || !activePrivateRoom || msg.privateRoomId !== activePrivateRoom.id) return;
      appendPrivateMessage(msg);
    });

    socket.on('private:error', ({ message }) => {
      showToast(message || 'Private room error.', 'error');
    });

    // Shared media events
    socket.on('media:uploaded', (mediaItem) => {
      if (!mediaItem) return;
      if (!roomMediaList.some((m) => m.id === mediaItem.id)) {
        roomMediaList.unshift(mediaItem);
        renderMediaFilesList();
      }
    });

    socket.on('media:presented', ({ media, activeMedia }) => {
      if (!media) return;
      if (!roomMediaList.some((m) => m.id === media.id)) {
        roomMediaList.unshift(media);
        renderMediaFilesList();
      }
      showSharedMediaStage(media, activeMedia);
    });

    socket.on('media:synced', (syncData) => {
      applyRemoteMediaSync(syncData);
    });

    socket.on('media:closed', () => {
      hideSharedMediaStage();
      if (!ScreenShareManager.isBroadcasting && !ScreenShareManager.currentSharerSocketId) {
        noStreamPlaceholder.classList.remove('hidden');
      }
    });

    socket.on('media:deleted', ({ mediaId }) => {
      roomMediaList = roomMediaList.filter((m) => m.id !== mediaId);
      if (currentActiveMedia && currentActiveMedia.id === mediaId) {
        hideSharedMediaStage();
        if (!ScreenShareManager.isBroadcasting && !ScreenShareManager.currentSharerSocketId) {
          noStreamPlaceholder.classList.remove('hidden');
        }
      }
      renderMediaFilesList();
    });

    // Screen sharing started in room
    socket.on('screen:started', (sharerInfo) => {
      console.log('[App] Screen share started by:', sharerInfo.userName);
      // Do NOT clear local instant-movie stage when our own stream starts broadcasting
      if (!isLocalInstantMovie || sharerInfo.socketId !== socket.id) {
        hideSharedMediaStage();
      }
      if (sharerInfo.socketId !== socket.id) {
        handleRemoteScreenActive(sharerInfo.userName);
      }
    });

    // Screen sharing stopped in room
    socket.on('screen:stopped', () => {
      console.log('[App] Screen share stopped.');
      handleScreenInactive();
      showToast('Screen sharing ended.', 'info');
    });

    // Participants list updated
    socket.on('room:participants-updated', (participants) => {
      currentParticipants = participants;
      renderParticipantsList(participants);
    });

    // Chat message received
    socket.on('chat:message', (message) => {
      ChatManager.appendMessage(message);
      appendBigScreenChat(message, true);
    });

    socket.on('chat:reaction-updated', ({ messageId, reactions }) => {
      if (!messageId) return;
      ChatManager.updateReactions(messageId, reactions);
    });

    socket.on('private:reaction-updated', ({ privateRoomId, messageId, reactions }) => {
      if (!activePrivateRoom || privateRoomId !== activePrivateRoom.id || !messageId) return;
      ChatManager.updateContainerReactions(
        privateMessagesContainer,
        messageId,
        reactions,
        UserStorage.getUserId(),
        emitPrivateReaction
      );
    });

    // User renamed
    socket.on('user:name-changed', ({ userId, oldName, newName }) => {
      if (userId === UserStorage.getUserId()) {
        showToast(`Your name is now ${newName}`, 'success');
      }
    });

    return socket;
  }

  function isBigScreenActive() {
    const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
    const isMax = Boolean(stageContainer && stageContainer.classList.contains('mobile-stage-maximized'));
    return isFs || isMax;
  }

  function syncBigScreenChatVisibility() {
    if (!bigScreenChatOverlay || !btnFloatingChatPill) return;
    if (!isBigScreenActive() || !currentRoomId) {
      bigScreenChatOverlay.classList.add('hidden');
      btnFloatingChatPill.classList.add('hidden');
      return;
    }

    if (bigScreenChatMinimized) {
      bigScreenChatOverlay.classList.add('hidden');
      btnFloatingChatPill.classList.remove('hidden');
    } else {
      bigScreenChatOverlay.classList.remove('hidden');
      btnFloatingChatPill.classList.add('hidden');
      bigScreenUnreadCount = 0;
      if (floatingChatBadge) floatingChatBadge.classList.add('hidden');
      if (floatingChatDot) floatingChatDot.classList.remove('has-unread');
      if (bigScreenChatFeed) {
        bigScreenChatFeed.scrollTop = bigScreenChatFeed.scrollHeight;
      }
    }
  }

  function appendBigScreenChat(message, trackUnread = true) {
    if (!bigScreenChatFeed || !message) return;
    const isSystem = message.senderId === 'system';
    const isMe = !isSystem && String(message.senderId) === String(UserStorage.getUserId());

    const row = document.createElement('div');
    row.className = isSystem ? 'big-chat-msg system' : `big-chat-msg ${isMe ? 'me' : 'other'}`;
    if (isSystem) {
      row.textContent = message.text;
    } else {
      const sender = document.createElement('span');
      sender.className = 'big-chat-sender';
      sender.textContent = `${isMe ? 'You' : message.senderName}: `;
      const body = document.createElement('span');
      body.className = 'big-chat-text';
      body.textContent = message.text;
      row.appendChild(sender);
      row.appendChild(body);
    }

    bigScreenChatFeed.appendChild(row);
    while (bigScreenChatFeed.children.length > 20) {
      bigScreenChatFeed.removeChild(bigScreenChatFeed.firstChild);
    }
    bigScreenChatFeed.scrollTop = bigScreenChatFeed.scrollHeight;

    if (trackUnread && !isSystem && !isMe && isBigScreenActive() && bigScreenChatMinimized) {
      bigScreenUnreadCount++;
      if (floatingChatBadge) {
        floatingChatBadge.textContent = bigScreenUnreadCount;
        floatingChatBadge.classList.remove('hidden');
      }
      if (floatingChatDot) {
        floatingChatDot.classList.add('has-unread');
      }
    }
  }

  let mseRelayState = null;
  let viewerPlaySeq = 0;

  function syncAudioMuteUI() {
    if (!mainScreenVideo) return;
    const muted = Boolean(mainScreenVideo.muted);
    if (audioIconOn) audioIconOn.classList.toggle('hidden', muted);
    if (audioIconMuted) audioIconMuted.classList.toggle('hidden', !muted);
    if (unmuteBannerBtn) {
      const videoVisible = !mainScreenVideo.classList.contains('hidden');
      const showBanner = !isSharingLocalScreen && videoVisible && muted;
      unmuteBannerBtn.classList.toggle('hidden', !showBanner);
    }
  }

  function unmuteViewerAudio() {
    if (!mainScreenVideo || isSharingLocalScreen) return;
    mainScreenVideo.muted = false;
    syncAudioMuteUI();
    if (mainScreenVideo.paused) {
      mainScreenVideo.play().catch(() => {});
    }
  }

  function updateMicButtonUI(enabled) {
    if (!btnToggleMic) return;
    btnToggleMic.classList.toggle('mic-active', Boolean(enabled));
    if (micIconOn) micIconOn.classList.toggle('hidden', !enabled);
    if (micIconOff) micIconOff.classList.toggle('hidden', Boolean(enabled));
    if (micBtnLabel) micBtnLabel.textContent = enabled ? 'Mic On' : 'Mic Off';
  }

  function resetMsePlayer() {
    if (mainScreenVideo && mainScreenVideo.playbackRate !== 1) {
      try { mainScreenVideo.playbackRate = 1.0; } catch (e) {}
    }
    if (!mseRelayState) return;
    mseRelayState.disposed = true;
    mseRelayState.queue = [];
    if (mseRelayState.objectUrl) {
      try { URL.revokeObjectURL(mseRelayState.objectUrl); } catch (e) {}
    }
    if (mseRelayState.mediaSource && mseRelayState.mediaSource.readyState === 'open') {
      try { mseRelayState.mediaSource.endOfStream(); } catch (e) {}
    }
    mseRelayState = null;
  }

  function playViewerVideoWithAutoplayFallback() {
    if (!mainScreenVideo) return;
    const seq = ++viewerPlaySeq;
    const playPromise = mainScreenVideo.play();
    if (playPromise !== undefined) {
      playPromise.then(() => {
        if (seq === viewerPlaySeq) syncAudioMuteUI();
      }).catch((err) => {
        if (seq !== viewerPlaySeq) return;
        if (err && err.name === 'AbortError') {
          // Retry automatically once media is ready if aborted mid-transition
          const onCanPlay = () => {
            if (seq === viewerPlaySeq && mainScreenVideo.paused && (mainScreenVideo.srcObject || mainScreenVideo.src)) {
              playViewerVideoWithAutoplayFallback();
            }
          };
          mainScreenVideo.addEventListener('canplay', onCanPlay, { once: true });
          return;
        }
        console.warn('[Video] Browser autoplay policy blocked unmuted video. Falling back to muted playback:', err);
        mainScreenVideo.muted = true;
        syncAudioMuteUI();
        mainScreenVideo.play().then(() => {
          showToast('Stream is playing muted. Click anywhere or the orange button to turn on voice!', 'info');
        }).catch((e) => {
          if (e && e.name === 'AbortError') return;
          console.error('[Video] Playback failed completely:', e);
        });
      });
    } else {
      syncAudioMuteUI();
    }
  }

  function setupWebRTC(sock) {
    let activeSharerLabel = 'Presenter';
    let pendingRelayPayload = null;
    let isDecodingRelay = false;

    const markRemoteVideoReady = () => {
      if (isSharingLocalScreen) return;
      if (mainScreenVideo.videoWidth > 0 && mainScreenVideo.videoHeight > 0) {
        if (mainScreenVideo.srcObject) {
          // Real P2P WebRTC stream is rendering: switch off any active relay cleanly
          resetMsePlayer();
          ScreenShareManager.notifyVideoFrameReceived();
        }
        if (relayScreenCanvas) {
          relayScreenCanvas.classList.add('hidden');
        }
        mainScreenVideo.classList.remove('hidden');
        presenterOverlayText.textContent = `${activeSharerLabel} is sharing their screen`;
      }
    };

    mainScreenVideo.addEventListener('loadeddata', markRemoteVideoReady);
    mainScreenVideo.addEventListener('playing', markRemoteVideoReady);
    mainScreenVideo.addEventListener('resize', markRemoteVideoReady);

    ScreenShareManager.onBeforeStopMediaStream = () => {
      if (isLocalInstantMovie) {
        isLocalInstantMovie = false;
        if (localInstantMovieUrl) {
          URL.revokeObjectURL(localInstantMovieUrl);
          localInstantMovieUrl = null;
        }
        hideSharedMediaStage();
      }
    };

    if (mainScreenVideo && 'disableRemotePlayback' in mainScreenVideo) {
      mainScreenVideo.disableRemotePlayback = true;
    }

    ScreenShareManager.init(sock, {
      onConnectionModeChange: (mode) => {
        if (!sharingBadgeText) return;
        if (mode === 'p2p') {
          sharingBadgeText.textContent = 'LIVE • P2P HD';
        } else if (mode === 'relay') {
          sharingBadgeText.textContent = 'LIVE • FAST RELAY';
        } else {
          sharingBadgeText.textContent = 'CONNECTING...';
        }
      },
      onStreamActive: (stream, sharerInfo, isLocal, meta = {}) => {
        isSharingLocalScreen = isLocal;
        activeSharerLabel = sharerInfo.userName || 'Presenter';

        if (!isLocal && stream.getVideoTracks().length === 0) {
          return;
        }

        // In local instant-movie mode, keep the interactive <video controls> player visible on presenter
        if (isLocal && sharerInfo.mode === 'media') {
          updateShareButtonState(true);
          return;
        }

        let streamChanged = meta.forceRebind || mainScreenVideo.srcObject !== stream;
        if (!isLocal && meta.trackKind === 'video' && !streamChanged && mainScreenVideo.videoWidth === 0) {
          // Force media element to re-bind if audio arrived before video
          mainScreenVideo.srcObject = null;
          streamChanged = true;
        }
        if (streamChanged) {
          resetMsePlayer();
          mainScreenVideo.removeAttribute('src');
          mainScreenVideo.srcObject = stream;
        }
        if (relayScreenCanvas) {
          relayScreenCanvas.classList.add('hidden');
        }
        mainScreenVideo.classList.remove('hidden');
        noStreamPlaceholder.classList.add('hidden');
        videoFloatingControls.classList.remove('hidden');
        sharingLiveBadge.classList.remove('hidden');

        presenterOverlay.classList.remove('hidden');
        if (isLocal) {
          presenterOverlayText.textContent = sharerInfo.mode === 'camera'
            ? 'You are streaming your camera'
            : 'You are sharing your screen';
          if (btnSwitchCamera) {
            btnSwitchCamera.classList.toggle('hidden', sharerInfo.mode !== 'camera');
          }
          if (btnReconnectStream) btnReconnectStream.classList.add('hidden');
        } else {
          if (btnSwitchCamera) btnSwitchCamera.classList.add('hidden');
          if (btnReconnectStream) btnReconnectStream.classList.remove('hidden');
          if (mainScreenVideo.videoWidth > 0) {
            presenterOverlayText.textContent = `${activeSharerLabel} is sharing their screen`;
            ScreenShareManager.notifyVideoFrameReceived();
          } else {
            presenterOverlayText.textContent = `Connecting to ${activeSharerLabel}'s screen...`;
          }
        }

        updateShareButtonState(isLocal);

        if (isLocal) {
          // Local presenter audio muted to prevent feedback loop
          mainScreenVideo.muted = true;
          syncAudioMuteUI();
          if (streamChanged || mainScreenVideo.paused) {
            mainScreenVideo.play().catch(e => console.warn('[Video] Presenter play warning:', e));
          }
        } else {
          if (streamChanged || mainScreenVideo.paused) {
            playViewerVideoWithAutoplayFallback();
          } else {
            syncAudioMuteUI();
          }
        }
      },
      onRelayStatus: (sharerName) => {
        activeSharerLabel = sharerName || 'Presenter';
        presenterOverlay.classList.remove('hidden');
        presenterOverlayText.textContent = `Switching to relay stream for ${activeSharerLabel}...`;
      },
      onMseRelayChunk: ({ fromSocketId, mimeType, gen, seq, sentAt, chunk, sharerName }) => {
        if (isSharingLocalScreen || !chunk) return;
        activeSharerLabel = sharerName || activeSharerLabel || 'Presenter';
        const chunkGen = Number.isFinite(gen) ? gen : 0;

        if (mseRelayState && mseRelayState.sharerId === fromSocketId && chunkGen < mseRelayState.gen) {
          return;
        }

        const getBufferedLagMs = () => {
          try {
            if (mainScreenVideo.buffered && mainScreenVideo.buffered.length > 0) {
              const end = mainScreenVideo.buffered.end(mainScreenVideo.buffered.length - 1);
              return Math.round(Math.max(0, end - (mainScreenVideo.currentTime || 0)) * 1000);
            }
          } catch (e) {}
          return 0;
        };

        const sendMseAck = (force = false, needResync = false) => {
          if (!mseRelayState || mseRelayState.disposed) return;
          const now = Date.now();
          if (!force && !needResync && now - mseRelayState.lastAckAt < 300) return;
          if (needResync && mseRelayState.resyncSent) return;
          mseRelayState.lastAckAt = now;
          if (needResync) mseRelayState.resyncSent = true;
          sock.emit('screen:relay-mse-ack', {
            sharerSocketId: fromSocketId,
            gen: chunkGen,
            seq,
            echoedSentAt: sentAt,
            bufferedLagMs: getBufferedLagMs(),
            needResync
          });
        };

        if (
          !mseRelayState ||
          mseRelayState.mimeType !== mimeType ||
          mseRelayState.sharerId !== fromSocketId ||
          mseRelayState.gen !== chunkGen
        ) {
          resetMsePlayer();

          const ms = new MediaSource();
          const url = URL.createObjectURL(ms);
          const state = {
            disposed: false,
            sharerId: fromSocketId,
            mimeType,
            gen: chunkGen,
            mediaSource: ms,
            sourceBuffer: null,
            objectUrl: url,
            queue: [],
            appending: false,
            lastAckAt: 0,
            resyncSent: false
          };
          mseRelayState = state;

          const pumpQueue = () => {
            if (state.disposed || state.appending || !state.sourceBuffer || state.sourceBuffer.updating) return;
            if (state.queue.length === 0) return;
            const nextBuf = state.queue[0];
            state.appending = true;
            try {
              state.sourceBuffer.appendBuffer(nextBuf);
              state.queue.shift();
            } catch (err) {
              state.appending = false;
              if (err && err.name === 'QuotaExceededError' && mainScreenVideo.buffered && mainScreenVideo.buffered.length > 0) {
                try {
                  const start = mainScreenVideo.buffered.start(0);
                  const trimEnd = Math.max(start, (mainScreenVideo.currentTime || 0) - 1.5);
                  if (trimEnd > start && !state.sourceBuffer.updating) {
                    state.sourceBuffer.remove(start, trimEnd);
                    return;
                  }
                } catch (e) {}
              }
              state.queue.shift();
              console.warn('[MSE] appendBuffer warning:', err);
              pumpQueue();
            }
          };
          state.pump = pumpQueue;

          ms.addEventListener('sourceopen', () => {
            if (state.disposed) return;
            try {
              const sb = ms.addSourceBuffer(mimeType);
              sb.mode = 'sequence';
              state.sourceBuffer = sb;

              sb.addEventListener('updateend', () => {
                state.appending = false;
                if (state.disposed) return;

                // Smooth playbackRate live catch-up (avoid hard seeks that cause MSE keyframe stalls)
                try {
                  if (mainScreenVideo.buffered && mainScreenVideo.buffered.length > 0) {
                    const end = mainScreenVideo.buffered.end(mainScreenVideo.buffered.length - 1);
                    const start = mainScreenVideo.buffered.start(0);
                    const lag = end - (mainScreenVideo.currentTime || 0);

                    if (lag > 3.2) {
                      mainScreenVideo.playbackRate = 1.0;
                      mainScreenVideo.currentTime = Math.max(0, end - 0.25);
                      sendMseAck(true, true);
                    } else if (lag > 1.2) {
                      if (mainScreenVideo.playbackRate !== 1.25) mainScreenVideo.playbackRate = 1.25;
                    } else if (lag > 0.45) {
                      if (mainScreenVideo.playbackRate !== 1.12) mainScreenVideo.playbackRate = 1.12;
                    } else if (lag <= 0.25 && mainScreenVideo.playbackRate !== 1.0) {
                      mainScreenVideo.playbackRate = 1.0;
                    }

                    if ((mainScreenVideo.currentTime || 0) - start > 9 && !sb.updating) {
                      sb.remove(start, mainScreenVideo.currentTime - 4);
                      return;
                    }
                  }
                } catch (e) {}

                if (mainScreenVideo.paused && !isSharingLocalScreen) {
                  playViewerVideoWithAutoplayFallback();
                }

                pumpQueue();
              });

              pumpQueue();
            } catch (err) {
              console.warn('[MSE] SourceBuffer init failed:', err);
              resetMsePlayer();
            }
          }, { once: true });

          mainScreenVideo.srcObject = null;
          mainScreenVideo.src = url;
          mainScreenVideo.playbackRate = 1.0;
          if (relayScreenCanvas) relayScreenCanvas.classList.add('hidden');
          mainScreenVideo.classList.remove('hidden');
          noStreamPlaceholder.classList.add('hidden');
          videoFloatingControls.classList.remove('hidden');
          if (btnReconnectStream) btnReconnectStream.classList.remove('hidden');
          sharingLiveBadge.classList.remove('hidden');
          presenterOverlay.classList.remove('hidden');
          presenterOverlayText.textContent = `${activeSharerLabel} is sharing their screen`;
          playViewerVideoWithAutoplayFallback();
        }

        if (mseRelayState && !mseRelayState.disposed) {
          if (mseRelayState.queue.length >= 45) {
            sendMseAck(true, true);
            return;
          }
          const buf = chunk instanceof ArrayBuffer ? new Uint8Array(chunk) : chunk;
          mseRelayState.queue.push(buf);
          if (mseRelayState.pump) mseRelayState.pump();
          sendMseAck(seq === 0 || seq % 4 === 0, false);
        }
      },
      onRelayFrame: (payload) => {
        if (!relayScreenCanvas || isSharingLocalScreen) return;
        pendingRelayPayload = payload;
        if (isDecodingRelay) return;

        const drainRelayFrames = async () => {
          isDecodingRelay = true;
          try {
            while (pendingRelayPayload && !isSharingLocalScreen && !ScreenShareManager.hasRenderedRemoteVideo) {
              const current = pendingRelayPayload;
              pendingRelayPayload = null;
              activeSharerLabel = current.sharerName || activeSharerLabel || 'Presenter';

              const blob = new Blob([current.frame], { type: current.mimeType || 'image/jpeg' });
              let drawable = null;
              let objectUrl = null;

              if (typeof createImageBitmap === 'function') {
                drawable = await createImageBitmap(blob);
              } else {
                objectUrl = URL.createObjectURL(blob);
                drawable = await new Promise((resolve, reject) => {
                  const img = new Image();
                  img.onload = () => resolve(img);
                  img.onerror = reject;
                  img.src = objectUrl;
                });
              }

              // If a newer frame arrived while decoding, drop this one immediately for zero lag
              if (pendingRelayPayload || ScreenShareManager.hasRenderedRemoteVideo) {
                if (drawable && typeof drawable.close === 'function') drawable.close();
                if (objectUrl) URL.revokeObjectURL(objectUrl);
                continue;
              }

              if (relayScreenCanvas.width !== current.width || relayScreenCanvas.height !== current.height) {
                relayScreenCanvas.width = current.width;
                relayScreenCanvas.height = current.height;
              }
              const ctx = relayScreenCanvas.getContext('2d', { alpha: false }) || relayScreenCanvas.getContext('2d');
              ctx.drawImage(drawable, 0, 0, current.width, current.height);

              if (drawable && typeof drawable.close === 'function') drawable.close();
              if (objectUrl) URL.revokeObjectURL(objectUrl);

              mainScreenVideo.classList.add('hidden');
              noStreamPlaceholder.classList.add('hidden');
              relayScreenCanvas.classList.remove('hidden');
              videoFloatingControls.classList.remove('hidden');
              if (btnReconnectStream) btnReconnectStream.classList.remove('hidden');
              sharingLiveBadge.classList.remove('hidden');
              presenterOverlay.classList.remove('hidden');
              presenterOverlayText.textContent = `${activeSharerLabel} is sharing their screen`;
            }
          } catch (err) {
            console.warn('[Relay] Failed to render relay frame:', err);
          } finally {
            isDecodingRelay = false;
          }
        };

        drainRelayFrames();
      },
      onStreamInactive: () => {
        handleScreenInactive();
      },
      onError: (errMsg) => {
        showToast(errMsg, 'error');
      }
    });
  }

  function handleRemoteScreenActive(sharerName) {
    presenterOverlay.classList.remove('hidden');
    presenterOverlayText.textContent = `Connecting to ${sharerName}'s screen...`;
    sharingLiveBadge.classList.remove('hidden');
    noStreamPlaceholder.classList.add('hidden');
    mainScreenVideo.classList.remove('hidden');
    videoFloatingControls.classList.remove('hidden');
  }

  function handleScreenInactive() {
    isSharingLocalScreen = false;
    resetMsePlayer();
    mainScreenVideo.srcObject = null;
    mainScreenVideo.removeAttribute('src');
    mainScreenVideo.load();
    mainScreenVideo.muted = false;
    syncAudioMuteUI();
    if (btnSwitchCamera) btnSwitchCamera.classList.add('hidden');
    if (btnReconnectStream) btnReconnectStream.classList.add('hidden');
    mainScreenVideo.classList.add('hidden');
    if (unmuteBannerBtn) unmuteBannerBtn.classList.add('hidden');
    if (relayScreenCanvas) {
      const ctx = relayScreenCanvas.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, relayScreenCanvas.width, relayScreenCanvas.height);
      relayScreenCanvas.classList.add('hidden');
    }
    videoFloatingControls.classList.add('hidden');
    presenterOverlay.classList.add('hidden');
    sharingLiveBadge.classList.add('hidden');
    if (sharingBadgeText) sharingBadgeText.textContent = 'LIVE STREAM';
    if (!currentActiveMedia) {
      noStreamPlaceholder.classList.remove('hidden');
    }
    updateShareButtonState(false);
  }

  function updateShareButtonState(isBroadcasting) {
    const check = ScreenShareManager.canShareScreen();
    if (isBroadcasting) {
      btnToggleShareScreen.classList.remove('btn-primary');
      btnToggleShareScreen.classList.add('btn-danger-outline');
      shareIconStart.classList.add('hidden');
      shareIconStop.classList.remove('hidden');
      shareBtnLabel.textContent = 'Stop Sharing';
    } else {
      btnToggleShareScreen.classList.remove('btn-danger-outline');
      btnToggleShareScreen.classList.add('btn-primary');
      shareIconStart.classList.remove('hidden');
      shareIconStop.classList.add('hidden');
      shareBtnLabel.textContent = (check.isMobile && !check.supported) ? 'Broadcast' : 'Share Screen';
    }
  }

  // ==========================================================================
  // Shared Media & File Upload Theater
  // ==========================================================================
  function formatFileSize(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let idx = 0;
    let val = bytes;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
  }

  function getMediaCategoryIcon(category) {
    if (category === 'video') return '🎬';
    if (category === 'audio') return '🎵';
    if (category === 'image') return '🖼️';
    if (category === 'pdf') return '📄';
    if (category === 'text') return '📝';
    return '📦';
  }

  function formatDuration(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '';
    const s = Math.round(seconds);
    if (s < 60) return `${s}s left`;
    const m = Math.floor(s / 60);
    const rem = s % 60;
    if (m < 60) return `${m}m ${rem}s left`;
    const h = Math.floor(m / 60);
    return `${h}h ${m % 60}m left`;
  }

  function updateUploadProgressUI({ fileName, loadedBytes, totalBytes, startTime, statusText }) {
    if (!uploadProgressWrap) return;
    uploadProgressWrap.classList.remove('hidden');
    uploadProgressName.textContent = fileName;
    const pct = totalBytes > 0 ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100)) : 0;
    uploadProgressPct.textContent = `${pct}%`;
    uploadProgressBar.style.width = `${pct}%`;

    if (uploadProgressStats) {
      if (statusText) {
        uploadProgressStats.textContent = statusText;
      } else {
        const elapsedSec = Math.max(0.2, (Date.now() - startTime) / 1000);
        const speedBps = loadedBytes / elapsedSec;
        const remainingBytes = Math.max(0, totalBytes - loadedBytes);
        const etaSec = speedBps > 0 ? remainingBytes / speedBps : -1;
        const speedStr = `${formatFileSize(speedBps)}/s`;
        const etaStr = etaSec >= 0 ? ` • ${formatDuration(etaSec)}` : '';
        uploadProgressStats.textContent = `${formatFileSize(loadedBytes)} / ${formatFileSize(totalBytes)} • ${speedStr}${etaStr}`;
      }
    }
  }

  function hideUploadProgressUI() {
    if (uploadProgressWrap) {
      uploadProgressWrap.classList.add('hidden');
    }
    if (uploadProgressStats) {
      uploadProgressStats.textContent = '';
    }
    if (uploadBatchList) {
      uploadBatchList.innerHTML = '';
      uploadBatchList.classList.add('hidden');
    }
    activeUploadState = null;
  }

  function renderUploadBatchList(batchState) {
    if (!uploadBatchList) return;
    if (batchState.items.length <= 1) {
      uploadBatchList.classList.add('hidden');
      return;
    }
    uploadBatchList.classList.remove('hidden');
    uploadBatchList.innerHTML = '';

    for (const item of batchState.items) {
      const li = document.createElement('li');
      li.className = 'upload-batch-item';
      const pct = item.file.size > 0 ? Math.min(100, Math.round((item.loadedBytes / item.file.size) * 100)) : 0;
      let statusLabel = `${pct}%`;
      let statusClass = '';
      if (item.status === 'queued') statusLabel = 'Queued';
      else if (item.status === 'finalizing') statusLabel = 'Saving...';
      else if (item.status === 'done') {
        statusLabel = 'Done ✓';
        statusClass = 'done';
      } else if (item.status === 'error') {
        statusLabel = 'Failed';
        statusClass = 'error';
      } else if (item.status === 'cancelled') {
        statusLabel = 'Cancelled';
        statusClass = 'error';
      }

      li.innerHTML = `
        <span class="upload-batch-item-name" title="${escapeHTML(item.file.name)}">${escapeHTML(item.file.name)}</span>
        <span class="upload-batch-item-status ${statusClass}">${statusLabel}</span>
      `;
      item.statusEl = li.querySelector('.upload-batch-item-status');
      uploadBatchList.appendChild(li);
    }
  }

  function refreshBatchUI(batchState) {
    if (batchState.cancelled) return;
    let totalLoaded = 0;
    let doneCount = 0;
    for (const item of batchState.items) {
      totalLoaded += item.loadedBytes;
      if (item.status === 'done') doneCount++;
      if (item.statusEl) {
        const pct = item.file.size > 0 ? Math.min(100, Math.round((item.loadedBytes / item.file.size) * 100)) : 0;
        item.statusEl.className = 'upload-batch-item-status';
        if (item.status === 'queued') item.statusEl.textContent = 'Queued';
        else if (item.status === 'finalizing') item.statusEl.textContent = 'Saving...';
        else if (item.status === 'done') {
          item.statusEl.textContent = 'Done ✓';
          item.statusEl.classList.add('done');
        } else if (item.status === 'error') {
          item.statusEl.textContent = 'Failed';
          item.statusEl.classList.add('error');
        } else if (item.status === 'cancelled') {
          item.statusEl.textContent = 'Cancelled';
          item.statusEl.classList.add('error');
        } else {
          item.statusEl.textContent = `${pct}%`;
        }
      }
    }

    const label = batchState.items.length === 1
      ? batchState.items[0].file.name
      : `Uploading ${batchState.items.length} files (${doneCount}/${batchState.items.length} done)`;

    updateUploadProgressUI({
      fileName: label,
      loadedBytes: totalLoaded,
      totalBytes: batchState.totalBytes,
      startTime: batchState.startTime
    });
  }

  async function uploadSingleItem(batchState, item, { chunkConcurrency = 3, shouldAutoPresentFn }) {
    const { file } = item;
    item.status = 'uploading';
    refreshBatchUI(batchState);

    const CHUNK_THRESHOLD = 2 * 1024 * 1024;
    if (file.size <= CHUNK_THRESHOLD) {
      return new Promise((resolve, reject) => {
        if (batchState.cancelled) return reject(new Error('CANCELLED'));
        const formData = new FormData();
        formData.append('file', file);
        formData.append('uploaderId', UserStorage.getUserId());
        formData.append('uploaderName', UserStorage.getSavedUsername() || 'Member');
        formData.append('autoPresent', 'false');

        const xhr = new XMLHttpRequest();
        batchState.xhrs.add(xhr);
        xhr.open('POST', `/api/rooms/${encodeURIComponent(batchState.roomId)}/upload`);
        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable && !batchState.cancelled) {
            item.loadedBytes = Math.min(file.size, e.loaded);
            refreshBatchUI(batchState);
          }
        };
        xhr.onload = () => {
          batchState.xhrs.delete(xhr);
          if (batchState.cancelled) return reject(new Error('CANCELLED'));
          try {
            const data = JSON.parse(xhr.responseText);
            if (xhr.status >= 200 && xhr.status < 300 && data.success) {
              item.loadedBytes = file.size;
              item.status = 'done';
              refreshBatchUI(batchState);
              if (shouldAutoPresentFn() && socket && currentRoomId) {
                socket.emit('media:present', { mediaId: data.media.id });
              }
              resolve(data.media);
            } else {
              item.status = 'error';
              refreshBatchUI(batchState);
              reject(new Error(data.error || `Failed ${file.name}`));
            }
          } catch (err) {
            item.status = 'error';
            refreshBatchUI(batchState);
            reject(new Error(`Failed ${file.name}`));
          }
        };
        xhr.onerror = () => {
          batchState.xhrs.delete(xhr);
          item.status = 'error';
          refreshBatchUI(batchState);
          reject(new Error(`Network error on ${file.name}`));
        };
        xhr.onabort = () => {
          batchState.xhrs.delete(xhr);
          item.status = 'cancelled';
          reject(new Error('CANCELLED'));
        };
        xhr.send(formData);
      });
    }

    // Parallel Binary Chunked Upload for large files
    const chunkSize = file.size > 100 * 1024 * 1024 ? 4 * 1024 * 1024 : 2 * 1024 * 1024;
    const totalChunks = Math.ceil(file.size / chunkSize);
    const concurrency = Math.min(chunkConcurrency, totalChunks);

    const initRes = await fetch(`/api/rooms/${encodeURIComponent(batchState.roomId)}/upload/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: file.name,
        fileSize: file.size,
        mimeType: file.type || 'application/octet-stream',
        totalChunks,
        uploaderId: UserStorage.getUserId(),
        uploaderName: UserStorage.getSavedUsername() || 'Member',
        autoPresent: false
      })
    });

    const initData = await initRes.json();
    if (!initRes.ok || !initData.success) {
      item.status = 'error';
      refreshBatchUI(batchState);
      throw new Error(initData.error || 'Could not initialize chunked upload.');
    }
    item.uploadId = initData.uploadId;
    batchState.uploadIds.add(initData.uploadId);

    if (batchState.cancelled) {
      throw new Error('CANCELLED');
    }

    const chunkBytesLoaded = new Array(totalChunks).fill(0);
    let nextIndex = 0;

    const updateItemBytes = () => {
      if (batchState.cancelled) return;
      let sum = 0;
      for (let i = 0; i < totalChunks; i++) sum += chunkBytesLoaded[i];
      item.loadedBytes = Math.min(file.size, sum);
      refreshBatchUI(batchState);
    };

    const sendChunk = (chunkIdx) => new Promise((resolve, reject) => {
      if (batchState.cancelled) return reject(new Error('CANCELLED'));
      const start = chunkIdx * chunkSize;
      const end = Math.min(file.size, start + chunkSize);
      const blobSlice = file.slice(start, end);

      const xhr = new XMLHttpRequest();
      batchState.xhrs.add(xhr);
      xhr.open('PUT', `/api/rooms/${encodeURIComponent(batchState.roomId)}/upload/${encodeURIComponent(item.uploadId)}/chunk/${chunkIdx}`);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');

      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && !batchState.cancelled) {
          chunkBytesLoaded[chunkIdx] = e.loaded;
          updateItemBytes();
        }
      };

      xhr.onload = () => {
        batchState.xhrs.delete(xhr);
        if (xhr.status >= 200 && xhr.status < 300) {
          chunkBytesLoaded[chunkIdx] = end - start;
          updateItemBytes();
          resolve();
        } else {
          reject(new Error(`Chunk ${chunkIdx} failed (${xhr.status})`));
        }
      };

      xhr.onerror = () => {
        batchState.xhrs.delete(xhr);
        reject(new Error(`Network error on chunk ${chunkIdx}`));
      };

      xhr.onabort = () => {
        batchState.xhrs.delete(xhr);
        reject(new Error('CANCELLED'));
      };

      xhr.send(blobSlice);
    });

    const chunkWorker = async () => {
      while (!batchState.cancelled) {
        const idx = nextIndex++;
        if (idx >= totalChunks) return;

        let attempt = 0;
        while (attempt < 3) {
          try {
            await sendChunk(idx);
            break;
          } catch (err) {
            if (batchState.cancelled || err.message === 'CANCELLED') throw err;
            attempt++;
            chunkBytesLoaded[idx] = 0;
            if (attempt >= 3) throw err;
            await new Promise((r) => setTimeout(r, 350 * attempt));
          }
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: concurrency }, () => chunkWorker()));
      if (batchState.cancelled) throw new Error('CANCELLED');

      item.status = 'finalizing';
      refreshBatchUI(batchState);

      const completeRes = await fetch(`/api/rooms/${encodeURIComponent(batchState.roomId)}/upload/${encodeURIComponent(item.uploadId)}/complete`, {
        method: 'POST'
      });
      const completeData = await completeRes.json();
      if (!completeRes.ok || !completeData.success) {
        throw new Error(completeData.error || 'Failed to finalize file.');
      }

      batchState.uploadIds.delete(item.uploadId);
      item.loadedBytes = file.size;
      item.status = 'done';
      refreshBatchUI(batchState);

      if (shouldAutoPresentFn() && socket && currentRoomId) {
        socket.emit('media:present', { mediaId: completeData.media.id });
      }
      return completeData.media;
    } catch (err) {
      if (item.uploadId) {
        fetch(`/api/rooms/${encodeURIComponent(batchState.roomId)}/upload/${encodeURIComponent(item.uploadId)}`, { method: 'DELETE' }).catch(() => {});
        batchState.uploadIds.delete(item.uploadId);
      }
      item.status = batchState.cancelled || err.message === 'CANCELLED' ? 'cancelled' : 'error';
      refreshBatchUI(batchState);
      throw err;
    }
  }

  async function uploadFilesBatch(fileList, { autoPresentFirst = true } = {}) {
    const files = Array.from(fileList || []).filter(Boolean);
    if (files.length === 0) return;

    if (!currentRoomId) {
      showToast('Join a room first before uploading.', 'error');
      return;
    }

    if (activeUploadState) {
      showToast('An upload batch is already running. Cancel it first or wait for it to finish.', 'error');
      return;
    }

    if (tabBtnMedia) tabBtnMedia.click();

    const totalBytes = files.reduce((acc, f) => acc + (f.size || 0), 0);
    const batchState = {
      cancelled: false,
      roomId: currentRoomId,
      startTime: Date.now(),
      totalBytes,
      xhrs: new Set(),
      uploadIds: new Set(),
      items: files.map((file) => ({
        file,
        loadedBytes: 0,
        status: 'queued',
        uploadId: null,
        statusEl: null
      }))
    };
    activeUploadState = batchState;
    renderUploadBatchList(batchState);
    refreshBatchUI(batchState);

    let presentedOne = false;
    const shouldAutoPresentFn = () => {
      if (!autoPresentFirst || presentedOne) return false;
      if (currentActiveMedia || ScreenShareManager.isBroadcasting || ScreenShareManager.currentSharerSocketId) {
        return false;
      }
      presentedOne = true;
      return true;
    };

    // Saturate network with up to 6 total streams:
    // - All small files (<=2MB): 4 concurrent files
    // - Large/mixed files: 2 concurrent files x 3 chunk streams each = 6 parallel streams
    const hasLargeFiles = files.some((f) => f.size > 2 * 1024 * 1024);
    const maxConcurrentFiles = hasLargeFiles ? Math.min(2, files.length) : Math.min(4, files.length);
    const chunkConcurrency = maxConcurrentFiles > 1 ? 3 : 4;

    let nextFileIdx = 0;
    let successCount = 0;
    let failCount = 0;

    const fileWorker = async () => {
      while (!batchState.cancelled) {
        const idx = nextFileIdx++;
        if (idx >= batchState.items.length) return;
        const item = batchState.items[idx];
        try {
          await uploadSingleItem(batchState, item, { chunkConcurrency, shouldAutoPresentFn });
          successCount++;
        } catch (err) {
          if (batchState.cancelled || err.message === 'CANCELLED') return;
          failCount++;
          console.error(`[Upload] Error uploading ${item.file.name}:`, err);
        }
      }
    };

    await Promise.all(Array.from({ length: maxConcurrentFiles }, () => fileWorker()));

    const wasCancelled = batchState.cancelled;
    if (wasCancelled) {
      for (const uid of batchState.uploadIds) {
        fetch(`/api/rooms/${encodeURIComponent(batchState.roomId)}/upload/${encodeURIComponent(uid)}`, { method: 'DELETE' }).catch(() => {});
      }
    }

    hideUploadProgressUI();

    if (wasCancelled) {
      showToast('Uploads cancelled.', 'info');
    } else if (failCount === 0) {
      showToast(
        successCount === 1
          ? `Uploaded ${files[0].name}!`
          : `All ${successCount} media files uploaded fast!`,
        'success'
      );
    } else if (successCount > 0) {
      showToast(`Uploaded ${successCount} file(s), ${failCount} failed.`, 'info');
    } else {
      showToast('Upload failed.', 'error');
    }
  }

  function uploadFileToRoom(file, { autoPresent = true } = {}) {
    return uploadFilesBatch([file], { autoPresentFirst: autoPresent });
  }

  function showVideoCodecFallback(fileName, downloadUrl) {
    if (sharedMediaVideo) {
      sharedMediaVideo.pause();
      sharedMediaVideo.classList.add('hidden');
    }
    if (sharedMediaCodecFallback) {
      sharedMediaCodecFallback.classList.remove('hidden');
      if (codecFallbackTitle) {
        codecFallbackTitle.textContent = `${fileName || 'Video'} cannot play directly in browser`;
      }
      if (codecFallbackDownloadBtn) {
        if (downloadUrl) {
          codecFallbackDownloadBtn.href = downloadUrl;
          codecFallbackDownloadBtn.setAttribute('download', fileName || 'video');
          codecFallbackDownloadBtn.classList.remove('hidden');
        } else {
          codecFallbackDownloadBtn.classList.add('hidden');
        }
      }
    }
  }

  async function startInstantLocalMovie(file) {
    if (!file || !currentRoomId) return;
    try {
      if (isSharingLocalScreen) {
        ScreenShareManager.stopScreenShare();
      }
      hideSharedMediaStage();

      if (localInstantMovieUrl) {
        URL.revokeObjectURL(localInstantMovieUrl);
      }
      localInstantMovieUrl = URL.createObjectURL(file);
      isLocalInstantMovie = true;

      mainScreenVideo.classList.add('hidden');
      if (relayScreenCanvas) relayScreenCanvas.classList.add('hidden');
      noStreamPlaceholder.classList.add('hidden');
      videoFloatingControls.classList.add('hidden');
      presenterOverlay.classList.add('hidden');
      sharingLiveBadge.classList.add('hidden');

      sharedMediaContainer.classList.remove('hidden');
      if (sharedMediaBadge) {
        sharedMediaBadge.textContent = '⚡ LIVE INSTANT STREAM';
        sharedMediaBadge.classList.add('live-instant');
      }
      sharedMediaTitle.textContent = file.name;
      sharedMediaDownloadBtn.classList.add('hidden');
      if (sharedMediaCodecFallback) sharedMediaCodecFallback.classList.add('hidden');
      sharedMediaVideo.src = localInstantMovieUrl;
      sharedMediaVideo.classList.remove('hidden');

      await new Promise((resolve, reject) => {
        const onLoaded = () => {
          cleanup();
          resolve();
        };
        const onErr = () => {
          cleanup();
          reject(new Error('CODEC_UNSUPPORTED'));
        };
        const cleanup = () => {
          sharedMediaVideo.removeEventListener('loadeddata', onLoaded);
          sharedMediaVideo.removeEventListener('error', onErr);
        };
        sharedMediaVideo.addEventListener('loadeddata', onLoaded);
        sharedMediaVideo.addEventListener('error', onErr);
      });

      if (sharedMediaVideo.videoWidth === 0 || sharedMediaVideo.videoHeight === 0) {
        throw new Error('CODEC_UNSUPPORTED');
      }

      try {
        await sharedMediaVideo.play();
      } catch (playErr) {
        sharedMediaVideo.muted = true;
        await sharedMediaVideo.play().catch(() => {});
      }

      await ScreenShareManager.startMediaElementStream(sharedMediaVideo, () => currentParticipants);
      showToast(`Streaming ${file.name} live with 0s upload wait!`, 'success');
    } catch (err) {
      isLocalInstantMovie = false;
      if (localInstantMovieUrl) {
        URL.revokeObjectURL(localInstantMovieUrl);
        localInstantMovieUrl = null;
      }
      if (err && err.message === 'CODEC_UNSUPPORTED') {
        showVideoCodecFallback(file.name, null);
        showToast('This video codec (e.g. MKV HEVC/AC3) is not supported by browser playback. Open it in VLC and click Share Player Window.', 'error');
      } else {
        hideSharedMediaStage();
        noStreamPlaceholder.classList.remove('hidden');
        showToast(err.message || 'Could not start instant movie stream.', 'error');
      }
    }
  }

  function renderMediaFilesList() {
    if (!mediaFilesList || !mediaTabCount || !mediaEmptyNotice) return;
    mediaTabCount.textContent = roomMediaList.length;
    mediaEmptyNotice.classList.toggle('hidden', roomMediaList.length > 0);
    mediaFilesList.innerHTML = '';

    for (const item of roomMediaList) {
      const isActive = currentActiveMedia && currentActiveMedia.id === item.id;
      const li = document.createElement('li');
      li.className = `media-file-item ${isActive ? 'active' : ''}`;
      li.innerHTML = `
        <div class="media-item-main">
          <div class="media-item-icon">${getMediaCategoryIcon(item.category)}</div>
          <div class="media-item-info">
            <div class="media-item-name" title="${escapeHTML(item.name)}">${escapeHTML(item.name)}</div>
            <div class="media-item-meta">${escapeHTML(item.uploaderName)} • ${formatFileSize(item.size)}</div>
          </div>
        </div>
        <div class="media-item-actions">
          <button type="button" class="btn btn-primary btn-xs btn-present-media">${isActive ? 'Showing' : 'Watch'}</button>
          <a href="${escapeHTML(item.url)}" download="${escapeHTML(item.name)}" class="btn btn-secondary btn-xs" title="Download">⬇</a>
          <button type="button" class="btn btn-danger-outline btn-xs btn-delete-media" title="Delete">✕</button>
        </div>
      `;

      li.querySelector('.btn-present-media').addEventListener('click', () => {
        if (socket && currentRoomId) {
          socket.emit('media:present', { mediaId: item.id });
        }
      });

      li.querySelector('.btn-delete-media').addEventListener('click', () => {
        if (socket && currentRoomId) {
          socket.emit('media:delete', { mediaId: item.id });
        }
      });

      mediaFilesList.appendChild(li);
    }
  }

  function hideSharedMediaStage() {
    currentActiveMedia = null;
    if (sharedMediaVideo) {
      sharedMediaVideo.onerror = null;
      sharedMediaVideo.onloadedmetadata = null;
      sharedMediaVideo.pause();
      sharedMediaVideo.removeAttribute('src');
      sharedMediaVideo.load();
      sharedMediaVideo.classList.add('hidden');
    }
    if (sharedMediaCodecFallback) sharedMediaCodecFallback.classList.add('hidden');
    if (sharedMediaBadge) {
      sharedMediaBadge.textContent = 'SHARED FILE';
      sharedMediaBadge.classList.remove('live-instant');
    }
    if (sharedMediaAudio) {
      sharedMediaAudio.pause();
      sharedMediaAudio.removeAttribute('src');
      sharedMediaAudio.load();
    }
    if (sharedMediaAudioBox) sharedMediaAudioBox.classList.add('hidden');
    if (sharedMediaImage) {
      sharedMediaImage.removeAttribute('src');
      sharedMediaImage.classList.add('hidden');
    }
    if (sharedMediaFrame) {
      sharedMediaFrame.removeAttribute('src');
      sharedMediaFrame.classList.add('hidden');
    }
    if (sharedMediaText) {
      sharedMediaText.textContent = '';
      sharedMediaText.classList.add('hidden');
    }
    if (sharedMediaFileCard) sharedMediaFileCard.classList.add('hidden');
    if (sharedMediaContainer) sharedMediaContainer.classList.add('hidden');
    renderMediaFilesList();
  }

  async function showSharedMediaStage(media, activeState) {
    if (!media || !sharedMediaContainer) return;

    // Reset screen share visuals if any (without stopping unless needed)
    mainScreenVideo.classList.add('hidden');
    if (relayScreenCanvas) relayScreenCanvas.classList.add('hidden');
    noStreamPlaceholder.classList.add('hidden');
    videoFloatingControls.classList.add('hidden');
    presenterOverlay.classList.add('hidden');
    sharingLiveBadge.classList.add('hidden');
    if (sharingBadgeText) sharingBadgeText.textContent = 'LIVE STREAM';

    hideSharedMediaStage();
    currentActiveMedia = media;
    sharedMediaContainer.classList.remove('hidden');
    sharedMediaTitle.textContent = `${media.name} (${activeState?.presenterName || media.uploaderName})`;
    sharedMediaDownloadBtn.classList.remove('hidden');
    sharedMediaDownloadBtn.href = media.url;
    sharedMediaDownloadBtn.setAttribute('download', media.name);

    if (media.category === 'video') {
      sharedMediaVideo.src = media.url;
      sharedMediaVideo.classList.remove('hidden');
      sharedMediaVideo.onerror = () => {
        if (currentActiveMedia && currentActiveMedia.id === media.id) {
          showVideoCodecFallback(media.name, media.url);
        }
      };
      sharedMediaVideo.onloadedmetadata = () => {
        if (currentActiveMedia && currentActiveMedia.id === media.id && sharedMediaVideo.videoWidth === 0) {
          showVideoCodecFallback(media.name, media.url);
        }
      };
      applyRemoteMediaSync(activeState || { mediaId: media.id, isPlaying: false, currentTime: 0 }, true);
    } else if (media.category === 'audio') {
      sharedMediaAudioName.textContent = media.name;
      sharedMediaAudio.src = media.url;
      sharedMediaAudioBox.classList.remove('hidden');
      applyRemoteMediaSync(activeState || { mediaId: media.id, isPlaying: false, currentTime: 0 }, true);
    } else if (media.category === 'image') {
      sharedMediaImage.src = media.url;
      sharedMediaImage.classList.remove('hidden');
    } else if (media.category === 'pdf') {
      sharedMediaFrame.src = media.url;
      sharedMediaFrame.classList.remove('hidden');
    } else if (media.category === 'text') {
      sharedMediaText.textContent = 'Loading preview...';
      sharedMediaText.classList.remove('hidden');
      try {
        const res = await fetch(`/api/rooms/${encodeURIComponent(currentRoomId)}/media/${encodeURIComponent(media.id)}/text`);
        const data = await res.json();
        sharedMediaText.textContent = data.text || '(Empty file)';
      } catch (e) {
        sharedMediaText.textContent = 'Unable to preview text file. Use Download button above.';
      }
    } else {
      sharedMediaFileName.textContent = media.name;
      sharedMediaFileInfo.textContent = `${formatFileSize(media.size)} • Uploaded by ${media.uploaderName}`;
      sharedMediaFileCardDownload.href = media.url;
      sharedMediaFileCardDownload.setAttribute('download', media.name);
      sharedMediaFileCard.classList.remove('hidden');
    }

    renderMediaFilesList();
  }

  function applyRemoteMediaSync(syncData, initialLoad = false) {
    if (!currentActiveMedia || !syncData || syncData.mediaId !== currentActiveMedia.id) return;
    const player = currentActiveMedia.category === 'video'
      ? sharedMediaVideo
      : currentActiveMedia.category === 'audio'
        ? sharedMediaAudio
        : null;
    if (!player) return;

    isApplyingRemoteSync = true;
    const targetTime = Number(syncData.currentTime);
    if (Number.isFinite(targetTime) && Math.abs((player.currentTime || 0) - targetTime) > (initialLoad ? 0.2 : 1.0)) {
      try {
        player.currentTime = targetTime;
      } catch (e) {}
    }

    if (syncData.isPlaying) {
      player.play().catch(() => {
        if (player === sharedMediaVideo) {
          player.muted = true;
          player.play().catch(() => {});
          showToast('Synced video started muted. Unmute in player controls.', 'info');
        }
      });
    } else if (!initialLoad) {
      player.pause();
    }

    setTimeout(() => {
      isApplyingRemoteSync = false;
    }, 250);
  }

  // ==========================================================================
  // Room Actions (Create, Join, Leave, Copy Link)
  // ==========================================================================
  async function createRoom(roomName, customCode) {
    try {
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          roomName,
          customCode,
          hostId: UserStorage.getUserId(),
          hostName: UserStorage.getSavedUsername()
        })
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to create room');
      }

      joinRoom(data.room.id);
    } catch (err) {
      console.error('[App] Create room error:', err);
      showToast(err.message || 'Failed to create room', 'error');
    }
  }

  function joinRoom(roomId) {
    if (!roomId) return;
    const cleanId = String(roomId).trim().toLowerCase();

    currentRoomId = cleanId;
    isRoomAdmin = false;
    try { sessionStorage.setItem('watchroom_active_room', cleanId); } catch (e) {}

    // Switch view to Room (keep room code/copy buttons hidden until server confirms isAdmin)
    lobbyView.classList.add('hidden');
    roomView.classList.remove('hidden');
    headerRoomInfo.classList.remove('hidden');
    headerRoomActions.classList.remove('hidden');
    headerLeaveRoomBtn.classList.remove('hidden');
    updateRoomHeaderUI(cleanId, 'Loading...');

    // Connect socket and join
    const sock = connectSocket();
    if (sock.connected) {
      sock.emit('room:join', {
        roomId: cleanId,
        userId: UserStorage.getUserId(),
        userName: UserStorage.getSavedUsername()
      });
    }
  }

  function leaveRoom() {
    if (!currentRoomId) return;

    // Abort active upload if running
    if (activeUploadState) {
      activeUploadState.cancelled = true;
      for (const xhr of activeUploadState.xhrs) {
        try { xhr.abort(); } catch (e) {}
      }
      hideUploadProgressUI();
    }

    // Reset WebRTC & shared media state
    ScreenShareManager.reset();
    updateMicButtonUI(false);
    hideSharedMediaStage();
    handleScreenInactive();
    roomMediaList = [];
    renderMediaFilesList();
    roomPrivateList = [];
    resetPrivateChatUI();
    renderPrivateRoomsList();
    switchChatMode('public');
    bigScreenChatMinimized = false;
    bigScreenUnreadCount = 0;
    if (bigScreenChatFeed) bigScreenChatFeed.innerHTML = '';
    if (stageContainer) stageContainer.classList.remove('mobile-stage-maximized');
    if (theaterIconExpand && theaterIconRestore) {
      theaterIconExpand.classList.remove('hidden');
      theaterIconRestore.classList.add('hidden');
    }
    syncBigScreenChatVisibility();

    if (socket) {
      socket.emit('room:leave');
    }

    try { sessionStorage.removeItem('watchroom_active_room'); } catch (e) {}
    currentRoomId = null;
    currentRoomName = null;
    isRoomAdmin = false;
    currentParticipants = [];

    // Switch view to Lobby
    roomView.classList.add('hidden');
    headerRoomInfo.classList.add('hidden');
    headerRoomActions.classList.add('hidden');
    headerLeaveRoomBtn.classList.add('hidden');
    lobbyView.classList.remove('hidden');

    updateBrowserUrl(null, false);
    showToast('You left the room.', 'success');
  }

  function triggerBadgeCopiedAnim(el) {
    if (!el) return;
    el.classList.add('copied-active');
    setTimeout(() => el.classList.remove('copied-active'), 1200);
  }

  function copyRoomLink() {
    if (!currentRoomId || !isRoomAdmin) return;
    triggerBadgeCopiedAnim(headerRoomBadge);
    triggerBadgeCopiedAnim(stageCopyCodePill);
    const url = `${window.location.origin}/?room=${encodeURIComponent(currentRoomId)}`;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url)
        .then(() => showToast('Room link copied to clipboard! 📋', 'success'))
        .catch(() => fallbackCopyText(url));
    } else {
      fallbackCopyText(url);
    }
  }

  function fallbackCopyText(text) {
    const input = document.createElement('input');
    input.value = text;
    document.body.appendChild(input);
    input.select();
    try {
      document.execCommand('copy');
      showToast('Room link copied to clipboard! 📋', 'success');
    } catch (e) {
      showToast('Could not copy link automatically.', 'error');
    }
    document.body.removeChild(input);
  }

  function updateRoomHeaderUI(roomId, roomName) {
    headerRoomName.textContent = roomName;
    roomStageName.textContent = roomName;

    // Room Code & Invite Link controls are strictly visible to Admin only
    if (isRoomAdmin) {
      headerRoomCodeText.textContent = roomId.toUpperCase();
      roomStageCode.textContent = roomId.toUpperCase();
      if (headerRoomBadge) headerRoomBadge.classList.remove('hidden');
      if (headerCopyLinkBtn) headerCopyLinkBtn.classList.remove('hidden');
      if (stageCopyCodePill) stageCopyCodePill.classList.remove('hidden');
      if (btnDockCopyLink) btnDockCopyLink.classList.remove('hidden');
    } else {
      headerRoomCodeText.textContent = '••••••';
      roomStageCode.textContent = 'PRIVATE';
      if (headerRoomBadge) headerRoomBadge.classList.add('hidden');
      if (headerCopyLinkBtn) headerCopyLinkBtn.classList.add('hidden');
      if (stageCopyCodePill) stageCopyCodePill.classList.add('hidden');
      if (btnDockCopyLink) btnDockCopyLink.classList.add('hidden');
    }
  }

  // ==========================================================================
  // Password-Protected Private Couple Chat
  // ==========================================================================
  function switchChatMode(mode) {
    currentChatMode = mode === 'private' ? 'private' : 'public';
    if (btnChatModePublic) btnChatModePublic.classList.toggle('active', currentChatMode === 'public');
    if (btnChatModePrivate) btnChatModePrivate.classList.toggle('active', currentChatMode === 'private');
    if (publicChatPane) publicChatPane.classList.toggle('hidden', currentChatMode !== 'public');
    if (privateChatPane) privateChatPane.classList.toggle('hidden', currentChatMode !== 'private');

    if (currentChatMode === 'private') {
      if (privateChatUnreadDot) privateChatUnreadDot.classList.add('hidden');
      if (privateMessagesContainer) {
        privateMessagesContainer.scrollTop = privateMessagesContainer.scrollHeight;
      }
    } else {
      ChatManager.scrollToBottom();
    }
  }

  function clearPrivateMessages() {
    if (!privateMessagesContainer) return;
    privateMessagesContainer.innerHTML = `
      <div class="chat-start-notice private-notice">
        <span class="notice-icon">🔐</span>
        <span>Private couple room — nobody else in the watch room can see these messages.</span>
      </div>
    `;
  }

  function resetPrivateChatUI() {
    activePrivateRoom = null;
    clearPrivateMessages();
    if (privateActiveChatView) privateActiveChatView.classList.add('hidden');
    if (privateLobbyView) privateLobbyView.classList.remove('hidden');
  }

  function renderPrivateRoomsList() {
    if (!privateRoomsList || !privateRoomsEmptyNotice || !privateRoomsCountNum) return;
    privateRoomsCountNum.textContent = roomPrivateList.length;
    if (privateChatCountBadge) {
      privateChatCountBadge.textContent = roomPrivateList.length;
      privateChatCountBadge.classList.toggle('hidden', roomPrivateList.length === 0);
    }
    privateRoomsEmptyNotice.classList.toggle('hidden', roomPrivateList.length > 0);
    privateRoomsList.innerHTML = '';

    for (const pr of roomPrivateList) {
      const li = document.createElement('li');
      li.className = 'private-room-item';

      const rowTop = document.createElement('div');
      rowTop.className = 'private-room-row';
      const titleWrap = document.createElement('div');
      const nameEl = document.createElement('div');
      nameEl.className = 'private-room-name';
      nameEl.textContent = `🔒 ${pr.name}`;
      const metaEl = document.createElement('div');
      metaEl.className = 'private-room-meta';
      metaEl.textContent = `Created by ${pr.creatorName} • ${pr.memberCount} inside`;
      titleWrap.appendChild(nameEl);
      titleWrap.appendChild(metaEl);
      rowTop.appendChild(titleWrap);
      li.appendChild(rowTop);

      const isCurrent = activePrivateRoom && activePrivateRoom.id === pr.id;
      if (isCurrent) {
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'btn btn-primary btn-xs';
        openBtn.textContent = 'Open Unlocked Chat';
        openBtn.addEventListener('click', () => {
          if (privateLobbyView) privateLobbyView.classList.add('hidden');
          if (privateActiveChatView) privateActiveChatView.classList.remove('hidden');
          switchChatMode('private');
        });
        li.appendChild(openBtn);
      } else {
        const unlockForm = document.createElement('form');
        unlockForm.className = 'private-unlock-form';
        const passInput = document.createElement('input');
        passInput.type = 'password';
        passInput.className = 'chat-input private-unlock-input';
        passInput.placeholder = 'Enter password to unlock...';
        passInput.required = true;
        const unlockBtn = document.createElement('button');
        unlockBtn.type = 'submit';
        unlockBtn.className = 'btn btn-primary btn-xs';
        unlockBtn.textContent = 'Unlock';
        unlockForm.appendChild(passInput);
        unlockForm.appendChild(unlockBtn);
        unlockForm.addEventListener('submit', (e) => {
          e.preventDefault();
          const pwd = passInput.value;
          if (!pwd || !socket || !currentRoomId) return;
          socket.emit('private:join', { privateRoomId: pr.id, password: pwd });
          passInput.value = '';
        });
        li.appendChild(unlockForm);
      }

      privateRoomsList.appendChild(li);
    }
  }

  function emitPrivateReaction(messageId, emoji) {
    if (!socket || !currentRoomId || !activePrivateRoom || !messageId || !emoji) return;
    socket.emit('private:react', {
      privateRoomId: activePrivateRoom.id,
      messageId,
      emoji
    });
  }

  function appendPrivateMessage(msg) {
    if (!privateMessagesContainer || !msg) return;
    const isMe = String(msg.senderId) === String(UserStorage.getUserId());
    const timeStr = ChatManager.formatLocalTime(msg.timestamp);

    const row = document.createElement('div');
    row.className = `chat-message-row ${isMe ? 'me' : 'other'}`;

    const header = document.createElement('div');
    header.className = 'message-header';
    const nameSpan = document.createElement('span');
    nameSpan.className = 'sender-name';
    nameSpan.textContent = isMe ? 'You' : msg.senderName;
    const timeSpan = document.createElement('span');
    timeSpan.className = 'message-time';
    timeSpan.textContent = timeStr;
    header.appendChild(nameSpan);
    header.appendChild(timeSpan);

    const bubble = document.createElement('div');
    bubble.className = 'message-bubble';
    bubble.textContent = msg.text;

    row.appendChild(header);
    row.appendChild(bubble);
    if (msg.id) {
      ChatManager.bindMessageReactions(row, bubble, msg.id, emitPrivateReaction);
    }
    privateMessagesContainer.appendChild(row);
    privateMessagesContainer.scrollTop = privateMessagesContainer.scrollHeight;

    if (!isMe && (currentChatMode !== 'private' || !ChatManager.isTabActive)) {
      if (privateChatUnreadDot) privateChatUnreadDot.classList.remove('hidden');
      ChatManager.playNotificationSound();
    }
  }

  // ==========================================================================
  // Participants List Rendering
  // ==========================================================================
  function renderParticipantsList(participants = []) {
    const count = participants.length;
    presenceCountText.textContent = `${count} Online`;
    participantsTabCount.textContent = count;
    participantsTotalNum.textContent = count;

    participantsList.innerHTML = '';

    for (const p of participants) {
      const isMe = String(p.userId) === String(UserStorage.getUserId());
      const initials = UserStorage.getInitials(p.userName);
      const avatarBg = UserStorage.getUserColor(p.userName);

      const li = document.createElement('li');
      li.className = 'participant-item';

      li.innerHTML = `
        <div class="participant-left">
          <div class="participant-avatar" style="background: ${avatarBg}">${initials}</div>
          <div class="participant-info">
            <div class="participant-name-row">
              <span class="participant-name">${escapeHTML(p.userName)}</span>
              ${isMe ? '<span class="you-tag">You</span>' : ''}
              ${p.isAdmin ? '<span class="admin-tag">Admin</span>' : ''}
            </div>
            <span class="participant-status-text">
              <span class="status-dot-sm"></span>
              Online
            </span>
          </div>
        </div>
        ${p.isSharingScreen ? '<span class="participant-screen-badge">🖥️ Sharing</span>' : ''}
      `;

      participantsList.appendChild(li);
    }
  }

  // ==========================================================================
  // Event Listeners Setup
  // ==========================================================================
  function setupEventListeners() {
    // 1. First Visit Onboarding Form
    onboardingNameForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const rawName = onboardingNameInput.value.trim();
      if (rawName.length < 2) {
        showToast('Please enter at least 2 characters', 'error');
        return;
      }

      UserStorage.saveUsername(rawName);
      refreshUserIdentityUI();
      hideOnboardingModal();
      showToast(`Welcome, ${rawName}!`, 'success');

      // Check if URL has a pending room to join
      checkUrlForRoom();
    });

    // 2. Change Name Modal
    btnOpenChangeName.addEventListener('click', openChangeNameModal);
    lobbyChangeNameBtn.addEventListener('click', openChangeNameModal);
    const userProfileWidgetEl = document.getElementById('userProfileWidget');
    if (userProfileWidgetEl) {
      userProfileWidgetEl.addEventListener('click', (e) => {
        if (e.target.closest('#btnOpenChangeName')) return;
        openChangeNameModal();
      });
    }
    btnCancelChangeName.addEventListener('click', closeChangeNameModal);

    changeNameForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const newName = changeNameInput.value.trim();
      if (newName.length < 2) {
        showToast('Please enter at least 2 characters', 'error');
        return;
      }

      const saved = UserStorage.saveUsername(newName);
      refreshUserIdentityUI();
      closeChangeNameModal();

      // If active in a room, notify socket server
      if (socket && currentRoomId) {
        socket.emit('user:change-name', { newName: saved });
      }

      showToast(`Name updated to ${saved}!`, 'success');
    });

    // 3. Create Room Form
    createRoomForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = createRoomNameInput.value.trim();
      const code = createCustomCodeInput.value.trim();
      createRoom(name, code);
    });

    // 4. Join Room Form
    joinRoomForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const raw = joinRoomCodeInput.value.trim();
      if (!raw) return;

      let extractedCode = raw;
      // Handle pasted full URL: http://domain.com/?room=xyz or /room/xyz
      try {
        if (raw.includes('http://') || raw.includes('https://')) {
          const parsed = new URL(raw);
          const qRoom = parsed.searchParams.get('room');
          if (qRoom) {
            extractedCode = qRoom;
          } else {
            const parts = parsed.pathname.split('/').filter(Boolean);
            if (parts[0] === 'room' && parts[1]) {
              extractedCode = parts[1];
            }
          }
        }
      } catch (err) {}

      joinRoom(extractedCode);
    });

    // 5. Copy Link Buttons
    headerCopyLinkBtn.addEventListener('click', copyRoomLink);
    btnDockCopyLink.addEventListener('click', copyRoomLink);
    headerRoomBadge.addEventListener('click', copyRoomLink);
    stageCopyCodePill.addEventListener('click', copyRoomLink);

    // 6. Leave Room Buttons
    headerLeaveRoomBtn.addEventListener('click', leaveRoom);
    btnDockLeaveRoom.addEventListener('click', leaveRoom);
    brandLogoLink.addEventListener('click', (e) => {
      if (currentRoomId) {
        e.preventDefault();
        leaveRoom();
      }
    });

    // 7. Screen Sharing & Mobile Broadcast Toggle Button
    const triggerShareScreen = async () => {
      if (isSharingLocalScreen) {
        ScreenShareManager.stopScreenShare();
      } else {
        try {
          await ScreenShareManager.startScreenShare(() => currentParticipants);
        } catch (err) {
          if (err.message === 'MOBILE_NOT_SUPPORTED') {
            mobileWarningModal.classList.remove('hidden');
          } else if (err.message === 'PERMISSION_DENIED') {
            showToast('Screen sharing permission cancelled.', 'error');
          } else {
            const check = ScreenShareManager.canShareScreen();
            if (check.isMobile) {
              mobileWarningModal.classList.remove('hidden');
            } else {
              showToast(err.message || 'Could not start screen sharing.', 'error');
            }
          }
        }
      }
    };

    btnToggleShareScreen.addEventListener('click', triggerShareScreen);
    emptyStateShareBtn.addEventListener('click', triggerShareScreen);

    if (btnMobileStreamCamera) {
      btnMobileStreamCamera.addEventListener('click', async () => {
        mobileWarningModal.classList.add('hidden');
        try {
          await ScreenShareManager.startCameraShare(() => currentParticipants, 'environment');
          showToast('Live camera broadcast started!', 'success');
        } catch (err) {
          showToast(err.message === 'PERMISSION_DENIED'
            ? 'Camera/mic permission cancelled.'
            : (err.message || 'Could not start camera broadcast.'), 'error');
        }
      });
    }

    if (btnSwitchCamera) {
      btnSwitchCamera.addEventListener('click', async () => {
        try {
          await ScreenShareManager.switchCamera();
        } catch (err) {
          showToast('Could not switch camera: ' + err.message, 'error');
        }
      });
    }

    if (btnMobileUploadMedia) {
      btnMobileUploadMedia.addEventListener('click', () => {
        mobileWarningModal.classList.add('hidden');
        if (roomFileInput) roomFileInput.click();
      });
    }

    btnDismissMobileWarning.addEventListener('click', () => {
      mobileWarningModal.classList.add('hidden');
    });

    // 7b. Shared Media Upload, Drag-Drop & Synced Controls
    const openFilePicker = () => {
      if (roomFileInput) roomFileInput.click();
    };
    if (btnDockUploadMedia) btnDockUploadMedia.addEventListener('click', openFilePicker);
    if (emptyStateUploadBtn) emptyStateUploadBtn.addEventListener('click', openFilePicker);
    if (emptyStateInstantBtn) {
      emptyStateInstantBtn.addEventListener('click', () => {
        if (instantMovieInput) instantMovieInput.click();
      });
    }
    if (btnTabUploadFile) btnTabUploadFile.addEventListener('click', openFilePicker);
    if (btnCodecFallbackShareScreen) {
      btnCodecFallbackShareScreen.addEventListener('click', () => {
        if (isLocalInstantMovie) {
          ScreenShareManager.stopScreenShare();
        } else {
          hideSharedMediaStage();
        }
        triggerShareScreen();
      });
    }
    if (btnSharedMediaFullscreen && theaterWrapper) {
      btnSharedMediaFullscreen.addEventListener('click', () => {
        const isFs = document.fullscreenElement || document.webkitFullscreenElement;
        if (!isFs) {
          if (theaterWrapper.requestFullscreen) {
            theaterWrapper.requestFullscreen().catch(() => {});
          } else if (sharedMediaVideo && sharedMediaVideo.webkitEnterFullscreen) {
            sharedMediaVideo.webkitEnterFullscreen();
          }
        } else if (document.exitFullscreen) {
          document.exitFullscreen();
        }
      });
    }
    if (btnTabInstantMovie) {
      btnTabInstantMovie.addEventListener('click', () => {
        if (instantMovieInput) instantMovieInput.click();
      });
    }

    if (btnCancelUpload) {
      btnCancelUpload.addEventListener('click', () => {
        if (!activeUploadState) return;
        activeUploadState.cancelled = true;
        for (const xhr of activeUploadState.xhrs) {
          try { xhr.abort(); } catch (e) {}
        }
      });
    }

    if (roomFileInput) {
      roomFileInput.addEventListener('change', (e) => {
        const files = e.target.files ? Array.from(e.target.files) : [];
        if (files.length > 0) {
          uploadFilesBatch(files, { autoPresentFirst: true });
        }
        roomFileInput.value = '';
      });
    }

    if (instantMovieInput) {
      instantMovieInput.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (file) {
          startInstantLocalMovie(file);
        }
        instantMovieInput.value = '';
      });
    }

    if (theaterWrapper && stageDropOverlay) {
      let dragDepth = 0;
      theaterWrapper.addEventListener('dragenter', (e) => {
        if (!currentRoomId) return;
        e.preventDefault();
        dragDepth++;
        stageDropOverlay.classList.remove('hidden');
      });
      theaterWrapper.addEventListener('dragover', (e) => {
        if (!currentRoomId) return;
        e.preventDefault();
      });
      theaterWrapper.addEventListener('dragleave', () => {
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) stageDropOverlay.classList.add('hidden');
      });
      theaterWrapper.addEventListener('drop', (e) => {
        e.preventDefault();
        dragDepth = 0;
        stageDropOverlay.classList.add('hidden');
        const files = e.dataTransfer && e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
        if (files.length > 0 && currentRoomId) {
          uploadFilesBatch(files, { autoPresentFirst: true });
        }
      });
    }

    if (btnCloseSharedMedia) {
      btnCloseSharedMedia.addEventListener('click', () => {
        if (isLocalInstantMovie) {
          ScreenShareManager.stopScreenShare();
          return;
        }
        if (socket && currentRoomId) {
          socket.emit('media:close');
        }
      });
    }

    const bindMediaSyncEvents = (el) => {
      if (!el) return;
      const emitSync = (action) => {
        if (isApplyingRemoteSync || !socket || !currentRoomId || !currentActiveMedia) return;
        socket.emit('media:sync', {
          mediaId: currentActiveMedia.id,
          action,
          currentTime: el.currentTime || 0,
          playbackRate: el.playbackRate || 1
        });
      };
      el.addEventListener('play', () => emitSync('play'));
      el.addEventListener('pause', () => emitSync('pause'));
      el.addEventListener('seeked', () => emitSync(el.paused ? 'pause' : 'play'));
    };
    bindMediaSyncEvents(sharedMediaVideo);
    bindMediaSyncEvents(sharedMediaAudio);

    // 8. Chat Form Submit
    chatForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = chatInput.value.trim();
      if (!text) return;

      if (!socket || !currentRoomId) {
        showToast('You are not currently in a room.', 'error');
        return;
      }

      socket.emit('chat:send', { text });
      chatInput.value = '';
      chatInput.focus();
    });

    // 9. Quick Emoji Buttons & Private Couple Chat Listeners
    document.querySelectorAll('.quick-emoji-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const emoji = btn.getAttribute('data-emoji');
        if (btn.classList.contains('private-emoji-btn') && privateChatInput) {
          privateChatInput.value += emoji;
          privateChatInput.focus();
        } else {
          chatInput.value += emoji;
          chatInput.focus();
        }
      });
    });

    if (btnChatModePublic) {
      btnChatModePublic.addEventListener('click', () => switchChatMode('public'));
    }
    if (btnChatModePrivate) {
      btnChatModePrivate.addEventListener('click', () => switchChatMode('private'));
    }

    if (createPrivateRoomForm) {
      createPrivateRoomForm.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!socket || !currentRoomId) {
          showToast('Join a watch room first.', 'error');
          return;
        }
        const name = (privateRoomNameInput.value || '').trim();
        const password = privateRoomPasswordInput.value || '';
        if (!name || !password) {
          showToast('Enter both room name and password.', 'error');
          return;
        }
        socket.emit('private:create', { name, password });
        privateRoomNameInput.value = '';
        privateRoomPasswordInput.value = '';
      });
    }

    if (btnLeavePrivateRoom) {
      btnLeavePrivateRoom.addEventListener('click', () => {
        if (socket && activePrivateRoom) {
          socket.emit('private:leave', { privateRoomId: activePrivateRoom.id });
        } else {
          resetPrivateChatUI();
        }
      });
    }

    if (privateChatForm) {
      privateChatForm.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!socket || !currentRoomId || !activePrivateRoom) {
          showToast('Unlock a private room first.', 'error');
          return;
        }
        const text = (privateChatInput.value || '').trim();
        if (!text) return;
        socket.emit('private:send', { privateRoomId: activePrivateRoom.id, text });
        privateChatInput.value = '';
        privateChatInput.focus();
      });
    }

    // 10. Sidebar Tab Switches
    const activateSidebarTab = (tabName) => {
      const tabs = [
        { name: 'chat', btn: tabBtnChat, pane: chatTab },
        { name: 'media', btn: tabBtnMedia, pane: mediaTab },
        { name: 'participants', btn: tabBtnParticipants, pane: participantsTab }
      ];
      for (const t of tabs) {
        if (t.btn) t.btn.classList.toggle('active', t.name === tabName);
        if (t.pane) t.pane.classList.toggle('active', t.name === tabName);
      }
      ChatManager.setTabActive(tabName === 'chat');
    };

    tabBtnChat.addEventListener('click', () => activateSidebarTab('chat'));
    if (tabBtnMedia) tabBtnMedia.addEventListener('click', () => activateSidebarTab('media'));
    tabBtnParticipants.addEventListener('click', () => activateSidebarTab('participants'));

    // 11. Mobile Stage & Chat Controls
    if (btnMobileToggleStage) {
      btnMobileToggleStage.addEventListener('click', () => {
        if (!stageContainer) return;
        stageContainer.classList.toggle('mobile-stage-collapsed');
        const isCollapsed = stageContainer.classList.contains('mobile-stage-collapsed');
        if (iconCollapseStage && iconExpandStage) {
          if (isCollapsed) {
            iconCollapseStage.classList.add('hidden');
            iconExpandStage.classList.remove('hidden');
            btnMobileToggleStage.title = 'Show video stage';
          } else {
            iconCollapseStage.classList.remove('hidden');
            iconExpandStage.classList.add('hidden');
            btnMobileToggleStage.title = 'Hide video stage';
          }
        }
        setTimeout(() => {
          ChatManager.scrollToBottom();
        }, 150);
      });
    }

    if (btnMobileToggleSidebar) {
      btnMobileToggleSidebar.addEventListener('click', () => {
        // If stage was collapsed, restore split view
        if (stageContainer && stageContainer.classList.contains('mobile-stage-collapsed')) {
          stageContainer.classList.remove('mobile-stage-collapsed');
          if (iconCollapseStage && iconExpandStage) {
            iconCollapseStage.classList.remove('hidden');
            iconExpandStage.classList.add('hidden');
          }
        }
        // Activate Chat tab and focus input
        tabBtnChat.click();
        chatInput.focus();
        setTimeout(() => {
          ChatManager.scrollToBottom();
        }, 150);
      });
    }

    if (btnMobileCloseSidebar) {
      btnMobileCloseSidebar.addEventListener('click', () => {
        roomSidebar.classList.remove('mobile-open');
      });
    }

    // Auto-scroll chat on mobile virtual keyboard popup
    chatInput.addEventListener('focus', () => {
      setTimeout(() => {
        ChatManager.scrollToBottom();
      }, 300);
    });

    // 12. Floating Video Controls, Theater Mode & Transparent Big-Screen Chat
    if (btnReconnectStream) {
      btnReconnectStream.addEventListener('click', () => {
        ScreenShareManager.reconnectStream();
        showToast('Resyncing stream...', 'info');
      });
    }

    if (btnToggleTheater) {
      btnToggleTheater.addEventListener('click', () => {
        if (!stageContainer) return;
        const isMaximized = stageContainer.classList.toggle('mobile-stage-maximized');
        if (theaterIconExpand && theaterIconRestore) {
          if (isMaximized) {
            theaterIconExpand.classList.add('hidden');
            theaterIconRestore.classList.remove('hidden');
            btnToggleTheater.title = 'Restore split view';
          } else {
            theaterIconExpand.classList.remove('hidden');
            theaterIconRestore.classList.add('hidden');
            btnToggleTheater.title = 'Maximize video';
          }
        }
        syncBigScreenChatVisibility();
      });
    }

    if (btnFloatingChatPill) {
      btnFloatingChatPill.addEventListener('click', () => {
        bigScreenChatMinimized = false;
        syncBigScreenChatVisibility();
        if (bigScreenChatInput) bigScreenChatInput.focus();
      });
    }

    if (btnMinimizeBigChat) {
      btnMinimizeBigChat.addEventListener('click', () => {
        bigScreenChatMinimized = true;
        syncBigScreenChatVisibility();
      });
    }

    if (btnRestoreFromBigChat) {
      btnRestoreFromBigChat.addEventListener('click', () => {
        if (document.fullscreenElement || document.webkitFullscreenElement) {
          if (document.exitFullscreen) document.exitFullscreen();
          else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
        }
        if (stageContainer && stageContainer.classList.contains('mobile-stage-maximized')) {
          stageContainer.classList.remove('mobile-stage-maximized');
          if (theaterIconExpand && theaterIconRestore) {
            theaterIconExpand.classList.remove('hidden');
            theaterIconRestore.classList.add('hidden');
          }
        }
        syncBigScreenChatVisibility();
      });
    }

    if (bigScreenChatForm && bigScreenChatInput) {
      bigScreenChatForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const text = bigScreenChatInput.value.trim();
        if (!text || !socket || !currentRoomId) return;
        socket.emit('chat:send', { text });
        bigScreenChatInput.value = '';
      });
    }

    document.addEventListener('fullscreenchange', syncBigScreenChatVisibility);
    document.addEventListener('webkitfullscreenchange', syncBigScreenChatVisibility);

    btnToggleFullscreen.addEventListener('click', () => {
      const isFs = document.fullscreenElement || document.webkitFullscreenElement;
      if (!isFs) {
        if (theaterWrapper.requestFullscreen) {
          theaterWrapper.requestFullscreen().catch(() => {
            // iOS Safari fallback: request fullscreen on the video element itself
            if (mainScreenVideo && mainScreenVideo.webkitEnterFullscreen) {
              mainScreenVideo.webkitEnterFullscreen();
            } else if (mainScreenVideo && mainScreenVideo.requestFullscreen) {
              mainScreenVideo.requestFullscreen().catch(() => {});
            } else if (btnToggleTheater) {
              btnToggleTheater.click();
            }
          });
        } else if (mainScreenVideo && mainScreenVideo.webkitEnterFullscreen) {
          mainScreenVideo.webkitEnterFullscreen();
        } else if (mainScreenVideo && mainScreenVideo.requestFullscreen) {
          mainScreenVideo.requestFullscreen().catch(() => {});
        } else if (btnToggleTheater) {
          btnToggleTheater.click();
        }
      } else {
        if (document.exitFullscreen) {
          document.exitFullscreen();
        } else if (document.webkitExitFullscreen) {
          document.webkitExitFullscreen();
        }
      }
    });

    btnTogglePip.addEventListener('click', async () => {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (document.pictureInPictureEnabled && mainScreenVideo) {
        try {
          await mainScreenVideo.requestPictureInPicture();
        } catch (e) {
          showToast('Picture-in-Picture failed: ' + e.message, 'error');
        }
      }
    });

    btnToggleAudio.addEventListener('click', () => {
      mainScreenVideo.muted = !mainScreenVideo.muted;
      syncAudioMuteUI();
      if (!mainScreenVideo.muted && mainScreenVideo.paused) {
        mainScreenVideo.play().catch(() => {});
      }
    });

    if (unmuteBannerBtn) {
      unmuteBannerBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        unmuteViewerAudio();
        showToast('Audio turned on!', 'success');
      });
    }

    if (theaterWrapper) {
      theaterWrapper.addEventListener('click', (e) => {
        if (isSharingLocalScreen || !mainScreenVideo.muted || mainScreenVideo.classList.contains('hidden')) return;
        if (e.target.closest('button, a, input, .big-screen-chat-overlay, .video-floating-controls')) return;
        unmuteViewerAudio();
        showToast('Audio turned on!', 'success');
      });
    }

    if (btnToggleMic) {
      btnToggleMic.addEventListener('click', async () => {
        try {
          const enabled = await ScreenShareManager.toggleMicrophone();
          updateMicButtonUI(enabled);
          if (enabled) {
            showToast(
              ScreenShareManager.isBroadcasting
                ? 'Microphone ON — your voice is live!'
                : 'Microphone ready — your voice will stream when you share screen/movie.',
              'success'
            );
          } else {
            showToast('Microphone turned off.', 'info');
          }
        } catch (err) {
          updateMicButtonUI(false);
          if (err && err.message === 'PERMISSION_DENIED') {
            showToast('Microphone permission denied by browser.', 'error');
          } else {
            showToast(err.message || 'Could not access microphone.', 'error');
          }
        }
      });
    }

    // Popstate (Back button navigation)
    window.addEventListener('popstate', (e) => {
      if (e.state && e.state.roomId) {
        joinRoom(e.state.roomId);
      } else if (currentRoomId) {
        leaveRoom();
      }
    });
  }

  // ==========================================================================
  // Toast Notifications
  // ==========================================================================
  function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;

    let iconSvg = '';
    if (type === 'success') {
      iconSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="toast-icon"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>';
    } else if (type === 'error') {
      iconSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="toast-icon"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>';
    } else {
      iconSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="toast-icon"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>';
    }

    toast.innerHTML = `
      ${iconSvg}
      <span>${escapeHTML(message)}</span>
    `;

    toastContainer.appendChild(toast);

    setTimeout(() => {
      if (toast.parentNode) {
        toast.parentNode.removeChild(toast);
      }
    }, 3000);
  }

  function escapeHTML(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  // Kick off application
  document.addEventListener('DOMContentLoaded', initApp);
})();
