"use strict";
// Seuss Calls: one global room with a text channel, an announcements channel
// and a voice channel. The room server runs on the arcade Worker
// (cloudflare/arcade) and mirrors locally through server.mjs.
(() => {
  const overlay = document.getElementById("callsOverlay");
  if (!overlay) return;
  const $ = id => document.getElementById(id);

  const NAME_KEY = "seuss-calls-name";
  const TOKEN_KEY = "seuss-calls-token";
  const CLIENT_KEY = "seuss-calls-client";
  const SEEN_KEY = "seuss-calls-announcements-seen";
  const NAME_MIN = 2;
  const NAME_MAX = 24;
  const TEXT_MAX = 500;
  const PASSWORD_MIN = 6;
  const PASSWORD_MAX = 64;
  const VOICE_LIMIT = 8;
  const WORKER_ROOM = "wss://seuss-arcade-relay.damonrosshutchins.workers.dev/calls/ws";
  const RTC_CONFIG = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] };

  const els = {
    guildStatus: $("callsGuildStatus"),
    channels: [...overlay.querySelectorAll("[data-calls-view]")],
    voiceCount: $("callsVoiceCount"),
    voiceUsers: $("callsVoiceUsers"),
    voiceCard: $("callsVoiceCard"),
    voiceMeta: $("callsVoiceMeta"),
    meAvatar: $("callsMeAvatar"),
    meName: $("callsMeName"),
    meRole: $("callsMeRole"),
    meState: $("callsMeState"),
    signOut: $("callsSignOut"),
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
    pendingPassword: "",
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
    voice: {
      on: false,
      want: false,
      muted: false,
      deafened: false,
      stream: null,
      peers: new Map(),
      queues: new Map(),
      audio: new Map(),
      retried: new Set()
    }
  };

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
    const value = Number(readStorage(SEEN_KEY));
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  function saveSeen(time) {
    state.announceSeen = time;
    writeStorage(SEEN_KEY, String(time));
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

  function isAdmin() {
    return state.connected && state.role === "admin";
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

  function send(message) {
    if (!state.socket || state.socket.readyState !== 1) return false;
    try {
      state.socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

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
    socket.onopen = () => {
      state.retry = 0;
      socket.send(JSON.stringify({
        t: "join",
        name: state.name,
        password: state.pendingPassword,
        token: state.token,
        clientId: state.clientId
      }));
    };
    socket.onmessage = event => {
      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
      handle(data);
    };
    socket.onclose = () => {
      if (state.socket === socket) {
        state.socket = null;
        state.connected = false;
        state.me = null;
        dropPeers();
        setGuildStatus("Reconnecting…");
        renderAll();
        scheduleReconnect();
      }
    };
    socket.onerror = () => {};
  }

  function scheduleReconnect() {
    if (!state.name && !state.token) return;
    if (!state.minimized && overlay.classList.contains("hidden")) return;
    clearTimeout(state.retryTimer);
    if (state.retry >= 3) {
      // The room is gone, not just reconnecting: stop paying for a live mic and
      // clear the voice card instead of showing an offline channel forever.
      leaveVoice(false);
      setGuildStatus("Offline");
      updateMini();
      notify("Can't reach the Seuss Calls room. Retry when you are back online.", true, true);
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

  function handle(data) {
    if (!data || typeof data.t !== "string") return;
    switch (data.t) {
      case "welcome": {
        state.me = data.you;
        state.role = data.you && data.you.role === "admin" ? "admin" : "member";
        state.mutedUntil = Number(data.you && data.you.mutedUntil) || 0;
        if (data.you && data.you.token) saveToken(data.you.token);
        if (data.you && data.you.name && data.you.name !== state.name) saveName(data.you.name);
        state.bans = Array.isArray(data.bans) ? data.bans : [];
        state.announcements = Array.isArray(data.announcements) ? data.announcements : [];
        state.users = Array.isArray(data.users) ? data.users : [];
        state.connected = true;
        state.retry = 0;
        state.pendingPassword = "";
        renderHistory(Array.isArray(data.history) ? data.history : []);
        renderAnnouncements();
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
          if (state.voice.stream) applyLocalTrack();
        }
        break;
      }
      case "users": {
        state.users = Array.isArray(data.users) ? data.users : [];
        const self = state.me ? state.users.find(user => user.id === state.me.id) : null;
        if (self) {
          state.role = self.role === "admin" ? "admin" : "member";
          const until = Number(self.timeoutUntil) || 0;
          if (until !== state.mutedUntil) {
            state.mutedUntil = until;
            if (!isTimedOut() && until === 0) notify("You can talk again.", false);
          }
        }
        if (isTimedOut() && state.voice.on) leaveVoice(false);
        renderMembers();
        renderVoiceStage();
        renderVoiceCard();
        renderIdentity();
        renderBans();
        renderMuteState();
        syncPeers();
        updateMini();
        break;
      }
      case "chat": {
        if (!data.msg) return;
        appendMessage(data.msg);
        if (state.view !== "global" || state.minimized || overlay.classList.contains("hidden")) {
          state.unread = Math.min(99, state.unread + 1);
          updateMini();
        }
        break;
      }
      case "announcement": {
        if (!data.msg) return;
        state.announcements.push(data.msg);
        if (state.announcements.length > 30) state.announcements = state.announcements.slice(-30);
        appendAnnouncement(data.msg);
        updateAnnounceDot();
        markAnnouncementsSeen();
        break;
      }
      case "bans": {
        state.bans = Array.isArray(data.bans) ? data.bans : [];
        renderBans();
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
        state.retry = 0;
        renderAll();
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
        leaveVoice(false);
        const reason = String(data.reason || "");
        dropSocket();
        state.connected = false;
        state.me = null;
        state.users = [];
        dropPeers();
        state.pendingPassword = "";
        state.retry = 0;
        renderAll();
        if (reason === "banned") {
          saveToken("");
          showScreen("You are banned", String(data.message || "You are banned from Seuss Calls."));
          setGuildStatus("");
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
    if (!state.name && !state.token) {
      showGate("");
      return;
    }
    connect();
    renderAll();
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
    els.gate.classList.remove("hidden");
    els.gateTitle.textContent = "Join Seuss Calls";
    els.gateCopy.textContent = "Pick the name people will see. Add a password to claim it as yours.";
    els.gateSubmit.textContent = "Join Seuss Calls";
    els.nameInput.value = nameOverride || state.name || "";
    els.passwordInput.value = "";
    els.gateError.hidden = !error;
    els.gateError.textContent = error || "";
    els.gateHint.textContent = "Passwords are optional. A claimed name asks for it next time.";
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
    if (name.length < NAME_MIN || name.length > NAME_MAX) {
      els.gateHint.textContent = "Use 2–24 characters.";
      els.gateHint.classList.add("calls-error-text");
      els.nameInput.focus();
      return;
    }
    if (password && password.length < PASSWORD_MIN) {
      els.gateHint.textContent = "Passwords need at least " + PASSWORD_MIN + " characters.";
      els.gateHint.classList.add("calls-error-text");
      els.passwordInput.focus();
      return;
    }
    if (password.length > PASSWORD_MAX) {
      els.gateHint.textContent = "Passwords are at most " + PASSWORD_MAX + " characters.";
      els.gateHint.classList.add("calls-error-text");
      els.passwordInput.focus();
      return;
    }
    saveName(name);
    state.pendingPassword = password;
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
    hideGate();
    if (!els.screen.classList.contains("hidden")) return;
    state.minimized = true;
    state.unread = 0;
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
    els.mini.classList.add("hidden");
    updateMini();
    if (state.view === "global") els.input.focus();
  }

  function closePanel() {
    leaveVoice(false);
    disconnect();
    hideGate();
    hideScreen();
    closeModMenu();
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
    state.role = "member";
    state.mutedUntil = 0;
    state.bans = [];
    state.announcements = [];
    state.announceSeen = 0;
    els.messages.replaceChildren();
    els.announcements.replaceChildren();
    hideScreen();
    closeModMenu();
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
      els.guildStatus.dataset.state = "busy";
      return;
    }
    const online = state.users.length;
    els.guildStatus.textContent = online === 1 ? "1 online" : online + " online";
    els.guildStatus.dataset.state = state.connected ? "ok" : "busy";
  }

  function renderIdentity() {
    const name = state.name || "Not signed in";
    els.meName.textContent = name;
    els.meAvatar.textContent = state.name ? initials(state.name) : "?";
    els.meAvatar.style.setProperty("--avatar-hue", hueFor(state.name || "?"));
    els.meRole.hidden = !isAdmin();
    const activity = state.blocked || (isTimedOut() ? "Muted by admin" : state.connected ? "Online" : state.name || state.token ? (state.retry < 3 ? "Connecting…" : "Offline") : "Offline");
    els.meState.textContent = activity;
    els.meState.dataset.state = state.connected && !isTimedOut() ? "ok" : "off";
    els.signOut.disabled = !state.name && !state.token;
    if (state.connected) setGuildStatus("");
    els.announceComposer.hidden = !isAdmin();
    els.announceLock.hidden = isAdmin();
    overlay.classList.toggle("calls-admin", isAdmin());
  }

  function renderMuteState() {
    const muted = isTimedOut();
    els.input.disabled = muted || !state.connected;
    els.input.placeholder = muted ? "Muted by an admin until " + muteLabel() : "Message #global";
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

  function renderChannel() {
    for (const button of els.channels) {
      const active = button.dataset.callsView === state.view;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    }
    const voice = state.view === "voice";
    els.chatView.hidden = state.view !== "global";
    els.announceView.hidden = state.view !== "announcements";
    els.voiceView.hidden = !voice;
    els.viewIcon.textContent = voice ? "🔊" : state.view === "announcements" ? "📢" : "#";
    els.viewTitle.textContent = voice ? "Voice" : state.view === "announcements" ? "announcements" : "global";
    els.viewTopic.textContent = voice
      ? "Voice channel — " + (state.voice.on ? "you are connected" : "join to talk")
      : state.view === "announcements"
        ? "Announcements — only admins can post here."
        : "Global chat — everyone on Seuss Calls sees this.";
    els.membersToggle.setAttribute("aria-pressed", String(!els.members.classList.contains("calls-members-hidden")));
    renderVoiceStage();
    if (state.view === "global") scrollToBottom(true);
    if (state.view === "announcements") {
      markAnnouncementsSeen();
      els.announcements.scrollTop = els.announcements.scrollHeight;
    }
  }

  function renderAll() {
    renderIdentity();
    renderChannel();
    renderMembers();
    renderVoiceStage();
    renderVoiceCard();
    renderBans();
    renderMuteState();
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

  function memberRow(user) {
    const item = document.createElement("li");
    item.className = "calls-member";
    item.dataset.voice = String(Boolean(user.voice));
    item.dataset.role = user.role === "admin" ? "admin" : "member";
    const avatar = document.createElement("span");
    avatar.className = "calls-avatar calls-avatar-sm";
    avatar.style.setProperty("--avatar-hue", hueFor(user.name));
    avatar.textContent = initials(user.name);
    const copy = document.createElement("span");
    copy.className = "calls-member-copy";
    const name = document.createElement("b");
    name.textContent = user.name;
    copy.append(name);
    if (state.me && user.id === state.me.id) {
      const you = document.createElement("small");
      you.textContent = "you";
      copy.append(you);
    } else if (user.timeoutUntil > Date.now()) {
      const muted = document.createElement("small");
      muted.textContent = "muted by admin";
      copy.append(muted);
    }
    const badges = document.createElement("span");
    badges.className = "calls-member-badges";
    if (user.role === "admin") badges.append(roleBadge());
    if (user.voice) badges.append(badge("voice", "In voice"));
    if (user.muted && user.voice) badges.append(badge("muted", "Muted"));
    if (user.timeoutUntil > Date.now()) badges.append(badge("timeout", "Muted by an admin"));
    if (isAdmin() && state.me && user.id !== state.me.id) {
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

  function roleBadge() {
    const badge = document.createElement("span");
    badge.className = "calls-role-badge";
    badge.title = "Admin";
    badge.textContent = "ADMIN";
    return badge;
  }

  function badge(kind, label) {
    const span = document.createElement("span");
    span.className = "calls-badge calls-badge-" + kind;
    span.title = label;
    span.setAttribute("aria-label", label);
    span.textContent = kind === "muted" ? "🔇" : kind === "timeout" ? "⏳" : "🔊";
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
      const admins = state.users.filter(user => user.role === "admin");
      const online = state.users.filter(user => user.role !== "admin");
      if (admins.length) memberGroup("Admin", admins);
      if (online.length) memberGroup("Online", online);
    }
    renderVoiceUsers();
    const inVoice = state.users.filter(user => user.voice).length;
    els.voiceCount.textContent = String(inVoice);
    els.voiceCount.hidden = inVoice === 0;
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
      dot.style.setProperty("--avatar-hue", hueFor(user.name));
      dot.textContent = initials(user.name);
      const name = document.createElement("span");
      name.textContent = user.name;
      row.append(dot, name);
      if (user.role === "admin") {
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
      els.voiceUsers.append(row);
    }
  }

  function renderVoiceCard() {
    const inVoice = state.users.filter(user => user.voice).length;
    els.voiceCard.hidden = !state.voice.on;
    if (!state.voice.on) return;
    els.voiceMeta.textContent = (inVoice === 1 ? "1 in channel" : inVoice + " in channel") + " · " + connectionLabel();
    els.mic.classList.toggle("active", !state.voice.muted);
    els.mic.setAttribute("aria-pressed", String(state.voice.muted));
    els.mic.textContent = state.voice.muted ? "🔇" : "🎙️";
    els.mic.title = state.voice.muted ? "Unmute microphone" : "Mute microphone";
    els.deafen.classList.toggle("active", state.voice.deafened);
    els.deafen.setAttribute("aria-pressed", String(state.voice.deafened));
    els.deafen.textContent = state.voice.deafened ? "🔇" : "🎧";
  }

  function connectionLabel() {
    if (!state.connected) return "offline";
    if (!state.voice.on) return "not connected";
    const states = [...state.voice.peers.values()].map(pc => pc.connectionState);
    if (states.includes("connected")) return "connected";
    if (states.includes("connecting") || states.includes("new")) return "connecting";
    if (states.includes("failed")) return "connection issue";
    if (state.voice.stream) return "mic live";
    return state.voice.muted ? "muted" : "listening";
  }

  function renderVoiceStage() {
    const inVoice = state.users.filter(user => user.voice);
    els.voiceCta.hidden = state.voice.on;
    els.stage.replaceChildren();
    for (const user of inVoice) {
      const self = Boolean(state.me && user.id === state.me.id);
      const tile = document.createElement("div");
      tile.className = "calls-tile" + (self ? " calls-tile-self" : "");
      tile.dataset.userId = user.id;
      const avatar = document.createElement("span");
      avatar.className = "calls-avatar calls-avatar-lg";
      avatar.style.setProperty("--avatar-hue", hueFor(user.name));
      avatar.textContent = initials(user.name);
      const name = document.createElement("b");
      name.textContent = user.name + (self ? " (you)" : "");
      const meta = document.createElement("small");
      if (!state.connected) meta.textContent = "Offline";
      else if (user.voice && user.muted) meta.textContent = "Muted";
      else if (self) meta.textContent = state.voice.stream ? "Microphone live" : "Listening";
      else if (state.voice.peers.has(user.id)) {
        const pcState = state.voice.peers.get(user.id).connectionState;
        meta.textContent = pcState === "connected" ? "Connected" : pcState === "failed" ? "Connection failed" : "Connecting…";
      } else {
        meta.textContent = state.voice.on ? "Ringing…" : "In voice";
      }
      tile.append(avatar, name, meta);
      els.stage.append(tile);
    }
    if (!inVoice.length) {
      const empty = document.createElement("p");
      empty.className = "calls-stage-empty";
      empty.textContent = "The voice channel is quiet. Join to start talking.";
      els.stage.append(empty);
    }
  }

  function renderHistory(history) {
    els.messages.replaceChildren();
    state.lastGroup = null;
    for (const message of history) appendMessage(message, true);
    scrollToBottom(true);
  }

  function appendMessage(message, quiet) {
    if (!message || typeof message.text !== "string") return;
    const time = Number(message.ts) || Date.now();
    const compact = state.lastGroup && state.lastGroup.from === message.from && time - state.lastGroup.ts < 5 * 60 * 1000;
    state.lastGroup = { from: message.from, ts: time };

    const row = document.createElement("article");
    row.className = "calls-msg" + (compact ? " calls-msg-compact" : "");
    row.dataset.messageId = message.id || "";
    row.dataset.role = message.role === "admin" ? "admin" : "member";
    row.style.setProperty("--msg-hue", hueFor(message.name));
    if (!compact) {
      const avatar = document.createElement("span");
      avatar.className = "calls-avatar calls-avatar-sm calls-msg-avatar";
      avatar.style.setProperty("--avatar-hue", hueFor(message.name));
      avatar.textContent = initials(message.name);
      const head = document.createElement("header");
      const name = document.createElement("b");
      name.textContent = message.name || "Unknown";
      head.append(name);
      if (message.role === "admin") head.append(roleBadge());
      const stamp = document.createElement("time");
      stamp.dateTime = new Date(time).toISOString();
      stamp.textContent = new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      head.append(stamp);
      row.append(avatar, head);
    }
    const text = document.createElement("p");
    text.textContent = message.text;
    if (compact) {
      const stamp = document.createElement("time");
      stamp.className = "calls-msg-hover-time";
      stamp.dateTime = new Date(time).toISOString();
      stamp.textContent = new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      row.append(stamp);
    }
    row.append(text);
    els.messages.append(row);
    if (!quiet) scrollToBottom(false);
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
    const head = document.createElement("header");
    const icon = document.createElement("span");
    icon.className = "calls-announcement-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = "📢";
    const name = document.createElement("b");
    name.textContent = message.name || "Admin";
    const badge = roleBadge();
    const stamp = document.createElement("time");
    stamp.dateTime = new Date(time).toISOString();
    stamp.textContent = new Date(time).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    head.append(icon, name, badge, stamp);
    const text = document.createElement("p");
    text.textContent = message.text;
    card.append(head, text);
    els.announcements.append(card);
    if (!quiet) els.announcements.scrollTop = els.announcements.scrollHeight;
  }

  function latestAnnouncement() {
    return state.announcements.length ? Number(state.announcements[state.announcements.length - 1].ts) || 0 : 0;
  }

  function updateAnnounceDot() {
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
    els.miniTitle.textContent = !state.connected ? "Seuss Calls" : state.voice.on ? "Voice connected" : state.view === "announcements" ? "📢 announcements" : "#global";
    const parts = [];
    if (!state.connected) {
      parts.push(state.retry >= 3 ? "Offline" : "Reconnecting…");
    } else if (state.voice.on) {
      parts.push(inVoice === 1 ? "1 in voice" : inVoice + " in voice");
      parts.push(state.voice.muted ? "muted" : state.voice.stream ? "mic live" : "listening");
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
    els.miniLeave.hidden = !state.voice.on;
    els.mini.querySelector(".calls-mini-dot").dataset.state = !state.connected ? "off" : state.voice.on ? "voice" : "ok";
  }

  /* ------------------------------------------------------------ moderation */
  function openModMenu(user, anchor) {
    els.modMenu.replaceChildren();
    const title = document.createElement("p");
    title.className = "calls-mod-title";
    title.textContent = "Moderate " + user.name;
    els.modMenu.append(title);
    const add = (label, action, danger) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "calls-mod-item" + (danger ? " calls-mod-danger" : "");
      button.textContent = label;
      button.addEventListener("click", () => moderate(user, action));
      els.modMenu.append(button);
    };
    if (user.timeoutUntil > Date.now()) add("Remove mute", "unmute");
    else add("Mute for 10 minutes", "mute");
    add("Kick (can rejoin)", "kick");
    add("Ban", "ban", true);
    els.modMenu.classList.remove("hidden");
    const rect = anchor.getBoundingClientRect();
    const width = 190;
    els.modMenu.style.left = Math.max(8, Math.min(rect.left - width + rect.width, window.innerWidth - width - 8)) + "px";
    els.modMenu.style.top = Math.min(rect.bottom + 4, window.innerHeight - 180) + "px";
  }

  function closeModMenu() {
    els.modMenu.classList.add("hidden");
  }

  function moderate(user, action) {
    if (!isAdmin()) return;
    if (action === "ban" && !window.confirm("Ban " + user.name + "? They will not be able to rejoin from this browser or account.")) return;
    if (action === "kick" && !window.confirm("Kick " + user.name + "? They can join again.")) return;
    send({ t: "moderate", action, target: user.id, minutes: 10 });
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
    const transceiver = pc.addTransceiver("audio", { direction: "sendrecv" });
    const track = state.voice.stream && state.voice.stream.getAudioTracks()[0];
    if (track) transceiver.sender.replaceTrack(track).catch(() => {});
    state.voice.peers.set(id, pc);
    state.voice.queues.set(id, []);
    pc.onicecandidate = event => {
      if (event.candidate) send({ t: "signal", to: id, data: { ice: event.candidate.toJSON() } });
    };
    pc.ontrack = event => {
      const stream = event.streams[0] || new MediaStream([event.track]);
      attachRemote(id, stream);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") state.voice.retried.delete(id);
      if (pc.connectionState === "failed") {
        notify("Voice connection failed. A TURN relay may be needed on this network.", true);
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

  async function offerTo(id) {
    if (!state.voice.on || state.voice.peers.has(id)) return;
    const pc = makePeer(id);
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
      const sender = pc.getSenders().find(item => item.track === null || item.track.kind === "audio");
      if (sender) sender.replaceTrack(track).catch(() => {});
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
    state.voice.on = true;
    state.voice.want = true;
    state.voice.muted = false;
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
    // Stop the microphone even if the voice flag was already cleared (for
    // example a late getUserMedia stream after a kick).
    if (state.voice.stream) {
      for (const track of state.voice.stream.getTracks()) track.stop();
      state.voice.stream = null;
    }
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
    state.view = ["global", "announcements", "voice"].includes(view) ? view : "global";
    if (state.view === "global") {
      state.unread = 0;
      updateMini();
    }
    if (state.view === "announcements") markAnnouncementsSeen();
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
    if (!text.trim()) return;
    if (!state.connected) {
      notify("Still connecting to Seuss Calls. Try again in a moment.", true);
      return;
    }
    if (send({ t: "chat", text })) {
      els.input.value = "";
      updateCounter();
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

  function toggleMembers() {
    const hidden = els.members.classList.toggle("calls-members-hidden");
    overlay.querySelector(".calls-app").classList.toggle("calls-members-off", hidden);
    els.membersToggle.setAttribute("aria-pressed", String(!hidden));
  }

  els.channels.forEach(button => button.addEventListener("click", () => setView(button.dataset.callsView)));
  els.composer.addEventListener("submit", sendChat);
  els.input.addEventListener("input", updateCounter);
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
  els.deafen.addEventListener("click", toggleDeafen);
  els.miniMic.addEventListener("click", toggleMic);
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
  els.membersToggle.addEventListener("click", toggleMembers);
  els.gateHint.classList.remove("calls-error-text");

  const opener = document.getElementById("callsOpen");
  if (opener) opener.addEventListener("click", openPanel);

  document.addEventListener("click", event => {
    if (els.modMenu.classList.contains("hidden")) return;
    if (els.modMenu.contains(event.target) || (event.target.closest && event.target.closest(".calls-member-menu"))) return;
    closeModMenu();
  });

  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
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
    if (!state.minimized) minimize();
  });

  state.name = storedName();
  state.token = storedToken();
  state.clientId = ensureClientId();
  state.announceSeen = storedSeen();
  renderIdentity();
  renderChannel();
  renderMembers();
  renderVoiceStage();
  renderVoiceCard();
  renderAnnouncements();
  updateAnnounceDot();
  updateCounter();
  updateAnnounceCounter();
  updateMini();
  // On a narrow screen the member list is a drawer, closed until asked for.
  const narrow = window.matchMedia("(max-width: 860px)");
  function applyMemberLayout() {
    const hide = narrow.matches;
    els.members.classList.toggle("calls-members-hidden", hide);
    overlay.querySelector(".calls-app").classList.toggle("calls-members-off", hide);
    els.membersToggle.setAttribute("aria-pressed", String(!hide));
  }
  applyMemberLayout();
  narrow.addEventListener("change", applyMemberLayout);
})();
