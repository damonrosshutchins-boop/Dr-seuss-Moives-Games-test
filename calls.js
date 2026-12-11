"use strict";
// Seuss Calls: the Seuss Lounge plus private and public servers, each with
// text, announcement and voice channels. The room server runs on the arcade
// Worker (cloudflare/arcade) and mirrors locally through server.mjs.
(() => {
  const overlay = document.getElementById("callsOverlay");
  if (!overlay) return;
  const overlayHome = overlay.parentNode;
  const overlayNext = overlay.nextSibling;
  const $ = id => document.getElementById(id);

  const NAME_KEY = "seuss-calls-name";
  const TOKEN_KEY = "seuss-calls-token";
  const CLIENT_KEY = "seuss-calls-client";
  const SEEN_KEY = "seuss-calls-announcements-seen";
  const SERVER_KEY = "seuss-calls-server";
  const NAME_MIN = 2;
  const NAME_MAX = 24;
  const TEXT_MAX = 500;
  const STATUS_MAX = 40;
  const DESCRIPTION_MAX = 160;
  const DISPLAY_NAME_MAX = 24;
  const PREFS_KEY = "seuss-calls-prefs";
  const REACTIONS = ["👍", "❤️", "😂", "🎉", "👀", "🔥", "😮", "😢", "😡", "🥳", "💯", "✅"];
  // These are client-side only; the room validates reaction emoji separately.
  const COMPOSER_EMOJIS = [
    "😀", "😂", "🥹", "😍", "😎", "🤔", "😮", "😢", "😡", "🥳", "🤯", "🫡",
    "👍", "👎", "👏", "🙌", "🤝", "💪", "🙏", "👀", "🔥", "💯", "✅", "❌",
    "❤️", "💙", "💜", "✨", "🎉", "🎮", "🚀", "🌮", "☕", "💀", "🤡", "🫠"
  ];
  const IMAGE_MAX_CHARS = 190000;
  const AVATAR_MAX_CHARS = 5800;
  const BACKGROUND_MAX_CHARS = 275000;
  const POPUP_SIZE_KEY = "seuss-calls-popup-size";
  const PROFILE_COLORS = ["#f23f43", "#f0b232", "#23a55a", "#00a8fc", "#5865f2", "#9b59b6", "#eb459e", "#e67e22"];
  const PASSWORD_MIN = 6;
  const PASSWORD_MAX = 64;
  const VOICE_LIMIT = 8;
  const WORKER_ROOM = "wss://seuss-arcade-relay.damonrosshutchins.workers.dev/calls/ws";
  const WORKER_ORIGIN = "https://seuss-arcade-relay.damonrosshutchins.workers.dev";
  const STUN_ONLY = { iceServers: [
    { urls: "stun:stun.cloudflare.com:3478" },
    { urls: "stun:stun.l.google.com:19302" }
  ] };
  let RTC_CONFIG = STUN_ONLY;
  let rtcConfigAt = 0;
  let rtcConfigRequest = null;
  const POLL_QUESTION_MAX = 120;
  const POLL_OPTION_MAX = 60;
  const POLL_OPTIONS_MAX = 6;
  const LOBBY_CHANNELS = [
    { id: "global", name: "global", kind: "text", topic: "Everyone in the server sees this channel." },
    { id: "announcements", name: "announcements", kind: "announcements", topic: "Server updates from admins." },
    { id: "voice", name: "Voice", kind: "voice", topic: "Talk with people in this server." }
  ];

  const els = {
    app: overlay.querySelector(".calls-app"),
    main: overlay.querySelector(".calls-main"),
    head: $("callsHead"),
    resize: $("callsResize"),
    popOut: $("callsPopOut"),
    popOutIcon: $("callsPopOutIcon"),
    popOutLabel: $("callsPopOutLabel"),
    guildStatus: $("callsGuildStatus"),
    channels: [],
    channelList: $("callsChannelList"),
    friendsLink: $("callsFriendsLink"),
    dmList: $("callsDmList"),
    friendsView: $("callsFriendsView"),
    friendsBody: $("callsFriendsBody"),
    friendsSearch: $("callsFriendsSearch"),
    friendsAdd: $("callsFriendsAdd"),
    friendsTabs: [...overlay.querySelectorAll("[data-friends-tab]")],
    serverList: $("callsServerList"),
    createServer: $("callsCreateServer"),
    discoverServers: $("callsDiscoverServers"),
    guildName: $("callsGuildName"),
    serverSettings: $("callsServerSettings"),
    inviteButton: $("callsInviteButton"),
    serverDialog: $("callsServerDialog"),
    serverDialogTitle: $("callsServerDialogTitle"),
    serverDialogBody: $("callsServerDialogBody"),
    serverDialogClose: $("callsServerDialogClose"),
    voiceCount: $("callsVoiceCount"),
    voiceUsers: $("callsVoiceUsers"),
    voiceCard: $("callsVoiceCard"),
    voiceMeta: $("callsVoiceMeta"),
    meAvatar: $("callsMeAvatar"),
    meName: $("callsMeName"),
    meRole: $("callsMeRole"),
    mobileServers: $("callsMobileServers"),
    meState: $("callsMeState"),
    signOut: $("callsSignOut"),
    profile: $("callsProfile"),
    meStatus: $("callsMeStatus"),
    typing: $("callsTyping"),
    profileDialog: $("callsProfileDialog"),
    profileClose: $("callsProfileClose"),
    profileSave: $("callsProfileSave"),
    profileStatus: $("callsStatusInput"),
    displayNameInput: $("callsDisplayNameInput"),
    avatarInput: $("callsAvatarInput"),
    avatarClear: $("callsAvatarClear"),
    avatarHint: $("callsAvatarHint"),
    colorList: $("callsColorList"),
    profileAvatar: $("callsProfileAvatar"),
    profileName: $("callsProfileName"),
    profilePreview: $("callsProfilePreview"),
    profileDescription: $("callsDescriptionInput"),
    friendRequests: $("callsFriendRequests"),
    friendRequestCount: $("callsFriendRequestCount"),
    friendDialog: $("callsFriendDialog"),
    friendClose: $("callsFriendClose"),
    friendList: $("callsFriendList"),
    userDialog: $("callsUserDialog"),
    userClose: $("callsUserClose"),
    userCardAvatar: $("callsUserAvatar"),
    userCardName: $("callsUserName"),
    userCardHandle: $("callsUserHandle"),
    userCardRole: $("callsUserRole"),
    userCardDescription: $("callsUserDescription"),
    userFriend: $("callsUserFriend"),
    userMessage: $("callsUserMessage"),
    dmDialog: $("callsDmDialog"),
    dmClose: $("callsDmClose"),
    dmTitle: $("callsDmTitle"),
    dmMessages: $("callsDmMessages"),
    dmForm: $("callsDmForm"),
    dmInput: $("callsDmInput"),
    prefCompact: $("callsPrefCompact"),
    prefClock: $("callsPrefClock"),
    viewIcon: $("callsViewIcon"),
    viewTitle: $("callsViewTitle"),
    viewTopic: $("callsViewTopic"),
    notice: $("callsNotice"),
    noticeText: $("callsNoticeText"),
    retry: $("callsRetry"),
    chatView: $("callsChatView"),
    announceView: $("callsAnnounceView"),
    voiceView: $("callsVoiceView"),
    messages: $("callsMessages"),
    composer: $("callsComposer"),
    input: $("callsInput"),
    counter: $("callsCounter"),
    send: $("callsSend"),
    imageButton: $("callsImageButton"),
    imageInput: $("callsImageInput"),
    imagePreview: $("callsImagePreview"),
    imagePreviewImg: $("callsImagePreviewImg"),
    imagePreviewMeta: $("callsImagePreviewMeta"),
    imageRemove: $("callsImageRemove"),
    pollButton: $("callsPollButton"),
    pollDialog: $("callsPollDialog"),
    pollClose: $("callsPollClose"),
    pollForm: $("callsPollForm"),
    pollQuestion: $("callsPollQuestion"),
    pollOptions: $("callsPollOptions"),
    pollAddOption: $("callsPollAddOption"),
    pollError: $("callsPollError"),
    pollSubmit: $("callsPollSubmit"),
    emojiButton: $("callsEmojiButton"),
    announceDot: $("callsAnnounceDot"),
    announcements: $("callsAnnouncements"),
    announceComposer: $("callsAnnounceComposer"),
    announceInput: $("callsAnnounceInput"),
    announceSend: $("callsAnnounceSend"),
    announceCounter: $("callsAnnounceCounter"),
    announceLock: $("callsAnnounceLock"),
    stage: $("callsStage"),
    voiceCta: $("callsVoiceCta"),
    joinVoice: $("callsJoinVoice"),
    leaveVoice: $("callsLeaveVoice"),
    mic: $("callsMic"),
    camera: $("callsCamera"),
    cameraFlip: $("callsCameraFlip"),
    screenShare: $("callsScreenShare"),
    deafen: $("callsDeafen"),
    members: $("callsMembers"),
    membersToggle: $("callsMembersToggle"),
    memberList: $("callsMemberList"),
    bans: $("callsBans"),
    banCount: $("callsBanCount"),
    banList: $("callsBanList"),
    modMenu: $("callsModMenu"),
    minimize: $("callsMinimize"),
    close: $("callsClose"),
    mini: $("callsMini"),
    miniTitle: $("callsMiniTitle"),
    miniMeta: $("callsMiniMeta"),
    miniBadge: $("callsMiniBadge"),
    miniMic: $("callsMiniMic"),
    miniCamera: $("callsMiniCamera"),
    miniCameraFlip: $("callsMiniCameraFlip"),
    miniScreenShare: $("callsMiniScreenShare"),
    miniDeafen: $("callsMiniDeafen"),
    miniLeave: $("callsMiniLeave"),
    miniClose: $("callsMiniClose"),
    expand: $("callsExpand"),
    gate: $("callsNameGate"),
    gateTitle: $("callsGateTitle"),
    gateCopy: $("callsGateCopy"),
    gateSubmit: $("callsGateSubmit"),
    gateCancel: $("callsGateCancel"),
    gateHint: $("callsGateHint"),
    gateError: $("callsGateError"),
    nameInput: $("callsNameInput"),
    passwordInput: $("callsPasswordInput"),
    codeInput: $("callsCodeInput"),
    screen: $("callsScreen"),
    screenTitle: $("callsScreenTitle"),
    screenCopy: $("callsScreenCopy"),
    screenAction: $("callsScreenAction"),
    screenClose: $("callsScreenClose"),
    audio: $("callsAudio")
  };

  const state = {
    socket: null,
    connected: false,
    retry: 0,
    retryTimer: 0,
    noticeTimer: 0,
    muteTimer: 0,
    name: "",
    token: "",
    clientId: "",
    role: "member",
    superadmin: false,
    headDev: false,
    claimed: false,
    globalAdmin: false,
    serverId: "global",
    previousServerId: "global",
    pendingInvite: "",
    server: null,
    servers: [],
    histories: {},
    serverDialogOpen: false,
    serverDialogMode: "",
    pendingPassword: "",
    pendingAccessCode: "",
    blocked: "",
    mutedUntil: 0,
    me: null,
    users: [],
    view: "global",
    minimized: false,
    unread: 0,
    lastGroup: null,
    announcements: [],
    announceSeen: 0,
    bans: [],
    screenAction: null,
    prefs: { compact: false, clock24: false },
    profileColor: "",
    profileDisplayName: "",
    profileAvatar: "",
    social: { friends: new Set(), incoming: new Map(), outgoing: new Set() },
    userCard: null,
    friendDialogOpen: false,
    dm: { peer: null, messages: [], loading: false, error: "", timer: 0, pendingText: "", sending: false },
    dmThreads: [],
    friendsTab: "friends",
    friendsQuery: "",
    pendingFriendsView: false,
    pendingImage: "",
    images: new Map(),
    imageRequests: new Set(),
    imageTimers: new Map(),
    typing: new Map(),
    typingTimer: 0,
    typingSent: 0,
    voice: {
      on: false,
      want: false,
      muted: false,
      deafened: false,
      stream: null,
      cameraOn: false,
      cameraPending: false,
      cameraSwitching: false,
      cameraRequest: 0,
      cameraStream: null,
      cameraFacing: "user",
      cameraCount: 0,
      screenOn: false,
      screenPending: false,
      screenRequest: 0,
      screenStream: null,
      peers: new Map(),
      queues: new Map(),
      audio: new Map(),
      videoStreams: new Map(),
      screenStreams: new Map(),
      videos: new Map(),
      retried: new Set()
    }
  };

  state.prefs = readPrefs();

  /* --------------------------------------------------------------- storage */
  function readStorage(key) {
    try {
      return localStorage.getItem(key) || "";
    } catch {
      return "";
    }
  }

  function writeStorage(key, value) {
    try {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    } catch {
      // Storage can be blocked; the room still works for this page view.
    }
  }

  function storedName() {
    const value = readStorage(NAME_KEY).trim().slice(0, NAME_MAX);
    return value.length >= NAME_MIN ? value : "";
  }

  function saveName(name) {
    state.name = name;
    writeStorage(NAME_KEY, name);
  }

  function storedToken() {
    return readStorage(TOKEN_KEY).slice(0, 96);
  }

  function saveToken(token) {
    state.token = token;
    writeStorage(TOKEN_KEY, token);
  }

  function saveServerId(id) {
    state.serverId = id || "global";
    writeStorage(SERVER_KEY, state.serverId);
  }

  function ensureClientId() {
    const saved = readStorage(CLIENT_KEY);
    if (/^[A-Za-z0-9_-]{8,64}$/.test(saved)) return saved;
    let id = "";
    try {
      id = crypto.randomUUID();
    } catch {
      id = "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
    }
    writeStorage(CLIENT_KEY, id);
    return id;
  }

  function storedSeen() {
    let seen = {};
    try {
      const raw = readStorage(SEEN_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") seen = parsed;
        else if (Number(parsed) > 0) seen = { global: Number(parsed) };
      }
    } catch {
      // Older builds stored one number under this key; treat it as the lobby.
      const legacy = Number(readStorage(SEEN_KEY));
      if (legacy > 0) seen = { global: legacy };
    }
    const value = Number(seen[state.serverId || "global"]);
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  function saveSeen(time) {
    state.announceSeen = time;
    let seen = {};
    try {
      const parsed = JSON.parse(readStorage(SEEN_KEY));
      if (parsed && typeof parsed === "object") seen = parsed;
      else if (Number(parsed) > 0) seen = { global: Number(parsed) };
    } catch {}
    seen[state.serverId || "global"] = time;
    writeStorage(SEEN_KEY, JSON.stringify(seen));
  }

  function initials(name) {
    const parts = String(name || "?").trim().split(/\s+/).filter(Boolean);
    return (parts.length > 1 ? parts[0][0] + parts[1][0] : (parts[0] || "?")[0]).toUpperCase();
  }

  function hueFor(name) {
    let hash = 0;
    for (const character of String(name || "?")) hash = (hash * 31 + character.codePointAt(0)) % 360;
    return hash;
  }

  function readPrefs() {
    try {
      const raw = JSON.parse(readStorage(PREFS_KEY) || "{}");
      return { compact: raw && raw.compact === true, clock24: raw && raw.clock24 === true };
    } catch {
      return { compact: false, clock24: false };
    }
  }

  function writePrefs() {
    writeStorage(PREFS_KEY, JSON.stringify(state.prefs));
  }

  function applyPrefs() {
    overlay.classList.toggle("calls-compact-messages", state.prefs.compact);
    if (els.prefCompact) els.prefCompact.checked = state.prefs.compact;
    if (els.prefClock) els.prefClock.checked = state.prefs.clock24;
  }

  function formatTime(ts) {
    return new Date(Number(ts) || Date.now()).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hour12: !state.prefs.clock24
    });
  }

  function userByName(name) {
    const wanted = String(name || "").toLocaleLowerCase();
    return state.users.find(user => String(user.name || "").toLocaleLowerCase() === wanted) || null;
  }

  function accentFor(name) {
    const user = userByName(name);
    return (user && user.color) || "";
  }

  function displayNameFor(person) {
    return String((person && (person.displayName || person.name)) || "Unknown");
  }

  function applyAccent(element, color) {
    if (!element) return;
    if (color) element.style.setProperty("--avatar-color", color);
    else element.style.removeProperty("--avatar-color");
  }

  function applyAvatar(element, name, avatar, color) {
    if (!element) return;
    const image = typeof avatar === "string" && avatar ? avatar : "";
    element.classList.toggle("calls-avatar-image", Boolean(image));
    if (image) {
      element.textContent = "";
      element.style.backgroundImage = 'url("' + image + '")';
    } else {
      element.style.removeProperty("background-image");
      element.textContent = initials(name);
      element.style.setProperty("--avatar-hue", hueFor(name));
    }
    applyAccent(element, color);
  }

  /* ------------------------------------------------------------ image tools */
  function loadImageFile(file) {
    return new Promise((resolve, reject) => {
      if (!file || !/^image\/(?:png|jpe?g|webp)$/i.test(file.type)) {
        reject(new Error("Choose a PNG, JPG or WebP image."));
        return;
      }
      if (file.size > 20 * 1024 * 1024) {
        reject(new Error("That image is larger than 20 MB. Pick a smaller one."));
        return;
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("That image could not be read."));
      reader.onload = () => {
        const image = new Image();
        image.onerror = () => reject(new Error("That file is not a readable image."));
        image.onload = () => resolve(image);
        image.src = String(reader.result || "");
      };
      reader.readAsDataURL(file);
    });
  }

  function renderImage(image, maxDimension, mime, quality, square) {
    const sourceWidth = image.naturalWidth || image.width;
    const sourceHeight = image.naturalHeight || image.height;
    if (!sourceWidth || !sourceHeight) throw new Error("That image has no pixels.");
    let sourceX = 0;
    let sourceY = 0;
    let sourceW = sourceWidth;
    let sourceH = sourceHeight;
    if (square) {
      const side = Math.min(sourceWidth, sourceHeight);
      sourceX = Math.round((sourceWidth - side) / 2);
      sourceY = Math.round((sourceHeight - side) / 2);
      sourceW = side;
      sourceH = side;
    }
    const scale = Math.min(1, maxDimension / Math.max(sourceW, sourceH));
    const width = Math.max(1, Math.round(sourceW * scale));
    const height = Math.max(1, Math.round(sourceH * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser cannot prepare images.");
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, sourceX, sourceY, sourceW, sourceH, 0, 0, width, height);
    const output = canvas.toDataURL(mime, quality);
    if (!/^data:image\/(?:png|jpeg|webp);base64,/i.test(output)) throw new Error("This browser cannot encode images.");
    return output;
  }

  async function prepareAvatar(file) {
    const image = await loadImageFile(file);
    for (const [size, quality] of [[128, 0.82], [112, 0.78], [96, 0.74], [80, 0.7], [64, 0.66], [48, 0.62]]) {
      const output = renderImage(image, size, "image/webp", quality, true);
      if (output.length <= AVATAR_MAX_CHARS) return output;
    }
    throw new Error("That picture is too detailed. Try a simpler or smaller image.");
  }

  async function prepareChatImage(file) {
    const image = await loadImageFile(file);
    for (const [size, quality] of [[1280, 0.82], [1100, 0.8], [960, 0.78], [800, 0.75], [640, 0.72], [480, 0.7]]) {
      const output = renderImage(image, size, "image/webp", quality, false);
      if (output.length <= IMAGE_MAX_CHARS) return output;
    }
    throw new Error("That image is still too large after compression. Try a smaller one.");
  }

  async function prepareBackground(file) {
    if (!(file && (file.type === "image/png" || /\.png$/i.test(file.name || "")))) {
      throw new Error("Server backgrounds must be PNG images.");
    }
    const image = await loadImageFile(file);
    for (const size of [1600, 1400, 1200, 1000, 800, 640]) {
      const output = renderImage(image, size, "image/png", 1, false);
      if (output.length <= BACKGROUND_MAX_CHARS) return output;
    }
    throw new Error("That PNG is too detailed. Try a smaller or simpler background.");
  }

  function imageKey(channel, id) {
    return String(channel || "") + ":" + String(id || "");
  }

  function requestMessageImage(message, channel) {
    if (!message || !message.id || !state.connected) return;
    if (!message.hasImage && !message.image) return;
    const key = imageKey(channel, message.id);
    if (state.images.has(key) || state.imageRequests.has(key)) return;
    state.imageRequests.add(key);
    const timer = setTimeout(() => {
      if (!state.imageRequests.has(key)) return;
      state.imageRequests.delete(key);
      state.imageTimers.delete(key);
      if (channel !== state.view) return;
      const holder = findMessageRow(message.id)?.querySelector(".calls-msg-media");
      const note = holder?.querySelector(".calls-media-loading");
      if (note && !holder.querySelector(".calls-msg-image")) note.textContent = "Image didn't load. Switch channels to retry.";
    }, 12000);
    state.imageTimers.set(key, timer);
    if (!send({ t: "image", channel, id: message.id })) {
      clearTimeout(timer);
      state.imageTimers.delete(key);
      state.imageRequests.delete(key);
    }
  }

  function clearImageRequests() {
    for (const timer of state.imageTimers.values()) clearTimeout(timer);
    state.imageTimers.clear();
    state.imageRequests.clear();
  }

  function finishImageRequest(key) {
    const timer = state.imageTimers.get(key);
    if (timer) clearTimeout(timer);
    state.imageTimers.delete(key);
    state.imageRequests.delete(key);
  }

  let imageLightbox = null;
  let lightboxCleanup = null;

  function closeImageLightbox() {
    if (imageLightbox) imageLightbox.remove();
    imageLightbox = null;
    if (lightboxCleanup) {
      const cleanup = lightboxCleanup;
      lightboxCleanup = null;
      cleanup();
    }
  }

  let emojiPicker = null;
  let emojiCleanup = null;
  let emojiAnchor = null;

  function closeEmojiPicker(restoreFocus) {
    if (emojiPicker) emojiPicker.remove();
    emojiPicker = null;
    if (emojiCleanup) {
      const cleanup = emojiCleanup;
      emojiCleanup = null;
      cleanup();
    }
    const anchor = emojiAnchor;
    emojiAnchor = null;
    if (restoreFocus && anchor && anchor.isConnected) anchor.focus({ preventScroll: true });
  }

  function insertEmoji(emoji) {
    if (!els.input) return;
    const value = els.input.value;
    const start = Number.isFinite(els.input.selectionStart) ? els.input.selectionStart : value.length;
    const end = Number.isFinite(els.input.selectionEnd) ? els.input.selectionEnd : value.length;
    els.input.value = value.slice(0, start) + emoji + value.slice(end);
    const caret = start + emoji.length;
    els.input.setSelectionRange(caret, caret);
    els.input.focus();
    updateCounter();
    maybeTyping();
  }

  function openEmojiPicker(anchor) {
    closeEmojiPicker();
    closeReactionPicker();
    const picker = document.createElement("div");
    picker.className = "calls-react-picker calls-emoji-picker";
    picker.setAttribute("role", "menu");
    picker.setAttribute("aria-label", "Insert an emoji");
    for (const emoji of COMPOSER_EMOJIS) {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "menuitem");
      button.textContent = emoji;
      button.title = "Insert " + emoji;
      button.addEventListener("click", () => {
        insertEmoji(emoji);
        closeEmojiPicker(true);
      });
      picker.append(button);
    }
    overlay.append(picker);
    emojiPicker = picker;
    emojiAnchor = anchor;
    const ownerDocument = picker.ownerDocument || document;
    const ownerWindow = ownerDocument.defaultView || window;
    const rect = anchor.getBoundingClientRect();
    const width = picker.offsetWidth || 360;
    const height = picker.offsetHeight || 210;
    let top = rect.top - height - 6;
    if (top < 8) top = Math.min(ownerWindow.innerHeight - height - 8, rect.bottom + 6);
    picker.style.left = Math.max(8, Math.min(ownerWindow.innerWidth - width - 8, rect.left)) + "px";
    picker.style.top = Math.max(8, top) + "px";
    const onPointer = event => {
      if (emojiPicker && !emojiPicker.contains(event.target)) closeEmojiPicker();
    };
    const onKey = event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closeEmojiPicker(true);
    };
    ownerDocument.addEventListener("pointerdown", onPointer, true);
    ownerDocument.addEventListener("keydown", onKey, true);
    emojiCleanup = () => {
      ownerDocument.removeEventListener("pointerdown", onPointer, true);
      ownerDocument.removeEventListener("keydown", onKey, true);
    };
  }

  function setPendingImage(image) {
    state.pendingImage = typeof image === "string" ? image : "";
    if (!els.imagePreview) return;
    const hasImage = Boolean(state.pendingImage);
    els.imagePreview.hidden = !hasImage;
    if (hasImage) {
      if (els.imagePreviewImg) els.imagePreviewImg.src = state.pendingImage;
      if (els.imagePreviewMeta) els.imagePreviewMeta.textContent = "Image ready to send";
    } else if (els.imagePreviewImg) {
      els.imagePreviewImg.removeAttribute("src");
    }
  }

  function clearPendingImage() {
    setPendingImage("");
    if (els.imageInput) els.imageInput.value = "";
  }

  async function attachChatImage(file) {
    if (!file) return;
    notify("Preparing image…", false);
    try {
      setPendingImage(await prepareChatImage(file));
      notify("Image attached. Add a caption or send it.", false);
    } catch (error) {
      notify(error && error.message ? error.message : "That image could not be attached.", true);
    }
  }

  async function attachAvatar(file) {
    if (!file) return;
    if (els.avatarHint) els.avatarHint.textContent = "Preparing picture…";
    try {
      state.profileAvatar = await prepareAvatar(file);
      if (els.avatarHint) els.avatarHint.textContent = "Picture ready · save your profile";
      renderProfileEditor();
    } catch (error) {
      if (els.avatarHint) els.avatarHint.textContent = "PNG, JPG or WebP · cropped square and compressed";
      notify(error && error.message ? error.message : "That profile picture could not be used.", true);
    }
  }

  function openImageLightbox(src, alt) {
    closeImageLightbox();
    const box = document.createElement("div");
    box.className = "calls-lightbox";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-label", "Image viewer");
    const image = document.createElement("img");
    image.src = src;
    image.alt = alt || "Shared image";
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "✕";
    close.title = "Close image";
    close.setAttribute("aria-label", "Close image");
    box.append(image, close);
    box.addEventListener("click", () => closeImageLightbox());
    overlay.append(box);
    imageLightbox = box;
    const ownerDocument = box.ownerDocument || document;
    const onKey = event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closeImageLightbox();
    };
    ownerDocument.addEventListener("keydown", onKey, true);
    lightboxCleanup = () => ownerDocument.removeEventListener("keydown", onKey, true);
  }

  function fillMessageMedia(holder, src, alt) {
    if (!holder) return;
    holder.replaceChildren();
    const image = document.createElement("img");
    image.className = "calls-msg-image";
    image.src = src;
    image.alt = alt || "Shared image";
    image.loading = "lazy";
    image.addEventListener("click", () => openImageLightbox(src, alt));
    holder.append(image);
  }

  function addMessageMedia(row, message, channel) {
    if (!row || !message || message.deleted) return;
    const key = imageKey(channel, message.id);
    const image = message.image || state.images.get(key) || "";
    const loading = !image && (message.hasImage || message.image);
    if (!image && !loading && !message.imageEvicted) return;
    const holder = document.createElement("div");
    holder.className = "calls-msg-media";
    if (image) {
      fillMessageMedia(holder, image, "Image shared by " + displayNameFor(message));
    } else if (message.imageEvicted) {
      const note = document.createElement("span");
      note.className = "calls-media-loading calls-media-expired";
      note.textContent = "Image expired to make room for newer ones";
      holder.append(note);
    } else {
      const note = document.createElement("span");
      note.className = "calls-media-loading";
      note.textContent = "Loading image…";
      holder.append(note);
      requestMessageImage(message, channel);
    }
    row.append(holder);
  }

  function applyImageData(id, src, channel) {
    if (!id || !src) return;
    const key = imageKey(channel, id);
    state.images.set(key, src);
    finishImageRequest(key);
    if (channel !== state.view) return;
    const row = findMessageRow(id);
    if (!row) return;
    let holder = row.querySelector(".calls-msg-media");
    if (!holder) {
      holder = document.createElement("div");
      holder.className = "calls-msg-media";
      const text = row.querySelector("p");
      if (text) text.after(holder);
      else row.append(holder);
    }
    const message = (state.histories[channel] || []).find(item => item.id === id) || { displayName: "someone", name: "someone" };
    fillMessageMedia(holder, src, "Image shared by " + displayNameFor(message));
  }

  function applyImageMissing(id, channel, deleted) {
    if (!id) return;
    const key = imageKey(channel, id);
    state.images.delete(key);
    finishImageRequest(key);
    const message = (state.histories[channel] || []).find(item => item.id === id);
    if (message && !deleted) message.imageEvicted = true;
    if (channel !== state.view) return;
    const row = findMessageRow(id);
    const holder = row && row.querySelector(".calls-msg-media");
    if (!holder) return;
    if (deleted) {
      holder.remove();
      return;
    }
    holder.replaceChildren();
    const note = document.createElement("span");
    note.className = "calls-media-loading calls-media-expired";
    note.textContent = "Image expired to make room for newer ones";
    holder.append(note);
  }

  function isAdmin() {
    return state.connected && (state.role === "admin" || state.role === "owner");
  }

  function isOwner() {
    return Boolean(state.server && state.server.isOwner);
  }

  function currentChannel() {
    if (!state.server || !Array.isArray(state.server.channels)) return null;
    return state.server.channels.find(channel => channel.id === state.view) || null;
  }

  function firstTextChannel() {
    if (!state.server || !Array.isArray(state.server.channels)) return null;
    return state.server.channels.find(channel => channel.kind === "text") || null;
  }

  function isCustomServer() {
    return Boolean(state.server && state.server.id && state.server.id !== "global");
  }

  function isTimedOut() {
    return state.mutedUntil > Date.now();
  }

  function muteLabel() {
    return new Date(state.mutedUntil).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  /* ------------------------------------------------------------- connection */
  function roomUrl() {
    const local = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(location.hostname);
    if (!local) return WORKER_ROOM;
    return (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/calls/ws";
  }

  function turnUrl() {
    const local = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(location.hostname);
    if (!local) return WORKER_ORIGIN + "/calls/turn";
    return (location.protocol === "https:" ? "https://" : "http://") + location.host + "/calls/turn";
  }

  function iceUrlList(value) {
    const list = Array.isArray(value) ? value : [value];
    return list.filter(url => typeof url === "string" && /^(stun|turn|turns):[a-z0-9.:[\]-]+(?:\?transport=(?:udp|tcp))?$/i.test(url));
  }

  function validIceServers(value) {
    if (!Array.isArray(value)) return [];
    const checked = [];
    for (const entry of value.slice(0, 8)) {
      if (!entry || typeof entry !== "object") continue;
      const urls = iceUrlList(entry.urls);
      if (!urls.length) continue;
      const server = { urls };
      if (typeof entry.username === "string" && entry.username) server.username = entry.username.slice(0, 256);
      if (typeof entry.credential === "string" && entry.credential) server.credential = entry.credential.slice(0, 512);
      checked.push(server);
    }
    return checked;
  }

  function hasTurnRelay() {
    return RTC_CONFIG.iceServers.some(server => iceUrlList(server.urls).some(url => /^turns?:/i.test(url)));
  }

  // TURN credentials are minted by the Worker (Cloudflare Realtime TURN, or a
  // configured static relay). A network that blocks direct UDP cannot carry a
  // voice call with STUN alone, so fetch them before the first offer. Keep the
  // request bounded: joining the call matters more than waiting on a slow API.
  async function refreshIceServers(force) {
    if (!force && rtcConfigAt && Date.now() - rtcConfigAt < 15 * 60 * 1000) return RTC_CONFIG;
    if (rtcConfigRequest) return rtcConfigRequest;
    rtcConfigRequest = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      try {
        const response = await fetch(turnUrl(), {
          cache: "no-store",
          headers: state.token ? { authorization: "Bearer " + state.token } : {},
          signal: controller.signal
        });
        if (!response.ok) throw new Error("relay service unavailable");
        const data = await response.json();
        const servers = validIceServers(data && data.iceServers);
        if (servers.length) RTC_CONFIG = { iceServers: servers };
        rtcConfigAt = Date.now();
      } catch {
        // STUN still works on most networks; the join path reports the relay
        // limitation only if ICE actually fails.
        RTC_CONFIG = STUN_ONLY;
        rtcConfigAt = Date.now();
      } finally {
        clearTimeout(timer);
        rtcConfigRequest = null;
      }
      return RTC_CONFIG;
    })();
    return rtcConfigRequest;
  }

  function send(message) {
    if (!state.socket || state.socket.readyState !== 1) return false;
    try {
      state.socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  // A handshake that is accepted but never answered (a proxy swallowing the
  // upgrade, a Worker route that hangs) would otherwise leave "Connecting…" on
  // screen for as long as the tab is open.
  const CONNECT_OPEN_MS = 12000;
  // The upgrade can succeed while the room never answers the join. Without
  // this, the dock shows "Connecting…" on a socket that is technically open.
  const JOIN_WELCOME_MS = 12000;

  function connect() {
    if (!state.name && !state.token) {
      showGate("");
      return;
    }
    if (state.socket && (state.socket.readyState === 0 || state.socket.readyState === 1)) return;
    clearTimeout(state.retryTimer);
    setGuildStatus("Connecting…");
    let socket;
    try {
      socket = new WebSocket(roomUrl());
    } catch {
      scheduleReconnect();
      return;
    }
    state.socket = socket;
    clearTimeout(state.openTimer);
    state.openTimer = setTimeout(() => {
      if (state.socket !== socket || socket.readyState !== 0) return;
      try { socket.close(); } catch { /* already closing */ }
    }, CONNECT_OPEN_MS);
    socket.onopen = () => {
      clearTimeout(state.openTimer);
      clearTimeout(state.welcomeTimer);
      state.welcomeTimer = setTimeout(() => {
        if (state.socket === socket && !state.connected) {
          try { socket.close(); } catch { /* already closing */ }
        }
      }, JOIN_WELCOME_MS);
      socket.send(JSON.stringify({
        t: "join",
        name: state.name,
        password: state.pendingPassword,
        accessCode: state.pendingAccessCode,
        token: state.token,
        clientId: state.clientId,
        serverId: state.serverId,
        invite: state.pendingInvite
      }));
    };
    socket.onmessage = event => {
      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
      try {
        handle(data);
      } catch (error) {
        console.error("[Seuss Calls] message handler failed", error);
      }
    };
    socket.onclose = () => {
      clearTimeout(state.openTimer);
      clearTimeout(state.welcomeTimer);
      if (state.socket === socket) {
        state.socket = null;
        state.connected = false;
        state.me = null;
        clearImageRequests();
        dropPeers();
        setGuildStatus("Reconnecting…");
        renderAll();
        scheduleReconnect();
      }
    };
    socket.onerror = () => {};
  }

  // A GET on the same path separates a missing route (404: the live Worker
  // predates Seuss Calls) from a network failure (426: the route is there). Only
  // the 404 needs a deploy rather than a retry, so only it is named.
  async function diagnoseRoom() {
    let status = 0;
    try {
      const response = await fetch(roomUrl().replace(/^ws/, "http"), { cache: "no-store" });
      status = response.status;
    } catch {
      return;
    }
    if (status !== 404) return;
    // Only the relay Worker is websocket-only in production. A local dev server
    // answers 404 to a plain GET on a route that does speak WebSocket, so it
    // must not be described as a missing Calls route.
    let worker = false;
    try {
      worker = new URL(roomUrl()).host === new URL(WORKER_ROOM).host;
    } catch {
      worker = false;
    }
    if (!worker) return;
    // A Retry can have succeeded while the probe was in flight; a late answer
    // must not paint the offline notice over a live room.
    if (state.connected || state.socket) return;
    console.warn("[Seuss Calls] /calls/ws answered 404: the deployed relay Worker has no Calls route. Run npx wrangler deploy in cloudflare/arcade.");
    notify("Seuss Calls is offline: the relay Worker is missing its Calls route. Deploy cloudflare/arcade, then Retry.", true, true);
  }

  function scheduleReconnect() {
    if (!state.name && !state.token) return;
    // Retries used to stop whenever the panel was closed without being
    // minimized, which left the dock reading "Connecting…" with nothing
    // connecting. Keep trying, then land on Offline so Retry is offered.
    clearTimeout(state.retryTimer);
    if (state.retry >= 3) {
      // The room is gone, not just reconnecting: stop paying for a live mic and
      // clear the voice card instead of showing an offline channel forever.
      leaveVoice(false);
      setGuildStatus("Offline");
      updateMini();
      notify("Can't reach the Seuss Calls room. Retry when you are back online.", true, true);
      diagnoseRoom();
      return;
    }
    const wait = Math.min(15000, 1000 * 2 ** state.retry);
    state.retry += 1;
    state.retryTimer = setTimeout(connect, wait);
  }

  function disconnect() {
    leaveVoice(false);
    clearTimeout(state.retryTimer);
    if (state.socket) {
      state.socket.onclose = null;
      try {
        state.socket.close();
      } catch {
        // Already closed.
      }
    }
    state.socket = null;
    state.connected = false;
    state.me = null;
    state.users = [];
    state.retry = 0;
    state.lastGroup = null;
    state.images.clear();
    clearImageRequests();
    els.messages.replaceChildren();
  }

  // Drop a socket without letting its close handler schedule another attempt.
  function dropSocket() {
    if (!state.socket) return;
    const socket = state.socket;
    state.socket = null;
    socket.onclose = null;
    socket.onerror = null;
    try {
      socket.close();
    } catch {
      // Already gone.
    }
    state.connected = false;
    state.me = null;
  }

  function switchServer(id, invite = "") {
    if (!state.name && !state.token) {
      state.pendingInvite = invite || "";
      openPanel();
      showGate("");
      return;
    }
    const next = id || "";
    if (next && next === state.serverId && !invite && state.connected) {
      closeServerDialog();
      return;
    }
    state.previousServerId = state.serverId || "global";
    state.serverId = next;
    state.announceSeen = storedSeen();
    state.pendingInvite = invite || "";
    writeStorage(SERVER_KEY, state.serverId);
    leaveVoice(false);
    dropSocket();
    state.connected = false;
    state.me = null;
    state.users = [];
    state.server = null;
    state.histories = {};
    state.images.clear();
    clearImageRequests();
    state.typing.clear();
    clearPendingImage();
    state.announcements = [];
    state.bans = [];
    state.role = "member";
    state.retry = 0;
    state.lastGroup = null;
    closeServerDialog();
    renderChannels();
    renderServerList();
    renderAll();
    connect();
  }

  function handle(data) {
    if (!data || typeof data.t !== "string") return;
    switch (data.t) {
      case "welcome": {
        clearTimeout(state.welcomeTimer);
        clearImageRequests();
        state.retry = 0;
        state.me = data.you;
        applySocial(data.social);
        state.dm.sending = false;
        resumeDm();
        state.role = data.you && (data.you.role === "admin" || data.you.role === "owner") ? data.you.role : "member";
        state.superadmin = Boolean(data.you && data.you.superadmin);
        state.headDev = Boolean(data.you && data.you.headDev);
        state.claimed = Boolean(data.you && data.you.claimed);
        state.globalAdmin = Boolean(data.you && data.you.globalAdmin);
        state.mutedUntil = Number(data.you && data.you.mutedUntil) || 0;
        state.profileDisplayName = (data.you && (data.you.displayName || data.you.name)) || state.name;
        state.profileAvatar = (data.you && data.you.avatar) || "";
        if (data.you && data.you.token) saveToken(data.you.token);
        if (data.you && data.you.name && data.you.name !== state.name) saveName(data.you.name);
        if (data.server) {
          state.server = data.server;
          saveServerId(data.server.id);
          state.previousServerId = data.server.id;
        }
        state.announceSeen = storedSeen();
        state.dmThreads = Array.isArray(data.dmThreads) ? data.dmThreads : [];
        state.servers = Array.isArray(data.servers) ? data.servers : [];
        state.histories = data.histories && typeof data.histories === "object" ? data.histories : {};
        if (data.server && Array.isArray(data.server.channels) && state.view !== "friends" && !data.server.channels.some(channel => channel.id === state.view)) {
          const text = data.server.channels.find(channel => channel.kind === "text");
          state.view = text ? text.id : "global";
        }
        if (!state.histories[state.view] && Array.isArray(data.history)) state.histories[state.view] = data.history;
        if (state.pendingFriendsView) {
          state.pendingFriendsView = false;
          state.view = "friends";
        }
        state.bans = Array.isArray(data.bans) ? data.bans : [];
        state.announcements = Array.isArray(data.announcements) ? data.announcements : [];
        state.users = Array.isArray(data.users) ? data.users : [];
        state.connected = true;
        state.retry = 0;
        state.pendingPassword = "";
        state.pendingAccessCode = "";
        state.pendingInvite = "";
        closeServerDialog();
        renderHistory(Array.isArray(state.histories[state.view]) ? state.histories[state.view] : []);
        renderAnnouncements();
        renderServerList();
        renderChannels();
        hideGate();
        els.passwordInput.value = "";
        hideScreen();
        els.notice.hidden = true;
        els.retry.hidden = true;
        renderAll();
        syncPeers();
        markAnnouncementsSeen();
        if (state.voice.want) {
          send({ t: "voice", on: true });
          // Re-assert a local self-mute after a reconnect; the fresh server
          // member starts unmuted even though the mic track is still disabled.
          if (state.voice.muted) send({ t: "mute", muted: true });
          if (state.voice.screenOn || state.voice.cameraOn) sendMediaState();
          if (state.voice.stream) applyLocalTrack();
          if (state.voice.cameraStream) applyLocalVideoTrack();
        }
        break;
      }
      case "users": {
        state.users = Array.isArray(data.users) ? data.users : [];
        const self = state.me ? state.users.find(user => user.id === state.me.id) : null;
        if (self) {
          state.role = self.role === "admin" || self.role === "owner" ? self.role : "member";
          if (self.displayName) state.me.displayName = self.displayName;
          if (typeof self.avatar === "string") state.me.avatar = self.avatar;
          if (typeof self.color === "string") state.me.color = self.color;
          if (typeof self.status === "string") state.me.status = self.status;
          if (typeof self.description === "string") state.me.description = self.description;
          state.profileDisplayName = state.me.displayName || state.me.name;
          state.profileAvatar = state.me.avatar || "";
          const until = Number(self.timeoutUntil) || 0;
          if (until !== state.mutedUntil) {
            state.mutedUntil = until;
            if (!isTimedOut() && until === 0) notify("You can talk again.", false);
          }
        }
        if (isTimedOut() && state.voice.on) leaveVoice(false);
        if (state.userCard) {
          const fresh = state.users.find(user => user.id === state.userCard.id);
          if (fresh) {
            state.userCard = fresh;
            renderUserCard(fresh);
          } else closeUserCard();
        }
        renderMembers();
        recolorMessages();
        renderVoiceStage();
        renderVoiceCard();
        renderIdentity();
        renderBans();
        renderMuteState();
        syncPeers();
        updateMini();
        break;
      }
      case "imageData": {
        if (data.missing) {
          applyImageMissing(String(data.id || ""), String(data.channel || ""), data.deleted === true);
        } else {
          applyImageData(String(data.id || ""), String(data.image || ""), String(data.channel || ""));
        }
        break;
      }
      case "chat": {
        if (!data.msg) return;
        if (!Array.isArray(data.msg.reactions)) data.msg.reactions = [];
        const channel = data.msg.channel || state.view;
        const history = state.histories[channel];
        if (Array.isArray(history)) {
          history.push(data.msg);
          if (history.length > 50) history.splice(0, history.length - 50);
        }
        if (channel === state.view) appendMessage(data.msg);
        const mentioned = messageMentionsMe(data.msg);
        if (channel !== state.view || state.minimized || overlay.classList.contains("hidden")) {
          state.unread = Math.min(99, state.unread + 1);
          updateMini();
          if (mentioned) {
            const target = state.server && Array.isArray(state.server.channels)
              ? state.server.channels.find(item => item.id === channel)
              : null;
            notify((data.msg.name || "Someone") + " mentioned you in " + (target ? "#" + target.name : "chat") + ".", false);
          }
        }
        break;
      }
      case "reaction": {
        const channel = String(data.channel || "");
        const reactions = Array.isArray(data.reactions) ? data.reactions : [];
        const history = state.histories[channel];
        const message = Array.isArray(history) ? history.find(item => item.id === data.id) : null;
        if (message) message.reactions = reactions;
        updateReactionRow({ id: String(data.id || ""), reactions }, channel);
        break;
      }
      case "pollUpdated": {
        const channel = String(data.channel || "");
        const history = state.histories[channel];
        const message = Array.isArray(history) ? history.find(item => item.id === data.id) : null;
        if (message) message.poll = data.poll;
        if (channel === state.view) applyPollUpdate({ id: data.id, poll: data.poll }, channel);
        break;
      }
      case "messageEdit": {
        const channel = String(data.channel || "");
        const history = state.histories[channel];
        const message = Array.isArray(history) ? history.find(item => item.id === data.id) : null;
        if (message) {
          message.text = String(data.text || "");
          message.mention = String(data.mention || "");
          message.mentions = Array.isArray(data.mentions) ? data.mentions : [];
          message.editedAt = Number(data.editedAt) || Date.now();
        }
        applyEditedMessage(message || {
          id: data.id,
          text: String(data.text || ""),
          mention: String(data.mention || ""),
          mentions: Array.isArray(data.mentions) ? data.mentions : [],
          editedAt: Number(data.editedAt) || Date.now()
        }, channel);
        break;
      }
      case "messageDelete": {
        const channel = String(data.channel || "");
        const history = state.histories[channel];
        const message = Array.isArray(history) ? history.find(item => item.id === data.id) : null;
        const deletedBy = String(data.by || "");
        if (message) {
          message.deleted = true;
          message.deletedBy = deletedBy;
          message.text = "";
          message.image = "";
          message.hasImage = false;
          state.images.delete(imageKey(channel, data.id));
          finishImageRequest(imageKey(channel, data.id));
          message.mention = "";
          message.mentions = [];
          message.reactions = [];
          message.poll = null;
          message.editedAt = 0;
        }
        applyDeletedMessage(message || { id: data.id, deletedBy }, channel);
        break;
      }
      case "typing": {
        if (String(data.channel || "") !== state.view) break;
        const name = String(data.name || "");
        if (!name) break;
        state.typing.set(name, {
          until: Date.now() + 4000,
          label: String(data.displayName || name)
        });
        renderTyping();
        refreshTypingClear();
        break;
      }
      case "profile": {
        if (state.me) {
          state.me.color = /^#[0-9a-f]{6}$/i.test(String(data.color || "")) ? data.color : "";
          state.me.status = String(data.status || "").slice(0, STATUS_MAX);
          state.me.description = String(data.description || "").slice(0, DESCRIPTION_MAX);
          if (data.displayName) state.me.displayName = String(data.displayName).slice(0, DISPLAY_NAME_MAX);
          if (typeof data.avatar === "string") state.me.avatar = data.avatar;
        }
        state.profileColor = (state.me && state.me.color) || "";
        state.profileDisplayName = (state.me && (state.me.displayName || state.me.name)) || state.name;
        state.profileAvatar = (state.me && state.me.avatar) || "";
        renderIdentity();
        renderMembers();
        recolorMessages();
        renderVoiceStage();
        break;
      }
      case "social": {
        applySocial(data.social);
        break;
      }
      case "friendRequest": {
        notify(displayNameFor(data.from) + " sent you a friend request.", false);
        break;
      }
      case "friend": {
        notify("You are now friends with " + displayNameFor(data.friend) + ".", false);
        break;
      }
      case "dm": {
        receiveDm(data);
        break;
      }
      case "dmHistory": {
        receiveDmHistory(data);
        break;
      }
      case "dmThreads": {
        // The inbox after a reopen: the panel wipes it on close and asks again.
        state.dmThreads = Array.isArray(data.threads) ? data.threads : [];
        renderDmList();
        if (state.view === "friends") renderFriends();
        break;
      }
      case "announcement": {
        if (!data.msg) return;
        state.announcements.push(data.msg);
        if (state.announcements.length > 30) state.announcements = state.announcements.slice(-30);
        if (state.view === "announcements") appendAnnouncement(data.msg);
        updateAnnounceDot();
        markAnnouncementsSeen();
        break;
      }
      case "bans": {
        state.bans = Array.isArray(data.bans) ? data.bans : [];
        renderBans();
        break;
      }
      case "serverList": {
        state.servers = Array.isArray(data.servers) ? data.servers : [];
        const current = state.server ? state.servers.find(server => server.id === state.server.id) : null;
        if (current) {
          // Server lists carry only a hasBackground flag. Keep the bytes that
          // arrived with the welcome or a serverUpdated frame.
          const background = current.hasBackground && state.server.background ? state.server.background : "";
          state.server = { ...current, background };
        }
        renderServerList();
        renderServerChrome();
        renderIdentity();
        if (state.serverDialogOpen) renderServerDialog();
        break;
      }
      case "serverUpdated": {
        if (!data.server || !state.server || data.server.id !== state.server.id) return;
        const rolesBefore = JSON.stringify(Array.isArray(state.server.roles) ? state.server.roles : []);
        state.server = data.server;
        state.servers = state.servers.map(server => server.id === data.server.id ? data.server : server);
        const rolesChanged = rolesBefore !== JSON.stringify(Array.isArray(state.server.roles) ? state.server.roles : []);
        let channelChanged = false;
        if (state.view !== "friends" && !state.server.channels.some(channel => channel.id === state.view)) {
          const text = state.server.channels.find(channel => channel.kind === "text");
          state.view = text ? text.id : "global";
          channelChanged = true;
        }
        renderServerList();
        renderServerChrome();
        renderChannels();
        renderChannel();
        if (channelChanged) renderHistory(Array.isArray(state.histories[state.view]) ? state.histories[state.view] : []);
        if (rolesChanged) {
          renderMembers();
          recolorMessages();
          renderAnnouncements();
        }
        renderIdentity();
        if (state.serverDialogOpen) renderServerDialog();
        break;
      }
      case "serverCreated": {
        if (!data.server) return;
        closeServerDialog();
        switchServer(data.server.id, "");
        break;
      }
      case "serverLeft":
      case "serverDeleted": {
        notify(data.t === "serverDeleted" ? "That server was deleted." : "You left the server.", false);
        switchServer("global", "");
        break;
      }
      case "notice": {
        notify(String(data.message || ""), false);
        break;
      }
      case "moderated": {
        if (data.action === "mute") {
          state.mutedUntil = Number(data.until) || 0;
          if (state.voice.on) leaveVoice(false);
          renderMuteState();
          notify(String(data.message || "An admin muted you."), true);
        } else if (data.action === "unmute") {
          state.mutedUntil = 0;
          renderMuteState();
          notify(String(data.message || "An admin removed your mute."), false);
        } else if (data.action === "rank") {
          state.role = data.role === "admin" ? "admin" : "member";
          if (state.server) state.server.role = state.role;
          notify(String(data.message || "Your server rank changed."), false);
        }
        renderAll();
        break;
      }
      case "kicked": {
        leaveVoice(false);
        dropSocket();
        state.connected = false;
        state.me = null;
        state.users = [];
        dropPeers();
        closeSocialSurfaces();
        state.retry = 0;
        renderAll();
        if (data.serverId && data.serverId !== "global") {
          state.serverId = "global";
          state.previousServerId = "global";
          saveServerId("global");
          notify(String(data.message || "You were kicked from that server."), true);
          setTimeout(connect, 60);
          break;
        }
        showScreen("You were kicked", String(data.message || "An admin kicked you. You can join again."), {
          label: "Rejoin Seuss Calls",
          run: () => {
            hideScreen();
            state.retry = 0;
            connect();
          }
        });
        break;
      }
      case "signal": {
        if (data.from) handleSignal(data.from, data.data);
        break;
      }
      case "voice": {
        // Only the server sends this (voice full or a moderation mute); the
        // reason arrives as an error/notice just before it.
        if (data.on === false && state.voice.on) leaveVoice(false);
        break;
      }
      case "denied": {
        clearTimeout(state.welcomeTimer);
        leaveVoice(false);
        const reason = String(data.reason || "");
        dropSocket();
        state.connected = false;
        state.me = null;
        state.users = [];
        dropPeers();
        closeSocialSurfaces();
        state.pendingPassword = "";
        state.pendingAccessCode = "";
        state.retry = 0;
        renderAll();
        if (reason === "server") {
          // A stored server that was deleted has no previous server to return
          // to. Falling back to that same id would reconnect forever.
          const failed = data.serverId || state.serverId;
          const previous = state.previousServerId;
          state.serverId = previous && previous !== failed ? previous : "global";
          state.previousServerId = state.serverId;
          saveServerId(state.serverId);
          state.pendingInvite = "";
          notify(String(data.message || "That server is not available."), true);
          renderAll();
          setTimeout(connect, 60);
        } else if (reason === "banned" && data.serverId) {
          state.serverId = "global";
          saveServerId("global");
          notify(String(data.message || "You are banned from that server."), true);
          renderAll();
          setTimeout(connect, 60);
        } else if (reason === "banned") {
          saveToken("");
          showScreen("You are banned", String(data.message || "You are banned from Seuss Calls."));
          setGuildStatus("");
        } else if (reason === "full" && data.serverId) {
          const failed = data.serverId;
          const previous = state.previousServerId;
          state.serverId = previous && previous !== failed ? previous : "global";
          state.previousServerId = state.serverId;
          state.pendingInvite = "";
          saveServerId(state.serverId);
          notify(String(data.message || "That server is full."), true);
          renderAll();
          setTimeout(connect, 60);
        } else if (reason === "full") {
          state.retry = 3;
          setGuildStatus("Offline");
          updateMini();
          notify(String(data.message || "The room is full right now."), true, true);
        } else {
          saveToken("");
          showGate(String(data.message || "That name cannot be used."), String(data.name || state.name));
        }
        break;
      }
      case "error": {
        const message = String(data.message || "Seuss Calls hit an error.");
        // A rejected private message is retryable: release the in-flight guard
        // and leave the typed text in the box.
        state.dm.sending = false;
        state.dm.pendingText = "";
        notify(message, true);
        if (!state.connected && !state.me) {
          // The room refused the join: stop waiting on "Connecting…" and offer
          // Retry from a fresh socket instead.
          state.retry = 3;
          dropSocket();
          setGuildStatus("Offline");
          renderAll();
          notify(message, true, true);
        }
        break;
      }
      default:
        break;
    }
  }

  /* ---------------------------------------------------------------- opening */
  function openPanel() {
    overlay.classList.remove("hidden");
    overlay.classList.remove("calls-minimized");
    state.minimized = false;
    els.mini.classList.add("hidden");
    state.unread = 0;
    updateMini();
    // Seuss Calls opens on the conversations and friends, as the DM home. Set
    // this before the gate: a first visit signs in after this returns.
    state.pendingFriendsView = true;
    if (!state.name && !state.token) {
      showGate("");
      return;
    }
    connect();
    renderAll();
    requestAnimationFrame(positionCallsWindow);
    if (state.connected && state.me) {
      state.pendingFriendsView = false;
      setView("friends");
      send({ t: "dmInbox" });
    }
    if (state.view === "global") setTimeout(() => els.input.focus(), 30);
  }

  function showGate(error, nameOverride) {
    hideScreen();
    closeModMenu();
    // A gate or a blocking screen must be interactive even if the panel was
    // minimized when it appeared (minimized overlays ignore pointer events).
    overlay.classList.remove("hidden");
    overlay.classList.remove("calls-minimized");
    state.minimized = false;
    els.mini.classList.add("hidden");
    requestAnimationFrame(positionCallsWindow);
    els.gate.classList.remove("hidden");
    els.gateTitle.textContent = "Join Seuss Calls";
    els.gateCopy.textContent = "Pick the name people will see. A password is required and keeps this name yours on every device.";
    els.gateSubmit.textContent = "Join Seuss Calls";
    els.nameInput.value = nameOverride || state.name || "";
    els.passwordInput.value = "";
    els.codeInput.value = "";
    els.gateError.hidden = !error;
    els.gateError.textContent = error || "";
    els.gateHint.textContent = "Usernames are 2–24 characters. Passwords are at least 6.";
    els.gateHint.classList.remove("calls-error-text");
    setTimeout(() => {
      if (error) els.passwordInput.focus();
      else els.nameInput.focus();
    }, 30);
  }

  function hideGate() {
    els.gate.classList.add("hidden");
    els.gateError.hidden = true;
  }

  function submitGate(event) {
    event.preventDefault();
    const name = els.nameInput.value.replace(/\s+/g, " ").trim();
    const password = els.passwordInput.value;
    const accessCode = els.codeInput.value.trim();
    if (name.length < NAME_MIN || name.length > NAME_MAX) {
      els.gateHint.textContent = "Use 2–24 characters.";
      els.gateHint.classList.add("calls-error-text");
      els.nameInput.focus();
      return;
    }
    if (!password) {
      els.gateHint.textContent = "A password is required.";
      els.gateHint.classList.add("calls-error-text");
      els.passwordInput.focus();
      return;
    }
    if (password.length < PASSWORD_MIN) {
      els.gateHint.textContent = "Passwords need at least " + PASSWORD_MIN + " characters.";
      els.gateHint.classList.add("calls-error-text");
      els.passwordInput.focus();
      return;
    }
    if (password.length > PASSWORD_MAX || accessCode.length > PASSWORD_MAX) {
      els.gateHint.textContent = "Passwords and codes are at most " + PASSWORD_MAX + " characters.";
      els.gateHint.classList.add("calls-error-text");
      els.passwordInput.focus();
      return;
    }
    saveName(name);
    state.pendingPassword = password;
    state.pendingAccessCode = accessCode;
    saveToken("");
    hideGate();
    dropSocket();
    state.retry = 0;
    renderIdentity();
    connect();
    if (state.view === "global") setTimeout(() => els.input.focus(), 30);
  }

  function cancelGate() {
    if (els.gate.classList.contains("hidden")) return;
    hideGate();
    if (!state.name && !state.token) closePanel();
  }

  function showScreen(title, message, action) {
    hideGate();
    overlay.classList.remove("hidden");
    overlay.classList.remove("calls-minimized");
    state.minimized = false;
    els.mini.classList.add("hidden");
    requestAnimationFrame(positionCallsWindow);
    els.screen.classList.remove("hidden");
    els.screenTitle.textContent = title;
    els.screenCopy.textContent = message;
    state.screenAction = action || null;
    state.blocked = /banned/i.test(title) ? "Banned" : /kicked/i.test(title) ? "Kicked" : "";
    els.screenAction.hidden = !action;
    if (action) els.screenAction.textContent = action.label;
    renderIdentity();
    setTimeout(() => (action ? els.screenAction : els.screenClose).focus(), 30);
  }

  function hideScreen() {
    els.screen.classList.add("hidden");
    state.screenAction = null;
    state.blocked = "";
    renderIdentity();
  }

  function minimize() {
    if (!state.name && !state.token) return;
    if (floatingWindow) dockCalls();
    hideGate();
    if (!els.screen.classList.contains("hidden")) return;
    closeReactionPicker();
    closeMessageEditor();
    state.minimized = true;
    state.unread = 0;
    renderTyping();
    overlay.classList.add("calls-minimized");
    els.mini.classList.remove("hidden");
    updateMini();
    els.expand.focus();
  }

  function restore() {
    if (overlay.classList.contains("hidden")) return openPanel();
    overlay.classList.remove("calls-minimized");
    state.minimized = false;
    state.unread = 0;
    renderTyping();
    els.mini.classList.add("hidden");
    updateMini();
    requestAnimationFrame(positionCallsWindow);
    if (state.view === "global") els.input.focus();
  }

  /* --------------------------------------------------- movable + pop-out */
  // The app is a fixed-size card by default. Once the user moves or resizes it,
  // the rect is written inline and kept in localStorage, then clamped on every
  // open so a smaller window cannot leave the chat off-screen. On phones the
  // CSS makes it a full-screen sheet and the controls stand down.
  const BOUNDS_KEY = "seuss-calls-window";
  const MIN_WINDOW_WIDTH = 560;
  const MIN_WINDOW_HEIGHT = 380;
  const POPUP_MIN_WIDTH = 420;
  const POPUP_MIN_HEIGHT = 320;
  // Chrome's Document PiP grants one programmatic resize per user gesture, so
  // the grip opens these clickable sizes inside PiP instead of trying to
  // resize on every pointermove. The OS border still resizes freely.
  const PIP_SIZES = [
    { label: "Compact", width: 480, height: 600 },
    { label: "Medium", width: 700, height: 760 },
    { label: "Large", width: 980, height: 840 }
  ];
  let pipResizeMenu = null;
  const phoneLayout = () => window.matchMedia("(max-width: 640px)").matches;
  let floatingWindow = null;
  let floatingHide = null;
  let floatingTimer = 0;
  let pipPending = false;
  let pipDisabled = false;
  let dragState = null;
  let resizeState = null;

  function readWindowBounds() {
    try {
      const saved = JSON.parse(localStorage.getItem(BOUNDS_KEY) || "null");
      if (!saved || !["left", "top", "width", "height"].every(key => Number.isFinite(saved[key]))) return null;
      return saved;
    } catch {
      return null;
    }
  }

  function saveWindowBounds() {
    if (floatingWindow || phoneLayout() || !els.app.classList.contains("calls-positioned")) return;
    const rect = els.app.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    try {
      localStorage.setItem(BOUNDS_KEY, JSON.stringify({
        left: Math.round(rect.left), top: Math.round(rect.top),
        width: Math.round(rect.width), height: Math.round(rect.height)
      }));
    } catch {}
  }

  function readPopupSize() {
    try {
      const saved = JSON.parse(localStorage.getItem(POPUP_SIZE_KEY) || "null");
      if (!saved || !Number.isFinite(saved.width) || !Number.isFinite(saved.height)) return null;
      const screenWidth = Number(window.screen && window.screen.availWidth) || 1600;
      const screenHeight = Number(window.screen && window.screen.availHeight) || 1000;
      return {
        width: Math.min(Math.max(POPUP_MIN_WIDTH, Math.round(saved.width)), Math.max(POPUP_MIN_WIDTH, screenWidth - 32)),
        height: Math.min(Math.max(POPUP_MIN_HEIGHT, Math.round(saved.height)), Math.max(POPUP_MIN_HEIGHT, screenHeight - 32))
      };
    } catch {
      return null;
    }
  }

  function cachePopupFrame(win, width, height) {
    // resizeTo takes the window's outer size, but Electron can report an outer
    // size in physical pixels while innerWidth is the real content size. Record
    // the gap once when the window opens. Recomputing it from the last requested
    // size made an OS-border resize store inner dimensions and shrink the next
    // window a little more each time.
    const contentWidth = Number(win && win.innerWidth) || 0;
    const contentHeight = Number(win && win.innerHeight) || 0;
    const frameWidth = width - contentWidth;
    const frameHeight = height - contentHeight;
    win.__seussCallsFrame = {
      width: frameWidth >= 0 && frameWidth < 200 ? Math.round(frameWidth) : 0,
      height: frameHeight >= 0 && frameHeight < 200 ? Math.round(frameHeight) : 0
    };
  }

  function popupDimensions(win) {
    const contentWidth = Number(win && win.innerWidth) || 0;
    const contentHeight = Number(win && win.innerHeight) || 0;
    const frame = win && win.__seussCallsFrame;
    return {
      width: Math.round(contentWidth + (frame ? frame.width : 0)),
      height: Math.round(contentHeight + (frame ? frame.height : 0))
    };
  }

  function savePopupSize(win) {
    if (!win) return;
    try {
      const size = popupDimensions(win);
      if (size.width < 320 || size.height < 240) return;
      localStorage.setItem(POPUP_SIZE_KEY, JSON.stringify(size));
    } catch {}
  }

  function clampWindowBounds(bounds) {
    const margin = 8;
    const maxWidth = Math.max(240, window.innerWidth - margin * 2);
    const maxHeight = Math.max(280, window.innerHeight - margin * 2);
    const width = Math.min(Math.max(Number.isFinite(bounds.width) ? bounds.width : maxWidth, Math.min(MIN_WINDOW_WIDTH, maxWidth)), maxWidth);
    const height = Math.min(Math.max(Number.isFinite(bounds.height) ? bounds.height : maxHeight, Math.min(MIN_WINDOW_HEIGHT, maxHeight)), maxHeight);
    const left = Math.min(Math.max(margin, Number.isFinite(bounds.left) ? bounds.left : margin), Math.max(margin, window.innerWidth - width - margin));
    const top = Math.min(Math.max(margin, Number.isFinite(bounds.top) ? bounds.top : margin), Math.max(margin, window.innerHeight - height - margin));
    return { left, top, width, height };
  }

  function applyWindowBounds(bounds) {
    const safe = clampWindowBounds(bounds);
    els.app.classList.add("calls-positioned");
    els.app.style.left = Math.round(safe.left) + "px";
    els.app.style.top = Math.round(safe.top) + "px";
    els.app.style.width = Math.round(safe.width) + "px";
    els.app.style.height = Math.round(safe.height) + "px";
  }

  function positionCallsWindow() {
    if (floatingWindow || overlay.classList.contains("hidden")) return;
    if (phoneLayout()) {
      els.app.classList.remove("calls-positioned");
      for (const prop of ["left", "top", "width", "height"]) els.app.style.removeProperty(prop);
      return;
    }
    const rect = els.app.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const saved = readWindowBounds();
    applyWindowBounds(saved || {
      width: rect.width,
      height: rect.height,
      left: (window.innerWidth - rect.width) / 2,
      top: (window.innerHeight - rect.height) / 2
    });
  }

  function clampCallsWindow() {
    if (floatingWindow || phoneLayout() || !els.app.classList.contains("calls-positioned")) return;
    const rect = els.app.getBoundingClientRect();
    if (rect.width) applyWindowBounds({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
  }

  function startDrag(event) {
    if (floatingWindow || phoneLayout() || event.button !== 0) return;
    if (event.target.closest && event.target.closest("button, a, input, textarea, select, [contenteditable='true'], .calls-resize")) return;
    if (!els.app.classList.contains("calls-positioned")) positionCallsWindow();
    const rect = els.app.getBoundingClientRect();
    if (!rect.width) return;
    dragState = {
      pointerId: event.pointerId,
      x: event.clientX, y: event.clientY,
      left: rect.left, top: rect.top,
      width: rect.width, height: rect.height
    };
    els.app.classList.add("calls-dragging");
    document.body.classList.add("calls-no-select");
    try { els.head.setPointerCapture(event.pointerId); } catch {}
    event.preventDefault();
  }

  function moveDrag(event) {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    const left = dragState.left + event.clientX - dragState.x;
    const top = dragState.top + event.clientY - dragState.y;
    const maxLeft = Math.max(8, window.innerWidth - dragState.width - 8);
    const maxTop = Math.max(8, window.innerHeight - dragState.height - 8);
    els.app.style.left = Math.round(Math.min(Math.max(8, left), maxLeft)) + "px";
    els.app.style.top = Math.round(Math.min(Math.max(8, top), maxTop)) + "px";
    event.preventDefault();
  }

  function finishDrag(event) {
    if (!dragState || (event && event.pointerId !== dragState.pointerId)) return;
    const pointerId = dragState.pointerId;
    dragState = null;
    try { els.head.releasePointerCapture(pointerId); } catch {}
    els.app.classList.remove("calls-dragging");
    document.body.classList.remove("calls-no-select");
    saveWindowBounds();
  }

  function closePipResizeMenu() {
    if (pipResizeMenu) pipResizeMenu.remove();
    pipResizeMenu = null;
  }

  function resizePipWindow(win, width, height) {
    closePipResizeMenu();
    if (!win || win.closed) return;
    const screenWidth = Number(win.screen && win.screen.availWidth) || 1600;
    const screenHeight = Number(win.screen && win.screen.availHeight) || 1000;
    const nextWidth = Math.min(Math.max(POPUP_MIN_WIDTH, Math.round(width)), Math.max(POPUP_MIN_WIDTH, screenWidth - 24));
    const nextHeight = Math.min(Math.max(POPUP_MIN_HEIGHT, Math.round(height)), Math.max(POPUP_MIN_HEIGHT, screenHeight - 24));
    try {
      // This click is the user gesture Chrome requires for a Document PiP
      // resize, so one call per chosen size is the reliable interaction.
      win.__seussCallsOuterSize = { width: nextWidth, height: nextHeight };
      win.resizeTo(nextWidth, nextHeight);
    } catch {
      notify("That size could not be applied. Drag the PiP window border to resize it.", true);
    }
  }

  function openPipResizeMenu(win) {
    if (pipResizeMenu) {
      closePipResizeMenu();
      return;
    }
    const menu = document.createElement("div");
    menu.className = "calls-pip-sizes";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Resize the picture-in-picture window");
    const heading = document.createElement("span");
    heading.textContent = "Resize PiP";
    menu.append(heading);
    for (const size of PIP_SIZES) {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "menuitem");
      button.textContent = size.label;
      button.title = size.width + " × " + size.height;
      button.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        resizePipWindow(win, size.width, size.height);
      });
      menu.append(button);
    }
    const hint = document.createElement("small");
    hint.textContent = "or drag the window border";
    menu.append(hint);
    overlay.append(menu);
    pipResizeMenu = menu;
  }

  function startResize(event) {
    if (event.button !== 0) return;
    if (phoneLayout() && !floatingWindow) return;
    const win = floatingWindow;
    if (win && win.__seussCallsPip) {
      openPipResizeMenu(win);
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!win && !els.app.classList.contains("calls-positioned")) positionCallsWindow();
    const popupSize = win ? popupDimensions(win) : null;
    const rect = win
      ? {
        left: Number(win.screenX) || 0,
        top: Number(win.screenY) || 0,
        width: popupSize.width || 700,
        height: popupSize.height || 520
      }
      : els.app.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    resizeState = {
      pointerId: event.pointerId,
      x: event.clientX, y: event.clientY,
      left: rect.left, top: rect.top,
      width: rect.width, height: rect.height,
      popup: Boolean(win),
      win,
      body: win ? win.document.body : document.body
    };
    els.app.classList.add("calls-resizing");
    resizeState.body.classList.add("calls-no-select");
    try { els.resize.setPointerCapture(event.pointerId); } catch {}
    event.preventDefault();
    event.stopPropagation();
  }

  function moveResize(event) {
    if (!resizeState || event.pointerId !== resizeState.pointerId) return;
    if (resizeState.popup && resizeState.win) {
      const win = resizeState.win;
      const screenWidth = Number(win.screen && win.screen.availWidth) || 1600;
      const screenHeight = Number(win.screen && win.screen.availHeight) || 1000;
      const maxWidth = Math.max(POPUP_MIN_WIDTH, screenWidth - Math.max(0, Number(win.screenX) || 0) - 8);
      const maxHeight = Math.max(POPUP_MIN_HEIGHT, screenHeight - Math.max(0, Number(win.screenY) || 0) - 8);
      const width = Math.min(Math.max(resizeState.width + event.clientX - resizeState.x, Math.min(POPUP_MIN_WIDTH, maxWidth)), maxWidth);
      const height = Math.min(Math.max(resizeState.height + event.clientY - resizeState.y, Math.min(POPUP_MIN_HEIGHT, maxHeight)), maxHeight);
      win.__seussCallsOuterSize = { width: Math.round(width), height: Math.round(height) };
      try { win.resizeTo(Math.round(width), Math.round(height)); } catch {}
      event.preventDefault();
      return;
    }
    const maxWidth = Math.max(240, window.innerWidth - resizeState.left - 8);
    const maxHeight = Math.max(280, window.innerHeight - resizeState.top - 8);
    const minWidth = Math.min(MIN_WINDOW_WIDTH, maxWidth);
    const minHeight = Math.min(MIN_WINDOW_HEIGHT, maxHeight);
    const width = Math.min(Math.max(resizeState.width + event.clientX - resizeState.x, minWidth), maxWidth);
    const height = Math.min(Math.max(resizeState.height + event.clientY - resizeState.y, minHeight), maxHeight);
    els.app.style.width = Math.round(width) + "px";
    els.app.style.height = Math.round(height) + "px";
    event.preventDefault();
  }

  function finishResize(event) {
    if (!resizeState || (event && event.pointerId !== resizeState.pointerId)) return;
    const pointerId = resizeState.pointerId;
    const popup = resizeState.popup;
    const win = resizeState.win;
    const body = resizeState.body;
    resizeState = null;
    try { els.resize.releasePointerCapture(pointerId); } catch {}
    els.app.classList.remove("calls-resizing");
    if (body) body.classList.remove("calls-no-select");
    if (popup) savePopupSize(win);
    else saveWindowBounds();
  }

  function syncPipAvailability() {
    // The panel becomes a full-screen sheet on a phone, where Document PiP is
    // not available. Keep the control visibly disabled instead of leaving an
    // inert button that only shows a toast. This also restores the title after
    // a resize from the phone layout back to a desktop window.
    const unavailable = phoneLayout() && !floatingWindow;
    els.popOut.disabled = unavailable;
    els.popOut.setAttribute("aria-disabled", String(unavailable));
    els.popOut.title = unavailable
      ? "PiP is available in a desktop browser"
      : floatingWindow
        ? "Dock Seuss Calls back into this page"
        : "Toggle picture-in-picture so Seuss Calls stays visible on other tabs";
  }

  function setPopOutUI(on) {
    els.popOut.setAttribute("aria-pressed", String(on));
    els.popOutIcon.textContent = on ? "⤓" : "⧉";
    els.popOutLabel.textContent = on ? "Dock" : "PiP";
    syncPipAvailability();
  }

  function restoreOverlay() {
    overlay.classList.remove("calls-in-popup");
    if (!overlayHome) return;
    if (overlay.parentNode !== overlayHome) {
      const next = overlayNext && overlayNext.parentNode === overlayHome ? overlayNext : null;
      overlayHome.insertBefore(overlay, next);
    }
  }

  // Moving a media element between documents pauses it. A voice call keeps its
  // peer connections, microphone stream and camera preview, so restart any
  // remote audio and video after the overlay is docked or moved into the
  // floating window.
  function resumeCallsAudio() {
    for (const audio of overlay.querySelectorAll("audio[data-calls-audio]")) {
      audio.play().catch(() => {});
    }
    for (const video of overlay.querySelectorAll("video[data-calls-video]")) {
      video.play().catch(() => {});
    }
  }

  function copyCallsStyles(doc) {
    const head = doc.head || doc.documentElement;
    // Both floating-window callers supply the document shell (charset, title,
    // body class). This helper only has to bring the lobby stylesheet across.
    // The lobby is self-contained: calls.css has every rule the moved overlay
    // needs. Copy only that sheet (the build gives it a content-hashed name),
    // rather than the whole page's theme and inline styles.
    const sheets = [...document.querySelectorAll('link[rel~="stylesheet"]')];
    const callsSheet = sheets.find(source => {
      try { return /\/calls(?:\.[a-f0-9]+)?\.css$/i.test(new URL(source.href).pathname); }
      catch { return false; }
    });
    for (const source of callsSheet ? [callsSheet] : sheets) {
      const link = doc.createElement("link");
      link.rel = "stylesheet";
      link.href = source.href;
      head.appendChild(link);
    }
  }

  function setFloatingWindow(win) {
    floatingWindow = win;
    overlay.classList.add("calls-in-popup");
    overlay.classList.toggle("calls-pip", Boolean(win && win.__seussCallsPip));
    if (els.resize) els.resize.title = win && win.__seussCallsPip
      ? "Choose a PiP size, or drag the window border"
      : "Drag to resize Seuss Calls";
    try {
      win.document.body.className = "calls-popup";
      win.document.title = "Seuss Calls";
      win.document.body.appendChild(overlay);
      resumeCallsAudio();
    } catch (error) {
      floatingWindow = null;
      overlay.classList.remove("calls-in-popup");
      restoreOverlay();
      setPopOutUI(false);
      applyMemberLayout();
      return false;
    }
    // The popup can be narrower than the opener (Electron turns a requested
    // 700px window into a ~624px viewport). Re-evaluate the member drawer for
    // the window that now owns the overlay, not the opener.
    applyMemberLayout();
    setPopOutUI(true);
    const hide = () => { if (floatingWindow === win) dockCalls(); };
    floatingHide = hide;
    try {
      win.addEventListener("pagehide", hide);
      win.addEventListener("beforeunload", hide);
      win.document.addEventListener("keydown", event => {
        if (event.key !== "Escape" || floatingWindow !== win) return;
        event.preventDefault();
        handleEscapeKey(event, true);
      });
      win.document.addEventListener("click", event => {
        if (els.modMenu.classList.contains("hidden")) return;
        if (els.modMenu.contains(event.target) || (event.target && event.target.closest && event.target.closest(".calls-member-menu"))) return;
        closeModMenu();
      });
      win.addEventListener("resize", () => {
        savePopupSize(win);
        applyMemberLayout();
      });
      win.document.addEventListener("pointermove", event => { moveDrag(event); moveResize(event); });
      win.document.addEventListener("pointerup", event => { finishDrag(event); finishResize(event); });
      win.document.addEventListener("pointercancel", event => { finishDrag(event); finishResize(event); });
      win.focus();
    } catch {}
    floatingTimer = setInterval(() => {
      if (!floatingWindow) return;
      let closed = false;
      try { closed = floatingWindow.closed || !floatingWindow.document; } catch { closed = true; }
      if (closed) dockCalls();
    }, 900);
    setTimeout(() => {
      if (floatingWindow === win && state.view === "global") {
        try { els.input.focus(); } catch {}
      }
    }, 60);
    // innerWidth is not final until the browser has applied resizeTo. Measure
    // the frame after that turn so a later OS-border resize saves the outer
    // size instead of shrinking by the browser chrome each time.
    setTimeout(() => {
      if (floatingWindow !== win || win.__seussCallsPip) return;
      const requested = win.__seussCallsOuterSize;
      if (!requested) return;
      cachePopupFrame(win, requested.width, requested.height);
      savePopupSize(win);
    }, 120);
    return true;
  }

  function dockCalls() {
    const win = floatingWindow;
    if (!win) return false;
    floatingWindow = null;
    closePipResizeMenu();
    overlay.classList.remove("calls-pip");
    if (els.resize) els.resize.title = "Drag to resize Seuss Calls";
    clearInterval(floatingTimer);
    floatingTimer = 0;
    const hide = floatingHide;
    floatingHide = null;
    try {
      if (hide) {
        win.removeEventListener("pagehide", hide);
        win.removeEventListener("beforeunload", hide);
      }
    } catch {}
    try { restoreOverlay(); } catch {}
    resumeCallsAudio();
    try { win.close(); } catch {}
    setPopOutUI(false);
    applyMemberLayout();
    if (!overlay.classList.contains("hidden")) {
      requestAnimationFrame(clampCallsWindow);
      if (state.view === "global" && !state.minimized) {
        setTimeout(() => { try { els.input.focus(); } catch {} }, 40);
      }
    }
    return true;
  }

  function openPopupFallback(width, height) {
    const left = Math.max(0, Math.round((window.screenX || 0) + ((window.outerWidth || width) - width) / 2));
    const top = Math.max(0, Math.round((window.screenY || 0) + ((window.outerHeight || height) - height) / 2));
    let win;
    try {
      win = window.open("", "seussCallsPopout", `popup=yes,width=${width},height=${height},left=${left},top=${top}`);
    } catch {
      win = null;
    }
    if (!win || win === window || win.closed) {
      try { if (win && win !== window) win.close(); } catch {}
      return false;
    }
    win.__seussCallsOuterSize = { width, height };
    // Some embedded Chromium shells ignore the width/height features of
    // window.open and reuse the default popup size. Applying the saved size
    // explicitly keeps a resized popout at the size the user left it.
    try { win.resizeTo(width, height); } catch {}
    try {
      win.document.open();
      win.document.write("<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Seuss Calls</title></head><body class=\"calls-popup\"></body></html>");
      win.document.close();
      copyCallsStyles(win.document);
      if (!setFloatingWindow(win)) {
        try { win.close(); } catch {}
        return false;
      }
      win.focus();
      return true;
    } catch {
      try { win.close(); } catch {}
      return false;
    }
  }

  // Electron exposes the Document Picture-in-Picture API, but its requestWindow
  // can throw "no window" and unload the opener. Keep the normal same-origin
  // popup there. Chrome-family browsers that implement Document PiP get a
  // genuinely always-on-top window without an Electron renderer.
  function isElectronRuntime() {
    const versions = window.process && window.process.versions;
    return /\bElectron\//i.test(String(navigator.userAgent || "")) || Boolean(versions && versions.electron);
  }

  function canUseDocumentPip() {
    const pip = window.documentPictureInPicture;
    return !isElectronRuntime() && window.isSecureContext !== false &&
      Boolean(pip && typeof pip.requestWindow === "function");
  }

  function notifyPopOutBlocked() {
    notify("The PiP window was blocked. Allow pop-ups for this site and try again.", true, true);
  }

  function popOutStillWanted() {
    // Signing out or a blocked screen must cancel a pending PiP request too;
    // otherwise the sign-in gate would be moved into the new PiP window.
    return !overlay.classList.contains("hidden")
      && !state.minimized
      && els.gate.classList.contains("hidden")
      && els.screen.classList.contains("hidden");
  }

  function openDocumentPip(width, height) {
    if (pipPending || !canUseDocumentPip()) return false;
    pipPending = true;
    let request;
    try {
      // This call has to happen synchronously inside the click, while the browser
      // still grants transient user activation to open a PiP window.
      request = window.documentPictureInPicture.requestWindow({ width, height });
    } catch {
      pipPending = false;
      return false;
    }
    if (!request || typeof request.then !== "function") {
      pipPending = false;
      return false;
    }
    request.then(win => {
      pipPending = false;
      if (!win || win.closed) return;
      if (!popOutStillWanted() || floatingWindow) {
        try { win.close(); } catch {}
        return;
      }
      try {
        win.__seussCallsOuterSize = { width, height };
        win.__seussCallsPip = true;
        // requestWindow takes the content size, so a remembered PiP size must
        // stay in those units instead of growing by a window frame each time.
        win.__seussCallsFrame = { width: 0, height: 0 };
        copyCallsStyles(win.document);
        if (!setFloatingWindow(win)) {
          try { win.close(); } catch {}
          notify("Seuss Calls could not move into the picture-in-picture window. Try again.", true);
        }
      } catch {
        try { win.close(); } catch {}
        notify("Seuss Calls could not move into the picture-in-picture window. Try again.", true);
      }
    }, () => {
      pipPending = false;
      if (!popOutStillWanted()) return;
      // A browser that advertises PiP can still refuse it (permissions, policy,
      // or a browser update). Do not call window.open from this rejection
      // handler: transient activation may already be gone, so Chrome could
      // block the popup. Use the next click, which has fresh activation, for
      // the ordinary popup fallback.
      pipDisabled = true;
      notify("Picture-in-picture was blocked. Click PiP again to open the normal window.", true);
    });
    return true;
  }

  function togglePopOut() {
    if (floatingWindow) return void dockCalls();
    if (pipPending) return;
    if (phoneLayout()) {
      notify("PiP is available in a desktop browser. On this screen Seuss Calls already uses the whole page.", true);
      return;
    }
    if (!state.name && !state.token) {
      showGate("");
      return;
    }
    const rect = els.app.getBoundingClientRect();
    const saved = readPopupSize();
    const width = saved ? saved.width : Math.max(700, Math.min(1180, Math.round(rect.width || 900)));
    const height = saved ? saved.height : Math.max(500, Math.min(820, Math.round(rect.height || 620)));
    if (!pipDisabled && canUseDocumentPip() && openDocumentPip(width, height)) return;
    if (!openPopupFallback(width, height)) notifyPopOutBlocked();
  }

  function closePanel() {
    if (floatingWindow) dockCalls();
    leaveVoice(false);
    disconnect();
    hideGate();
    hideScreen();
    closeModMenu();
    closeReactionPicker();
    closeEmojiPicker();
    closeImageLightbox();
    closeMessageEditor();
    closeProfile();
    clearPendingImage();
    // The saved name and session token stay, so reopening does not ask again.
    state.me = null;
    state.view = "global";
    state.unread = 0;
    overlay.classList.add("hidden");
    overlay.classList.remove("calls-minimized");
    els.mini.classList.add("hidden");
    renderChannel();
    renderIdentity();
    renderMembers();
  }

  function signOut() {
    leaveVoice(false);
    dropSocket();
    disconnect();
    saveToken("");
    state.pendingPassword = "";
    state.pendingAccessCode = "";
    state.role = "member";
    state.superadmin = false;
    state.headDev = false;
    state.claimed = false;
    state.globalAdmin = false;
    state.mutedUntil = 0;
    state.profileDisplayName = "";
    state.profileAvatar = "";
    state.images.clear();
    clearImageRequests();
    clearPendingImage();
    state.bans = [];
    state.announcements = [];
    state.announceSeen = 0;
    els.messages.replaceChildren();
    els.announcements.replaceChildren();
    hideScreen();
    closeModMenu();
    closeProfile();
    closeSocialSurfaces();
    // The next sign-in also opens on the conversations, not on a channel.
    state.pendingFriendsView = true;
    showGate("");
    renderAll();
    renderAnnouncements();
    updateAnnounceDot();
  }

  /* -------------------------------------------------------------- rendering */
  function notify(text, isError, sticky) {
    if (!text) return;
    if (!sticky && !state.connected && state.retry >= 3) return;
    els.noticeText.textContent = text;
    els.notice.hidden = false;
    els.retry.hidden = !(sticky || (!state.connected && state.retry >= 3));
    els.notice.classList.toggle("calls-notice-error", Boolean(isError));
    clearTimeout(state.noticeTimer);
    if (sticky) return;
    state.noticeTimer = setTimeout(() => {
      els.notice.hidden = true;
    }, isError ? 8000 : 4000);
  }

  function setGuildStatus(text) {
    if (text) {
      els.guildStatus.textContent = text;
      els.guildStatus.dataset.state = text === "Offline" ? "off" : "busy";
      return;
    }
    const online = state.users.length;
    els.guildStatus.textContent = online === 1 ? "1 online" : online + " online";
    els.guildStatus.dataset.state = state.connected ? "ok" : "busy";
  }

  function renderIdentity() {
    const name = state.name || "Not signed in";
    const label = state.me ? displayNameFor(state.me) : (state.profileDisplayName || name);
    els.meName.textContent = label;
    els.meName.title = name;
    applyAvatar(els.meAvatar, label, state.me && state.me.avatar, state.me && state.me.color);
    els.meRole.hidden = !isAdmin() && !state.superadmin;
    applyRoleBadge(els.meRole, state.headDev ? "headdev" : isOwner() ? "owner" : state.superadmin ? "superadmin" : "admin");
    const activity = state.blocked || (isTimedOut() ? "Muted by admin" : state.connected ? "Online" : state.name || state.token ? (state.retry < 3 ? "Connecting…" : "Offline") : "Offline");
    els.meState.textContent = activity;
    els.meState.dataset.state = state.connected && !isTimedOut() ? "ok" : "off";
    const mine = state.me || {};
    applyAccent(els.meAvatar, mine.color);
    if (els.meStatus) {
      els.meStatus.textContent = mine.status || "";
      els.meStatus.hidden = !mine.status;
    }
    els.signOut.disabled = !state.name && !state.token;
    if (state.connected) setGuildStatus("");
    els.announceComposer.hidden = !isAdmin();
    els.announceLock.hidden = isAdmin();
    overlay.classList.toggle("calls-admin", isAdmin());
  }

  function renderMuteState() {
    const muted = isTimedOut();
    const channel = currentChannel();
    els.input.disabled = muted || !state.connected;
    els.input.placeholder = muted ? "Muted by an admin until " + muteLabel() : "Message " + (channel ? (channel.kind === "announcements" ? "📢 " : "#") + channel.name : "#global") + " · @all / @admin";
    els.input.title = "Use @all, @owner, @admin or @member to mention a rank.";
    els.announceInput.disabled = muted || !state.connected;
    els.announceSend.disabled = muted || !state.connected || !isAdmin();
    els.joinVoice.disabled = muted;
    clearTimeout(state.muteTimer);
    if (muted) {
      state.muteTimer = setTimeout(() => {
        renderMuteState();
        renderIdentity();
        renderMembers();
        if (state.mutedUntil <= Date.now()) notify("Your mute ended. You can talk again.", false);
      }, Math.min(30000, Math.max(1000, state.mutedUntil - Date.now() + 500)));
    }
  }

  function renderServerList() {
    const servers = state.servers.length ? state.servers : [{
      id: "global",
      name: "Seuss Lounge",
      icon: "✦",
      color: "#5865f2",
      visibility: "public",
      joined: true,
      role: "member"
    }];
    const activeId = state.server ? state.server.id : state.serverId || "global";
    if (els.mobileServers) {
      els.mobileServers.replaceChildren();
      for (const server of servers) {
        const option = document.createElement("option");
        option.value = server.id;
        option.textContent = (server.icon ? server.icon + " " : "") + server.name;
        option.selected = server.id === activeId;
        els.mobileServers.append(option);
      }
      els.mobileServers.hidden = servers.length <= 1;
    }
    els.serverList.replaceChildren();
    for (const server of servers) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "calls-server-button" + (server.id === activeId ? " active" : "") + (server.visibility === "public" ? " public" : "");
      button.dataset.serverId = server.id;
      button.style.setProperty("--server-color", server.color || "#5865f2");
      button.title = server.name + (server.joined ? "" : " — public server") + (server.role ? " · " + server.role : "");
      button.setAttribute("aria-label", server.name + (server.joined ? "" : " (public server)"));
      button.textContent = server.icon || initials(server.name);
      if (server.id === activeId) button.setAttribute("aria-current", "true");
      button.addEventListener("click", () => {
        if (server.joined || server.visibility === "public") switchServer(server.id, "");
        else notify("That server is invite-only. Ask a member for an invite link.", true);
      });
      els.serverList.append(button);
    }
  }

  function applyServerBackground() {
    if (!els.main) return;
    const background = state.server && typeof state.server.background === "string" ? state.server.background : "";
    if (background && /^data:image\/png;base64,/i.test(background)) {
      els.main.style.setProperty(
        "--calls-server-bg",
        'linear-gradient(rgba(49, 51, 56, 0.78), rgba(49, 51, 56, 0.93)), url("' + background + '")'
      );
    } else {
      els.main.style.removeProperty("--calls-server-bg");
    }
  }

  function renderServerChrome() {
    els.guildName.textContent = state.server ? state.server.name : "Seuss Lounge";
    const custom = isCustomServer();
    els.serverSettings.hidden = !custom;
    els.inviteButton.hidden = !custom || !state.server.inviteCode;
    applyServerBackground();
  }

  function renderChannels() {
    const channels = state.server && Array.isArray(state.server.channels) && state.server.channels.length ? state.server.channels : LOBBY_CHANNELS;
    if (state.view !== "friends" && !channels.some(channel => channel.id === state.view)) {
      const first = channels.find(channel => channel.kind === "text");
      state.view = first ? first.id : "global";
    }
    els.channelList.replaceChildren();
    let group = "";
    for (const channel of channels) {
      const target = channel.kind === "voice" ? "Voice channels" : "Text channels";
      if (target !== group) {
        group = target;
        const label = document.createElement("p");
        label.className = "calls-group";
        label.textContent = group;
        els.channelList.append(label);
      }
      const button = document.createElement("button");
      button.type = "button";
      button.className = "calls-channel" + (channel.id === state.view ? " active" : "");
      button.dataset.callsView = channel.id;
      if (channel.id === state.view) button.setAttribute("aria-current", "true");
      const icon = document.createElement("span");
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = channel.kind === "voice" ? "🔊" : channel.kind === "announcements" ? "📢" : "#";
      button.append(icon, document.createTextNode(" " + channel.name));
      if (channel.kind === "announcements") {
        const dot = document.createElement("b");
        dot.id = "callsAnnounceDot";
        dot.className = "calls-dot";
        dot.hidden = true;
        button.append(dot);
      }
      if (channel.kind === "voice") {
        const count = document.createElement("b");
        count.id = "callsVoiceCount";
        count.className = "calls-pill";
        count.hidden = true;
        count.textContent = "0";
        button.append(count);
      }
      button.addEventListener("click", () => setView(channel.id));
      els.channelList.append(button);
    }
    els.channels = [...els.channelList.querySelectorAll("[data-calls-view]")];
    els.announceDot = document.getElementById("callsAnnounceDot");
    els.voiceCount = document.getElementById("callsVoiceCount");
  }

  function renderChannel() {
    const friends = state.view === "friends";
    const channel = friends
      ? null
      : currentChannel() || LOBBY_CHANNELS.find(item => item.id === state.view) || LOBBY_CHANNELS[0];
    const kind = friends ? "friends" : channel ? channel.kind : "text";
    for (const button of els.channels) {
      const active = !friends && button.dataset.callsView === channel.id;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    }
    if (els.friendsLink) {
      els.friendsLink.classList.toggle("active", friends);
      if (friends) els.friendsLink.setAttribute("aria-current", "page");
      else els.friendsLink.removeAttribute("aria-current");
    }
    els.chatView.hidden = kind !== "text";
    els.announceView.hidden = kind !== "announcements";
    els.voiceView.hidden = kind !== "voice";
    if (els.friendsView) els.friendsView.hidden = kind !== "friends";
    els.viewIcon.textContent = friends ? "👥" : kind === "voice" ? "🔊" : kind === "announcements" ? "📢" : "#";
    if (els.pollButton) els.pollButton.hidden = kind !== "text";
    els.viewTitle.textContent = friends ? "Friends" : channel ? channel.name : "global";
    els.viewTopic.textContent = friends
      ? "Your direct messages, friends and everyone online."
      : kind === "voice"
        ? "Voice channel — " + (state.voice.on ? "you are connected" : "join to talk")
        : kind === "announcements"
          ? (channel.topic || "Announcements — only admins can post here.")
          : (channel.topic || "Everyone in this server sees this channel.");
    els.membersToggle.setAttribute("aria-pressed", String(!els.members.classList.contains("calls-members-hidden")));
    renderVoiceStage();
    if (friends) {
      renderFriends();
      return;
    }
    if (kind === "text") scrollToBottom(true);
    if (kind === "announcements") {
      markAnnouncementsSeen();
      els.announcements.scrollTop = els.announcements.scrollHeight;
    }
  }

  function renderAll() {
    renderIdentity();
    renderServerChrome();
    renderServerList();
    renderChannels();
    renderChannel();
    renderMembers();
    renderVoiceStage();
    renderVoiceCard();
    renderBans();
    renderMuteState();
    renderDmList();
    renderFriends();
    updateMini();
    setGuildStatus("");
  }

  function memberGroup(label, users) {
    const header = document.createElement("li");
    header.className = "calls-member-group";
    header.textContent = label + " — " + users.length;
    els.memberList.append(header);
    for (const user of users) els.memberList.append(memberRow(user));
  }

  function canModerateUser(user) {
    return Boolean(isAdmin() && state.me && user.id !== state.me.id &&
      user.role !== "owner" && !user.superadmin && !user.headDev);
  }

  /* ------------------------------------------------------- people & friends */
  function personKey(person) {
    return String((person && (person.key || person.name)) || "").toLocaleLowerCase();
  }

  function applySocial(raw) {
    const social = raw && typeof raw === "object" ? raw : {};
    const list = value => Array.isArray(value) ? value.filter(person => person && personKey(person)) : [];
    state.social.friends = new Set(list(social.friends).map(personKey));
    state.social.outgoing = new Set(list(social.outgoing).map(personKey));
    state.social.incoming = new Map(list(social.incoming).map(person => [personKey(person), person]));
    renderFriendRequests();
    if (state.userCard) {
      const fresh = state.users.find(user => personKey(user) === personKey(state.userCard));
      if (fresh) {
        state.userCard = fresh;
        renderUserCard(fresh);
      }
    }
    renderMembers();
  }

  function friendStateFor(key) {
    if (!key) return "none";
    if (state.social.friends.has(key)) return "friends";
    if (state.social.incoming.has(key)) return "incoming";
    if (state.social.outgoing.has(key)) return "outgoing";
    return "none";
  }

  function friendActionLabel(friend) {
    if (friend === "friends") return "Friends ★";
    if (friend === "incoming") return "Accept friend request";
    if (friend === "outgoing") return "Request sent";
    return "Add friend";
  }

  function openUserCard(user) {
    if (!user || !els.userDialog) return;
    if (state.me && user.id === state.me.id) {
      openProfile();
      return;
    }
    state.userCard = user;
    renderUserCard(user);
    els.userDialog.classList.remove("hidden");
    if (els.userClose) els.userClose.focus();
  }

  function closeUserCard() {
    state.userCard = null;
    if (els.userDialog) els.userDialog.classList.add("hidden");
    if (els.userCardDescription) {
      els.userCardDescription.textContent = "";
      els.userCardDescription.hidden = true;
    }
  }

  function renderUserCard(user) {
    if (!user) return;
    const label = displayNameFor(user);
    if (els.userCardAvatar) applyAvatar(els.userCardAvatar, label, user.avatar, user.color);
    if (els.userCardName) {
      els.userCardName.textContent = label;
      els.userCardName.style.color = user.color || "";
    }
    if (els.userCardHandle) {
      els.userCardHandle.textContent = "@" + user.name + (user.status ? " · " + user.status : "");
    }
    if (els.userCardDescription) {
      const description = String(user.description || "").trim();
      els.userCardDescription.textContent = description;
      els.userCardDescription.hidden = !description;
    }
    if (els.userCardRole) {
      const role = user.headDev ? "Head developer" : user.role === "owner" ? "Owner" : user.role === "admin" ? "Admin" : "Member";
      els.userCardRole.textContent = role;
      els.userCardRole.hidden = role === "Member";
    }
    const friend = friendStateFor(personKey(user));
    if (els.userFriend) {
      els.userFriend.textContent = friendActionLabel(friend);
      els.userFriend.dataset.friendState = friend;
      els.userFriend.disabled = friend === "outgoing" || !state.connected;
    }
    if (els.userMessage) els.userMessage.disabled = !state.connected;
  }

  function friendAction() {
    const user = state.userCard;
    if (!user || !state.connected) return;
    const key = personKey(user);
    const friend = friendStateFor(key);
    if (friend === "friends") {
      if (!window.confirm("Remove " + displayNameFor(user) + " from your friends?")) return;
      send({ t: "friendRemove", key });
      notify("Removed " + displayNameFor(user) + " from your friends.", false);
    } else if (friend === "incoming") {
      send({ t: "friendAccept", key });
    } else if (friend === "none") {
      send({ t: "friendRequest", key });
      notify("Friend request sent to " + displayNameFor(user) + ".", false);
    }
  }

  function renderFriendRequests() {
    const incoming = [...state.social.incoming.values()];
    if (els.friendRequests) {
      els.friendRequests.hidden = incoming.length === 0;
      els.friendRequests.setAttribute("aria-label", incoming.length === 1 ? "1 friend request" : incoming.length + " friend requests");
    }
    if (els.friendRequestCount) els.friendRequestCount.textContent = String(incoming.length);
    if (state.friendDialogOpen) renderFriendDialog();
  }

  function renderFriendDialog() {
    if (!els.friendList) return;
    els.friendList.replaceChildren();
    const incoming = [...state.social.incoming.values()];
    if (!incoming.length) {
      const empty = document.createElement("li");
      empty.className = "calls-dm-note";
      empty.textContent = "No friend requests waiting.";
      els.friendList.append(empty);
      return;
    }
    for (const person of incoming) {
      const row = document.createElement("li");
      row.className = "calls-friend-row";
      const avatar = document.createElement("span");
      avatar.className = "calls-avatar calls-avatar-sm";
      applyAvatar(avatar, displayNameFor(person), person.avatar, person.color);
      const copy = document.createElement("span");
      copy.className = "calls-member-copy";
      const name = document.createElement("b");
      name.textContent = displayNameFor(person);
      if (person.color) name.style.color = person.color;
      const small = document.createElement("small");
      small.textContent = person.status || "@" + person.name;
      copy.append(name, small);
      const accept = document.createElement("button");
      accept.type = "button";
      accept.className = "calls-primary calls-friend-accept";
      accept.textContent = "Accept";
      accept.addEventListener("click", () => send({ t: "friendAccept", key: personKey(person) }));
      const decline = document.createElement("button");
      decline.type = "button";
      decline.className = "calls-profile-remove calls-friend-decline";
      decline.textContent = "Decline";
      decline.addEventListener("click", () => send({ t: "friendDecline", key: personKey(person) }));
      row.append(avatar, copy, accept, decline);
      els.friendList.append(row);
    }
  }

  function personFromKey(key) {
    if (!key) return null;
    const online = state.users.find(user => personKey(user) === key);
    if (online) return online;
    const thread = state.dmThreads.find(entry => personKey(entry.person) === key || personKey({ key: entry.key }) === key);
    if (thread && thread.person) return thread.person;
    return state.social.incoming.get(key) || null;
  }

  function friendPeople() {
    return [...state.social.friends]
      .map(key => personFromKey(key) || { key, name: key })
      .sort((left, right) => displayNameFor(left).localeCompare(displayNameFor(right), "en", { sensitivity: "base" }));
  }

  function dmDay(at) {
    if (!at) return "";
    const date = new Date(at);
    if (date.toDateString() === new Date().toDateString()) return dmTime(at);
    return date.toLocaleDateString([], { month: "short", day: "numeric" });
  }

  // The sidebar inbox: one row per conversation, newest first.
  function renderDmList() {
    if (!els.dmList) return;
    els.dmList.replaceChildren();
    const threads = [...state.dmThreads].sort((left, right) => (Number(right.at) || 0) - (Number(left.at) || 0));
    if (!threads.length) {
      const empty = document.createElement("p");
      empty.className = "calls-dm-empty";
      empty.textContent = "No conversations yet.";
      els.dmList.append(empty);
      return;
    }
    for (const entry of threads) {
      const person = entry.person || { key: entry.key, name: entry.key };
      const button = document.createElement("button");
      button.type = "button";
      button.className = "calls-dm-item";
      button.title = "Open your conversation with " + displayNameFor(person);
      const avatar = document.createElement("span");
      avatar.className = "calls-avatar calls-avatar-sm";
      applyAvatar(avatar, displayNameFor(person), person.avatar, person.color);
      const copy = document.createElement("b");
      copy.textContent = displayNameFor(person);
      const time = document.createElement("small");
      time.textContent = dmDay(Number(entry.at));
      button.append(avatar, copy, time);
      button.addEventListener("click", () => openDm(person));
      els.dmList.append(button);
    }
  }

  function friendsGroup(body, label) {
    const head = document.createElement("p");
    head.className = "calls-friends-group";
    head.textContent = label;
    body.append(head);
  }

  function friendsEmpty(body, label) {
    const empty = document.createElement("p");
    empty.className = "calls-friends-empty";
    empty.textContent = label;
    body.append(empty);
  }

  function friendCard(person, online) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "calls-friend-card";
    row.title = "Message " + displayNameFor(person);
    const avatar = document.createElement("span");
    avatar.className = "calls-avatar calls-avatar-sm";
    applyAvatar(avatar, displayNameFor(person), person.avatar, person.color);
    const copy = document.createElement("span");
    copy.className = "calls-member-copy";
    const name = document.createElement("b");
    name.textContent = displayNameFor(person);
    if (person.color) name.style.color = person.color;
    const small = document.createElement("small");
    small.textContent = online ? (person.voice ? "In voice" : person.status || "Online") : "Offline";
    copy.append(name, small);
    const go = document.createElement("span");
    go.className = "calls-friend-msg";
    go.textContent = "Message";
    row.append(avatar, copy, go);
    row.addEventListener("click", () => openDm(person));
    return row;
  }

  // The Friends page: friends, friends online, and everyone else to start a DM.
  function renderFriends() {
    const body = els.friendsBody;
    if (!body) return;
    for (const tab of els.friendsTabs) {
      const active = tab.dataset.friendsTab === state.friendsTab;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
    }
    body.replaceChildren();
    const query = state.friendsQuery.trim().toLowerCase();
    const matches = person => !query
      || displayNameFor(person).toLowerCase().includes(query)
      || String(person.name || "").toLowerCase().includes(query);
    if (state.friendsTab === "all") {
      const self = state.me && state.me.id;
      const people = state.users
        .filter(user => user.id !== self && matches(user))
        .sort((left, right) => displayNameFor(left).localeCompare(displayNameFor(right), "en", { sensitivity: "base" }));
      if (!people.length) {
        friendsEmpty(body, query ? "No one matches that search." : "No one else is online right now.");
        return;
      }
      friendsGroup(body, "Everyone online — " + people.length);
      for (const person of people) body.append(friendCard(person, true));
      return;
    }
    const onlineKeys = new Set(state.users.map(user => personKey(user)));
    const friends = friendPeople().filter(matches);
    if (state.friendsTab === "online") {
      const list = friends.filter(person => onlineKeys.has(personKey(person)));
      friendsGroup(body, "Online — " + list.length);
      if (!list.length) {
        friendsEmpty(body, query ? "No friends match that search." : "None of your friends are online right now.");
        return;
      }
      for (const person of list) body.append(friendCard(person, true));
      return;
    }
    if (!friends.length) {
      friendsEmpty(body, query ? "No friends match that search." : "No friends yet. Use All or Add friend to find people.");
      return;
    }
    const online = friends.filter(person => onlineKeys.has(personKey(person)));
    const offline = friends.filter(person => !onlineKeys.has(personKey(person)));
    if (online.length) {
      friendsGroup(body, "Online — " + online.length);
      for (const person of online) body.append(friendCard(person, true));
    }
    if (offline.length) {
      friendsGroup(body, "Offline — " + offline.length);
      for (const person of offline) body.append(friendCard(person, false));
    }
  }

  function wireFriends() {
    if (els.friendsLink) els.friendsLink.addEventListener("click", () => setView("friends"));
    if (els.friendsAdd) els.friendsAdd.addEventListener("click", () => openFriendDialog());
    if (els.friendsSearch) {
      els.friendsSearch.addEventListener("input", () => {
        state.friendsQuery = els.friendsSearch.value;
        renderFriends();
      });
    }
    for (const tab of els.friendsTabs) {
      tab.addEventListener("click", () => {
        state.friendsTab = tab.dataset.friendsTab || "friends";
        renderFriends();
      });
      tab.addEventListener("keydown", event => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const step = event.key === "ArrowRight" ? 1 : -1;
        const next = els.friendsTabs[(els.friendsTabs.indexOf(tab) + step + els.friendsTabs.length) % els.friendsTabs.length];
        next.focus();
        next.click();
      });
    }
  }

  function openFriendDialog() {
    if (!els.friendDialog) return;
    state.friendDialogOpen = true;
    renderFriendDialog();
    els.friendDialog.classList.remove("hidden");
    if (els.friendClose) els.friendClose.focus();
  }

  function closeFriendDialog() {
    state.friendDialogOpen = false;
    if (els.friendDialog) els.friendDialog.classList.add("hidden");
    if (els.friendList) els.friendList.replaceChildren();
  }

  // Signing out, being kicked or being denied ends the account's session; no
  // private text or member card may stay mounted behind the gate afterwards.
  function closeSocialSurfaces() {
    closeDm();
    closeUserCard();
    closeFriendDialog();
    state.social = { friends: new Set(), incoming: new Map(), outgoing: new Set() };
    state.dmThreads = [];
    renderDmList();
    renderFriendRequests();
    if (els.noticeText) els.noticeText.textContent = "";
    if (els.notice) els.notice.hidden = true;
    if (els.retry) els.retry.hidden = true;
  }

  function dmTime(ts) {
    const date = new Date(Number(ts) || Date.now());
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: !state.prefs.clock24 });
  }

  function watchDmLoad() {
    clearTimeout(state.dm.timer);
    state.dm.timer = setTimeout(() => {
      if (!state.dm.loading || !state.dm.peer) return;
      state.dm.loading = false;
      state.dm.error = "That conversation took too long to load. Close and reopen it.";
      renderDm();
    }, 10000);
  }

  function openDm(user) {
    if (!user || !els.dmDialog) return;
    state.dm.peer = user;
    state.dm.messages = [];
    state.dm.loading = true;
    state.dm.error = "";
    state.dm.sending = false;
    state.dm.pendingText = "";
    if (els.dmTitle) els.dmTitle.textContent = displayNameFor(user);
    els.dmDialog.classList.remove("hidden");
    renderDm();
    watchDmLoad();
    if (!send({ t: "dmOpen", key: personKey(user) })) {
      clearTimeout(state.dm.timer);
      state.dm.loading = false;
      state.dm.error = "Reconnect to load this conversation.";
      renderDm();
    }
    if (els.dmInput) {
      els.dmInput.value = "";
      els.dmInput.focus();
    }
  }

  // A reconnect keeps an open conversation on screen; reload its history and
  // catch messages sent while the socket was down.
  function resumeDm() {
    if (!state.dm.peer || !els.dmDialog || els.dmDialog.classList.contains("hidden")) return;
    state.dm.loading = true;
    state.dm.error = "";
    renderDm();
    watchDmLoad();
    send({ t: "dmOpen", key: personKey(state.dm.peer) });
  }

  function closeDm() {
    state.dm.peer = null;
    state.dm.messages = [];
    state.dm.loading = false;
    state.dm.error = "";
    state.dm.pendingText = "";
    state.dm.sending = false;
    clearTimeout(state.dm.timer);
    state.dm.timer = 0;
    if (els.dmDialog) els.dmDialog.classList.add("hidden");
    if (els.dmMessages) els.dmMessages.replaceChildren();
    if (els.dmTitle) els.dmTitle.textContent = "Direct message";
    if (els.dmInput) els.dmInput.value = "";
  }

  function renderDm() {
    if (!els.dmMessages) return;
    els.dmMessages.replaceChildren();
    if (state.dm.loading) {
      const note = document.createElement("p");
      note.className = "calls-dm-note";
      note.textContent = "Loading conversation…";
      els.dmMessages.append(note);
      return;
    }
    if (state.dm.error) {
      const note = document.createElement("p");
      note.className = "calls-dm-note";
      note.textContent = state.dm.error;
      els.dmMessages.append(note);
      return;
    }
    if (!state.dm.messages.length) {
      const note = document.createElement("p");
      note.className = "calls-dm-note";
      note.textContent = state.dm.peer ? "No messages yet. Say hello to " + displayNameFor(state.dm.peer) + "." : "No messages yet.";
      els.dmMessages.append(note);
      return;
    }
    const meKey = personKey(state.me);
    for (const message of state.dm.messages) {
      if (!message || typeof message.text !== "string") continue;
      const own = String(message.from).toLocaleLowerCase() === meKey;
      const bubble = document.createElement("p");
      bubble.className = "calls-dm-message" + (own ? " calls-dm-own" : "");
      const meta = document.createElement("small");
      meta.textContent = (own ? "You" : displayNameFor(state.dm.peer)) + " · " + dmTime(message.ts);
      const text = document.createElement("span");
      text.textContent = message.text;
      bubble.append(meta, text);
      els.dmMessages.append(bubble);
    }
    els.dmMessages.scrollTop = els.dmMessages.scrollHeight;
  }

  function sendDm(event) {
    if (event) event.preventDefault();
    if (!state.dm.peer || !els.dmInput || state.dm.sending) return;
    const text = els.dmInput.value.replace(/\s+/g, " ").trim().slice(0, TEXT_MAX);
    if (!text) return;
    if (!send({ t: "dm", to: personKey(state.dm.peer), text })) {
      notify("Reconnect before sending private messages.", true);
      return;
    }
    // Keep the text in the box until the server echoes it, so a timeout or
    // slow-mode rejection never eats what was typed. The guard also stops a
    // second Enter on a slow link from sending the same line twice.
    state.dm.sending = true;
    state.dm.pendingText = text;
    els.dmInput.focus();
  }

  function receiveDm(data) {
    if (!data || !data.message) return;
    const threadKey = String(data.key || "").toLocaleLowerCase();
    const other = threadKey
      ? personFromKey(threadKey) || data.from || { key: threadKey, name: threadKey }
      : null;
    if (threadKey && other) {
      state.dmThreads = state.dmThreads.filter(entry => personKey({ key: entry.key }) !== threadKey);
      state.dmThreads.unshift({
        key: threadKey,
        person: other,
        at: Number(data.message.ts) || Date.now(),
        last: {
          text: String(data.message.text || "").slice(0, 80),
          at: Number(data.message.ts) || Date.now(),
          mine: String(data.message.from || "").toLocaleLowerCase() === personKey(state.me)
        }
      });
      renderDmList();
    }
    if (String(data.message.from || "").toLocaleLowerCase() === personKey(state.me)) {
      const pending = state.dm.pendingText;
      state.dm.sending = false;
      state.dm.pendingText = "";
      if (pending && els.dmInput && els.dmInput.value.replace(/\s+/g, " ").trim().slice(0, TEXT_MAX) === pending) els.dmInput.value = "";
    }
    if (state.dm.peer && String(data.key || "").toLocaleLowerCase() === personKey(state.dm.peer)) {
      clearTimeout(state.dm.timer);
      state.dm.timer = 0;
      state.dm.loading = false;
      state.dm.error = "";
      state.dm.messages.push(data.message);
      renderDm();
      return;
    }
    notify("Private message from " + displayNameFor(data.from) + ": " + String(data.message.text || "").slice(0, 60), false);
  }

  function receiveDmHistory(data) {
    if (!state.dm.peer || String(data.key || "").toLocaleLowerCase() !== personKey(state.dm.peer)) return;
    clearTimeout(state.dm.timer);
    state.dm.timer = 0;
    state.dm.loading = false;
    state.dm.error = "";
    state.dm.messages = Array.isArray(data.messages) ? data.messages : [];
    renderDm();
  }

  function memberRow(user) {
    const item = document.createElement("li");
    item.className = "calls-member";
    item.dataset.voice = String(Boolean(user.voice));
    item.dataset.role = user.role === "admin" || user.role === "owner" ? "admin" : "member";
    const label = displayNameFor(user);
    const avatar = document.createElement("span");
    avatar.className = "calls-avatar calls-avatar-sm";
    applyAvatar(avatar, label, user.avatar, user.color);
    const copy = document.createElement("span");
    copy.className = "calls-member-copy";
    const name = document.createElement("b");
    name.textContent = label;
    name.title = user.name;
    if (user.color) name.style.color = user.color;
    copy.append(name);
    const isMe = Boolean(state.me && user.id === state.me.id);
    const note = user.status || (isMe ? "you" : user.timeoutUntil > Date.now() ? "muted by admin" : "");
    if (note) {
      const small = document.createElement("small");
      small.textContent = note;
      copy.append(small);
    }
    const badges = document.createElement("span");
    badges.className = "calls-member-badges";
    if (user.headDev) badges.append(roleBadge("headdev"));
    else if (user.role === "admin" || user.role === "owner") badges.append(roleBadge(user.role));
    if (user.customRole) badges.append(customRoleBadge(user.customRole));
    if (user.voice) badges.append(badge("voice", "In voice"));
    if (user.screen && user.voice) badges.append(badge("screen", "Sharing screen"));
    if (user.camera && user.voice) badges.append(badge("camera", "Camera on"));
    if (user.muted && user.voice) badges.append(badge("muted", "Muted"));
    if (user.timeoutUntil > Date.now()) badges.append(badge("timeout", "Muted by an admin"));
    const isFriend = state.social.friends.has(String(user.name || "").toLocaleLowerCase());
    if (isFriend) {
      const mark = document.createElement("span");
      mark.className = "calls-friend-mark";
      mark.textContent = "★";
      mark.title = "Friend";
      mark.setAttribute("aria-label", "Friend");
      badges.append(mark);
    }
    // Every member row opens a profile card; the ⋯ button keeps moderation
    // one click away for admins.
    item.classList.add("calls-member-clickable");
    item.tabIndex = 0;
    item.title = "Open " + user.name + "'s profile";
    item.addEventListener("click", event => {
      if (event.target.closest("button")) return;
      openUserCard(user);
    });
    item.addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      // Enter/Space on the ⋯ button must open moderation, not bubble here.
      if (event.target.closest("button")) return;
      event.preventDefault();
      openUserCard(user);
    });
    if (canModerateUser(user)) {
      const menu = document.createElement("button");
      menu.type = "button";
      menu.className = "calls-member-menu";
      menu.textContent = "⋯";
      menu.title = "Moderate " + user.name;
      menu.setAttribute("aria-label", "Moderate " + user.name);
      menu.addEventListener("click", event => {
        event.stopPropagation();
        openModMenu(user, menu);
      });
      badges.append(menu);
    }
    item.append(avatar, copy, badges);
    return item;
  }

  function applyRoleBadge(badge, role = "admin") {
    badge.className = "calls-role-badge";
    if (role === "headdev") {
      badge.classList.add("calls-role-headdev");
      badge.title = "Head developer";
      badge.textContent = "HEAD DEV";
    } else if (role === "owner") {
      badge.classList.add("calls-role-owner");
      badge.title = "Server owner";
      badge.textContent = "OWNER";
    } else if (role === "superadmin") {
      badge.classList.add("calls-role-super");
      badge.title = "Global superadmin";
      badge.textContent = "SUPER";
    } else {
      badge.title = "Admin";
      badge.textContent = "ADMIN";
    }
  }

  function roleBadge(role = "admin") {
    const badge = document.createElement("span");
    applyRoleBadge(badge, role);
    return badge;
  }

  function customRoleById(id) {
    if (!id || !state.server || !Array.isArray(state.server.roles)) return null;
    return state.server.roles.find(role => role && role.id === id) || null;
  }

  function customRoleForMessage(message) {
    return message ? customRoleById(message.roleId) : null;
  }

  function customRoleTextColor(color) {
    const match = /^#([a-f0-9]{6})$/i.exec(String(color || ""));
    if (!match) return "#1e1f22";
    const value = parseInt(match[1], 16);
    const red = (value >> 16) & 255;
    const green = (value >> 8) & 255;
    const blue = value & 255;
    return red * 0.299 + green * 0.587 + blue * 0.114 > 158 ? "#1e1f22" : "#ffffff";
  }

  function applyCustomRoleBadge(badge, role) {
    if (!badge || !role) return;
    badge.className = "calls-role-badge calls-role-custom";
    badge.textContent = role.badge || role.name || "ROLE";
    badge.title = (role.name || "Custom") + " custom role";
    badge.dataset.roleId = role.id || "";
    if (/^#[a-f0-9]{6}$/i.test(String(role.color || ""))) {
      badge.style.backgroundColor = role.color;
      badge.style.color = customRoleTextColor(role.color);
    } else {
      badge.style.removeProperty("background-color");
      badge.style.removeProperty("color");
    }
  }

  function customRoleBadge(role) {
    const badge = document.createElement("span");
    applyCustomRoleBadge(badge, role);
    return badge;
  }

  function readableChatColor(color) {
    const match = /^#([a-f0-9]{6})$/i.exec(String(color || ""));
    if (!match) return "";
    const value = parseInt(match[1], 16);
    const channel = shift => {
      const part = ((value >> shift) & 255) / 255;
      return part <= 0.04045 ? part / 12.92 : Math.pow((part + 0.055) / 1.055, 2.4);
    };
    const luminance = 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0);
    // Chat sits on #313338 (luminance 0.033). A dark role colour would make a
    // message unreadable, so keep the default text colour and still apply the
    // bold or italic style; the badge keeps the chosen colour.
    return (luminance + 0.05) / 0.0831 >= 3 ? color : "";
  }

  function applyChatRole(text, role, headDev) {
    if (!text) return;
    if (headDev) {
      text.style.removeProperty("color");
      text.style.removeProperty("font-weight");
      text.style.removeProperty("font-style");
      return;
    }
    if (!role) {
      text.style.removeProperty("color");
      text.style.removeProperty("font-weight");
      text.style.removeProperty("font-style");
      return;
    }
    const chatColor = readableChatColor(role.color);
    if (chatColor) text.style.color = chatColor;
    else text.style.removeProperty("color");
    const style = String(role.style || "normal");
    const bold = style === "bold" || style === "bold italic";
    const italic = style === "italic" || style === "bold italic";
    if (bold) text.style.fontWeight = "700";
    else text.style.removeProperty("font-weight");
    if (italic) text.style.fontStyle = "italic";
    else text.style.removeProperty("font-style");
  }

  function syncMessageRoleBadge(row, role) {
    const head = row ? row.querySelector("header") : null;
    if (!head) return;
    const existing = head.querySelector(".calls-role-custom");
    if (!role) {
      if (existing) existing.remove();
      return;
    }
    const badge = existing || customRoleBadge(role);
    applyCustomRoleBadge(badge, role);
    if (!existing) {
      const stamp = head.querySelector("time");
      head.insertBefore(badge, stamp || null);
    }
  }

  function badge(kind, label) {
    const span = document.createElement("span");
    span.className = "calls-badge calls-badge-" + kind;
    span.title = label;
    span.setAttribute("aria-label", label);
    span.textContent = kind === "muted" ? "🔇" : kind === "timeout" ? "⏳" : kind === "screen" ? "🖥️" : kind === "camera" ? "📷" : "🔊";
    return span;
  }

  function renderMembers() {
    els.memberList.replaceChildren();
    if (!state.users.length) {
      const empty = document.createElement("li");
      empty.className = "calls-member-empty";
      empty.textContent = state.connected ? "No one else here yet." : "Connect to see who is online.";
      els.memberList.append(empty);
    } else {
      const owners = state.users.filter(user => user.role === "owner");
      const admins = state.users.filter(user => user.role === "admin");
      const online = state.users.filter(user => user.role !== "admin" && user.role !== "owner");
      if (owners.length) memberGroup("Owner", owners);
      if (admins.length) memberGroup("Admin", admins);
      if (online.length) memberGroup("Online", online);
    }
    renderVoiceUsers();
    const inVoice = state.users.filter(user => user.voice).length;
    if (els.voiceCount) {
      els.voiceCount.textContent = String(inVoice);
      els.voiceCount.hidden = inVoice === 0;
    }
    renderVoiceCard();
    if (state.connected) setGuildStatus("");
  }

  function renderVoiceUsers() {
    const inVoice = state.users.filter(user => user.voice);
    els.voiceUsers.hidden = inVoice.length === 0;
    els.voiceUsers.replaceChildren();
    for (const user of inVoice) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "calls-voice-user";
      row.title = "Open the voice channel";
      row.addEventListener("click", () => setView("voice"));
      const dot = document.createElement("span");
      dot.className = "calls-voice-user-avatar";
      applyAvatar(dot, displayNameFor(user), user.avatar, user.color);
      const name = document.createElement("span");
      name.textContent = displayNameFor(user);
      name.title = user.name;
      if (user.color) name.style.color = user.color;
      row.append(dot, name);
      if (user.role === "admin" || user.role === "owner") {
        const crown = document.createElement("span");
        crown.className = "calls-voice-user-flag";
        crown.textContent = "👑";
        crown.title = "Admin";
        row.append(crown);
      }
      if (user.muted) {
        const muted = document.createElement("span");
        muted.className = "calls-voice-user-flag";
        muted.textContent = "🔇";
        muted.title = "Muted";
        row.append(muted);
      }
      if (user.camera) {
        const camera = document.createElement("span");
        camera.className = "calls-voice-user-flag";
        camera.textContent = "📷";
        camera.title = "Camera on";
        row.append(camera);
      }
      if (user.screen) {
        const sharing = document.createElement("span");
        sharing.className = "calls-voice-user-flag";
        sharing.textContent = "🖥️";
        sharing.title = "Sharing screen";
        row.append(sharing);
      }
      els.voiceUsers.append(row);
    }
  }

  function renderVoiceCard() {
    const inVoice = state.users.filter(user => user.voice).length;
    els.voiceCard.hidden = !state.voice.on;
    if (!state.voice.on) {
      // Reset the hidden controls too; otherwise the next render can inherit a
      // stale pressed state from the call that just ended.
      els.mic.classList.remove("active");
      els.mic.setAttribute("aria-pressed", "false");
      els.mic.textContent = "🎙️";
      els.mic.title = "Join voice";
      els.camera.classList.remove("active");
      els.camera.setAttribute("aria-pressed", "false");
      els.camera.textContent = "📷";
      els.camera.title = "Turn on camera";
      if (els.screenShare) {
        els.screenShare.classList.remove("active");
        els.screenShare.setAttribute("aria-pressed", "false");
        els.screenShare.setAttribute("aria-busy", "false");
        els.screenShare.textContent = "🖥️";
        els.screenShare.title = "Share your screen";
      }
      els.deafen.classList.remove("active");
      els.deafen.setAttribute("aria-pressed", "false");
      els.deafen.textContent = "🎧";
      els.deafen.title = "Deafen";
      updateCameraFlip();
      return;
    }
    els.voiceMeta.textContent = (inVoice === 1 ? "1 in channel" : inVoice + " in channel") + " · " + connectionLabel();
    els.mic.classList.toggle("active", !state.voice.muted);
    els.mic.setAttribute("aria-pressed", String(state.voice.muted));
    els.mic.textContent = state.voice.muted ? "🔇" : "🎙️";
    els.mic.title = state.voice.muted ? "Unmute microphone" : "Mute microphone";
    els.camera.classList.toggle("active", state.voice.cameraOn);
    els.camera.setAttribute("aria-pressed", String(state.voice.cameraOn));
    els.camera.textContent = state.voice.cameraOn ? "📹" : "📷";
    els.camera.title = state.voice.cameraOn ? "Turn off camera" : "Turn on camera";
    if (els.screenShare) {
      els.screenShare.classList.toggle("active", state.voice.screenOn);
      els.screenShare.setAttribute("aria-pressed", String(state.voice.screenOn));
      els.screenShare.textContent = state.voice.screenOn ? "🛑" : "🖥️";
      els.screenShare.title = state.voice.screenPending
        ? "Choose a screen to share…"
        : state.voice.screenOn ? "Stop sharing your screen" : "Share your screen";
      els.screenShare.setAttribute("aria-busy", String(state.voice.screenPending));
    }
    els.deafen.classList.toggle("active", state.voice.deafened);
    els.deafen.setAttribute("aria-pressed", String(state.voice.deafened));
    els.deafen.textContent = state.voice.deafened ? "🔇" : "🎧";
    updateCameraFlip();
  }

  function connectionLabel() {
    if (!state.connected) return "offline";
    if (!state.voice.on) return "not connected";
    const states = [...state.voice.peers.values()].map(pc => pc.connectionState);
    if (states.includes("connected")) return "connected";
    if (states.includes("connecting") || states.includes("new")) return "connecting";
    if (states.includes("failed")) return "connection issue";
    if (state.voice.muted) return "muted";
    if (state.voice.stream) return "mic live";
    return "listening";
  }

  function videoForTile(id, stream) {
    let video = state.voice.videos.get(id);
    if (!video) {
      video = document.createElement("video");
      video.autoplay = true;
      video.playsInline = true;
      video.muted = true;
      video.dataset.callsVideo = id;
      state.voice.videos.set(id, video);
    }
    if (video.srcObject !== stream) video.srcObject = stream;
    video.play().catch(() => {});
    return video;
  }

  function clearTileVideo(id) {
    const video = state.voice.videos.get(id);
    if (!video) return;
    video.srcObject = null;
    video.remove();
    state.voice.videos.delete(id);
  }

  const stageFullscreenDocs = new WeakSet();

  function bindStageFullscreen() {
    const doc = (els.stage && els.stage.ownerDocument) || document;
    if (!doc || !doc.addEventListener || stageFullscreenDocs.has(doc)) return;
    stageFullscreenDocs.add(doc);
    doc.addEventListener("fullscreenchange", () => renderVoiceStage());
  }

  function toggleScreenFullscreen(tile, button) {
    const doc = tile.ownerDocument || document;
    if (doc.fullscreenElement) {
      if (doc.exitFullscreen) Promise.resolve(doc.exitFullscreen()).catch(() => {});
      return;
    }
    const request = tile.requestFullscreen || tile.webkitRequestFullscreen;
    if (request) {
      Promise.resolve(request.call(tile)).then(() => {
        if (!button) return;
        button.title = "Exit fullscreen";
        button.setAttribute("aria-label", "Exit fullscreen");
      }).catch(() => {
        notify("The shared screen could not go fullscreen.", true);
      });
      return;
    }
    const screenVideo = tile.querySelector("video.calls-tile-screen-video");
    if (screenVideo && screenVideo.webkitEnterFullscreen) {
      screenVideo.webkitEnterFullscreen();
      return;
    }
    notify("This browser cannot fullscreen the shared screen.", true);
  }

  function renderVoiceStage() {
    const doc = (els.stage && els.stage.ownerDocument) || document;
    // Rebuilding the stage would drop a screen that someone is watching in
    // fullscreen. Keep it while that share is live; leave fullscreen when the
    // share ends, then paint the latest stage.
    if (doc.fullscreenElement && els.stage.contains(doc.fullscreenElement)) {
      const sharedId = doc.fullscreenElement.dataset.userId;
      const owner = state.users.find(item => item.id === sharedId);
      const self = Boolean(state.me && sharedId === state.me.id);
      const stillShared = self ? state.voice.screenOn : Boolean(owner && owner.voice && owner.screen);
      if (stillShared) return;
      Promise.resolve(doc.exitFullscreen()).catch(() => {});
    }
    bindStageFullscreen();
    const inVoice = state.users.filter(user => user.voice);
    els.voiceCta.hidden = state.voice.on;
    els.stage.replaceChildren();
    const seenVideos = new Set();
    for (const user of inVoice) {
      const self = Boolean(state.me && user.id === state.me.id);
      // A peer from before this change sends only one video track and no camera
      // flag beside its screen flag, so that lone stream is treated as a screen.
      const legacyScreen = !user.camera && !self ? state.voice.videoStreams.get(user.id) : null;
      const liveScreen = self
        ? (state.voice.screenOn ? state.voice.screenStream : null)
        : (user.screen ? state.voice.screenStreams.get(user.id) || legacyScreen : null);
      const liveCamera = self
        ? (state.voice.cameraOn ? state.voice.cameraStream : null)
        : (user.camera ? state.voice.videoStreams.get(user.id) : null);
      const hasScreen = Boolean(liveScreen && liveScreen.getVideoTracks().some(track => track.readyState === "live"));
      const hasCamera = Boolean(liveCamera && liveCamera.getVideoTracks().some(track => track.readyState === "live"));
      const tile = document.createElement("div");
      tile.className = "calls-tile" + (self ? " calls-tile-self" : "")
        + (hasScreen ? " calls-tile-screen" : hasCamera ? " calls-tile-has-video" : "");
      tile.dataset.userId = user.id;
      const meta = document.createElement("small");
      if (!state.connected) meta.textContent = "Offline";
      else if (user.muted) meta.textContent = "Muted";
      else if (self) meta.textContent = state.voice.screenOn
        ? (state.voice.cameraOn ? "Sharing your screen + camera" : "Sharing your screen")
        : state.voice.cameraOn ? "Camera on" : state.voice.stream ? "Microphone live" : "Listening";
      else if (user.screen && hasScreen) meta.textContent = user.camera ? "Screen + camera" : "Screen sharing";
      else if (hasScreen) meta.textContent = "Screen sharing";
      else if (hasCamera) meta.textContent = "Camera on";
      else if (user.screen) meta.textContent = "Screen connecting…";
      else if (user.camera) meta.textContent = "Camera connecting…";
      else if (state.voice.peers.has(user.id)) {
        const pcState = state.voice.peers.get(user.id).connectionState;
        meta.textContent = pcState === "connected" ? "Connected" : pcState === "failed" ? "Connection failed" : "Connecting…";
      } else {
        meta.textContent = state.voice.on ? "Ringing…" : "In voice";
      }
      if (hasScreen) {
        const screenVideo = videoForTile(user.id + ":screen", liveScreen);
        screenVideo.className = "calls-tile-screen-video";
        screenVideo.setAttribute("aria-label", displayNameFor(user) + (self ? "'s screen (you)" : "'s screen"));
        seenVideos.add(user.id + ":screen");
        tile.append(screenVideo);
        if (hasCamera) {
          // The second window: the camera stays visible in the corner, also in
          // fullscreen, so everyone sees the screen and the person at once.
          const pip = videoForTile(user.id + ":camera", liveCamera);
          pip.className = "calls-tile-pip";
          pip.setAttribute("aria-label", displayNameFor(user) + (self ? "'s camera (you)" : "'s camera"));
          seenVideos.add(user.id + ":camera");
          tile.append(pip);
        }
        const full = document.createElement("button");
        full.type = "button";
        full.className = "calls-tile-fullscreen";
        full.title = "Fullscreen this screen";
        full.setAttribute("aria-label", "Fullscreen this screen");
        full.textContent = "⛶";
        full.addEventListener("click", () => toggleScreenFullscreen(tile, full));
        tile.append(full);
        const caption = document.createElement("span");
        caption.className = "calls-tile-caption";
        const name = document.createElement("b");
        name.textContent = displayNameFor(user) + (self ? " (you)" : "");
        caption.append(name, meta);
        tile.append(caption);
      } else if (hasCamera) {
        const video = videoForTile(user.id + ":camera", liveCamera);
        // This element may be the PiP reused after the screen stopped.
        video.className = "";
        video.setAttribute("aria-label", displayNameFor(user) + (self ? "'s camera (you)" : "'s camera"));
        seenVideos.add(user.id + ":camera");
        const caption = document.createElement("span");
        caption.className = "calls-tile-caption";
        const name = document.createElement("b");
        name.textContent = displayNameFor(user) + (self ? " (you)" : "");
        caption.append(name, meta);
        tile.append(video, caption);
      } else {
        const avatar = document.createElement("span");
        avatar.className = "calls-avatar calls-avatar-lg";
        applyAvatar(avatar, displayNameFor(user), user.avatar, user.color);
        const name = document.createElement("b");
        name.textContent = displayNameFor(user) + (self ? " (you)" : "");
        if (user.color) name.style.color = user.color;
        tile.append(avatar, name, meta);
      }
      els.stage.append(tile);
    }
    for (const key of [...state.voice.videos.keys()]) {
      if (!seenVideos.has(key)) clearTileVideo(key);
    }
    if (!inVoice.length) {
      const empty = document.createElement("p");
      empty.className = "calls-stage-empty";
      empty.textContent = "The voice channel is quiet. Join to start talking.";
      els.stage.append(empty);
    }
  }

  function renderHistory(history) {
    closeReactionPicker();
    closeMessageEditor();
    els.messages.replaceChildren();
    state.lastGroup = null;
    for (const message of history) appendMessage(message, true);
    scrollToBottom(true);
  }

  function messageMentionsMe(message) {
    if (!message || message.deleted) return false;
    const ranks = Array.isArray(message.mentions) && message.mentions.length
      ? message.mentions
      : (message.mention ? [message.mention] : []);
    return ranks.some(rank => {
      if (rank === "all") return true;
      if (rank === "owner") return state.role === "owner";
      if (rank === "admin") return state.role === "admin" || state.role === "owner" || state.superadmin || state.globalAdmin;
      if (rank === "member") return state.role === "member" && !state.superadmin && !state.globalAdmin;
      return false;
    });
  }

  function appendMessage(message, quiet) {
    if (!message || (typeof message.text !== "string" && !message.poll)) return;
    const time = Number(message.ts) || Date.now();
    const compact = state.lastGroup && state.lastGroup.from === message.from && time - state.lastGroup.ts < 5 * 60 * 1000;
    state.lastGroup = { from: message.from, ts: time };

    const deleted = message.deleted === true;
    const row = document.createElement("article");
    row.className = "calls-msg" + (compact ? " calls-msg-compact" : "") + (deleted ? " calls-msg-deleted" : "") + (messageMentionsMe(message) ? " calls-msg-mentioned" : "");
    row.dataset.messageId = message.id || "";
    row.dataset.accountName = message.name || "";
    if (message.mention) row.dataset.mention = message.mention;
    row.dataset.role = message.role === "admin" || message.role === "owner" ? "admin" : "member";
    row.dataset.roleId = message.roleId || "";
    row.dataset.headDev = message.headDev ? "true" : "false";
    const customRole = customRoleForMessage(message);
    const author = userByName(message.name);
    // Prefer the account's current display name so a rename also reaches old
    // messages; the stored copy is the fallback for accounts that have left.
    const authorLabel = (author && (author.displayName || author.name)) || message.displayName || message.name || "Unknown";
    row.style.setProperty("--msg-hue", hueFor(message.name));
    if (!compact) {
      const avatar = document.createElement("span");
      avatar.className = "calls-avatar calls-avatar-sm calls-msg-avatar";
      const head = document.createElement("header");
      const name = document.createElement("b");
      name.textContent = authorLabel;
      name.title = message.name || "";
      const accent = (author && author.color) || accentFor(message.name);
      applyAvatar(avatar, authorLabel, author && author.avatar, accent);
      if (message.headDev) name.style.color = "#ff5c5c";
      else if (accent) name.style.color = accent;
      head.append(name);
      if (message.headDev) head.append(roleBadge("headdev"));
      else if (message.role === "admin" || message.role === "owner") head.append(roleBadge(message.role));
      const stamp = document.createElement("time");
      stamp.dateTime = new Date(time).toISOString();
      stamp.textContent = formatTime(time);
      head.append(stamp);
      row.append(avatar, head);
      syncMessageRoleBadge(row, customRole);
    }
    const text = document.createElement("p");
    text.className = deleted ? "calls-msg-deleted-text" : "calls-msg-text";
    if (deleted) {
      text.textContent = "Message deleted" + (message.deletedBy ? " by " + message.deletedBy : "");
      text.title = message.deletedBy ? "Deleted by " + message.deletedBy : "This message was deleted";
    } else {
      text.textContent = message.text;
      applyChatRole(text, customRole, message.headDev);
    }
    // A poll carries its question in the poll card; the message copy would
    // otherwise show the same question twice.
    if (message.poll) text.hidden = true;
    if (compact) {
      const stamp = document.createElement("time");
      stamp.className = "calls-msg-hover-time";
      stamp.dateTime = new Date(time).toISOString();
      stamp.textContent = formatTime(time);
      row.append(stamp);
    }
    row.append(text);
    if (!deleted && message.poll) {
      const poll = pollNode(message, message.channel || state.view);
      if (poll) row.append(poll);
    }
    if (!deleted) addMessageMedia(row, message, message.channel || state.view);
    if (!deleted) {
      const reactions = document.createElement("div");
      reactions.className = "calls-reactions";
      reactions.hidden = true;
      row.append(reactions);
      renderReactions(reactions, message);
    }
    // The add/edit/delete controls float at the message corner so an empty
    // reaction row does not reserve height. The message header and grouped rows
    // reserve a matching strip on the right so text never runs underneath.
    const actions = document.createElement("div");
    actions.className = "calls-msg-actions";
    if (!deleted && state.connected && message.id) {
      const add = document.createElement("button");
      add.type = "button";
      add.className = "calls-reaction-add";
      add.title = "Add a reaction";
      add.setAttribute("aria-label", "Add a reaction");
      add.textContent = "＋";
      add.addEventListener("click", event => {
        event.stopPropagation();
        openReactionPicker(add, message);
      });
      actions.append(add);
      const mine = isMine(message);
      if (mine && !isTimedOut() && !message.poll) {
        actions.append(messageAction("calls-msg-action", "✎", "Edit message", button => {
          openMessageEditor(message, message.channel || state.view, button);
        }));
      }
      // A muted admin can still remove their own message, but the server refuses
      // anybody else's, so do not offer that action while timed out.
      if (mine || (isAdmin() && !isTimedOut())) {
        actions.append(messageAction("calls-msg-action calls-msg-action-danger", "🗑", "Delete message", () => {
          confirmDeleteMessage(message, message.channel || state.view);
        }));
      }
      if (actions.childElementCount > 1) row.classList.add("calls-msg-controls");
    }
    row.append(actions);
    if (message.editedAt && !deleted) markEdited(row, message.editedAt);
    els.messages.append(row);
    if (!quiet) scrollToBottom(false);
  }

  let reactionPicker = null;
  let pickerCleanup = null;
  let pickerAnchor = null;

  function pollNode(message, channel) {
    const poll = message && message.poll;
    if (!poll || !Array.isArray(poll.options) || poll.options.length < 2) return null;
    const box = document.createElement("section");
    box.className = "calls-poll" + (poll.closed ? " calls-poll-closed" : "");
    box.dataset.pollId = message.id || "";
    const head = document.createElement("div");
    head.className = "calls-poll-head";
    const title = document.createElement("b");
    title.textContent = "Poll";
    const countOf = option => Number.isFinite(Number(option.count))
      ? Number(option.count)
      : (Array.isArray(option.votes) ? option.votes.length : 0);
    const total = poll.options.reduce((sum, option) => sum + countOf(option), 0);
    const meta = document.createElement("small");
    meta.textContent = total === 1 ? "1 vote" : total + " votes";
    head.append(title, meta);
    box.append(head);
    if (poll.question) {
      const question = document.createElement("p");
      question.className = "calls-poll-question";
      question.textContent = poll.question;
      box.append(question);
    }
    const list = document.createElement("div");
    list.className = "calls-poll-options";
    const myKey = state.me && state.me.key;
    for (const option of poll.options) {
      const votes = Array.isArray(option.votes) ? option.votes : [];
      const countValue = countOf(option);
      const selected = option.voted === true || Boolean(myKey && votes.includes(myKey));
      const choice = document.createElement("button");
      choice.type = "button";
      choice.className = "calls-poll-option" + (selected ? " selected" : "");
      choice.disabled = !state.connected || poll.closed;
      choice.setAttribute("aria-pressed", String(selected));
      const fill = document.createElement("span");
      fill.className = "calls-poll-fill";
      fill.style.width = total ? Math.round(countValue / total * 100) + "%" : "0%";
      const text = document.createElement("span");
      text.className = "calls-poll-text";
      text.textContent = option.text;
      const count = document.createElement("span");
      count.className = "calls-poll-count";
      count.textContent = String(countValue);
      choice.append(fill, text, count);
      choice.title = countValue + (countValue === 1 ? " vote" : " votes") + (selected ? " — click to remove your vote" : " — click to vote");
      choice.addEventListener("click", () => {
        if (!state.connected) {
          notify("Reconnect to vote in this poll.", true);
          return;
        }
        if (send({ t: "vote", id: message.id, channel, option: option.id })) {
          choice.disabled = true;
          // If the server rejects the vote (mute or rate limit) there is no
          // pollUpdated frame; unlock the choice again instead of leaving the
          // card permanently unclickable.
          setTimeout(() => {
            if (choice.isConnected && !poll.closed && state.connected) choice.disabled = false;
          }, 1000);
        } else {
          notify("The chat connection dropped. Reconnecting…", true);
        }
      });
      list.append(choice);
    }
    box.append(list);
    return box;
  }

  function applyPollUpdate(data, channel) {
    if (!data || channel !== state.view) return;
    const row = findMessageRow(String(data.id || ""));
    if (!row) return;
    const old = row.querySelector(".calls-poll");
    const next = pollNode({ id: data.id, poll: data.poll }, channel);
    if (old && next) old.replaceWith(next);
    else if (!old && next) {
      const text = row.querySelector("p");
      if (text) text.after(next);
    }
  }

  function closeReactionPicker(restoreFocus) {
    if (reactionPicker) reactionPicker.remove();
    reactionPicker = null;
    if (pickerCleanup) {
      const cleanup = pickerCleanup;
      pickerCleanup = null;
      cleanup();
    }
    const anchor = pickerAnchor;
    pickerAnchor = null;
    if (restoreFocus && anchor && anchor.isConnected) anchor.focus({ preventScroll: true });
  }

  function renderReactions(container, message) {
    if (!container) return;
    container.replaceChildren();
    const mine = state.me ? state.me.name : "";
    const list = Array.isArray(message && message.reactions) ? message.reactions : [];
    for (const entry of list) {
      if (!entry || typeof entry.emoji !== "string" || !Array.isArray(entry.names) || !entry.names.length) continue;
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "calls-reaction" + (mine && entry.names.includes(mine) ? " mine" : "");
      pill.title = entry.names.join(", ");
      const emoji = document.createElement("span");
      emoji.textContent = entry.emoji;
      const count = document.createElement("span");
      count.textContent = String(entry.names.length);
      pill.append(emoji, count);
      pill.addEventListener("click", () => toggleReaction(message, entry.emoji));
      container.append(pill);
    }
    container.hidden = container.childElementCount === 0;
  }

  function updateReactionRow(message, channel) {
    if (!message || !message.id || channel !== state.view) return;
    for (const row of els.messages.querySelectorAll(".calls-msg")) {
      if (row.dataset.messageId !== message.id) continue;
      const box = row.querySelector(".calls-reactions");
      if (box) renderReactions(box, message);
      return;
    }
  }

  function isMine(message) {
    return Boolean(message && state.me && state.me.key && message.from === state.me.key);
  }

  function findMessageRow(id) {
    for (const row of els.messages.querySelectorAll(".calls-msg")) {
      if (row.dataset.messageId === id) return row;
    }
    return null;
  }

  function markEdited(row, editedAt) {
    if (!row || !editedAt) return;
    let marker;
    if (row.classList.contains("calls-msg-compact")) {
      // A grouped row has no visible timestamp, so an "(edited)" mark inside
      // the hover-only time would never be seen.
      const text = row.querySelector("p");
      if (!text) return;
      marker = text.querySelector(".calls-msg-edited");
      if (!marker) {
        marker = document.createElement("span");
        marker.className = "calls-msg-edited";
        text.append(" ", marker);
      }
    } else {
      const stamp = row.querySelector("header time");
      if (!stamp) return;
      marker = stamp.querySelector(".calls-msg-edited");
      if (!marker) {
        marker = document.createElement("span");
        marker.className = "calls-msg-edited";
        stamp.append(marker);
      }
    }
    marker.textContent = "(edited)";
    marker.title = "Edited " + new Date(editedAt).toLocaleString([], {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: !state.prefs.clock24
    });
  }

  let messageEditor = null;

  function closeMessageEditor(restoreFocus) {
    if (!messageEditor) return;
    const editor = messageEditor;
    messageEditor = null;
    editor.form.remove();
    if (editor.text) editor.text.hidden = false;
    if (editor.row && editor.row.isConnected) editor.row.classList.remove("calls-msg-editing");
    if (restoreFocus && editor.anchor && editor.anchor.isConnected) editor.anchor.focus({ preventScroll: true });
  }

  function messageAction(className, glyph, title, onClick) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.textContent = glyph;
    button.title = title;
    button.setAttribute("aria-label", title);
    button.addEventListener("click", event => {
      event.stopPropagation();
      onClick(button);
    });
    return button;
  }

  function openMessageEditor(message, channel, anchor) {
    if (!message || !message.id) return;
    if (!state.connected) {
      notify("Reconnect to edit messages.", true);
      return;
    }
    if (isTimedOut()) {
      notify("You are muted; you cannot edit messages right now.", true);
      return;
    }
    if (message.deleted) {
      notify("That message was deleted.", true);
      return;
    }
    closeReactionPicker();
    closeMessageEditor();
    const row = findMessageRow(message.id);
    const text = row && row.querySelector("p");
    if (!row || !text) return;
    const form = document.createElement("form");
    form.className = "calls-edit";
    const input = document.createElement("textarea");
    input.className = "calls-edit-input";
    input.maxLength = els.input.maxLength > 0 ? els.input.maxLength : 500;
    input.rows = 2;
    input.value = message.text;
    input.setAttribute("aria-label", "Edit message");
    const bar = document.createElement("div");
    bar.className = "calls-edit-bar";
    const save = document.createElement("button");
    save.type = "submit";
    save.className = "calls-edit-save";
    save.textContent = "Save";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "calls-edit-cancel";
    cancel.textContent = "Cancel";
    const hint = document.createElement("small");
    hint.className = "calls-edit-hint";
    hint.textContent = "Enter to save · Esc to cancel";
    bar.append(save, cancel, hint);
    form.append(input, bar);
    text.hidden = true;
    text.after(form);
    row.classList.add("calls-msg-editing");
    messageEditor = { id: message.id, form, text, anchor, row };
    form.addEventListener("submit", event => {
      event.preventDefault();
      const value = input.value.trim();
      if (!value) {
        input.focus();
        return;
      }
      if (!state.connected) {
        notify("Reconnect to save your edit.", true);
        return;
      }
      if (isTimedOut()) {
        notify("You are muted; your edit was not saved.", true);
        return;
      }
      if (value !== message.text) send({ t: "edit", id: message.id, channel, text: value });
      closeMessageEditor(true);
    });
    cancel.addEventListener("click", () => closeMessageEditor(true));
    input.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeMessageEditor(true);
      } else if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        form.requestSubmit();
      }
    });
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  function confirmDeleteMessage(message, channel) {
    if (!message || !message.id) return;
    if (!state.connected) {
      notify("Reconnect to delete messages.", true);
      return;
    }
    if (message.deleted) {
      notify("That message was already deleted.", true);
      return;
    }
    const question = isMine(message) ? "Delete this message?" : "Delete " + message.name + "'s message?";
    if (!window.confirm(question)) return;
    closeReactionPicker();
    closeMessageEditor();
    send({ t: "delete", id: message.id, channel });
  }

  function applyEditedMessage(message, channel) {
    if (!message) return;
    if (messageEditor && messageEditor.id === message.id) {
      notify("This message was edited in another session; your draft is still here.", false);
    }
    if (channel !== state.view) return;
    const row = findMessageRow(message.id);
    if (!row) return;
    const text = row.querySelector("p");
    if (text) text.textContent = message.text;
    row.classList.toggle("calls-msg-mentioned", messageMentionsMe(message));
    if (message.mention) row.dataset.mention = message.mention;
    else delete row.dataset.mention;
    markEdited(row, message.editedAt);
  }

  function applyDeletedMessage(message, channel) {
    if (!message) return;
    if (messageEditor && messageEditor.id === message.id) closeMessageEditor();
    if (channel !== state.view) return;
    const row = findMessageRow(message.id);
    if (!row) return;
    // A picker opened from this row's add button would otherwise float over a
    // tombstone and send reactions the server now ignores.
    if (reactionPicker && pickerAnchor && row.contains(pickerAnchor)) closeReactionPicker();
    row.classList.add("calls-msg-deleted");
    row.classList.remove("calls-msg-mentioned", "calls-msg-controls");
    delete row.dataset.mention;
    for (const marker of row.querySelectorAll(".calls-msg-edited")) marker.remove();
    for (const node of row.querySelectorAll(".calls-msg-actions, .calls-reactions, .calls-msg-media, .calls-poll")) node.remove();
    const text = row.querySelector("p");
    if (text) {
      text.hidden = false;
      text.className = "calls-msg-deleted-text";
      text.textContent = "Message deleted" + (message.deletedBy ? " by " + message.deletedBy : "");
      text.title = message.deletedBy ? "Deleted by " + message.deletedBy : "This message was deleted";
    }
  }

  function toggleReaction(message, emoji) {
    if (!state.connected) {
      notify("Connect to Seuss Calls to react to messages.", true);
      return;
    }
    if (!message || !message.id) return;
    send({
      t: "react",
      id: message.id,
      channel: message.channel || state.view,
      emoji
    });
  }

  function openReactionPicker(anchor, message) {
    closeReactionPicker();
    closeMessageEditor();
    if (!message || !message.id) return;
    const picker = document.createElement("div");
    picker.className = "calls-react-picker";
    picker.setAttribute("role", "menu");
    picker.setAttribute("aria-label", "React to message");
    for (const emoji of REACTIONS) {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "menuitem");
      button.textContent = emoji;
      button.title = "React with " + emoji;
      button.addEventListener("click", () => {
        toggleReaction(message, emoji);
        closeReactionPicker(true);
      });
      picker.append(button);
    }
    overlay.append(picker);
    reactionPicker = picker;
    pickerAnchor = anchor;
    const ownerDocument = picker.ownerDocument || document;
    const ownerWindow = ownerDocument.defaultView || window;
    const rect = anchor.getBoundingClientRect();
    const width = picker.offsetWidth || 6 * 34 + 12;
    picker.style.left = Math.max(8, Math.min(ownerWindow.innerWidth - width - 8, rect.right - width)) + "px";
    picker.style.top = Math.max(8, rect.top - 46) + "px";
    // The overlay may live in the PiP window, so listen on its document and in
    // the capture phase (the away cover stops propagation on the main one).
    const onPointer = event => {
      if (reactionPicker && !reactionPicker.contains(event.target)) closeReactionPicker();
    };
    const onKey = event => {
      if (event.key !== "Escape") return;
      // Capture-phase handling stops the page's Escape handler from minimizing
      // the whole panel after the picker has already closed.
      event.preventDefault();
      event.stopImmediatePropagation();
      closeReactionPicker(true);
    };
    ownerDocument.addEventListener("pointerdown", onPointer, true);
    ownerDocument.addEventListener("keydown", onKey, true);
    pickerCleanup = () => {
      ownerDocument.removeEventListener("pointerdown", onPointer, true);
      ownerDocument.removeEventListener("keydown", onKey, true);
    };
  }

  function renderTyping() {
    if (!els.typing) return;
    const now = Date.now();
    const names = [];
    for (const [name, entry] of state.typing) {
      if (entry && entry.until > now) names.push(entry.label || name);
    }
    const show = names.length > 0 && !els.chatView.hidden && !state.minimized;
    els.typing.hidden = !show;
    if (!show) {
      els.typing.textContent = "";
      return;
    }
    els.typing.textContent = names.length === 1
      ? names[0] + " is typing…"
      : names.length === 2
        ? names[0] + " and " + names[1] + " are typing…"
        : "Several people are typing…";
  }

  function refreshTypingClear() {
    clearTimeout(state.typingTimer);
    state.typingTimer = setTimeout(() => {
      const now = Date.now();
      for (const [name, entry] of state.typing) if (!entry || entry.until <= now) state.typing.delete(name);
      renderTyping();
      if (state.typing.size) refreshTypingClear();
    }, 1200);
  }

  function maybeTyping() {
    if (!state.connected || isTimedOut()) return;
    if (!els.input.value.trim()) return;
    const now = Date.now();
    if (now - state.typingSent < 2500) return;
    state.typingSent = now;
    send({ t: "typing", channel: state.view });
  }

  function recolorMessages() {
    for (const row of els.messages.querySelectorAll(".calls-msg")) {
      const accountName = row.dataset.accountName || "";
      const user = userByName(accountName);
      const color = (user && user.color) || accentFor(accountName);
      const headDev = row.dataset.headDev === "true";
      const name = row.querySelector("header b");
      if (name) {
        if (user) name.textContent = displayNameFor(user);
        if (headDev) name.style.color = "#ff5c5c";
        else if (color) name.style.color = color;
        else name.style.removeProperty("color");
      }
      const avatar = row.querySelector(".calls-msg-avatar");
      if (avatar && user) applyAvatar(avatar, name ? name.textContent : displayNameFor(user), user.avatar, color);
      else applyAccent(avatar, color);
      const role = customRoleById(row.dataset.roleId || "");
      syncMessageRoleBadge(row, role);
      if (!row.classList.contains("calls-msg-deleted")) {
        const text = row.querySelector(".calls-msg-text") || row.querySelector("p");
        if (text) {
          text.classList.add("calls-msg-text");
          applyChatRole(text, role, headDev);
        }
      }
    }
  }

  function renderAnnouncements() {
    els.announcements.replaceChildren();
    if (!state.announcements.length) {
      const empty = document.createElement("p");
      empty.className = "calls-stage-empty";
      empty.textContent = "No announcements yet. Admins post updates here.";
      els.announcements.append(empty);
    } else {
      for (const message of state.announcements) appendAnnouncement(message, true);
    }
    els.announcements.scrollTop = els.announcements.scrollHeight;
    markAnnouncementsSeen();
    updateAnnounceDot();
  }

  function appendAnnouncement(message, quiet) {
    if (!message || typeof message.text !== "string") return;
    const empty = els.announcements.querySelector(".calls-stage-empty");
    if (empty) empty.remove();
    const time = Number(message.ts) || Date.now();
    const card = document.createElement("article");
    card.className = "calls-announcement";
    card.dataset.headDev = message.headDev ? "true" : "false";
    const head = document.createElement("header");
    const icon = document.createElement("span");
    icon.className = "calls-announcement-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = "📢";
    const name = document.createElement("b");
    name.textContent = message.displayName || message.name || "Admin";
    name.title = message.name || "";
    const badge = roleBadge(message.headDev ? "headdev" : message.role === "owner" ? "owner" : "admin");
    const customRole = customRoleForMessage(message);
    const stamp = document.createElement("time");
    stamp.dateTime = new Date(time).toISOString();
    stamp.textContent = new Date(time).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: !state.prefs.clock24 });
    head.append(icon, name, badge);
    if (customRole) head.append(customRoleBadge(customRole));
    head.append(stamp);
    const text = document.createElement("p");
    text.textContent = message.text;
    applyChatRole(text, customRole, message.headDev);
    const accent = accentFor(message.name);
    if (message.headDev) name.style.color = "#ff5c5c";
    else if (accent) name.style.color = accent;
    card.append(head, text);
    els.announcements.append(card);
    if (!quiet) els.announcements.scrollTop = els.announcements.scrollHeight;
  }

  function latestAnnouncement() {
    return state.announcements.length ? Number(state.announcements[state.announcements.length - 1].ts) || 0 : 0;
  }

  function updateAnnounceDot() {
    if (!els.announceDot) return;
    const latest = latestAnnouncement();
    els.announceDot.hidden = !latest || latest <= state.announceSeen || state.view === "announcements";
  }

  function markAnnouncementsSeen() {
    if (state.view !== "announcements" || state.minimized || overlay.classList.contains("hidden")) return;
    const latest = latestAnnouncement();
    if (!latest) return;
    if (latest > state.announceSeen) saveSeen(latest);
    updateAnnounceDot();
  }

  function scrollToBottom(force) {
    if (els.chatView.hidden) return;
    const nearBottom = els.messages.scrollHeight - els.messages.scrollTop - els.messages.clientHeight < 90;
    if (force || nearBottom) els.messages.scrollTop = els.messages.scrollHeight;
  }

  function updateMini() {
    const inVoice = state.users.filter(user => user.voice).length;
    const channel = currentChannel();
    els.miniTitle.textContent = !state.connected ? "Seuss Calls" : state.voice.on ? "Voice connected" : state.view === "friends" ? "Friends" : channel ? (channel.kind === "voice" ? "🔊 " : channel.kind === "announcements" ? "📢 " : "#") + channel.name : "#global";
    const parts = [];
    if (!state.connected) {
      parts.push(state.retry >= 3 ? "Offline" : "Reconnecting…");
    } else if (state.voice.on) {
      parts.push(inVoice === 1 ? "1 in voice" : inVoice + " in voice");
      if (state.voice.screenOn) parts.push(state.voice.cameraOn ? "screen + camera" : "sharing screen");
      else if (state.voice.cameraOn) parts.push("camera on");
      else parts.push(state.voice.stream ? "mic live" : "listening");
      if (state.voice.muted) parts.push("muted");
    } else if (isTimedOut()) {
      parts.push("Muted by an admin");
    } else {
      parts.push("Connected");
    }
    els.miniMeta.textContent = parts.join(" · ");
    els.miniBadge.hidden = state.unread === 0;
    els.miniBadge.textContent = state.unread > 9 ? "9+" : String(state.unread);
    els.miniMic.hidden = !state.voice.on;
    els.miniMic.textContent = state.voice.muted ? "🔇" : "🎙️";
    els.miniMic.setAttribute("aria-pressed", String(state.voice.muted));
    els.miniCamera.hidden = !state.voice.on;
    els.miniCamera.classList.toggle("active", state.voice.cameraOn);
    els.miniCamera.textContent = state.voice.cameraOn ? "📹" : "📷";
    els.miniCamera.setAttribute("aria-pressed", String(state.voice.cameraOn));
    els.miniCamera.title = state.voice.cameraOn ? "Turn off camera" : "Turn on camera";
    if (els.miniScreenShare) {
      els.miniScreenShare.hidden = !state.voice.on;
      els.miniScreenShare.classList.toggle("active", state.voice.screenOn);
      els.miniScreenShare.setAttribute("aria-pressed", String(state.voice.screenOn));
      els.miniScreenShare.textContent = state.voice.screenOn ? "🛑" : "🖥️";
      els.miniScreenShare.title = state.voice.screenOn ? "Stop sharing your screen" : "Share your screen";
    }
    if (els.miniDeafen) {
      els.miniDeafen.hidden = !state.voice.on;
      els.miniDeafen.classList.toggle("active", state.voice.deafened);
      els.miniDeafen.setAttribute("aria-pressed", String(state.voice.deafened));
      els.miniDeafen.textContent = state.voice.deafened ? "🔇" : "🎧";
      els.miniDeafen.title = state.voice.deafened ? "Undeafen" : "Deafen";
    }
    els.miniLeave.hidden = !state.voice.on;
    updateCameraFlip();
    els.mini.querySelector(".calls-mini-dot").dataset.state = !state.connected ? "off" : state.voice.on ? "voice" : "ok";
  }

  /* ------------------------------------------------------------ moderation */
  function openModMenu(user, anchor) {
    els.modMenu.replaceChildren();
    const profile = document.createElement("div");
    profile.className = "calls-mod-profile";
    const avatar = document.createElement("span");
    avatar.className = "calls-avatar calls-avatar-sm";
    applyAvatar(avatar, displayNameFor(user), user.avatar, user.color);
    const copy = document.createElement("span");
    const label = document.createElement("b");
    label.textContent = displayNameFor(user);
    const account = document.createElement("small");
    account.textContent = "@" + user.name + (user.status ? " · " + user.status : "");
    copy.append(label, account);
    profile.append(avatar, copy);
    const title = document.createElement("p");
    title.className = "calls-mod-title";
    title.textContent = "Moderate";
    els.modMenu.append(profile, title);
    const add = (label, action, danger) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "calls-mod-item" + (danger ? " calls-mod-danger" : "");
      button.textContent = label;
      button.addEventListener("click", () => moderate(user, action));
      els.modMenu.append(button);
    };
    const canManageRanks = isOwner() || state.superadmin || state.globalAdmin;
    if (canManageRanks && user.id !== state.me?.id && user.role !== "owner" && !user.superadmin && !user.globalAdmin) {
      if (user.role === "admin") add("Remove admin rank", "demote");
      else add("Make server admin", "promote");
    }
    if (user.timeoutUntil > Date.now()) add("Remove mute", "unmute");
    else add("Mute for 10 minutes", "mute");
    add("Kick (can rejoin)", "kick");
    add("Ban", "ban", true);
    els.modMenu.classList.remove("hidden");
    const rect = anchor.getBoundingClientRect();
    const ownerWindow = els.modMenu.ownerDocument.defaultView || window;
    const width = 210;
    els.modMenu.style.left = Math.max(8, Math.min(rect.left - width + rect.width, ownerWindow.innerWidth - width - 8)) + "px";
    els.modMenu.style.top = Math.min(rect.bottom + 4, Math.max(8, ownerWindow.innerHeight - 300)) + "px";
  }

  function closeModMenu() {
    els.modMenu.classList.add("hidden");
  }

  function moderate(user, action) {
    if (!isAdmin()) return;
    if (action === "ban" && !window.confirm("Ban " + user.name + "? They will not be able to rejoin from this browser or account.")) return;
    if (action === "kick" && !window.confirm("Kick " + user.name + "? They can join again.")) return;
    if (action === "promote" && !window.confirm("Make " + user.name + " a server admin?")) return;
    if (action === "demote" && !window.confirm("Remove " + user.name + "'s server admin rank?")) return;
    if (action === "promote" || action === "demote") {
      send({ t: "setServerRank", target: user.id, role: action === "promote" ? "admin" : "member" });
    } else {
      send({ t: "moderate", action, target: user.id, minutes: 10 });
    }
    closeModMenu();
  }

  function renderBans() {
    const admin = isAdmin();
    els.bans.hidden = !admin || !state.bans.length;
    els.banCount.textContent = String(state.bans.length);
    els.banList.replaceChildren();
    if (!admin) return;
    for (const entry of state.bans) {
      const item = document.createElement("li");
      item.className = "calls-ban";
      const name = document.createElement("b");
      name.textContent = entry.name;
      const when = document.createElement("small");
      const at = new Date(Number(entry.at) || Date.now());
      when.textContent = "banned " + at.toLocaleDateString([], { month: "short", day: "numeric" }) + (entry.by ? " by " + entry.by : "");
      const unban = document.createElement("button");
      unban.type = "button";
      unban.className = "calls-unban";
      unban.textContent = "Unban";
      unban.addEventListener("click", () => {
        if (!window.confirm("Unban " + entry.name + "?")) return;
        send({ t: "moderate", action: "unban", key: entry.key });
      });
      const copy = document.createElement("span");
      copy.className = "calls-ban-copy";
      copy.append(name, when);
      item.append(copy, unban);
      els.banList.append(item);
    }
  }

  /* ------------------------------------------------------------------ voice */
  function syncPeers() {
    if (!state.voice.on || !state.me) {
      if (!state.voice.on) dropPeers();
      return;
    }
    const others = state.users.filter(user => user.voice && user.id !== state.me.id);
    for (const id of [...state.voice.peers.keys()]) {
      if (!others.some(user => user.id === id)) dropPeer(id);
    }
    if (others.length + 1 > VOICE_LIMIT) {
      notify("The voice channel is full.", true);
      leaveVoice(true);
      return;
    }
    for (const user of others) {
      if (state.voice.peers.has(user.id)) continue;
      // Comparing ids makes exactly one side send the offer, so two people
      // joining at the same moment never glare.
      if (state.me.id < user.id) void offerTo(user.id);
    }
  }

  function makePeer(id) {
    const existing = state.voice.peers.get(id);
    if (existing) return existing;
    const pc = new RTCPeerConnection(RTC_CONFIG);
    state.voice.peers.set(id, pc);
    state.voice.queues.set(id, []);
    pc.onicecandidate = event => {
      if (event.candidate) send({ t: "signal", to: id, data: { ice: event.candidate.toJSON() } });
    };
    pc.ontrack = event => {
      const stream = event.streams[0] || new MediaStream([event.track]);
      if (event.track.kind === "video") attachRemoteVideo(id, stream, videoSlot(pc, event.transceiver));
      else attachRemote(id, stream);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") state.voice.retried.delete(id);
      if (pc.connectionState === "failed") {
        notify(hasTurnRelay()
          ? "Voice connection lost. Retrying through the relay…"
          : "Voice connection failed. This network needs a TURN relay, but the room has none configured.", true);
        // A network change usually needs a brand-new peer; rebuild once.
        if (!state.voice.retried.has(id)) {
          state.voice.retried.add(id);
          dropPeer(id);
          setTimeout(syncPeers, 600);
        }
        return;
      }
      renderVoiceStage();
      renderVoiceCard();
    };
    return pc;
  }

  function addOfferMedia(pc) {
    // Only the offerer creates the m-lines. An answerer must bind its tracks to
    // the transceivers created by setRemoteDescription(offer), not to local
    // transceivers made in advance: the latter stay unassociated (mid: null)
    // and the video never reaches the other peer.
    const audioTransceiver = pc.addTransceiver("audio", { direction: "sendrecv" });
    // Two video m-lines, always in the same order: camera first, screen second.
    // Both exist before the first offer, so turning either on later only swaps a
    // track and never renegotiates.
    const cameraTransceiver = pc.addTransceiver("video", { direction: "sendrecv" });
    const screenTransceiver = pc.addTransceiver("video", { direction: "sendrecv" });
    const track = state.voice.stream && state.voice.stream.getAudioTracks()[0];
    if (track) audioTransceiver.sender.replaceTrack(track).catch(() => {});
    const cameraTrack = localCameraTrack();
    if (cameraTrack) cameraTransceiver.sender.replaceTrack(cameraTrack).catch(() => {});
    const screenTrack = localScreenTrack();
    if (screenTrack) screenTransceiver.sender.replaceTrack(screenTrack).catch(() => {});
  }

  function addAnswerMedia(pc) {
    let videoIndex = 0;
    for (const transceiver of pc.getTransceivers()) {
      const kind = transceiver.receiver && transceiver.receiver.track
        ? transceiver.receiver.track.kind
        : transceiver.sender && transceiver.sender.track ? transceiver.sender.track.kind : "";
      if (kind !== "audio" && kind !== "video") continue;
      // setRemoteDescription creates these as recvonly. Opt into sending before
      // createAnswer so the answer is sendrecv in both directions.
      transceiver.direction = "sendrecv";
      let track = null;
      if (kind === "audio") track = state.voice.stream && state.voice.stream.getAudioTracks()[0];
      else track = videoIndex++ === 0 ? localCameraTrack() : localScreenTrack();
      transceiver.sender.replaceTrack(track || null).catch(() => {});
    }
  }

  async function offerTo(id) {
    if (!state.voice.on || state.voice.peers.has(id)) return;
    const pc = makePeer(id);
    addOfferMedia(pc);
    try {
      await pc.setLocalDescription(await pc.createOffer());
      send({ t: "signal", to: id, data: { description: pc.localDescription.toJSON() } });
    } catch {
      dropPeer(id);
    }
  }

  async function handleSignal(from, data) {
    if (!state.voice.on || !state.me || !data) return;
    const pc = makePeer(from);
    try {
      if (data.description) {
        const description = data.description;
        if (description.type === "offer") {
          if (pc.signalingState !== "stable") await pc.setLocalDescription({ type: "rollback" });
          await pc.setRemoteDescription(description);
          addAnswerMedia(pc);
          await pc.setLocalDescription(await pc.createAnswer());
          send({ t: "signal", to: from, data: { description: pc.localDescription.toJSON() } });
          await flushCandidates(from, pc);
        } else if (description.type === "answer") {
          if (pc.signalingState !== "have-local-offer") return;
          await pc.setRemoteDescription(description);
          await flushCandidates(from, pc);
        }
      } else if (data.ice) {
        if (pc.remoteDescription) await pc.addIceCandidate(data.ice).catch(() => {});
        else state.voice.queues.get(from)?.push(data.ice);
      }
    } catch {
      // A stale description after a reconnect is expected; the next users event
      // rebuilds the peer.
    }
  }

  async function flushCandidates(id, pc) {
    const queue = state.voice.queues.get(id) || [];
    state.voice.queues.set(id, []);
    for (const candidate of queue) await pc.addIceCandidate(candidate).catch(() => {});
  }

  function attachRemote(id, stream) {
    let audio = state.voice.audio.get(id);
    if (!audio) {
      audio = document.createElement("audio");
      audio.autoplay = true;
      audio.playsInline = true;
      audio.dataset.callsAudio = id;
      els.audio.append(audio);
      state.voice.audio.set(id, audio);
    }
    audio.srcObject = stream;
    audio.muted = state.voice.deafened;
    audio.play().catch(() => {});
  }

  function videoSlot(pc, transceiver) {
    const videos = pc.getTransceivers().filter(item => item.receiver && item.receiver.track && item.receiver.track.kind === "video");
    return videos.indexOf(transceiver) === 1 ? "screen" : "camera";
  }

  function attachRemoteVideo(id, stream, kind) {
    if (!stream || !stream.getVideoTracks().length) return;
    if (kind === "screen") state.voice.screenStreams.set(id, stream);
    else state.voice.videoStreams.set(id, stream);
    renderVoiceStage();
  }

  function dropPeer(id) {
    const pc = state.voice.peers.get(id);
    if (pc) {
      try {
        pc.close();
      } catch {
        // Already closed.
      }
    }
    state.voice.peers.delete(id);
    state.voice.queues.delete(id);
    state.voice.videoStreams.delete(id);
    state.voice.screenStreams.delete(id);
    for (const key of [...state.voice.videos.keys()]) {
      if (key === id || key.startsWith(id + ":")) clearTileVideo(key);
    }

    const audio = state.voice.audio.get(id);
    if (audio) {
      audio.srcObject = null;
      audio.remove();
      state.voice.audio.delete(id);
    }
  }

  function dropPeers() {
    for (const id of [...state.voice.peers.keys()]) dropPeer(id);
    for (const id of [...state.voice.audio.keys()]) dropPeer(id);
  }

  async function enableMic() {
    if (state.voice.stream && state.voice.stream.getAudioTracks().some(track => track.readyState === "live")) return true;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return false;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
      state.voice.stream = stream;
      const track = stream.getAudioTracks()[0];
      if (track) track.enabled = !state.voice.muted && !state.voice.deafened;
      applyLocalTrack();
      return true;
    } catch {
      return false;
    }
  }

  function applyLocalTrack() {
    const track = state.voice.stream && state.voice.stream.getAudioTracks()[0];
    if (!track) return;
    for (const pc of state.voice.peers.values()) {
      const transceiver = pc.getTransceivers().find(item => item.receiver && item.receiver.track && item.receiver.track.kind === "audio");
      const sender = transceiver ? transceiver.sender : pc.getSenders().find(item => item.track && item.track.kind === "audio");
      if (sender) sender.replaceTrack(track).catch(() => {});
    }
  }

  // Word boundaries keep a back camera labelled "Surface Camera" from matching
  // the front list just because its name contains "face".
  const FRONT_CAMERA = /\bfront\b|\buser\b|selfie|\bface\b/i;
  const BACK_CAMERA = /\bback\b|\brear\b|environment|\bworld\b/i;
  const cameraSize = { width: { ideal: 1280 }, height: { ideal: 720 } };

  function cameraRequests(facing) {
    const chromebook = /CrOS/i.test(navigator.userAgent || "");
    // Chromebooks commonly expose both world and user cameras. The requested
    // facing is asked for exactly first on a Chromebook and ideally elsewhere,
    // then relaxed for hardware that does not report a facing mode. A manual
    // front/back choice therefore always gets the camera it asked for before
    // any fallback.
    return [
      { audio: false, video: { ...cameraSize, facingMode: chromebook ? { exact: facing } : { ideal: facing } } },
      { audio: false, video: { ...cameraSize, facingMode: facing } }
    ];
  }

  // What the browser actually opened, not just what was requested: some devices
  // ignore facingMode and report nothing, which is why the labelled pass exists.
  function cameraFacingOf(track) {
    let settings = null;
    try { settings = track && typeof track.getSettings === "function" ? track.getSettings() : null; } catch { settings = null; }
    if (settings && (settings.facingMode === "user" || settings.facingMode === "environment")) return settings.facingMode;
    const label = String(track && track.label || "");
    if (FRONT_CAMERA.test(label)) return "user";
    if (BACK_CAMERA.test(label)) return "environment";
    return null;
  }

  function videoDeviceId(track) {
    try {
      return track && typeof track.getSettings === "function" ? String(track.getSettings().deviceId || "") : "";
    } catch {
      return "";
    }
  }

  // An explicit device request is the only way to pick a camera on hardware
  // that ignores facingMode. Prefer a label that names the facing, and never
  // hand back the camera already in use.
  async function deviceCamera(pattern, excludeId) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return null;
    try {
      const devices = (await navigator.mediaDevices.enumerateDevices())
        .filter(item => item.kind === "videoinput" && item.deviceId && item.deviceId !== excludeId);
      if (!devices.length) return null;
      const device = (pattern ? devices.filter(item => pattern.test(item.label || "")) : devices)[0];
      if (!device) return null;
      return await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { deviceId: { exact: device.deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
      });
    } catch {
      return null;
    }
  }

  function usableCamera(stream, facing, currentId, strict) {
    const track = stream && stream.getVideoTracks()[0];
    if (!track || track.readyState !== "live") {
      if (stream) for (const item of stream.getTracks()) item.stop();
      return false;
    }
    if (!strict) return true;
    const detected = cameraFacingOf(track);
    const id = videoDeviceId(track);
    // A named facing is proof; otherwise two non-empty, different device ids
    // are the evidence that this is the other physical camera. Anything less
    // (no current id, or a candidate with no identity) is refused.
    return detected === facing || (Boolean(currentId && id) && id !== currentId);
  }

  // strict is used after a flip: the stream must actually be the requested
  // facing, or demonstrably another device, or the swap fails rather than
  // silently re-showing the camera it was asked to leave.
  async function requestCameraStream(facing, { currentId = "", strict = false } = {}) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return null;
    for (const constraints of cameraRequests(facing)) {
      try {
        const candidate = await navigator.mediaDevices.getUserMedia(constraints);
        if (usableCamera(candidate, facing, currentId, strict)) return candidate;
      } catch {
        // Try the next, more relaxed camera constraint.
      }
    }
    const labelled = await deviceCamera(facing === "environment" ? BACK_CAMERA : FRONT_CAMERA, currentId);
    if (labelled && usableCamera(labelled, facing, currentId, strict)) return labelled;
    if (strict && currentId) {
      // Labels can be blank until permission is granted; the other enumerated
      // device is the only remaining way to honour a manual switch.
      const other = await deviceCamera(null, currentId);
      const otherId = other && videoDeviceId(other.getVideoTracks()[0]);
      if (other && otherId && otherId !== currentId) return other;
      if (other) for (const item of other.getTracks()) item.stop();
    }
    return null;
  }

  async function refreshCameraCount() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      state.voice.cameraCount = devices.filter(item => item.kind === "videoinput").length;
    } catch {
      return;
    }
    renderVoiceCard();
    updateMini();
  }

  function cameraFlipLabel() {
    return state.voice.cameraFacing === "environment" ? "Switch to front camera" : "Switch to back camera";
  }

  function updateCameraFlip() {
    // One camera needs no switch. An unknown count keeps the control available,
    // because hardware that hides its facing mode often hides its device list
    // labels too, and a manual choice is the point of the button.
    const available = state.voice.on && state.voice.cameraOn && state.voice.cameraCount !== 1;
    const label = cameraFlipLabel();
    for (const button of [els.cameraFlip, els.miniCameraFlip]) {
      if (!button) continue;
      button.hidden = !available;
      button.disabled = !available || state.voice.cameraSwitching;
      button.title = label;
      button.setAttribute("aria-label", label);
      button.setAttribute("aria-pressed", String(state.voice.cameraFacing === "environment"));
    }
  }

  function cameraEnded(stream) {
    return () => {
      if (state.voice.cameraStream !== stream) return;
      state.voice.cameraStream = null;
      state.voice.cameraOn = false;
      state.voice.cameraSwitching = false;
      applyLocalVideoTrack();
      sendMediaState();
      renderVoiceCard();
      renderVoiceStage();
      updateMini();
    };
  }

  async function enableCamera() {
    if (!state.voice.on || !state.voice.want) return false;
    if (state.voice.cameraStream && state.voice.cameraStream.getVideoTracks().some(track => track.readyState === "live")) return true;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || state.voice.cameraPending) return false;
    const request = ++state.voice.cameraRequest;
    state.voice.cameraPending = true;
    let stream = null;
    try {
      stream = await requestCameraStream(state.voice.cameraFacing);
      // Generic last resort only while turning the camera on: a flip must fail
      // rather than silently reopen the camera it was asked to leave.
      if (!stream) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
        } catch {
          return false;
        }
      }
      const track = stream && stream.getVideoTracks()[0];
      if (!stream || !track || track.readyState !== "live" || request !== state.voice.cameraRequest || !state.voice.on || !state.voice.want) {
        if (stream) for (const item of stream.getTracks()) item.stop();
        return false;
      }
      state.voice.cameraStream = stream;
      state.voice.cameraFacing = cameraFacingOf(track) || state.voice.cameraFacing;
      track.addEventListener("ended", cameraEnded(stream));
      state.voice.cameraOn = true;
      applyLocalVideoTrack();
      refreshCameraCount();
      return true;
    } finally {
      if (request === state.voice.cameraRequest) state.voice.cameraPending = false;
    }
  }

  function localCameraTrack() {
    return state.voice.cameraStream ? state.voice.cameraStream.getVideoTracks()[0] || null : null;
  }

  function localScreenTrack() {
    return state.voice.screenStream ? state.voice.screenStream.getVideoTracks()[0] || null : null;
  }


  function applyLocalVideoTrack() {
    for (const pc of state.voice.peers.values()) {
      const videos = pc.getTransceivers().filter(item => {
        const kind = item.receiver && item.receiver.track
          ? item.receiver.track.kind
          : item.sender && item.sender.track ? item.sender.track.kind : "";
        return kind === "video";
      });
      if (videos[0]) videos[0].sender.replaceTrack(localCameraTrack()).catch(() => {});
      if (videos[1]) videos[1].sender.replaceTrack(localScreenTrack()).catch(() => {});
    }
  }

  function sendMediaState() {
    if (!state.voice.on) return;
    send({
      t: "camera",
      on: state.voice.cameraOn || state.voice.screenOn,
      screen: state.voice.screenOn,
      cam: state.voice.cameraOn
    });
  }

  function stopCamera(announce) {
    const stream = state.voice.cameraStream;
    state.voice.cameraRequest += 1;
    state.voice.cameraPending = false;
    state.voice.cameraSwitching = false;
    state.voice.cameraStream = null;
    state.voice.cameraOn = false;
    if (stream) for (const track of stream.getTracks()) track.stop();
    applyLocalVideoTrack();
    if (announce !== false) sendMediaState();
    renderVoiceCard();
    renderVoiceStage();
    updateMini();
  }

  function screenMedia() {
    try {
      const view = overlay.ownerDocument && overlay.ownerDocument.defaultView;
      if (view && view.navigator && view.navigator.mediaDevices && view.navigator.mediaDevices.getDisplayMedia) {
        return view.navigator.mediaDevices;
      }
    } catch {
      // Fall back to the opener's media stack.
    }
    return navigator.mediaDevices;
  }

  function screenEnded(stream) {
    return () => {
      if (state.voice.screenStream !== stream) return;
      state.voice.screenStream = null;
      state.voice.screenOn = false;
      state.voice.screenPending = false;
      state.voice.screenRequest += 1;
      applyLocalVideoTrack();
      sendMediaState();
      renderVoiceCard();
      renderVoiceStage();
      updateMini();
    };
  }

  function stopScreenShare(announce) {
    const stream = state.voice.screenStream;
    state.voice.screenRequest += 1;
    state.voice.screenPending = false;
    state.voice.screenStream = null;
    state.voice.screenOn = false;
    if (stream) for (const track of stream.getTracks()) track.stop();
    applyLocalVideoTrack();
    if (announce !== false) sendMediaState();
    renderVoiceCard();
    renderVoiceStage();
    updateMini();
  }

  async function startScreenShare() {
    if (!state.voice.on) {
      notify("Join the voice channel before sharing your screen.", false);
      return;
    }
    if (state.voice.screenOn) {
      stopScreenShare(true);
      return;
    }
    if (state.voice.screenPending) return;
    const media = screenMedia();
    if (!media || !media.getDisplayMedia) {
      notify("Screen sharing is not available in this browser. Use Chrome, Edge or Firefox on a desktop.", true);
      return;
    }
    const request = ++state.voice.screenRequest;
    state.voice.screenPending = true;
    renderVoiceCard();
    updateMini();
    let stream = null;
    try {
      stream = await media.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: false });
    } catch (error) {
      if (request === state.voice.screenRequest) {
        notify(error && error.name === "NotAllowedError"
          ? "Screen sharing was cancelled or blocked by the browser."
          : "The screen could not be shared. Check the browser's screen-sharing permission.", true);
      }
    } finally {
      if (request === state.voice.screenRequest) state.voice.screenPending = false;
    }
    if (!stream) {
      renderVoiceCard();
      updateMini();
      return;
    }
    const track = stream.getVideoTracks()[0];
    if (!track || track.readyState !== "live" || request !== state.voice.screenRequest || !state.voice.on || !state.voice.want) {
      for (const item of stream.getTracks()) item.stop();
      renderVoiceCard();
      updateMini();
      return;
    }
    // The screen owns the second video m-line, so the camera can stay on. Both
    // tracks reach every peer at once and neither needs a renegotiation.
    state.voice.screenStream = stream;
    state.voice.screenOn = true;
    track.addEventListener("ended", screenEnded(stream));
    applyLocalVideoTrack();
    sendMediaState();
    renderVoiceCard();
    renderVoiceStage();
    updateMini();
  }

  async function toggleCamera() {
    if (!state.voice.on) {
      notify("Join the voice channel before turning on your camera.", false);
      return;
    }
    if (state.voice.cameraOn) {
      stopCamera(true);
      return;
    }
    if (state.voice.cameraPending) return;
    const live = await enableCamera();
    if (!state.voice.on) return;
    if (!live) {
      notify("Camera unavailable — allow camera access in the browser, then try again.", true);
      return;
    }
    sendMediaState();
    renderVoiceCard();
    renderVoiceStage();
    updateMini();
  }

  // Swap only the video track on every peer: the audio track and the existing
  // transceivers stay in place, so switching cameras needs no renegotiation.
  async function switchCamera() {
    if (!state.voice.on || !state.voice.cameraOn || state.voice.cameraSwitching) return;
    const next = state.voice.cameraFacing === "environment" ? "user" : "environment";
    state.voice.cameraSwitching = true;
    const request = ++state.voice.cameraRequest;
    updateCameraFlip();
    const current = state.voice.cameraStream && state.voice.cameraStream.getVideoTracks()[0];
    const currentId = videoDeviceId(current);
    let stream = null;
    try {
      stream = await requestCameraStream(next, { currentId, strict: true });
      if (!stream) {
        notify(next === "environment" ? "No back camera answered. This device may only have the front one." : "No front camera answered. This device may only have the back one.", true);
        return;
      }
      if (request !== state.voice.cameraRequest || !state.voice.on || !state.voice.cameraOn) {
        for (const item of stream.getTracks()) item.stop();
        return;
      }
      const previous = state.voice.cameraStream;
      const track = stream.getVideoTracks()[0];
      state.voice.cameraStream = stream;
      state.voice.cameraFacing = cameraFacingOf(track) || next;
      track.addEventListener("ended", cameraEnded(stream));
      applyLocalVideoTrack();
      if (previous) for (const item of previous.getTracks()) item.stop();
      renderVoiceStage();
      refreshCameraCount();
    } finally {
      if (request === state.voice.cameraRequest) state.voice.cameraSwitching = false;
      renderVoiceCard();
      updateMini();
    }
  }

  async function joinVoice() {
    if (!state.connected) {
      notify("Still connecting to Seuss Calls. Try again in a moment.", true);
      return;
    }
    if (isTimedOut()) {
      notify("An admin muted you until " + muteLabel() + ".", true);
      return;
    }
    if (state.voice.on) return;
    // Fetch TURN credentials before creating the first peer. A failure is not
    // fatal: STUN still connects on the majority of home and office networks.
    await refreshIceServers();
    if (state.voice.on || !state.connected) return;
    state.voice.on = true;
    state.voice.want = true;
    state.voice.muted = false;
    state.voice.deafened = false;
    state.voice.retried.clear();
    send({ t: "voice", on: true });
    renderVoiceCard();
    renderVoiceStage();
    updateMini();
    const live = await enableMic();
    if (!state.voice.want || !state.connected) {
      // The user left, or the room kicked/banned them, while the permission
      // prompt was open. A late stream must never stay live in the background.
      if (state.voice.stream) {
        for (const track of state.voice.stream.getTracks()) track.stop();
        state.voice.stream = null;
      }
      dropPeers();
      state.voice.muted = false;
      renderVoiceCard();
      renderVoiceStage();
      updateMini();
      return;
    }
    if (!live) {
      state.voice.muted = true;
      send({ t: "mute", muted: true });
      notify("Microphone unavailable — you joined muted. Allow microphone access, then unmute.", true);
    }
    applyLocalTrack();
    renderVoiceCard();
    renderVoiceStage();
    updateMini();
  }

  function leaveVoice(announce) {
    const wasOn = state.voice.on;
    state.voice.on = false;
    state.voice.want = false;
    state.voice.muted = false;
    state.voice.deafened = false;
    state.voice.cameraRequest += 1;
    state.voice.cameraPending = false;
    state.voice.cameraSwitching = false;
    state.voice.cameraOn = false;
    state.voice.screenRequest += 1;
    state.voice.screenPending = false;
    state.voice.screenOn = false;
    // The next join starts on the selfie camera again, the Chromebook default.
    state.voice.cameraFacing = "user";
    state.voice.cameraCount = 0;
    // Stop the microphone and camera even if the voice flag was already cleared
    // (for example a late getUserMedia stream after a kick).
    if (state.voice.stream) {
      for (const track of state.voice.stream.getTracks()) track.stop();
      state.voice.stream = null;
    }
    if (state.voice.cameraStream) {
      for (const track of state.voice.cameraStream.getTracks()) track.stop();
      state.voice.cameraStream = null;
    }
    if (state.voice.screenStream) {
      for (const track of state.voice.screenStream.getTracks()) track.stop();
      state.voice.screenStream = null;
    }
    for (const video of state.voice.videos.values()) {
      video.srcObject = null;
      video.remove();
    }
    state.voice.videos.clear();
    state.voice.videoStreams.clear();
    state.voice.screenStreams.clear();
    dropPeers();
    state.voice.retried.clear();
    if (announce !== false && wasOn) {
      send({ t: "voice", on: false });
      send({ t: "mute", muted: false });
    }
    renderVoiceCard();
    renderVoiceStage();
    updateMini();
  }

  async function toggleMic() {
    if (!state.voice.on) {
      await joinVoice();
      return;
    }
    if (isTimedOut()) {
      notify("An admin muted you until " + muteLabel() + ".", true);
      return;
    }
    if (state.voice.muted) {
      const live = await enableMic();
      if (!live) {
        notify("No microphone is available. Check the browser's microphone permission.", true);
        return;
      }
      state.voice.muted = false;
      state.voice.deafened = false;
      const track = state.voice.stream.getAudioTracks()[0];
      if (track) track.enabled = true;
      applyRemoteMute();
      send({ t: "mute", muted: false });
    } else {
      state.voice.muted = true;
      const track = state.voice.stream && state.voice.stream.getAudioTracks()[0];
      if (track) track.enabled = false;
      send({ t: "mute", muted: true });
    }
    renderVoiceCard();
    renderVoiceStage();
    updateMini();
  }

  function toggleDeafen() {
    if (!state.voice.on) {
      notify("Join the voice channel first.", false);
      return;
    }
    state.voice.deafened = !state.voice.deafened;
    if (state.voice.deafened) {
      state.voice.muted = true;
      const track = state.voice.stream && state.voice.stream.getAudioTracks()[0];
      if (track) track.enabled = false;
      send({ t: "mute", muted: true });
    } else if (state.voice.muted) {
      state.voice.muted = false;
      const track = state.voice.stream && state.voice.stream.getAudioTracks()[0];
      if (track) track.enabled = true;
      send({ t: "mute", muted: false });
    }
    applyRemoteMute();
    renderVoiceCard();
    renderVoiceStage();
    updateMini();
  }

  function applyRemoteMute() {
    for (const audio of state.voice.audio.values()) audio.muted = state.voice.deafened;
  }

  /* ------------------------------------------------------------------ events */
  function setView(view) {
    if (view === "friends") {
      state.view = "friends";
      closeReactionPicker();
      closeEmojiPicker();
      closeImageLightbox();
      closeMessageEditor();
      state.typing.clear();
      renderTyping();
      renderChannel();
      updateAnnounceDot();
      return;
    }
    const channels = state.server && Array.isArray(state.server.channels) && state.server.channels.length ? state.server.channels : LOBBY_CHANNELS;
    const channel = channels.find(item => item.id === view);
    state.view = channel ? channel.id : (channels.find(item => item.kind === "text") || LOBBY_CHANNELS[0]).id;
    const active = currentChannel();
    closeReactionPicker();
    closeEmojiPicker();
    closeImageLightbox();
    closeMessageEditor();
    state.typing.clear();
    renderTyping();
    if (active && active.kind === "text") {
      state.unread = 0;
      updateMini();
      renderHistory(Array.isArray(state.histories[active.id]) ? state.histories[active.id] : []);
    }
    if (active && active.kind === "announcements") markAnnouncementsSeen();
    renderChannel();
    updateAnnounceDot();
  }

  function sendChat(event) {
    event.preventDefault();
    if (isTimedOut()) {
      notify("An admin muted you until " + muteLabel() + ".", true);
      return;
    }
    const text = els.input.value.replace(/\s+$/g, "");
    const image = state.pendingImage || "";
    if (!text.trim() && !image) return;
    if (!state.connected) {
      notify("Still connecting to Seuss Calls. Try again in a moment.", true);
      return;
    }
    const channel = currentChannel();
    if (!channel || channel.kind !== "text") {
      notify("Choose a text channel before sending a message.", true);
      return;
    }
    if (send({ t: "chat", text, channel: channel.id, ...(image ? { image } : {}) })) {
      els.input.value = "";
      clearPendingImage();
      updateCounter();
      closeEmojiPicker();
    } else {
      notify("The chat connection dropped. Reconnecting…", true);
    }
  }

  function updateCounter() {
    els.counter.textContent = els.input.value.length + "/" + TEXT_MAX;
  }

  function updateAnnounceCounter() {
    els.announceCounter.textContent = els.announceInput.value.length + "/" + TEXT_MAX;
  }

  function sendAnnouncement(event) {
    event.preventDefault();
    if (!isAdmin()) {
      notify("Only admins can post announcements.", true);
      return;
    }
    if (isTimedOut()) {
      notify("An admin muted you until " + muteLabel() + ".", true);
      return;
    }
    const text = els.announceInput.value.trim();
    if (!text) return;
    if (!state.connected) {
      notify("Still connecting to Seuss Calls.", true);
      return;
    }
    if (send({ t: "announce", text })) {
      els.announceInput.value = "";
      updateAnnounceCounter();
      els.announceInput.focus();
    }
  }

  function buildColorList() {
    if (!els.colorList) return;
    els.colorList.replaceChildren();
    const options = [{ color: "", label: "Default" }].concat(PROFILE_COLORS.map(color => ({ color, label: color })));
    for (const option of options) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "calls-color" + (option.color ? "" : " calls-color-default");
      button.dataset.color = option.color;
      button.title = option.label;
      button.setAttribute("aria-label", option.color ? "Accent " + option.label : "Default accent");
      if (option.color) button.style.setProperty("--swatch", option.color);
      button.textContent = option.color ? "" : "A";
      button.addEventListener("click", () => {
        state.profileColor = option.color;
        renderProfileEditor();
      });
      els.colorList.append(button);
    }
  }

  function renderProfileEditor() {
    if (!els.profileDialog) return;
    const accountName = state.name || "Not signed in";
    const label = state.profileDisplayName || (state.me && (state.me.displayName || state.me.name)) || accountName;
    els.profileName.textContent = label;
    applyAvatar(els.profileAvatar, label, state.profileAvatar, state.profileColor);
    for (const button of els.colorList.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String((button.dataset.color || "") === state.profileColor));
    }
    const status = els.profileStatus.value.trim().slice(0, STATUS_MAX);
    els.profilePreview.textContent = "@" + accountName + " · " + (status || "No status");
    if (els.avatarClear) els.avatarClear.hidden = !state.profileAvatar;
  }

  function openProfile() {
    if (!els.profileDialog) return;
    if (!state.name && !state.token) {
      showGate("");
      return;
    }
    state.profileColor = (state.me && state.me.color) || "";
    state.profileDisplayName = (state.me && (state.me.displayName || state.me.name)) || state.name;
    state.profileAvatar = (state.me && state.me.avatar) || "";
    els.profileStatus.value = (state.me && state.me.status) || "";
    if (els.profileDescription) {
      els.profileDescription.value = (state.me && state.me.description) || "";
      els.profileDescription.disabled = !state.connected;
    }
    if (els.displayNameInput) els.displayNameInput.value = state.profileDisplayName;
    if (els.avatarHint) els.avatarHint.textContent = "PNG, JPG or WebP · cropped square and compressed";
    els.profileStatus.disabled = !state.connected;
    if (els.displayNameInput) els.displayNameInput.disabled = !state.connected;
    if (els.avatarInput) els.avatarInput.disabled = !state.connected;
    if (els.avatarClear) els.avatarClear.disabled = !state.connected;
    els.profileSave.disabled = !state.connected;
    applyPrefs();
    els.profileDialog.classList.remove("hidden");
    renderProfileEditor();
    els.profileStatus.focus();
  }

  function closeProfile() {
    if (els.profileDialog) els.profileDialog.classList.add("hidden");
  }

  function pollError(text) {
    if (!els.pollError) return;
    els.pollError.textContent = text || "";
    els.pollError.hidden = !text;
  }

  function addPollOption(value) {
    if (!els.pollOptions || els.pollOptions.children.length >= POLL_OPTIONS_MAX) return;
    const row = document.createElement("div");
    row.className = "calls-poll-option-field";
    const input = document.createElement("input");
    input.className = "calls-profile-input";
    input.maxLength = POLL_OPTION_MAX;
    input.placeholder = "Option " + (els.pollOptions.children.length + 1);
    input.setAttribute("aria-label", "Poll option " + (els.pollOptions.children.length + 1));
    input.value = value || "";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "calls-poll-option-remove";
    remove.title = "Remove option";
    remove.setAttribute("aria-label", "Remove option");
    remove.textContent = "✕";
    remove.addEventListener("click", () => {
      if (els.pollOptions.children.length <= 2) return;
      row.remove();
      if (els.pollAddOption) els.pollAddOption.disabled = false;
    });
    row.append(input, remove);
    els.pollOptions.append(row);
    if (els.pollAddOption) els.pollAddOption.disabled = els.pollOptions.children.length >= POLL_OPTIONS_MAX;
  }

  function openPollDialog() {
    if (!els.pollDialog) return;
    const channel = currentChannel();
    if (!state.connected || !channel || channel.kind !== "text") {
      notify("Choose a text channel before creating a poll.", true);
      return;
    }
    els.pollQuestion.value = "";
    els.pollOptions.replaceChildren();
    addPollOption();
    addPollOption();
    pollError("");
    els.pollDialog.classList.remove("hidden");
    els.pollQuestion.focus();
  }

  function closePollDialog() {
    if (els.pollDialog) els.pollDialog.classList.add("hidden");
  }

  function submitPoll(event) {
    event.preventDefault();
    if (!state.connected) {
      pollError("Reconnect to Seuss Calls before posting a poll.");
      return;
    }
    const question = els.pollQuestion.value.replace(/\s+/g, " ").trim().slice(0, POLL_QUESTION_MAX);
    if (question.length < 2) {
      pollError("Write a question first.");
      els.pollQuestion.focus();
      return;
    }
    const options = [...els.pollOptions.querySelectorAll("input")]
      .map(input => input.value.replace(/\s+/g, " ").trim().slice(0, POLL_OPTION_MAX))
      .filter(Boolean);
    if (options.length < 2) {
      pollError("Add at least two options.");
      return;
    }
    if (new Set(options.map(option => option.toLowerCase())).size !== options.length) {
      pollError("Every option needs different text.");
      return;
    }
    const channel = currentChannel();
    if (!channel || channel.kind !== "text") {
      pollError("Polls can only be posted in a text channel.");
      return;
    }
    if (!send({ t: "poll", channel: channel.id, question, options })) {
      pollError("The chat connection dropped. Reconnecting…");
      return;
    }
    closePollDialog();
  }

  function saveProfile() {
    if (!els.profileDialog) return;
    const displayName = (els.displayNameInput ? els.displayNameInput.value : state.profileDisplayName)
      .replace(/\s+/g, " ").trim().slice(0, DISPLAY_NAME_MAX);
    if (displayName.length < NAME_MIN) {
      notify("Display names need 2–24 characters.", true);
      return;
    }
    const status = els.profileStatus.value.replace(/\s+/g, " ").trim().slice(0, STATUS_MAX);
    const description = els.profileDescription ? els.profileDescription.value.replace(/\s+/g, " ").trim().slice(0, DESCRIPTION_MAX) : ((state.me && state.me.description) || "");
    state.profileColor = /^#[0-9a-f]{6}$/i.test(state.profileColor) ? state.profileColor.toLowerCase() : "";
    state.profileDisplayName = displayName;
    if (state.me) {
      state.me.color = state.profileColor;
      state.me.status = status;
      state.me.description = description;
      state.me.displayName = displayName;
      state.me.avatar = state.profileAvatar;
    }
    if (state.connected) send({
      t: "profile",
      displayName,
      avatar: state.profileAvatar,
      color: state.profileColor,
      status,
      description
    });
    else notify("Profile changes save once Seuss Calls is connected.", true);
    renderIdentity();
    renderMembers();
    recolorMessages();
    renderVoiceStage();
    closeProfile();
  }

  function setPref(key, value) {
    state.prefs[key] = Boolean(value);
    writePrefs();
    applyPrefs();
    renderHistory(Array.isArray(state.histories[state.view]) ? state.histories[state.view] : []);
  }

  function toggleMembers() {
    const hidden = els.members.classList.toggle("calls-members-hidden");
    overlay.querySelector(".calls-app").classList.toggle("calls-members-off", hidden);
    els.membersToggle.setAttribute("aria-pressed", String(!hidden));
  }

  els.channels.forEach(button => button.addEventListener("click", () => setView(button.dataset.callsView)));
  els.composer.addEventListener("submit", sendChat);
  els.input.addEventListener("input", () => {
    updateCounter();
    maybeTyping();
  });
  if (els.imageButton) els.imageButton.addEventListener("click", () => {
    if (els.imageInput) els.imageInput.click();
  });
  if (els.imageInput) els.imageInput.addEventListener("change", () => {
    const file = els.imageInput.files && els.imageInput.files[0];
    els.imageInput.value = "";
    if (file) attachChatImage(file);
  });
  if (els.imageRemove) els.imageRemove.addEventListener("click", clearPendingImage);
  if (els.emojiButton) els.emojiButton.addEventListener("click", () => openEmojiPicker(els.emojiButton));
  if (els.displayNameInput) els.displayNameInput.addEventListener("input", () => {
    state.profileDisplayName = els.displayNameInput.value;
    renderProfileEditor();
  });
  if (els.avatarInput) els.avatarInput.addEventListener("change", () => {
    const file = els.avatarInput.files && els.avatarInput.files[0];
    els.avatarInput.value = "";
    if (file) attachAvatar(file);
  });
  if (els.avatarClear) els.avatarClear.addEventListener("click", () => {
    state.profileAvatar = "";
    if (els.avatarHint) els.avatarHint.textContent = "Picture removed · save your profile";
    renderProfileEditor();
  });
  els.input.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendChat(event);
    }
  });
  els.announceComposer.addEventListener("submit", sendAnnouncement);
  els.announceInput.addEventListener("input", updateAnnounceCounter);
  els.announceInput.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendAnnouncement(event);
    }
  });
  els.joinVoice.addEventListener("click", joinVoice);
  els.leaveVoice.addEventListener("click", () => leaveVoice(true));
  els.mic.addEventListener("click", toggleMic);
  els.camera.addEventListener("click", toggleCamera);
  if (els.screenShare) els.screenShare.addEventListener("click", startScreenShare);
  if (els.cameraFlip) els.cameraFlip.addEventListener("click", switchCamera);
  if (els.miniScreenShare) els.miniScreenShare.addEventListener("click", startScreenShare);
  if (els.miniDeafen) els.miniDeafen.addEventListener("click", toggleDeafen);
  if (els.miniCameraFlip) els.miniCameraFlip.addEventListener("click", switchCamera);
  els.deafen.addEventListener("click", toggleDeafen);
  els.miniMic.addEventListener("click", toggleMic);
  els.miniCamera.addEventListener("click", toggleCamera);
  els.miniLeave.addEventListener("click", () => {
    leaveVoice(true);
    notify("You left the voice channel.", false);
  });
  els.minimize.addEventListener("click", minimize);
  els.close.addEventListener("click", closePanel);
  els.miniClose.addEventListener("click", closePanel);
  els.expand.addEventListener("click", restore);
  els.gate.addEventListener("submit", submitGate);
  els.gateCancel.addEventListener("click", cancelGate);
  els.signOut.addEventListener("click", signOut);
  els.profile.addEventListener("click", openProfile);
  els.profileClose.addEventListener("click", closeProfile);
  els.profileSave.addEventListener("click", saveProfile);
  if (els.friendRequests) els.friendRequests.addEventListener("click", openFriendDialog);
  if (els.friendClose) els.friendClose.addEventListener("click", closeFriendDialog);
  if (els.friendDialog) els.friendDialog.addEventListener("click", event => {
    if (event.target === els.friendDialog) closeFriendDialog();
  });
  if (els.userClose) els.userClose.addEventListener("click", closeUserCard);
  if (els.userDialog) els.userDialog.addEventListener("click", event => {
    if (event.target === els.userDialog) closeUserCard();
  });
  if (els.userFriend) els.userFriend.addEventListener("click", friendAction);
  if (els.userMessage) els.userMessage.addEventListener("click", () => {
    const user = state.userCard;
    closeUserCard();
    if (user) openDm(user);
  });
  if (els.dmClose) els.dmClose.addEventListener("click", closeDm);
  if (els.dmDialog) els.dmDialog.addEventListener("click", event => {
    if (event.target === els.dmDialog) closeDm();
  });
  if (els.dmForm) els.dmForm.addEventListener("submit", sendDm);
  if (els.pollButton) els.pollButton.addEventListener("click", openPollDialog);
  if (els.pollClose) els.pollClose.addEventListener("click", closePollDialog);
  if (els.pollAddOption) els.pollAddOption.addEventListener("click", () => addPollOption());
  if (els.pollForm) els.pollForm.addEventListener("submit", submitPoll);
  if (els.pollDialog) els.pollDialog.addEventListener("click", event => {
    if (event.target === els.pollDialog) closePollDialog();
  });
  els.profileStatus.addEventListener("input", renderProfileEditor);
  els.profileDialog.addEventListener("click", event => {
    if (event.target === els.profileDialog) closeProfile();
  });
  els.prefCompact.addEventListener("change", () => setPref("compact", els.prefCompact.checked));
  els.prefClock.addEventListener("change", () => setPref("clock24", els.prefClock.checked));
  els.screenAction.addEventListener("click", () => {
    if (state.screenAction && typeof state.screenAction.run === "function") state.screenAction.run();
  });
  els.screenClose.addEventListener("click", () => {
    hideScreen();
    closePanel();
  });
  els.retry.addEventListener("click", () => {
    // connect() ignores an open socket, so clear a refused one first.
    dropSocket();
    els.notice.hidden = true;
    els.retry.hidden = true;
    state.retry = 0;
    setGuildStatus("Connecting…");
    updateMini();
    connect();
  });
  els.nameInput.addEventListener("keydown", event => {
    // Enter submits the gate even where a browser does not infer the form's
    // submit button (the overlay is a form, not a page-level form).
    if (event.key !== "Enter") return;
    event.preventDefault();
    submitGate(event);
  });
  els.passwordInput.addEventListener("keydown", event => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    submitGate(event);
  });
  els.codeInput.addEventListener("keydown", event => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    submitGate(event);
  });
  els.membersToggle.addEventListener("click", toggleMembers);
  els.popOut.addEventListener("click", togglePopOut);
  els.createServer.addEventListener("click", () => openServerDialog("create"));
  els.discoverServers.addEventListener("click", () => {
    openServerDialog("discover");
    if (state.connected) send({ t: "serverList" });
  });
  els.serverSettings.addEventListener("click", () => openServerDialog("settings"));
  if (els.mobileServers) {
    els.mobileServers.addEventListener("change", () => {
      if (els.mobileServers.value) switchServer(els.mobileServers.value, "");
    });
  }
  els.inviteButton.addEventListener("click", () => openServerDialog("invite"));
  els.serverDialogClose.addEventListener("click", closeServerDialog);
  els.guildName.title = "Switch or discover servers";
  els.guildName.setAttribute("role", "button");
  els.guildName.setAttribute("tabindex", "0");
  els.guildName.addEventListener("click", () => {
    openServerDialog("discover");
    if (state.connected) send({ t: "serverList" });
  });
  els.guildName.addEventListener("keydown", event => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    els.guildName.click();
  });
  els.serverDialog.addEventListener("click", event => {
    if (event.target === els.serverDialog) closeServerDialog();
  });
  els.head.addEventListener("pointerdown", startDrag);
  els.resize.addEventListener("pointerdown", startResize);
  document.addEventListener("pointermove", event => { moveDrag(event); moveResize(event); });
  document.addEventListener("pointerup", event => { finishDrag(event); finishResize(event); });
  document.addEventListener("pointercancel", event => { finishDrag(event); finishResize(event); });
  // Releasing a captured pointer outside the browser window may never reach
  // the document. Blur is the reliable last chance to clear the drag/resize
  // state and the no-select class.
  window.addEventListener("blur", () => { finishDrag(); finishResize(); });
  window.addEventListener("resize", () => { if (floatingWindow) savePopupSize(floatingWindow); });
  window.addEventListener("resize", () => {
    syncPipAvailability();
    if (overlay.classList.contains("hidden") || floatingWindow) return;
    requestAnimationFrame(() => {
      if (phoneLayout()) {
        els.app.classList.remove("calls-positioned");
        for (const prop of ["left", "top", "width", "height"]) els.app.style.removeProperty(prop);
      } else if (!els.app.classList.contains("calls-positioned")) positionCallsWindow();
      else clampCallsWindow();
    });
  });
  els.gateHint.classList.remove("calls-error-text");
  setPopOutUI(false);

  /* ------------------------------------------------------- servers & settings */
  function inviteCodeFrom(value) {
    const raw = String(value || "").trim();
    if (!raw) return "";
    try {
      const url = new URL(raw, location.href);
      const fromUrl = url.searchParams.get("callsInvite");
      if (fromUrl) return fromUrl;
    } catch {}
    const match = raw.match(/callsInvite=([a-f0-9]{12})/i) || raw.match(/\b([a-f0-9]{12})\b/i);
    return match ? match[1] : "";
  }

  function inviteUrl(code) {
    const url = new URL(location.href);
    url.search = "";
    // The arcade opens on Seuss Search unless the library hash is present.
    // Keep invite links on the page that actually owns Seuss Calls.
    url.hash = "library";
    url.searchParams.set("callsInvite", code);
    return url.toString();
  }

  function copyText(value) {
    if (!value) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).then(() => notify("Invite link copied.", false)).catch(() => fallbackCopy(value));
    } else {
      fallbackCopy(value);
    }
  }

  function fallbackCopy(value) {
    const area = document.createElement("textarea");
    area.value = value;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    try {
      document.execCommand("copy");
      notify("Invite link copied.", false);
    } catch {
      notify("Copy the invite link manually.", true);
    }
    area.remove();
  }

  function openServerDialog(mode) {
    if (!state.connected) {
      openPanel();
      if (!state.name && !state.token) showGate("");
      else notify("Still connecting to Seuss Calls. Try again in a moment.", true);
      return;
    }
    state.serverDialogMode = mode;
    state.serverDialogOpen = true;
    els.serverDialog.classList.remove("hidden");
    // Refresh the owner/site-admin rank list, including accounts that are offline.
    if (mode === "settings" && isCustomServer()) send({ t: "serverList" });
    renderServerDialog();
  }

  function closeServerDialog() {
    state.serverDialogOpen = false;
    state.serverDialogMode = "";
    if (els.serverDialog) els.serverDialog.classList.add("hidden");
    if (els.serverDialogBody) els.serverDialogBody.replaceChildren();
  }

  function renderServerDialog() {
    if (!state.serverDialogOpen) return;
    if (state.serverDialogMode === "create") renderCreateServerDialog();
    else if (state.serverDialogMode === "discover") renderDiscoverServerDialog();
    else if (state.serverDialogMode === "invite") renderInviteDialog();
    else renderServerSettingsDialog();
  }

  function renderCreateServerDialog() {
    els.serverDialogTitle.textContent = "Create a server";
    els.serverDialogBody.innerHTML = `
      <form class="calls-server-form" id="callsCreateServerForm">
        <p class="calls-form-hint">Your server gets its own text and voice channels. You can make it discoverable, or keep it private and share an invite link.${state.claimed ? "" : " Servers are tied to a claimed name, so sign out and rejoin this name with a password first."}</p>
        <div class="calls-form-grid">
          <div class="calls-form-row"><label for="callsServerIcon">Icon</label><input id="callsServerIcon" name="icon" maxlength="4" value="✦" autocomplete="off"></div>
          <div class="calls-form-row"><label for="callsServerName">Server name</label><input id="callsServerName" name="name" maxlength="32" placeholder="The Late Night Lounge" required autocomplete="off"></div>
        </div>
        <div class="calls-form-grid">
          <div class="calls-form-row"><label for="callsServerColor">Color</label><input id="callsServerColor" name="color" type="color" value="#5865f2"></div>
          <div class="calls-form-row"><label for="callsServerVisibility">Who can join?</label><select id="callsServerVisibility" name="visibility"><option value="private">Invite link only</option><option value="public">Public & discoverable</option></select></div>
        </div>
        <div class="calls-form-row"><label for="callsServerDescription">Description</label><textarea id="callsServerDescription" name="description" maxlength="160" placeholder="What is this server for?"></textarea></div>
        <div class="calls-form-row"><label for="callsServerAdminCode">Server admin code (optional)</label><input id="callsServerAdminCode" name="adminCode" maxlength="64" placeholder="A code you can share with your admins" autocomplete="off"><span class="calls-form-hint">Anyone who enters this code can become an admin of this server. You can change it later.</span></div>
        <div class="calls-form-actions"><button type="submit" class="calls-form-button primary">Create server</button><button type="button" class="calls-form-button" data-server-close>Cancel</button></div>
      </form>`;
    const form = $("callsCreateServerForm");
    form.addEventListener("submit", event => {
      event.preventDefault();
      const data = new FormData(form);
      const name = String(data.get("name") || "").trim();
      if (name.length < 2) {
        notify("Give your server a name with at least 2 characters.", true);
        return;
      }
      const sent = send({
        t: "createServer",
        name,
        icon: String(data.get("icon") || "").trim(),
        color: String(data.get("color") || "#5865f2"),
        description: String(data.get("description") || "").trim(),
        visibility: String(data.get("visibility") || "private"),
        adminCode: String(data.get("adminCode") || "").trim()
      });
      if (!sent) notify("The chat connection dropped. Reconnecting…", true);
      else closeServerDialog();
    });
    form.querySelector("[data-server-close]").addEventListener("click", closeServerDialog);
    setTimeout(() => $("callsServerName") && $("callsServerName").focus(), 30);
  }

  function renderDiscoverServerDialog() {
    els.serverDialogTitle.textContent = "Discover servers";
    els.serverDialogBody.innerHTML = `
      <div class="calls-server-form">
        <p class="calls-form-hint">Public servers are discoverable by everyone. Private servers only appear once you join with an invite link.</p>
        <div id="callsDiscoverList" class="calls-server-section"></div>
        <section class="calls-server-section">
          <h3>Have an invite link?</h3>
          <form class="calls-invite-box" id="callsInviteForm"><input id="callsInviteInput" placeholder="Paste an invite link or code" autocomplete="off"><button type="submit" class="calls-form-button primary">Join</button></form>
          <p>Invite links look like <code>?callsInvite=…</code>. You can use the whole link or just the code.</p>
        </section>
        <div class="calls-form-actions"><button type="button" class="calls-form-button" data-create-server>＋ Create your own server</button><button type="button" class="calls-form-button" data-server-close>Close</button></div>
      </div>`;
    const list = $("callsDiscoverList");
    const servers = state.servers.filter(server => server.visibility === "public" || server.joined);
    if (!servers.length) {
      const empty = document.createElement("p");
      empty.className = "calls-empty-note";
      empty.textContent = "No public servers yet. Create one and make it discoverable.";
      list.append(empty);
    }
    for (const server of servers) {
      const card = document.createElement("div");
      card.className = "calls-discover-card";
      const icon = document.createElement("span");
      icon.className = "calls-discover-icon";
      icon.style.setProperty("--server-color", server.color || "#5865f2");
      icon.textContent = server.icon || initials(server.name);
      const copy = document.createElement("span");
      copy.className = "calls-discover-copy";
      const name = document.createElement("b");
      name.textContent = server.name;
      const meta = document.createElement("small");
      meta.textContent = (server.joined ? "Joined" : server.visibility === "public" ? "Public" : "Private") + (server.memberCount != null ? " · " + server.memberCount + (server.memberCount === 1 ? " member" : " members") : "");
      const description = document.createElement("p");
      description.textContent = server.description || "A Seuss Calls server.";
      copy.append(name, meta, description);
      const join = document.createElement("button");
      join.type = "button";
      join.className = "calls-form-button primary";
      join.textContent = server.joined ? "Open" : "Join";
      join.addEventListener("click", () => switchServer(server.id, ""));
      card.append(icon, copy, join);
      list.append(card);
    }
    $("callsInviteForm").addEventListener("submit", event => {
      event.preventDefault();
      const code = inviteCodeFrom($("callsInviteInput").value);
      if (!code) {
        notify("That does not look like a server invite link.", true);
        return;
      }
      switchServer("", code);
    });
    $("callsDiscoverList").closest(".calls-server-form").querySelector("[data-create-server]").addEventListener("click", () => openServerDialog("create"));
    $("callsDiscoverList").closest(".calls-server-form").querySelector("[data-server-close]").addEventListener("click", closeServerDialog);
  }

  function renderInviteDialog() {
    if (!isCustomServer()) {
      closeServerDialog();
      return;
    }
    els.serverDialogTitle.textContent = "Invite to " + state.server.name;
    els.serverDialogBody.innerHTML = `
      <div class="calls-server-form">
        <p class="calls-form-hint">Send this link to a friend. They will join ${state.server.visibility === "public" ? "this public server" : "this private server"} and can chat in its channels.</p>
        <div class="calls-invite-box"><input id="callsInviteLink" readonly><button type="button" class="calls-form-button primary" id="callsCopyInvite">Copy link</button></div>
        <p class="calls-form-hint">${state.server.visibility === "public" ? "This server is discoverable, so people can also find it from Discover." : "This server is invite-only. It does not appear in Discover."}</p>
        <div class="calls-form-actions"><button type="button" class="calls-form-button" id="callsInviteSettings">Server settings</button><button type="button" class="calls-form-button" data-server-close>Close</button></div>
      </div>`;
    const link = $("callsInviteLink");
    link.value = state.server.inviteCode ? inviteUrl(state.server.inviteCode) : "";
    $("callsCopyInvite").addEventListener("click", () => {
      if (!link.value) {
        notify("No invite link is available for this server.", true);
        return;
      }
      link.select();
      copyText(link.value);
    });
    $("callsInviteSettings").addEventListener("click", () => openServerDialog("settings"));
    els.serverDialogBody.querySelector("[data-server-close]").addEventListener("click", closeServerDialog);
  }

  function renderServerSettingsDialog() {
    if (!isCustomServer()) {
      closeServerDialog();
      return;
    }
    const server = state.server;
    const admin = isAdmin();
    const owner = isOwner();
    const canManageCode = owner || state.superadmin || state.globalAdmin;
    els.serverDialogTitle.textContent = "Server settings";
    els.serverDialogBody.innerHTML = `
      <div class="calls-server-form">
        ${admin ? `<form class="calls-server-form" id="callsServerProfileForm">
          <div class="calls-form-grid"><div class="calls-form-row"><label for="callsEditIcon">Icon</label><input id="callsEditIcon" name="icon" maxlength="4"></div><div class="calls-form-row"><label for="callsEditName">Server name</label><input id="callsEditName" name="name" maxlength="32" required></div></div>
          <div class="calls-form-grid"><div class="calls-form-row"><label for="callsEditColor">Color</label><input id="callsEditColor" name="color" type="color"></div><div class="calls-form-row"><label for="callsEditVisibility">Who can join?</label><select id="callsEditVisibility" name="visibility"><option value="private">Invite link only</option><option value="public">Public & discoverable</option></select></div></div>
          <div class="calls-form-row"><label for="callsEditDescription">Description</label><textarea id="callsEditDescription" name="description" maxlength="160"></textarea></div>
          <div class="calls-form-actions"><button type="submit" class="calls-form-button primary">Save changes</button></div>
        </form>` : ""}
        ${admin ? `<section class="calls-server-section">
          <h3>Server background</h3>
          <p>Admins and the owner can set a PNG background for this server. It is stored with the server and shows behind the chat for everyone. Large images are compressed in your browser before they are saved.</p>
          <div class="calls-bg-preview" id="callsBackgroundPreview"></div>
          <div class="calls-form-actions">
            <label class="calls-form-button" for="callsBackgroundInput">Upload PNG</label>
            <input id="callsBackgroundInput" type="file" accept="image/png" hidden>
            ${server.hasBackground || server.background ? '<button type="button" class="calls-form-button danger" id="callsClearBackground">Remove background</button>' : ""}
          </div>
        </section>` : ""}
        <section class="calls-server-section">
          <h3>Invite link</h3>
          <div class="calls-invite-box"><input id="callsSettingsInvite" readonly><button type="button" class="calls-form-button primary" id="callsSettingsCopy">Copy</button></div>
          <p>${server.visibility === "public" ? "This server is listed in Discover." : "This server is invite-only and hidden from Discover."}</p>
          ${admin ? `<div class="calls-form-actions"><button type="button" class="calls-form-button" id="callsResetInvite">Reset invite link</button></div>` : ""}
        </section>
        ${admin ? `<section class="calls-server-section">
          <h3>Channels</h3>
          <div id="callsSettingsChannels"></div>
          <form class="calls-invite-box" id="callsAddChannelForm"><input id="callsAddChannelName" maxlength="24" placeholder="new-channel" autocomplete="off"><button type="submit" class="calls-form-button">Add text channel</button></form>
          <p>Text channel names are lowercase, 2–24 characters. Every server keeps a general, announcements and voice channel.</p>
        </section>` : ""}
        ${canManageCode ? `<section class="calls-server-section">
          <h3>Admin code</h3>
          <p>Share a code with the people you trust. Entering it makes them an admin of this server. Setting a new code or removing it demotes the admins it created; the owner stays. The code is stored as a one-way hash.</p>
          <form class="calls-invite-box" id="callsAdminCodeForm"><input id="callsAdminCode" maxlength="64" placeholder="Set a new admin code" autocomplete="off"><button type="submit" class="calls-form-button">Set code</button></form>
          ${server.adminCodeSet ? `<div class="calls-form-actions"><button type="button" class="calls-form-button danger" id="callsClearAdminCode">Remove code</button></div>` : ""}
        </section>` : ""}
        ${canManageCode ? `<section class="calls-server-section">
          <h3>Member ranks</h3>
          <p>Promote or demote an account here. The change is saved with its membership, so it also works while the person is offline.</p>
          <div id="callsSettingsRanks"></div>
        </section>
        ${server.rolesSupported ? `<section class="calls-server-section">
          <h3>Custom roles</h3>
          <p>Make appearance roles for your server: choose the name, badge, colour and chat text style, then give one to a member above. Custom roles are purely cosmetic and never grant admin powers.</p>
          <div id="callsSettingsRoles"></div>
          <form class="calls-role-form" id="callsRoleForm">
            <input type="hidden" name="id" value="">
            <div class="calls-form-grid">
              <div class="calls-form-row"><label for="callsRoleName">Role name</label><input id="callsRoleName" name="name" maxlength="24" placeholder="VIP" required autocomplete="off"></div>
              <div class="calls-form-row"><label for="callsRoleBadge">Badge</label><input id="callsRoleBadge" name="badge" maxlength="8" placeholder="VIP" autocomplete="off"></div>
            </div>
            <div class="calls-form-grid">
              <div class="calls-form-row"><label for="callsRoleColor">Role &amp; chat colour</label><input id="callsRoleColor" name="color" type="color" value="#f0b232"></div>
              <div class="calls-form-row"><label for="callsRoleStyle">Chat text</label><select id="callsRoleStyle" name="style"><option value="normal">Normal</option><option value="bold">Bold</option><option value="italic">Italic</option><option value="bold italic">Bold italic</option></select></div>
            </div>
            <div class="calls-role-preview"><span class="calls-form-label">Preview</span><span id="callsRolePreviewBadge" class="calls-role-badge calls-role-custom">VIP</span><span id="callsRolePreviewText" class="calls-role-preview-text">Chat text</span></div>
            <div class="calls-form-actions"><button type="submit" class="calls-form-button primary" id="callsRoleSubmit">Create role</button><button type="button" class="calls-form-button" id="callsRoleCancel" hidden>Cancel edit</button></div>
          </form>
        </section>` : ""}` : ""}
        ${admin || !server.adminCodeSet ? "" : `<section class="calls-server-section">
          <h3>Become an admin</h3>
          <p>Have an admin code for this server? Enter it here.</p>
          <form class="calls-invite-box" id="callsClaimCodeForm"><input id="callsClaimCode" maxlength="64" placeholder="Server admin code" autocomplete="off"><button type="submit" class="calls-form-button primary">Claim admin</button></form>
        </section>`}
        <section class="calls-server-section">
          <h3>Membership</h3>
          <div class="calls-form-actions">${owner || state.superadmin || state.globalAdmin ? "" : `<button type="button" class="calls-form-button danger" id="callsLeaveServer">Leave server</button>`}${owner ? `<button type="button" class="calls-form-button danger" id="callsDeleteServer">Delete server</button>` : ""}</div>
        </section>
        <div class="calls-form-actions"><button type="button" class="calls-form-button" data-server-close>Close</button></div>
      </div>`;
    const body = els.serverDialogBody;
    const invite = $("callsSettingsInvite");
    invite.value = server.inviteCode ? inviteUrl(server.inviteCode) : "";
    $("callsSettingsCopy").addEventListener("click", () => {
      if (!invite.value) return notify("No invite link is available for this server.", true);
      invite.select();
      copyText(invite.value);
    });
    if (admin) {
      const profile = $("callsServerProfileForm");
      profile.elements.namedItem("icon").value = server.icon || "✦";
      profile.elements.namedItem("name").value = server.name;
      profile.elements.namedItem("color").value = server.color || "#5865f2";
      profile.elements.namedItem("visibility").value = server.visibility === "public" ? "public" : "private";
      profile.elements.namedItem("description").value = server.description || "";
      profile.addEventListener("submit", event => {
        event.preventDefault();
        const data = new FormData(profile);
        const name = String(data.get("name") || "").trim();
        if (name.length < 2) return notify("Server names need at least 2 characters.", true);
        const sent = send({ t: "updateServer", name, icon: String(data.get("icon") || "").trim(), color: String(data.get("color") || "#5865f2"), description: String(data.get("description") || "").trim(), visibility: String(data.get("visibility") || "private") });
        if (!sent) notify("The chat connection dropped. Reconnecting…", true);
        else notify("Server settings saved.", false);
      });
      const backgroundPreview = $("callsBackgroundPreview");
      if (backgroundPreview) {
        if (server.background) {
          const image = document.createElement("img");
          image.src = server.background;
          image.alt = "Current background for " + server.name;
          backgroundPreview.append(image);
        } else {
          const note = document.createElement("span");
          note.textContent = "No server background yet.";
          backgroundPreview.append(note);
        }
      }
      const backgroundInput = $("callsBackgroundInput");
      if (backgroundInput) backgroundInput.addEventListener("change", async () => {
        const file = backgroundInput.files && backgroundInput.files[0];
        backgroundInput.value = "";
        if (!file) return;
        notify("Preparing server background…", false);
        try {
          const background = await prepareBackground(file);
          if (!send({ t: "updateServer", background })) {
            notify("The chat connection dropped. Reconnecting…", true);
            return;
          }
          notify("Server background updated.", false);
        } catch (error) {
          notify(error && error.message ? error.message : "That background could not be used.", true);
        }
      });
      const clearBackground = $("callsClearBackground");
      if (clearBackground) clearBackground.addEventListener("click", () => {
        if (!window.confirm("Remove this server's background?")) return;
        if (!send({ t: "updateServer", background: "" })) notify("The chat connection dropped. Reconnecting…", true);
      });
      const channelList = $("callsSettingsChannels");
      for (const channel of server.channels.filter(item => item.kind === "text" || item.kind === "announcements")) {
        const row = document.createElement("div");
        row.className = "calls-channel-row";
        const label = document.createElement("span");
        const channelName = document.createElement("b");
        channelName.textContent = (channel.kind === "announcements" ? "📢 " : "# ") + channel.name;
        const note = document.createElement("small");
        note.textContent = channel.id === "general" || channel.id === "announcements" ? " default" : "";
        label.append(channelName, note);
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "calls-form-button";
        edit.textContent = "Edit";
        edit.title = "Rename #" + channel.name + " or change its topic";
        edit.addEventListener("click", () => {
          const name = window.prompt("Channel name", channel.name);
          if (name === null) return;
          const topic = window.prompt("Channel topic (optional)", channel.topic || "");
          if (topic === null) return;
          const sent = send({ t: "updateChannel", channelId: channel.id, name, topic });
          if (!sent) notify("The chat connection dropped. Reconnecting…", true);
        });
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "calls-form-button danger";
        remove.textContent = "Delete";
        remove.disabled = channel.id === "general" || channel.id === "announcements";
        remove.title = remove.disabled ? "The general and announcements channels cannot be deleted." : "Delete #" + channel.name;
        remove.addEventListener("click", () => {
          if (!window.confirm("Delete #" + channel.name + "? Its messages will be removed.")) return;
          send({ t: "deleteChannel", channelId: channel.id });
        });
        row.append(label, edit, remove);
        channelList.append(row);
      }
      if (!channelList.children.length) {
        const empty = document.createElement("p");
        empty.className = "calls-empty-note";
        empty.textContent = "No text channels yet.";
        channelList.append(empty);
      }
      $("callsAddChannelForm").addEventListener("submit", event => {
        event.preventDefault();
        const name = $("callsAddChannelName").value.trim();
        if (!name) return;
        const sent = send({ t: "createChannel", name, kind: "text" });
        if (!sent) notify("The chat connection dropped. Reconnecting…", true);
        else $("callsAddChannelName").value = "";
      });
      const adminCodeForm = $("callsAdminCodeForm");
      if (adminCodeForm) adminCodeForm.addEventListener("submit", event => {
        event.preventDefault();
        const code = $("callsAdminCode").value.trim();
        if (code.length < 6) return notify("Admin codes need at least 6 characters.", true);
        const sent = send({ t: "setServerAdminCode", code });
        if (!sent) notify("The chat connection dropped. Reconnecting…", true);
        else $("callsAdminCode").value = "";
      });
      const clearCode = $("callsClearAdminCode");
      if (clearCode) clearCode.addEventListener("click", () => {
        if (!window.confirm("Remove the server admin code? Admins created by the code will be demoted.")) return;
        send({ t: "setServerAdminCode", code: "" });
      });
      $("callsResetInvite").addEventListener("click", () => {
        if (!window.confirm("Reset the invite link? The old link will stop working.")) return;
        send({ t: "resetServerInvite" });
      });
    }
    const rankList = $("callsSettingsRanks");
    const customRoles = Array.isArray(server.roles) ? server.roles : [];
    const members = Array.isArray(server.rankMembers) ? server.rankMembers : [];
    if (rankList) {
      if (!members.length) {
        const empty = document.createElement("p");
        empty.className = "calls-empty-note";
        empty.textContent = "No accounts in this server yet.";
        rankList.append(empty);
      }
      for (const member of members) {
        const row = document.createElement("div");
        row.className = "calls-channel-row";
        const label = document.createElement("span");
        const name = document.createElement("b");
        name.textContent = member.name;
        const note = document.createElement("small");
        note.textContent = member.headDev
          ? " head developer"
          : member.role === "owner"
            ? " server owner"
            : member.superadmin
              ? " site superadmin"
            : member.globalAdmin
              ? " site admin"
              : member.role === "admin"
                ? " server admin"
                : " member";
        label.append(name, note);
        const actions = document.createElement("span");
        actions.className = "calls-rank-actions";
        if (member.role !== "owner" && !member.superadmin && !member.headDev && !member.globalAdmin) {
          const action = document.createElement("button");
          action.type = "button";
          action.className = "calls-form-button" + (member.role === "admin" ? " danger" : "");
          action.textContent = member.role === "admin" ? "Remove admin" : "Make admin";
          action.addEventListener("click", () => {
            const nextRole = member.role === "admin" ? "member" : "admin";
            if (!window.confirm((nextRole === "admin" ? "Make " : "Remove the admin rank for ") + member.name + (nextRole === "admin" ? " a server admin?" : "?"))) return;
            send({ t: "setServerRank", target: member.key, role: nextRole });
          });
          actions.append(action);
        }
        if (customRoles.length) {
          const select = document.createElement("select");
          select.className = "calls-role-select";
          select.setAttribute("aria-label", "Custom role for " + member.name);
          const none = document.createElement("option");
          none.value = "";
          none.textContent = "No custom role";
          select.append(none);
          for (const role of customRoles) {
            const option = document.createElement("option");
            option.value = role.id;
            option.textContent = role.name;
            select.append(option);
          }
          select.value = member.roleId || "";
          select.addEventListener("change", () => {
            const sent = send({ t: "setMemberRole", target: member.key, roleId: select.value });
            if (!sent) {
              notify("The chat connection dropped. Reconnecting…", true);
              select.value = member.roleId || "";
            }
          });
          actions.append(select);
        }
        row.append(label);
        if (actions.children.length) row.append(actions);
        rankList.append(row);
      }
    }
    const roleList = $("callsSettingsRoles");
    if (roleList) {
      const roleForm = $("callsRoleForm");
      const roleName = roleForm.elements.namedItem("name");
      const roleBadge = roleForm.elements.namedItem("badge");
      const roleColor = roleForm.elements.namedItem("color");
      const roleStyle = roleForm.elements.namedItem("style");
      const roleId = roleForm.elements.namedItem("id");
      const roleSubmit = $("callsRoleSubmit");
      const roleCancel = $("callsRoleCancel");
      const previewBadge = $("callsRolePreviewBadge");
      const previewText = $("callsRolePreviewText");
      const refillPreview = () => {
        const name = roleName.value.trim();
        const previewRole = {
          name: name || "Custom role",
          badge: roleBadge.value.trim() || name.slice(0, 8).toUpperCase() || "ROLE",
          color: roleColor.value,
          style: roleStyle.value
        };
        applyCustomRoleBadge(previewBadge, previewRole);
        applyChatRole(previewText, previewRole, false);
      };
      const resetRoleForm = () => {
        roleForm.reset();
        roleId.value = "";
        roleColor.value = "#f0b232";
        roleSubmit.textContent = "Create role";
        roleCancel.hidden = true;
        refillPreview();
      };
      const editRole = role => {
        roleId.value = role.id;
        roleName.value = role.name;
        roleBadge.value = role.badge;
        roleColor.value = /^#[a-f0-9]{6}$/i.test(role.color) ? role.color : "#f0b232";
        roleStyle.value = role.style || "normal";
        roleSubmit.textContent = "Save role";
        roleCancel.hidden = false;
        refillPreview();
        roleForm.scrollIntoView({ block: "nearest" });
      };
      if (!customRoles.length) {
        const empty = document.createElement("p");
        empty.className = "calls-empty-note";
        empty.textContent = "No custom roles yet. Make one below.";
        roleList.append(empty);
      }
      for (const role of customRoles) {
        const row = document.createElement("div");
        row.className = "calls-role-row";
        const identity = document.createElement("span");
        identity.className = "calls-role-identity";
        const badge = customRoleBadge(role);
        const name = document.createElement("b");
        name.textContent = role.name;
        const count = members.filter(member => member.roleId === role.id).length;
        const note = document.createElement("small");
        note.textContent = count + (count === 1 ? " member" : " members") + " · " + (role.style || "normal") + " text";
        identity.append(badge, name, note);
        const actions = document.createElement("span");
        actions.className = "calls-rank-actions";
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "calls-form-button";
        edit.textContent = "Edit";
        edit.title = "Edit the " + role.name + " role";
        edit.addEventListener("click", () => editRole(role));
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "calls-form-button danger";
        remove.textContent = "Delete";
        remove.title = "Delete the " + role.name + " role";
        remove.addEventListener("click", () => {
          if (!window.confirm("Delete the " + role.name + " role? Members with it will lose it.")) return;
          send({ t: "deleteServerRole", id: role.id });
        });
        actions.append(edit, remove);
        row.append(identity, actions);
        roleList.append(row);
      }
      roleForm.addEventListener("input", refillPreview);
      roleForm.addEventListener("change", refillPreview);
      roleForm.addEventListener("submit", event => {
        event.preventDefault();
        const name = roleName.value.trim();
        if (name.length < 2) return notify("Role names need at least 2 characters.", true);
        const payload = {
          name,
          badge: roleBadge.value.trim(),
          color: roleColor.value,
          style: roleStyle.value
        };
        if (roleId.value) payload.id = roleId.value;
        const sent = send({ t: roleId.value ? "updateServerRole" : "createServerRole", ...payload });
        if (!sent) notify("The chat connection dropped. Reconnecting…", true);
      });
      roleCancel.addEventListener("click", resetRoleForm);
      resetRoleForm();
    }
    const claimForm = $("callsClaimCodeForm");
    if (claimForm) claimForm.addEventListener("submit", event => {
      event.preventDefault();
      const code = $("callsClaimCode").value.trim();
      if (!code) return notify("Enter the server admin code first.", true);
      const sent = send({ t: "claimServerAdmin", code });
      if (!sent) notify("The chat connection dropped. Reconnecting…", true);
      else $("callsClaimCode").value = "";
    });
    const leave = $("callsLeaveServer");
    if (leave) leave.addEventListener("click", () => {
      if (!window.confirm("Leave " + server.name + "? You will need another invite to come back.")) return;
      send({ t: "leaveServer" });
    });
    if (owner) {
      $("callsDeleteServer").addEventListener("click", () => {
        if (!window.confirm("Delete " + server.name + " for everyone? This cannot be undone.")) return;
        send({ t: "deleteServer" });
      });
    }
    body.querySelector("[data-server-close]").addEventListener("click", closeServerDialog);
  }

  wireFriends();

  // The library can repaint its navigation after this script boots, which
  // replaces the original button node. Delegate the open action so a repaint
  // can never leave the Calls button inert.
  let openedFromPointer = 0;
  const openFromEvent = event => {
    const target = event.target instanceof Element ? event.target.closest("#callsOpen") : null;
    return Boolean(target);
  };
  // The library can replace the navigation button while handling the same
  // press. Capture pointerdown so the first press still reaches Calls even if
  // that replacement means no click event is ever dispatched.
  document.addEventListener("pointerdown", event => {
    if (!openFromEvent(event)) return;
    openedFromPointer = Date.now();
    openPanel();
  }, true);
  document.addEventListener("click", event => {
    if (!openFromEvent(event)) return;
    if (Date.now() - openedFromPointer < 500) return;
    openPanel();
  }, true);

  document.addEventListener("click", event => {
    if (els.modMenu.classList.contains("hidden")) return;
    if (els.modMenu.contains(event.target) || (event.target.closest && event.target.closest(".calls-member-menu"))) return;
    closeModMenu();
  });

  function handleEscapeKey(event, dockOnDismiss) {
    if (event.key !== "Escape") return;
    if (imageLightbox) {
      closeImageLightbox();
      return;
    }
    if (messageEditor) {
      closeMessageEditor(true);
      return;
    }
    if (emojiPicker) {
      closeEmojiPicker(true);
      return;
    }
    if (reactionPicker) {
      closeReactionPicker(true);
      return;
    }
    if (els.dmDialog && !els.dmDialog.classList.contains("hidden")) {
      closeDm();
      return;
    }
    if (els.userDialog && !els.userDialog.classList.contains("hidden")) {
      closeUserCard();
      return;
    }
    if (els.friendDialog && !els.friendDialog.classList.contains("hidden")) {
      closeFriendDialog();
      return;
    }
    if (!els.profileDialog.classList.contains("hidden")) {
      closeProfile();
      return;
    }
    if (els.pollDialog && !els.pollDialog.classList.contains("hidden")) {
      closePollDialog();
      return;
    }
    if (!els.serverDialog.classList.contains("hidden")) {
      closeServerDialog();
      return;
    }
    if (!els.screen.classList.contains("hidden")) {
      hideScreen();
      closePanel();
      return;
    }
    if (!els.gate.classList.contains("hidden")) {
      cancelGate();
      return;
    }
    if (!els.modMenu.classList.contains("hidden")) {
      closeModMenu();
      return;
    }
    if (overlay.classList.contains("hidden")) return;
    if (dockOnDismiss) dockCalls();
    else if (!state.minimized) minimize();
  }

  document.addEventListener("keydown", event => handleEscapeKey(event, false));

  state.name = storedName();
  state.token = storedToken();
  state.clientId = ensureClientId();
  state.serverId = readStorage(SERVER_KEY) || "global";
  state.announceSeen = storedSeen();
  state.previousServerId = state.serverId;
  try {
    const invite = new URLSearchParams(location.search).get("callsInvite");
    if (invite) {
      state.pendingInvite = invite;
      state.serverId = "";
    }
  } catch {}
  renderServerList();
  renderChannels();
  renderServerChrome();
  renderIdentity();
  renderChannel();
  renderMembers();
  renderVoiceStage();
  renderVoiceCard();
  renderAnnouncements();
  updateAnnounceDot();
  updateCounter();
  updateAnnounceCounter();
  applyPrefs();
  buildColorList();
  renderTyping();
  updateMini();
  if (state.pendingInvite) setTimeout(() => openPanel(), 250);
  // On a narrow screen the member list is a drawer, closed until asked for.
  // The overlay can live in the opener or a narrower popup, so measure the
  // window that currently owns it instead of the opener's media query.
  const narrow = window.matchMedia("(max-width: 860px)");
  function applyMemberLayout() {
    let active = window;
    try {
      if (floatingWindow && !floatingWindow.closed) active = floatingWindow;
    } catch {}
    const hide = active.innerWidth <= 860;
    els.members.classList.toggle("calls-members-hidden", hide);
    overlay.querySelector(".calls-app").classList.toggle("calls-members-off", hide);
    els.membersToggle.setAttribute("aria-pressed", String(!hide));
    syncPipAvailability();
  }
  applyMemberLayout();
  narrow.addEventListener("change", applyMemberLayout);
})();
