// Seuss Calls rooms: accounts, the Seuss Lounge plus custom servers, text and
// announcement channels, voice presence and WebRTC signaling. The Cloudflare
// Durable Object in cloudflare/arcade and the local dev server in server.mjs
// both drive this module, so rooms behave the same in production and locally.
//
// Accounts are server-side. Every name is claimed with a required password;
// only that password (or a session token the room issued on sign-in) can use it
// again. Names are unique and compared case-insensitively. The optional extra
// code at sign-in is a separate, server-checked owner access code, never the
// account password. Bans attach to the account AND to the random client id the
// browser keeps in localStorage, so reloading or picking another name in the
// same browser cannot shake a ban. There is deliberately no IP or hardware
// fingerprinting: a brand-new browser with a brand-new name is a new person as
// far as this room can tell.
//
// The module never touches a socket itself: the host passes `send` and `close`
// callbacks plus optional `saveState`, then forwards each socket message to
// handle(). That keeps Workers and Node from needing separate room logic.

// The default admin password is checked against a slow PBKDF2 hash with a fixed
// public salt, not a plain SHA-256 digest. The plain password is never shipped to
// the browser; ADMIN_PASSWORD on the Worker (or in the local env) overrides this
// default. An admin minted under a different password is demoted when it next
// joins, so rotating the password actually revokes the old role.
const ADMIN_PASSWORD_SALT = "9f2c4b6d8e0a1c3e5f7b9d2a4c6e8f01";
const ADMIN_PASSWORD_HASH = "90fd650ee8da4a1921198931deaba1689b4738be98a28342305a380269d037f8";

// The optional owner access code is supplied at sign-in and checked against a
// salted PBKDF2 hash. Set SUPERADMIN_PASSWORD on the Worker (or in the local
// environment); there is deliberately no baked-in fallback. Per-server admin
// codes are stored the same way.
const SUPERADMIN_PASSWORD_SALT = "0f38c779b4fa31d166f53e224c961d1e";

// A separate Head Dev code grants the same global powers as the owner code but
// with its own HEAD DEV identity and lifecycle. Set HEAD_DEV_CODE on the Worker
// (or in the local environment); like the owner code there is no baked-in
// fallback and the value never reaches the browser.
const HEAD_DEV_CODE_SALT = "8b6d1f24c9e7a3501d4f6b8c2a9e7350";

export const CALLS_LIMITS = Object.freeze({
  nameMin: 2,
  nameMax: 24,
  textMax: 500,
  pollQuestionMax: 120,
  pollOptionMax: 60,
  pollOptionsMin: 2,
  pollOptionsMax: 6,
  passwordMin: 6,
  passwordMax: 64,
  historyMax: 50,
  announcementsMax: 30,
  voiceMax: 8,
  chatPerWindow: 5,
  votePerWindow: 12,
  voteWindowMs: 10 * 1000,
  chatWindowMs: 4000,
  announcePerWindow: 3,
  announceWindowMs: 20000,
  signalChars: 16384,
  membersMax: 50,
  controlPerWindow: 30,
  controlWindowMs: 5000,
  accountsMax: 120,
  sessionsMax: 120,
  sessionDays: 30,
  bansMax: 60,
  authPerWindow: 6,
  authWindowMs: 60000,
  passwordLockTries: 8,
  passwordLockWindowMs: 600000,
  accessCodeTries: 5,
  accessCodeWindowMs: 600000,
  timeoutMinutes: 10,
  timeoutMaxMinutes: 1440,
  iterations: 80000,
  serversMax: 40,
  serverNameMin: 2,
  serverNameMax: 32,
  serverDescriptionMax: 240,
  serverIconMax: 8,
  serverRolesMax: 20,
  roleBadgeMax: 8,
  serverChannelsMax: 8,
  channelNameMin: 1,
  channelNameMax: 24,
  serverAdminCodeMin: 6,
  serverAdminCodeMax: 64,
  serverAdminCodeTries: 5,
  serverAdminCodeWindowMs: 600000,
  serverMembersMax: 100,
  serverInviteChars: 12,
  statusMax: 40,
  descriptionMax: 160,
  friendMax: 100,
  friendPendingMax: 50,
  dmMessagesMax: 60,
  dmThreadsMax: 120,
  displayNameMax: 24,
  avatarMax: 6000,
  // A welcome can carry eight channel histories and every online account. Cap
  // the avatars copied into that one frame so it stays a manageable size even
  // with a full room; the ordinary users broadcast that follows is its own
  // frame and keeps every avatar.
  welcomeAvatarMax: 180000,
  imageMax: 200000,
  // Chat images are stored inside the one Durable Object snapshot. Without a
  // room-wide ceiling, eight channels of fifty 200 KB images could grow the
  // snapshot past the isolate memory limit. The oldest images are expired when
  // this budget is crossed; their messages and text stay.
  imageBudget: 4000000,
  serverBackgroundMax: 280000,
  reactionEmojiMax: 12,
  reactionNamesMax: 50,
  typingWindowMs: 1500
});

const DEFAULT_SERVER_ID = "global";
const SERVER_COLOR = /^#[0-9a-f]{6}$/i;
const SERVER_ID = /^[a-z0-9][a-z0-9-]{3,47}$/;
const ROLE_ID = /^r-[a-f0-9]{8}$/;
const ROLE_STYLES = Object.freeze(["normal", "bold", "italic", "bold italic"]);
// A custom role is cosmetic, so it must never be able to imitate the badges
// that carry real powers. Names may mention these words, but the visible pill
// may not.
const RESERVED_ROLE_BADGES = new Set(["OWNER", "ADMIN", "SUPER", "HEADDEV", "HEADDEVELOPER", "MOD"]);
// Compare badge text through NFKC with formatting characters removed, so
// full-width letters, zero-width spaces, bidi controls, spacing and punctuation
// cannot smuggle a rank-looking badge past the list above.
function reservedRoleBadge(value) {
  const key = String(value ?? "")
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .toUpperCase();
  return RESERVED_ROLE_BADGES.has(key);
}
const INVITE_CODE = /^[a-f0-9]{8,24}$/i;
const CHANNEL_ID = /^[a-z0-9][a-z0-9-]{1,47}$/;
// Reactions are an allowlist, not free text: the emoji is echoed to every
// client and stored, so it must never be an arbitrary string.
const REACTIONS = Object.freeze([
  "👍", "❤️", "😂", "🎉", "👀", "🔥", "😮", "😢", "😡", "🥳", "💯", "✅"
]);
const PROFILE_COLOR = /^#[0-9a-f]{6}$/i;
// Only these raster data URLs are accepted. The client re-encodes uploads before
// sending them, so a stored value is always a small image the browser can draw.
const CHAT_IMAGE = /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/]+={0,2}$/i;
const PNG_IMAGE = /^data:image\/png;base64,[a-z0-9+/]+={0,2}$/i;

// The public lobby keeps its historical channel ids so old clients and stored
// history continue to resolve. Every custom server starts with the same three
// functional channels, plus up to a few owner-created text channels.
const DEFAULT_CHANNELS = Object.freeze([
  { id: "global", name: "global", kind: "text", topic: "Everyone in the server sees this channel." },
  { id: "announcements", name: "announcements", kind: "announcements", topic: "Server updates from admins." },
  { id: "voice", name: "Voice", kind: "voice", topic: "Talk with people in this server." }
]);
const CUSTOM_CHANNELS = Object.freeze([
  { id: "general", name: "general", kind: "text", topic: "The everyday channel for this server." },
  { id: "announcements", name: "announcements", kind: "announcements", topic: "Server updates from admins." },
  { id: "voice", name: "Voice", kind: "voice", topic: "Talk with people in this server." }
]);

function cleanServerId(value) {
  const id = String(value ?? "").toLowerCase();
  return SERVER_ID.test(id) ? id : "";
}

function cleanInvite(value) {
  const code = String(value ?? "").trim();
  return INVITE_CODE.test(code) ? code.toLowerCase() : "";
}

function cleanServerName(value) {
  const name = String(value ?? "")
    .replace(CONTROL, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, CALLS_LIMITS.serverNameMax);
  return name.length >= CALLS_LIMITS.serverNameMin ? name : "";
}

function cleanServerDescription(value) {
  return String(value ?? "")
    .replace(CONTROL, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, CALLS_LIMITS.serverDescriptionMax);
}

function cleanServerIcon(value) {
  return [...String(value ?? "")]
    .filter(character => !/\s/.test(character))
    .slice(0, CALLS_LIMITS.serverIconMax)
    .join("") || "✦";
}

function cleanServerColor(value) {
  return SERVER_COLOR.test(String(value ?? "")) ? String(value).toLowerCase() : "#5865f2";
}

function cleanChannelName(value) {
  const name = String(value ?? "")
    .replace(CONTROL, "")
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, CALLS_LIMITS.channelNameMax);
  return name.length >= CALLS_LIMITS.channelNameMin ? name : "";
}

function cleanChannelId(value) {
  const id = String(value ?? "").toLowerCase();
  return CHANNEL_ID.test(id) ? id : "";
}

function cleanServerCode(value) {
  const code = String(value ?? "").slice(0, CALLS_LIMITS.serverAdminCodeMax);
  if (code && code.length < CALLS_LIMITS.serverAdminCodeMin) return "";
  return /[\u0000-\u001f]/.test(code) ? "" : code;
}

// Control characters would let a name or message break the chat layout.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

export function cleanName(value) {
  let name = String(value ?? "")
    .replace(CONTROL, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, CALLS_LIMITS.nameMax);
  // Never keep half of a surrogate pair as an account name.
  if (/[\uD800-\uDBFF]$/.test(name)) name = name.slice(0, -1);
  return name.length >= CALLS_LIMITS.nameMin ? name : "";
}

export function cleanText(value) {
  return String(value ?? "")
    .replace(CONTROL, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, CALLS_LIMITS.textMax);
}

// Custom role pills are plain text, so the browser never interprets them as
// markup. Code points, not UTF-16 units, keep an emoji badge from being cut in
// half at the length limit.
function cleanRoleBadge(value) {
  return [...String(value ?? "")
    .replace(CONTROL, "")
    .replace(/\p{Cf}/gu, "")
    .replace(/\s+/g, " ")
    .trim()]
    .slice(0, CALLS_LIMITS.roleBadgeMax)
    .join("");
}

function cleanRoleStyle(value) {
  return ROLE_STYLES.includes(value) ? value : "normal";
}

function defaultRoleBadge(name) {
  const badge = [...String(name || "").toUpperCase()].slice(0, CALLS_LIMITS.roleBadgeMax).join("");
  return reservedRoleBadge(badge) ? "ROLE" : badge || "ROLE";
}

function newRoleBadge(value, name) {
  const explicit = cleanRoleBadge(value);
  let badge = explicit || defaultRoleBadge(name);
  if (reservedRoleBadge(badge)) {
    if (explicit) return "";
    badge = "ROLE";
  }
  return badge;
}

function publicRole(role) {
  if (!role) return null;
  return {
    id: role.id,
    name: role.name,
    color: role.color,
    badge: role.badge,
    style: role.style
  };
}

// Polls are stored with their messages. Options and the question are flattened
// so a line break cannot break the poll card, and every vote is an account key
// rather than a display name, so a rename does not duplicate or lose a vote.
function cleanPollQuestion(value) {
  return String(value ?? "")
    .replace(CONTROL, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, CALLS_LIMITS.pollQuestionMax);
}

function cleanPollOption(value) {
  return String(value ?? "")
    .replace(CONTROL, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, CALLS_LIMITS.pollOptionMax);
}

function cleanPoll(raw) {
  if (!raw || typeof raw !== "object") return null;
  const question = cleanPollQuestion(raw.question);
  const options = Array.isArray(raw.options) ? raw.options.slice(0, CALLS_LIMITS.pollOptionsMax) : [];
  const cleaned = [];
  for (const option of options) {
    const text = cleanPollOption(option && option.text);
    if (!text) continue;
    const votes = Array.isArray(option.votes)
      ? [...new Set(option.votes.filter(key => typeof key === "string" && key.length >= 2 && key.length <= 96))]
        .slice(0, CALLS_LIMITS.accountsMax)
      : [];
    cleaned.push({ id: String((option && option.id) || cleaned.length), text, votes });
  }
  if (question.length < 2 || cleaned.length < CALLS_LIMITS.pollOptionsMin) return null;
  return { question, options: cleaned, closed: raw.closed === true };
}

function rankMentions(value) {
  const found = String(value ?? "").matchAll(/(?:^|\s)@(all|owner|admin|member)\b/gi);
  return [...new Set([...found].map(match => match[1].toLowerCase()))];
}

function cleanPassword(value) {
  const password = String(value ?? "").slice(0, CALLS_LIMITS.passwordMax);
  return /[\u0000-\u001f]/.test(password) ? "" : password;
}

function cleanProfileColor(value) {
  const color = String(value ?? "").trim().toLowerCase();
  return PROFILE_COLOR.test(color) ? color : "";
}

function cleanStatus(value) {
  return String(value ?? "")
    .replace(CONTROL, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, CALLS_LIMITS.statusMax);
}

// A profile description is shown to anyone who opens the member's card, so it
// is a single clean line rather than free-form markup.
function cleanDescription(value) {
  return String(value ?? "")
    .replace(CONTROL, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, CALLS_LIMITS.descriptionMax);
}

// A private thread is keyed by the two account keys in a fixed order. Encoding
// each half keeps a name containing the separator from joining two threads.
function wellFormed(value) {
  const text = String(value ?? "");
  // A 24-code-unit cut can leave a lone surrogate. encodeURIComponent throws on
  // one, which would break every lookup for that account's thread.
  if (typeof text.toWellFormed === "function") return text.toWellFormed();
  return text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD");
}

function accountPair(left, right) {
  const pair = [wellFormed(left), wellFormed(right)].map(encodeURIComponent).sort();
  return pair[0] + "|" + pair[1];
}

function cleanDataImage(value, max, pattern = CHAT_IMAGE) {
  const raw = typeof value === "string" ? value : "";
  if (!raw || raw.length > max || !pattern.test(raw)) return "";
  return raw;
}

function cleanAvatar(value) {
  return cleanDataImage(value, CALLS_LIMITS.avatarMax);
}

function cleanChatImage(value) {
  return cleanDataImage(value, CALLS_LIMITS.imageMax);
}

function cleanServerBackground(value) {
  return cleanDataImage(value, CALLS_LIMITS.serverBackgroundMax, PNG_IMAGE);
}

function cleanReactions(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const entry of raw) {
    if (!entry || typeof entry.emoji !== "string" || !REACTIONS.includes(entry.emoji)) continue;
    const names = Array.isArray(entry.names)
      ? [...new Set(entry.names.filter(name =>
        typeof name === "string" && name.length >= CALLS_LIMITS.nameMin && name.length <= CALLS_LIMITS.nameMax
      ))].slice(0, CALLS_LIMITS.reactionNamesMax)
      : [];
    if (names.length) out.push({ emoji: entry.emoji, names });
    if (out.length >= CALLS_LIMITS.reactionEmojiMax) break;
  }
  return out;
}

function cleanClientId(value) {
  const id = String(value ?? "");
  return /^[A-Za-z0-9_-]{8,64}$/.test(id) ? id : "";
}

function newId() {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : Math.random().toString(16).slice(2) + Date.now().toString(16);
}

function toHex(buffer) {
  return [...new Uint8Array(buffer)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function randomHex(bytes) {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return toHex(buffer.buffer);
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

async function pbkdf2Hex(password, saltHex, iterations) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: hexToBytes(saltHex), iterations, hash: "SHA-256" },
    key,
    256
  );
  return toHex(bits);
}

// Comparing digests in constant time keeps a wrong password from leaking how
// many leading characters it got right through timing.
function timingSafeEqualHex(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

async function verifyPassword(password, account) {
  if (!account || !account.hash || !account.salt) return false;
  const iterations = Math.min(200000, Math.max(10000, Number(account.iterations) || CALLS_LIMITS.iterations));
  const hash = await pbkdf2Hex(password, account.salt, iterations);
  return timingSafeEqualHex(hash, account.hash);
}

function cleanHistory(list, max) {
  if (!Array.isArray(list)) return [];
  return list
    .filter(message => message && typeof message.text === "string" && typeof message.name === "string")
    .slice(-max)
    .map(message => ({
      id: String(message.id || newId()),
      from: String(message.from || ""),
      name: String(message.name).slice(0, CALLS_LIMITS.nameMax),
      displayName: String(message.displayName || message.name).slice(0, CALLS_LIMITS.nameMax),
      role: message.role === "admin" ? "admin" : "member",
      headDev: message.headDev === true,
      roleId: typeof message.roleId === "string" && ROLE_ID.test(message.roleId) ? message.roleId : "",
      text: message.deleted === true ? "" : String(message.text).slice(0, CALLS_LIMITS.textMax),
      image: message.deleted === true ? "" : cleanChatImage(message.image),
      imageEvicted: message.deleted !== true && message.imageEvicted === true,
      mention: message.deleted === true ? "" : (["all", "owner", "admin", "member"].includes(message.mention) ? message.mention : ""),
      mentions: message.deleted === true
        ? []
        : (Array.isArray(message.mentions)
          ? [...new Set(message.mentions.filter(rank => ["all", "owner", "admin", "member"].includes(rank)))]
          : (["all", "owner", "admin", "member"].includes(message.mention) ? [message.mention] : [])),
      ts: Number(message.ts) || Date.now(),
      editedAt: Number(message.editedAt) || 0,
      deleted: message.deleted === true,
      deletedBy: message.deleted === true ? String(message.deletedBy || "").slice(0, CALLS_LIMITS.nameMax) : "",
      reactions: message.deleted === true ? [] : cleanReactions(message.reactions),
      poll: message.deleted === true ? null : cleanPoll(message.poll)
    }));
}

// Welcome payloads strip image bytes and carry a flag instead; the client asks
// for one image only when its channel is opened. Live chat frames still carry
// the image so the sender and everyone in the room see it immediately.
function pollTransport(poll, viewerKey) {
  if (!poll) return null;
  return {
    question: poll.question,
    closed: Boolean(poll.closed),
    total: poll.options.reduce((sum, option) => sum + option.votes.length, 0),
    options: poll.options.map(option => ({
      id: option.id,
      text: option.text,
      count: option.votes.length,
      voted: Boolean(viewerKey && option.votes.includes(viewerKey))
    }))
  };
}

function historyTransportMessage(message, viewerKey) {
  if (!message) return message;
  let copy = message;
  if (message.poll) copy = { ...copy, poll: pollTransport(message.poll, viewerKey) };
  if (message.image) copy = { ...copy, hasImage: true };
  if (copy !== message) delete copy.image;
  return copy;
}

export class CallsRoom {
  constructor({ send = () => {}, close = null, saveState = null, state = null, adminPassword = "", superadminPassword = "", headDevCode = "", isOpen = null } = {}) {
    this.send = send;
    this.close = close;
    this.saveState = saveState;
    this.isOpen = isOpen;
    this.adminHashPromise = adminPassword
      ? pbkdf2Hex(String(adminPassword), ADMIN_PASSWORD_SALT, CALLS_LIMITS.iterations)
      : Promise.resolve(ADMIN_PASSWORD_HASH);
    this.superadminConfigured = Boolean(superadminPassword);
    this.superadminHashPromise = superadminPassword
      ? pbkdf2Hex(String(superadminPassword), SUPERADMIN_PASSWORD_SALT, CALLS_LIMITS.iterations)
      : Promise.resolve("");
    this.headDevConfigured = Boolean(headDevCode);
    this.headDevHashPromise = headDevCode
      ? pbkdf2Hex(String(headDevCode), HEAD_DEV_CODE_SALT, CALLS_LIMITS.iterations)
      : Promise.resolve("");

    this.members = new Map();
    this.authTimes = new Map();
    this.clientAuth = new Map();
    this.passwordFailures = new Map();
    this.accessCodeFailures = new Map();
    this.adminCodeFailures = new Map();
    this.departed = new Set();
    this.history = [];
    this.announcements = [];
    // Null-prototype tables: a username such as "__proto__" or "constructor"
    // is just a key here and can never reach Object.prototype.
    this.accounts = Object.create(null);
    this.sessions = Object.create(null);
    // Private conversations live beside the accounts, one thread per pair, so a
    // thread can be loaded when either member opens it.
    this.threads = Object.create(null);
    this.bans = [];
    this.clientBans = Object.create(null);
    // Custom servers live alongside the original public lobby. Accounts are
    // global; membership, roles, bans and history are per server.
    this.servers = Object.create(null);
    this.defaultServer = {
      id: DEFAULT_SERVER_ID,
      name: "Seuss Lounge",
      icon: "✦",
      color: "#5865f2",
      description: "The public lobby for everyone on Seuss Calls.",
      background: "",
      visibility: "public",
      ownerKey: "",
      createdAt: 0,
      updatedAt: 0,
      inviteCode: "",
      adminCodeHash: "",
      adminCodeSalt: "",
      adminCodeIterations: CALLS_LIMITS.iterations,
      channels: DEFAULT_CHANNELS.map(channel => ({ ...channel })),
      members: Object.create(null),
      bans: [],
      timeouts: Object.create(null),
      histories: Object.create(null)
    };
    this.saveChain = Promise.resolve();
    this.imageBudget = CALLS_LIMITS.imageBudget;
    this.restore(state);
  }

  /* --------------------------------------------------------------- storage */
  restore(state) {
    if (!state || typeof state !== "object") return;
    this.history = cleanHistory(state.history, CALLS_LIMITS.historyMax);
    this.announcements = cleanHistory(state.announcements, CALLS_LIMITS.announcementsMax);

    for (const [key, value] of Object.entries(state.accounts || {})) {
      if (!value || typeof value !== "object") continue;
      const name = cleanName(value.name);
      if (!name || name.toLocaleLowerCase() !== key) continue;
      const hash = typeof value.hash === "string" ? value.hash : "";
      const salt = typeof value.salt === "string" ? value.salt : "";
      if (hash && (!/^[a-f0-9]{64}$/.test(hash) || !/^[a-f0-9]{32}$/.test(salt))) continue;
      this.accounts[key] = {
        key,
        name,
        displayName: cleanName(value.displayName) || name,
        avatar: cleanAvatar(value.avatar),
        salt: salt || randomHex(16),
        iterations: Math.min(200000, Math.max(10000, Number(value.iterations) || CALLS_LIMITS.iterations)),
        hash,
        role: value.role === "admin" ? "admin" : "member",
        superadmin: value.superadmin === true,
        headDev: value.headDev === true,
        // Accounts promoted by the old baked-in code have no valid epoch until
        // they present the configured access code again.
        superadminEpoch: typeof value.superadminEpoch === "string" ? value.superadminEpoch : "",
        headDevEpoch: typeof value.headDevEpoch === "string" ? value.headDevEpoch : "",
        adminEpoch: typeof value.adminEpoch === "string" ? value.adminEpoch : "",
        createdAt: Number(value.createdAt) || Date.now(),
        lastSeenAt: Number(value.lastSeenAt) || Number(value.createdAt) || Date.now(),
        claimedAt: Number(value.claimedAt) || 0,
        timeoutUntil: Math.max(0, Number(value.timeoutUntil) || 0),
        color: cleanProfileColor(value.color),
        status: cleanStatus(value.status),
        description: cleanDescription(value.description),
        friends: Array.isArray(value.friends) ? value.friends.filter(key => typeof key === "string") : [],
        friendIn: Array.isArray(value.friendIn) ? value.friendIn.filter(key => typeof key === "string") : [],
        friendOut: Array.isArray(value.friendOut) ? value.friendOut.filter(key => typeof key === "string") : [],
        claiming: false,
        banned: value.banned && typeof value.banned === "object" ? { at: Number(value.banned.at) || Date.now(), by: String(value.banned.by || "") } : null
      };
    }

    for (const [token, session] of Object.entries(state.sessions || {})) {
      if (!session || typeof session.key !== "string" || !this.accounts[session.key]) continue;
      this.sessions[token] = { key: session.key, at: Number(session.at) || Date.now() };
    }

    this.restoreServers(state.servers);
    this.restoreSocial(state);
    this.restoreThreads(state.threads);

    this.bans = (Array.isArray(state.bans) ? state.bans : [])
      .filter(entry => entry && typeof entry.key === "string" && this.accounts[entry.key])
      .map(entry => ({
        key: entry.key,
        name: String(entry.name || this.accounts[entry.key].name).slice(0, CALLS_LIMITS.nameMax),
        clientId: cleanClientId(entry.clientId),
        at: Number(entry.at) || Date.now(),
        by: String(entry.by || "").slice(0, CALLS_LIMITS.nameMax)
      }))
      .slice(0, CALLS_LIMITS.bansMax);

    for (const [clientId, entry] of Object.entries(state.clientBans || {})) {
      if (!cleanClientId(clientId) || !entry || typeof entry !== "object") continue;
      this.clientBans[clientId] = { at: Number(entry.at) || Date.now(), name: String(entry.name || "").slice(0, CALLS_LIMITS.nameMax) };
    }

    // A browser ban must belong to a ban list entry. Leftovers from an older
    // capped list would ban a browser with no way for an admin to lift it.
    const listedClients = new Set(this.bans.map(entry => entry.clientId).filter(Boolean));
    for (const clientId of Object.keys(this.clientBans)) {
      if (!listedClients.has(clientId)) delete this.clientBans[clientId];
    }
    // The ban list is the source of truth. An account marked banned with no
    // list entry (from an older capped list) could never be unbanned, so fix it.
    const listedKeys = new Set(this.bans.map(entry => entry.key));
    for (const account of Object.values(this.accounts)) {
      if (account.banned && !listedKeys.has(account.key)) account.banned = null;
    }

    this.trimImageBudget();
    this.prune();
  }

  // Permanently stored chat images share one room-wide byte budget. Evicting
  // the oldest image bytes keeps a busy server from pushing the snapshot past
  // the Durable Object memory limit. The message stays, with a marker the
  // client renders as an expired-image note.
  trimImageBudget() {
    // Group images by server so a smaller quiet server is not starved by a busy
    // public room. When the room as a whole is over budget, trim the server
    // holding the most image bytes first, oldest image first.
    const groups = new Map();
    const add = (id, history) => {
      if (!Array.isArray(history)) return;
      let group = groups.get(id);
      if (!group) groups.set(id, group = []);
      for (const message of history) {
        if (message && !message.deleted && message.image) group.push(message);
      }
    };
    add(DEFAULT_SERVER_ID, this.history);
    for (const server of Object.values(this.servers)) {
      for (const history of Object.values(server.histories || {})) add(server.id, history);
    }
    let total = 0;
    for (const group of groups.values()) {
      group.sort((left, right) => (Number(left.ts) || 0) - (Number(right.ts) || 0));
      for (const message of group) total += message.image.length;
    }
    if (total <= this.imageBudget) return 0;
    let evicted = 0;
    while (total > this.imageBudget) {
      let largest = null;
      let largestTotal = 0;
      for (const group of groups.values()) {
        const bytes = group.reduce((sum, message) => sum + message.image.length, 0);
        if (bytes > largestTotal) {
          largest = group;
          largestTotal = bytes;
        }
      }
      const message = largest && largest.shift();
      if (!message) break;
      total -= message.image.length;
      message.image = "";
      message.imageEvicted = true;
      evicted += 1;
    }
    return evicted;
  }

  /* ---------------------------------------------------------- social graph */
  accountByKey(rawKey) {
    const key = String(rawKey ?? "").toLocaleLowerCase();
    return key && this.accounts[key] ? this.accounts[key] : null;
  }

  person(key) {
    const account = this.accounts[key];
    if (!account) return null;
    return {
      key: account.key,
      name: account.name,
      displayName: account.displayName || account.name,
      color: account.color || "",
      status: account.status || "",
      description: account.description || ""
    };
  }

  socialFor(account) {
    if (!account) return { friends: [], incoming: [], outgoing: [] };
    const people = keys => keys.map(key => this.person(key)).filter(Boolean);
    return {
      friends: people(account.friends),
      incoming: people(account.friendIn),
      outgoing: people(account.friendOut)
    };
  }

  restoreSocial(state) {
    const raw = (state && state.accounts) || {};
    const cleanKeys = (value, self, cap) => {
      const out = [];
      for (const entry of Array.isArray(value) ? value : []) {
        if (typeof entry !== "string") continue;
        const key = entry.toLocaleLowerCase();
        if (key === self || !this.accounts[key] || out.includes(key)) continue;
        out.push(key);
        if (out.length >= cap) break;
      }
      return out;
    };
    for (const account of Object.values(this.accounts)) {
      const stored = raw[account.key] || {};
      account.friends = cleanKeys(stored.friends, account.key, CALLS_LIMITS.friendMax);
      account.friendIn = cleanKeys(stored.friendIn, account.key, CALLS_LIMITS.friendPendingMax);
      account.friendOut = cleanKeys(stored.friendOut, account.key, CALLS_LIMITS.friendPendingMax);
      account.friendIn = account.friendIn.filter(key => !account.friends.includes(key));
      account.friendOut = account.friendOut.filter(key => !account.friends.includes(key));
    }
    // A friendship and a pending request are mutual. Repair a half-written link
    // from an interrupted save instead of showing one side a stranger.
    for (const account of Object.values(this.accounts)) {
      for (const key of [...account.friends]) {
        const other = this.accounts[key];
        if (!other || other.friends.includes(account.key)) continue;
        // If the other list is full the link cannot exist on both sides, so
        // drop it here instead of leaving a friend the other side never had.
        if (other.friends.length < CALLS_LIMITS.friendMax) other.friends.push(account.key);
        else account.friends = account.friends.filter(entry => entry !== key);
      }
      for (const key of [...account.friendOut]) {
        const other = this.accounts[key];
        if (!other || other.friendIn.includes(account.key)) continue;
        if (other.friendIn.length < CALLS_LIMITS.friendPendingMax) other.friendIn.push(account.key);
        else account.friendOut = account.friendOut.filter(entry => entry !== key);
      }
    }
    // A repaired friendship can leave the same pair in a pending list on the
    // other side. Pending now means "not yet a friend", so clear those links.
    for (const account of Object.values(this.accounts)) {
      account.friendIn = account.friendIn.filter(key => !account.friends.includes(key));
      account.friendOut = account.friendOut.filter(key => !account.friends.includes(key));
    }
  }

  restoreThreads(raw) {
    this.threads = Object.create(null);
    if (!raw || typeof raw !== "object") return;
    const restored = Object.entries(raw)
      .map(([pair, thread]) => {
        const parts = pair.split("|").map(part => {
          try { return decodeURIComponent(part); } catch { return ""; }
        });
        if (parts.length !== 2 || !this.accounts[parts[0]] || !this.accounts[parts[1]]) return null;
        if (!thread || !Array.isArray(thread.messages)) return null;
        const messages = thread.messages
          .filter(message => message && typeof message.from === "string" && parts.includes(message.from) && typeof message.text === "string")
          .map(message => ({ id: String(message.id || newId()), from: message.from, text: cleanText(message.text), ts: Number(message.ts) || Date.now() }))
          .filter(message => message.text)
          .slice(-CALLS_LIMITS.dmMessagesMax);
        return [accountPair(parts[0], parts[1]), { messages, updatedAt: Number(thread.updatedAt) || Date.now() }];
      })
      .filter(Boolean)
      .sort((left, right) => right[1].updatedAt - left[1].updatedAt)
      .slice(0, CALLS_LIMITS.dmThreadsMax);
    for (const [key, thread] of restored) this.threads[key] = thread;
  }

  sendToKey(key, message) {
    for (const member of this.members.values()) {
      if (member.key === key) this.send(member.id, message);
    }
  }

  sendSocial(...keys) {
    this.persist();
    for (const key of keys) {
      const account = this.accounts[key];
      if (account) this.sendToKey(key, { t: "social", social: this.socialFor(account) });
    }
  }

  makeFriends(left, right) {
    // A friendship must exist on both sides or neither; a full list blocks it
    // before anything is written.
    const roomFor = (owner, key) => owner.friends.includes(key) || owner.friends.length < CALLS_LIMITS.friendMax;
    if (!roomFor(left, right.key) || !roomFor(right, left.key)) return false;
    for (const [owner, other] of [[left, right], [right, left]]) {
      owner.friends = owner.friends.filter(key => key !== other.key);
      owner.friendIn = owner.friendIn.filter(key => key !== other.key);
      owner.friendOut = owner.friendOut.filter(key => key !== other.key);
      if (!owner.friends.includes(other.key)) owner.friends.push(other.key);
    }
    this.sendSocial(left.key, right.key);
    const leftPerson = this.person(left.key);
    const rightPerson = this.person(right.key);
    if (rightPerson) this.sendToKey(right.key, { t: "friend", friend: leftPerson });
    if (leftPerson) this.sendToKey(left.key, { t: "friend", friend: rightPerson });
    return true;
  }

  friendRequest(member, data) {
    const me = this.accounts[member.key];
    const target = this.accountByKey(data.key);
    if (!me || !target || target.key === me.key) return;
    if (me.friends.includes(target.key)) {
      this.send(member.id, { t: "notice", message: target.name + " is already on your friends list." });
      return;
    }
    if (me.friends.length >= CALLS_LIMITS.friendMax || target.friends.length >= CALLS_LIMITS.friendMax) {
      this.send(member.id, { t: "error", message: "One of your friends lists is full." });
      return;
    }
    // Asking someone who already asked you is the same as accepting.
    if (me.friendIn.includes(target.key)) {
      if (!this.makeFriends(me, target)) this.send(member.id, { t: "error", message: "One of your friends lists is full." });
      return;
    }
    if (me.friendOut.includes(target.key)) return;
    if (me.friendOut.length >= CALLS_LIMITS.friendPendingMax || target.friendIn.length >= CALLS_LIMITS.friendPendingMax) {
      this.send(member.id, { t: "error", message: "There are too many pending friend requests." });
      return;
    }
    me.friendOut.push(target.key);
    if (!target.friendIn.includes(me.key)) target.friendIn.push(me.key);
    this.sendSocial(me.key, target.key);
    const from = this.person(me.key);
    if (from) this.sendToKey(target.key, { t: "friendRequest", from });
  }

  friendAccept(member, data) {
    const me = this.accounts[member.key];
    const from = this.accountByKey(data.key);
    if (!me || !from || !me.friendIn.includes(from.key)) return;
    if (!this.makeFriends(me, from)) this.send(member.id, { t: "error", message: "One of your friends lists is full." });
  }

  friendDecline(member, data) {
    const me = this.accounts[member.key];
    const from = this.accountByKey(data.key);
    if (!me || !from) return;
    me.friendIn = me.friendIn.filter(key => key !== from.key);
    from.friendOut = from.friendOut.filter(key => key !== me.key);
    this.sendSocial(me.key, from.key);
  }

  friendRemove(member, data) {
    const me = this.accounts[member.key];
    const other = this.accountByKey(data.key);
    if (!me || !other) return;
    me.friends = me.friends.filter(key => key !== other.key);
    other.friends = other.friends.filter(key => key !== me.key);
    this.sendSocial(me.key, other.key);
  }

  dm(member, data) {
    const me = this.accounts[member.key];
    const target = this.accountByKey(data.to);
    if (!me || !target || target.key === me.key) return;
    // A timeout that stops chat also stops private messages.
    if (!this.canSpeak(member)) return;
    const text = cleanText(data.text);
    if (!text) return;
    const now = Date.now();
    member.dmTimes = (member.dmTimes || []).filter(at => now - at < CALLS_LIMITS.chatWindowMs);
    if (member.dmTimes.length >= CALLS_LIMITS.chatPerWindow) {
      this.send(member.id, { t: "error", message: "Slow down a moment between private messages." });
      return;
    }
    member.dmTimes.push(now);
    const key = accountPair(me.key, target.key);
    let thread = this.threads[key];
    if (!thread) {
      const pairs = Object.keys(this.threads);
      if (pairs.length >= CALLS_LIMITS.dmThreadsMax) {
        // Evict the conversation that has sat untouched longest rather than
        // letting one account fill the room's table and block everyone else.
        const oldest = pairs.sort((left, right) =>
          (Number(this.threads[left].updatedAt) || 0) - (Number(this.threads[right].updatedAt) || 0))[0];
        if (oldest && oldest !== key) delete this.threads[oldest];
      }
      thread = this.threads[key] = { messages: [], updatedAt: now };
    }
    const message = { id: newId(), from: me.key, text, ts: now };
    thread.messages.push(message);
    if (thread.messages.length > CALLS_LIMITS.dmMessagesMax) thread.messages.splice(0, thread.messages.length - CALLS_LIMITS.dmMessagesMax);
    thread.updatedAt = now;
    this.persist();
    const from = this.person(me.key);
    if (from) {
      this.sendToKey(me.key, { t: "dm", key: target.key, message, from });
      this.sendToKey(target.key, { t: "dm", key: me.key, message, from });
    }
  }

  dmOpen(member, data) {
    const target = this.accountByKey(data.key);
    if (!target || target.key === member.key) return;
    const thread = this.threads[accountPair(member.key, target.key)];
    this.send(member.id, {
      t: "dmHistory",
      key: target.key,
      messages: thread ? thread.messages.map(message => ({ ...message })) : []
    });
  }

  dmInbox(member) {
    const account = this.accounts[member.key];
    if (!account) return;
    this.send(member.id, { t: "dmThreads", threads: this.dmThreadsFor(account) });
  }

  // The DM inbox for one account: every conversation it takes part in, newest
  // first, with the other person's public profile and a short last line. The
  // welcome carries it so the page can open on the conversations instead of a
  // channel. A conversation that was emptied still counts as a thread.
  dmThreadsFor(account) {
    if (!account) return [];
    const rows = [];
    for (const [pair, thread] of Object.entries(this.threads)) {
      const parts = pair.split("|").map(part => {
        try { return decodeURIComponent(part); } catch { return ""; }
      });
      if (parts.length !== 2 || !parts.includes(account.key)) continue;
      const otherKey = parts[0] === account.key ? parts[1] : parts[0];
      if (!otherKey) continue;
      const person = this.person(otherKey);
      if (!person) continue;
      const last = Array.isArray(thread.messages) && thread.messages.length
        ? thread.messages[thread.messages.length - 1]
        : null;
      rows.push({
        key: otherKey,
        person,
        at: Number(thread.updatedAt) || 0,
        last: last
          ? { text: cleanText(last.text).slice(0, 80), at: Number(last.ts) || 0, mine: last.from === account.key }
          : null
      });
    }
    return rows.sort((left, right) => right.at - left.at).slice(0, CALLS_LIMITS.dmThreadsMax);
  }

  snapshot() {
    return {
      version: 5,
      history: this.history,
      announcements: this.announcements,
      accounts: this.accounts,
      sessions: this.sessions,
      bans: this.bans,
      clientBans: this.clientBans,
      servers: this.servers,
      threads: this.threads
    };
  }

  persist() {
    if (typeof this.saveState !== "function") return;
    const payload = this.snapshot();
    this.saveChain = this.saveChain
      .then(() => this.saveState(payload))
      .catch(error => {
        // A failed write must never drop a live message; the next write retries.
        if (typeof console !== "undefined") console.error("Seuss Calls state save failed:", String(error));
      });
  }

  /* --------------------------------------------------------------- servers */
  restoreServers(raw) {
    this.servers = Object.create(null);
    if (!raw || typeof raw !== "object") return;
    for (const [rawId, value] of Object.entries(raw)) {
      if (Object.keys(this.servers).length >= CALLS_LIMITS.serversMax) break;
      const id = cleanServerId(rawId);
      if (!id || id === DEFAULT_SERVER_ID || !value || typeof value !== "object") continue;
      const name = cleanServerName(value.name);
      if (!name) continue;
      const channels = [];
      const seenChannels = new Set();
      for (const rawChannel of Array.isArray(value.channels) ? value.channels : []) {
        if (channels.length >= CALLS_LIMITS.serverChannelsMax) break;
        const channelId = cleanChannelId(rawChannel && rawChannel.id);
        const kind = rawChannel && ["text", "announcements", "voice"].includes(rawChannel.kind) ? rawChannel.kind : "text";
        if (!channelId || seenChannels.has(channelId) || (kind !== "text" && channelId !== kind)) continue;
        seenChannels.add(channelId);
        channels.push({
          id: channelId,
          name: cleanChannelName(rawChannel.name) || (kind === "voice" ? "Voice" : kind),
          kind,
          topic: String(rawChannel.topic || "").slice(0, CALLS_LIMITS.serverDescriptionMax)
        });
      }
      for (const template of CUSTOM_CHANNELS) {
        if (!seenChannels.has(template.id)) {
          channels.push({ ...template });
          seenChannels.add(template.id);
        }
      }
      if (channels.length > CALLS_LIMITS.serverChannelsMax) channels.length = CALLS_LIMITS.serverChannelsMax;

      // Roles are server-owned appearance records. Rebuild them before the
      // memberships so a stored role assignment can be checked against the
      // roles that actually survive the sanitizer.
      const roles = [];
      const seenRoleIds = new Set();
      for (const rawRole of Array.isArray(value.roles) ? value.roles : []) {
        if (roles.length >= CALLS_LIMITS.serverRolesMax) break;
        if (!rawRole || typeof rawRole !== "object") continue;
        const roleName = cleanName(rawRole.name);
        if (!roleName) continue;
        let roleId = typeof rawRole.id === "string" && ROLE_ID.test(rawRole.id) ? rawRole.id : "";
        while (!roleId || seenRoleIds.has(roleId)) roleId = "r-" + randomHex(4);
        let roleBadge = cleanRoleBadge(rawRole.badge) || defaultRoleBadge(roleName);
        if (reservedRoleBadge(roleBadge)) roleBadge = "ROLE";
        seenRoleIds.add(roleId);
        roles.push({
          id: roleId,
          name: roleName,
          color: SERVER_COLOR.test(String(rawRole.color ?? "")) ? String(rawRole.color).toLowerCase() : "#f0b232",
          badge: roleBadge,
          style: cleanRoleStyle(rawRole.style)
        });
      }

      const members = Object.create(null);
      for (const [rawKey, rawMember] of Object.entries(value.members || {})) {
        const account = this.accounts[rawKey];
        if (!account || !rawMember || typeof rawMember !== "object") continue;
        const role = rawMember.role === "owner" || rawMember.role === "admin" ? rawMember.role : "member";
        members[rawKey] = { role, joinedAt: Number(rawMember.joinedAt) || Date.now() };
        if (rawMember.source === "code" || rawMember.source === "owner") members[rawKey].source = rawMember.source;
        if (typeof rawMember.roleId === "string" && roles.some(entry => entry.id === rawMember.roleId)) {
          members[rawKey].roleId = rawMember.roleId;
        }
      }
      let ownerKey = typeof value.ownerKey === "string" && this.accounts[value.ownerKey] ? value.ownerKey : "";
      if (!ownerKey) ownerKey = Object.keys(members).find(key => members[key].role === "owner") || "";
      if (!ownerKey) continue;
      // Servers from the first pass could be owned by an unclaimed guest name,
      // which let a later guest claim that name and take the server. Hand such
      // a server to an existing claimed member, or drop it when none exists.
      if (!this.accounts[ownerKey].hash) {
        const replacement = Object.keys(members).find(key => key !== ownerKey && this.accounts[key].hash);
        if (!replacement) continue;
        delete members[ownerKey];
        ownerKey = replacement;
      }
      if (!members[ownerKey]) members[ownerKey] = { role: "owner", joinedAt: Date.now() };
      else members[ownerKey].role = "owner";

      // Roles granted by the old build's global-admin shortcut have no source;
      // only a successful admin-code claim may preserve an admin role. A
      // second owner role in stored state is never valid.
      for (const [key, member] of Object.entries(members)) {
        if (key !== ownerKey && member.role === "owner") member.role = "member";
        if (member.role === "admin" && member.source !== "code" && member.source !== "owner") member.role = "member";
        if (member.role !== "admin") delete member.source;
      }
      const rankBlocked = Object.create(null);
      for (const [key, at] of Object.entries(value.rankBlocked || {})) {
        if (members[key] && members[key].role === "member") rankBlocked[key] = Number(at) || Date.now();
      }

      const histories = Object.create(null);
      for (const channel of channels) {
        if (channel.kind !== "text") continue;
        histories[channel.id] = cleanHistory(value.histories && value.histories[channel.id], CALLS_LIMITS.historyMax);
      }
      const adminCodeHash = typeof value.adminCodeHash === "string" && /^[a-f0-9]{64}$/.test(value.adminCodeHash) ? value.adminCodeHash : "";
      const adminCodeSalt = adminCodeHash && typeof value.adminCodeSalt === "string" && /^[a-f0-9]{32}$/.test(value.adminCodeSalt) ? value.adminCodeSalt : "";
      this.servers[id] = {
        id,
        name,
        icon: cleanServerIcon(value.icon),
        color: cleanServerColor(value.color),
        description: cleanServerDescription(value.description),
        background: cleanServerBackground(value.background),
        visibility: value.visibility === "private" ? "private" : "public",
        ownerKey,
        createdAt: Number(value.createdAt) || Date.now(),
        updatedAt: Number(value.updatedAt) || Date.now(),
        inviteCode: cleanInvite(value.inviteCode) || randomHex(6),
        adminCodeHash,
        adminCodeSalt,
        adminCodeIterations: Math.min(200000, Math.max(10000, Number(value.adminCodeIterations) || CALLS_LIMITS.iterations)),
        channels,
        roles,
        members,
        rankBlocked,
        bans: (Array.isArray(value.bans) ? value.bans : [])
          .filter(entry => entry && this.accounts[entry.key])
          .slice(0, CALLS_LIMITS.bansMax)
          .map(entry => ({
            key: entry.key,
            name: String(entry.name || this.accounts[entry.key].name).slice(0, CALLS_LIMITS.nameMax),
            clientId: cleanClientId(entry.clientId),
            at: Number(entry.at) || Date.now(),
            by: String(entry.by || "").slice(0, CALLS_LIMITS.nameMax)
          })),
        clientBans: Object.create(null),
        timeouts: Object.create(null),
        histories,
        announcements: cleanHistory(value.announcements, CALLS_LIMITS.announcementsMax)
      };
      for (const [clientId, entry] of Object.entries(value.clientBans || {})) {
        if (!cleanClientId(clientId) || !entry || typeof entry !== "object") continue;
        this.servers[id].clientBans[clientId] = {
          at: Number(entry.at) || Date.now(),
          name: String(entry.name || "").slice(0, CALLS_LIMITS.nameMax)
        };
      }
      for (const [key, until] of Object.entries(value.timeouts || {})) {
        if (this.accounts[key] && Number(until) > Date.now()) this.servers[id].timeouts[key] = Number(until);
      }
      // As with the lobby, a browser ban must belong to a live ban entry; a
      // leftover from a capped or pruned list would be impossible to lift.
      const listedClients = new Set(this.servers[id].bans.map(entry => entry.clientId).filter(Boolean));
      for (const clientId of Object.keys(this.servers[id].clientBans)) {
        if (!listedClients.has(clientId)) delete this.servers[id].clientBans[clientId];
      }
    }
  }

  serverById(rawId) {
    const id = cleanServerId(rawId);
    if (id === DEFAULT_SERVER_ID) return this.defaultServer;
    return id && this.servers[id] ? this.servers[id] : null;
  }

  serverByInvite(rawCode) {
    const code = cleanInvite(rawCode);
    if (!code) return null;
    return Object.values(this.servers).find(server => server.inviteCode === code) || null;
  }

  channelsFor(server) {
    if (!server) return [];
    if (server.id === DEFAULT_SERVER_ID) return this.defaultServer.channels;
    return server.channels || [];
  }

  channelById(server, rawId) {
    return this.channelsFor(server).find(channel => channel.id === cleanChannelId(rawId)) || null;
  }

  firstTextChannel(server) {
    return this.channelsFor(server).find(channel => channel.kind === "text") || null;
  }

  historyFor(server, channelId) {
    if (!server) return [];
    if (server.id === DEFAULT_SERVER_ID) return channelId === "global" ? this.history : [];
    return (server.histories && server.histories[channelId]) || [];
  }

  announcementsFor(server) {
    return server && server.id !== DEFAULT_SERVER_ID ? (server.announcements || []) : this.announcements;
  }

  bansFor(server) {
    return server && server.id !== DEFAULT_SERVER_ID ? (server.bans || []) : this.bans;
  }

  timeoutFor(server, account) {
    if (!account) return 0;
    if (!server || server.id === DEFAULT_SERVER_ID) return account.timeoutUntil > Date.now() ? account.timeoutUntil : 0;
    const until = Number(server.timeouts && server.timeouts[account.key]) || 0;
    return until > Date.now() ? until : 0;
  }

  serverRole(server, account) {
    if (!server || !account) return "";
    if (server.id !== DEFAULT_SERVER_ID && server.ownerKey === account.key) return "owner";
    if (account.superadmin || account.role === "admin") return "admin";
    if (server.id === DEFAULT_SERVER_ID) return "member";
    const member = server.members[account.key];
    return member ? member.role : "";
  }

  isServerAdmin(server, account) {
    const role = this.serverRole(server, account);
    return role === "owner" || role === "admin";
  }

  roleById(server, rawId) {
    const id = String(rawId || "");
    if (!server || !Array.isArray(server.roles) || !ROLE_ID.test(id)) return null;
    return server.roles.find(role => role.id === id) || null;
  }

  customRoleFor(server, account) {
    if (!server || !account || server.id === DEFAULT_SERVER_ID) return null;
    const membership = server.members[account.key];
    return membership ? this.roleById(server, membership.roleId) : null;
  }

  canManageServerRoles(server, account) {
    return Boolean(server && account && server.id !== DEFAULT_SERVER_ID &&
      (server.ownerKey === account.key || account.superadmin || account.role === "admin"));
  }

  serverRoleEditor(actor) {
    const server = this.currentServer(actor);
    const account = this.accounts[actor.key];
    if (!server || server.id === DEFAULT_SERVER_ID) {
      this.send(actor.id, { t: "error", message: "Custom roles are available inside a custom server." });
      return null;
    }
    if (!this.canManageServerRoles(server, account)) {
      this.send(actor.id, { t: "error", message: "Only the server owner or a site admin can manage custom roles." });
      return null;
    }
    return { server, account };
  }

  serverMemberCount(server) {
    if (!server) return 0;
    if (server.id === DEFAULT_SERVER_ID) return [...this.members.values()].filter(member => member.serverId === DEFAULT_SERVER_ID).length;
    return Object.keys(server.members).length;
  }

  publicServer(server, account, options = {}) {
    if (!server) return null;
    const role = this.serverRole(server, account);
    const joined = Boolean(role) || server.id === DEFAULT_SERVER_ID;
    const owner = server.ownerKey && this.accounts[server.ownerKey] ? this.accounts[server.ownerKey].name : "";
    // Only owners and site admins get the account list used by the rank
    // manager. Ordinary members still receive the public server metadata.
    const managesRanks = Boolean(account && server.id !== DEFAULT_SERVER_ID &&
      (server.ownerKey === account.key || account.superadmin || account.role === "admin"));
    const rankMembers = managesRanks
      ? Object.entries(server.members)
        .map(([key, membership]) => {
          const memberAccount = this.accounts[key];
          if (!memberAccount) return null;
          return {
            key,
            name: memberAccount.name,
            displayName: memberAccount.displayName || memberAccount.name,
            role: membership.role === "owner" ? "owner" : membership.role === "admin" ? "admin" : "member",
            roleId: this.roleById(server, membership.roleId)?.id || "",
            superadmin: Boolean(memberAccount.superadmin),
            headDev: Boolean(memberAccount.headDev),
            globalAdmin: memberAccount.role === "admin"
          };
        })
        .filter(Boolean)
        .sort((left, right) => String(left.name).localeCompare(String(right.name), "en", { sensitivity: "base" }))
      : undefined;
    return {
      id: server.id,
      name: server.name,
      icon: server.icon,
      color: server.color,
      description: server.description,
      // The PNG follows the welcome in a serverUpdated frame and is included in
      // the current server's updates. Server lists carry just the flag, so one
      // background cannot be copied into every entry in the rail.
      background: options.background === true ? server.background || "" : "",
      hasBackground: Boolean(server.background),
      visibility: server.visibility,
      owner,
      createdAt: server.createdAt,
      updatedAt: server.updatedAt,
      memberCount: this.serverMemberCount(server),
      role,
      joined,
      // A room that predates custom roles does not send this flag, so the
      // client hides the editor instead of sending commands it would ignore.
      rolesSupported: true,
      roles: joined ? (Array.isArray(server.roles) ? server.roles.map(publicRole) : []) : [],
      rankMembers,
      isOwner: Boolean(server.ownerKey && account && server.ownerKey === account.key),
      superadmin: Boolean(account && account.superadmin),
      headDev: Boolean(account && account.headDev),
      adminCodeSet: Boolean(server.adminCodeHash),
      inviteCode: joined && server.id !== DEFAULT_SERVER_ID ? server.inviteCode : "",
      channels: this.channelsFor(server).map(channel => ({
        id: channel.id,
        name: channel.name,
        kind: channel.kind,
        topic: channel.topic || ""
      }))
    };
  }

  serverListFor(account) {
    const list = [this.publicServer(this.defaultServer, account)];
    for (const server of Object.values(this.servers)) {
      const role = this.serverRole(server, account);
      // Head Dev reuses the superadmin grant, so every invite-only server is
      // listed here even before the account adds it to its rail.
      if (server.visibility === "public" || role || (account && (account.superadmin || account.role === "admin"))) {
        list.push(this.publicServer(server, account));
      }
    }
    return list.sort((left, right) => {
      if (left.id === DEFAULT_SERVER_ID) return -1;
      if (right.id === DEFAULT_SERVER_ID) return 1;
      return String(left.name).localeCompare(String(right.name), "en", { sensitivity: "base" });
    });
  }

  sendServerList(member) {
    if (!member) return;
    const account = this.accounts[member.key];
    this.send(member.id, { t: "serverList", servers: this.serverListFor(account) });
  }

  broadcastServerList() {
    for (const member of this.members.values()) this.sendServerList(member);
  }

  broadcastServer(serverId, message) {
    const server = this.serverById(serverId);
    for (const member of this.members.values()) {
      if (member.serverId !== serverId) continue;
      // Role, ownership and invite fields are per account. Rebuilding the
      // payload for each recipient keeps a member from inheriting the
      // sender's owner/admin flags after a settings or channel update.
      let outgoing = message;
      if (message && message.t === "serverUpdated" && server) {
        outgoing = { ...message, server: this.publicServer(server, this.accounts[member.key], { background: true }) };
      } else if (message && message.t === "chat" && message.msg && message.msg.poll) {
        outgoing = { ...message, msg: { ...message.msg, poll: pollTransport(message.msg.poll, member.key) } };
      } else if (message && message.t === "pollUpdated" && message.poll) {
        outgoing = { ...message, poll: pollTransport(message.poll, member.key) };
      }
      this.send(member.id, outgoing);
    }
  }

  prune() {
    const cutoff = Date.now() - CALLS_LIMITS.sessionDays * 24 * 60 * 60 * 1000;
    const entries = Object.entries(this.sessions).sort((a, b) => b[1].at - a[1].at);
    this.sessions = Object.create(null);
    for (const [token, session] of entries) {
      if (session.at < cutoff) continue;
      if (Object.keys(this.sessions).length >= CALLS_LIMITS.sessionsMax) break;
      this.sessions[token] = session;
    }

    const accountKeys = Object.keys(this.accounts);
    if (accountKeys.length >= CALLS_LIMITS.accountsMax) {
      // Passwords made names permanent, so a full room must be able to reclaim
      // a dormant account for a new signup. Keep admins, banned/muted accounts
      // and anyone with a custom-server membership; reclaim the least recently
      // seen default-only member. Legacy password-less guests are removable too.
      const live = new Set([...this.members.values()].map(member => member.key));
      const removable = accountKeys
        .filter(key => {
          const account = this.accounts[key];
          return !account.banned && (Number(account.timeoutUntil) || 0) <= Date.now() &&
            account.role === "member" && !account.superadmin && !live.has(key) &&
            !this.serverModerated(key) && !this.serverMember(key);
        })
        .sort((left, right) => (Number(this.accounts[left].lastSeenAt) || Number(this.accounts[left].createdAt) || 0) -
          (Number(this.accounts[right].lastSeenAt) || Number(this.accounts[right].createdAt) || 0));
      for (const key of removable) {
        if (Object.keys(this.accounts).length < CALLS_LIMITS.accountsMax) break;
        delete this.accounts[key];
        for (const [token, session] of Object.entries(this.sessions)) {
          if (session.key === key) delete this.sessions[token];
        }
        this.removeAccountFromServers(key);
        this.forgetAccount(key);
      }
    }
  }

  // A reclaimed account must not linger as a friend, a pending request or the
  // other half of a private thread.
  forgetAccount(key) {
    for (const account of Object.values(this.accounts)) {
      if (account.key === key) continue;
      account.friends = (account.friends || []).filter(entry => entry !== key);
      account.friendIn = (account.friendIn || []).filter(entry => entry !== key);
      account.friendOut = (account.friendOut || []).filter(entry => entry !== key);
    }
    for (const pair of Object.keys(this.threads)) {
      const parts = pair.split("|").map(part => {
        try { return decodeURIComponent(part); } catch { return ""; }
      });
      if (parts.includes(key)) delete this.threads[pair];
    }
  }

  hasSession(token) {
    const key = typeof token === "string" ? token.slice(0, 96) : "";
    return Boolean(key && this.sessions[key]);
  }

  serverMember(key) {
    return Object.values(this.servers).some(server =>
      server.ownerKey === key || Boolean(server.members[key])
    );
  }

  // A server-only ban or mute is independent of the lobby account flag. Keep
  // such an account alive so pruning cannot erase moderation or let the name
  // return after the next account sweep.
  serverModerated(key) {
    return Object.values(this.servers).some(server =>
      server.bans.some(entry => entry.key === key) ||
      (Number(server.timeouts[key]) || 0) > Date.now()
    );
  }

  // A pruned account must not leave a ghost member holding a server slot, a
  // mute entry, or a ban whose account no longer exists. A legacy guest owner
  // is transferred to the earliest claimed member so the name cannot be taken
  // over; a server with no claimed member is dropped.
  removeAccountFromServers(key) {
    for (const [serverId, server] of Object.entries(this.servers)) {
      delete server.members[key];
      if (server.rankBlocked) delete server.rankBlocked[key];
      delete server.timeouts[key];
      server.bans = server.bans.filter(entry => entry.key !== key);
      const listedClients = new Set(server.bans.map(entry => entry.clientId).filter(Boolean));
      for (const clientId of Object.keys(server.clientBans)) {
        if (!listedClients.has(clientId)) delete server.clientBans[clientId];
      }
      if (server.ownerKey !== key) continue;
      const replacement = Object.keys(server.members).find(memberKey => this.accounts[memberKey] && this.accounts[memberKey].hash);
      if (!replacement) {
        delete this.servers[serverId];
        continue;
      }
      server.ownerKey = replacement;
      server.members[replacement].role = "owner";
      delete server.members[replacement].source;
      server.updatedAt = Date.now();
    }
  }

  /* ------------------------------------------------------------------ auth */
  async isAdminPassword(password) {
    const hash = await pbkdf2Hex(password, ADMIN_PASSWORD_SALT, CALLS_LIMITS.iterations);
    return timingSafeEqualHex(hash, await this.adminHashPromise);
  }

  async isSuperadminCode(code) {
    if (!this.superadminConfigured) return false;
    const hash = await pbkdf2Hex(code, SUPERADMIN_PASSWORD_SALT, CALLS_LIMITS.iterations);
    return timingSafeEqualHex(hash, await this.superadminHashPromise);
  }

  async isHeadDevCode(code) {
    if (!this.headDevConfigured) return false;
    const hash = await pbkdf2Hex(code, HEAD_DEV_CODE_SALT, CALLS_LIMITS.iterations);
    return timingSafeEqualHex(hash, await this.headDevHashPromise);
  }

  async grantSuperadmin(account) {
    account.superadmin = true;
    account.superadminEpoch = await this.superadminHashPromise;
    account.role = "admin";
    // Keep a valid admin-password epoch. If the owner code is later rotated,
    // the account should remain an admin when its password still matches the
    // current ADMIN_PASSWORD; an ordinary superadmin has no epoch to keep.
  }

  // Head Dev is a distinct code and badge over the same global permissions as
  // the owner code. It deliberately does not mint a superadmin epoch: if the
  // Head Dev code is rotated, only a separate owner-code grant should survive.
  async grantHeadDev(account) {
    account.headDev = true;
    account.headDevEpoch = await this.headDevHashPromise;
    account.superadmin = true;
    account.role = "admin";
  }

  async setPassword(account, password) {
    // A claim always starts as a member; the admin digest is what promotes it.
    account.role = "member";
    account.superadmin = false;
    account.superadminEpoch = "";
    account.salt = randomHex(16);
    account.iterations = CALLS_LIMITS.iterations;
    account.hash = await pbkdf2Hex(password, account.salt, account.iterations);
    if (await this.isAdminPassword(password)) {
      account.role = "admin";
      // The epoch lets a later admin-password change demote this account.
      account.adminEpoch = await this.adminHashPromise;
    }
  }

  deny(id, reason, message, extra = {}) {
    this.send(id, { t: "denied", reason, message, ...extra });
    if (typeof this.close === "function") this.close(id, reason);
  }

  denyBanned(id, message) {
    this.deny(id, "banned", message || "You are banned from Seuss Calls.");
  }

  addServerMember(server, account, role = "member") {
    if (!server || !account || server.id === DEFAULT_SERVER_ID) return;
    if (!server.members[account.key]) {
      server.members[account.key] = { role, joinedAt: Date.now() };
    } else if (role === "admin" && server.members[account.key].role === "member") {
      server.members[account.key].role = "admin";
    }
  }

  // Resolve a requested server, applying public/invite access and the
  // superadmin override. Returns null after sending the refusal.
  joinServerFor(id, account, payload, clientId) {
    const invite = cleanInvite(payload.invite);
    let requested = cleanServerId(payload.serverId);
    if (payload.serverId && !requested) {
      this.deny(id, "server", "That server link is not valid.");
      return null;
    }
    let server = requested ? this.serverById(requested) : null;
    if (!server && !requested && invite) server = this.serverByInvite(invite);
    if (!server) {
      if (requested || invite) {
        this.deny(id, "server", "That server does not exist or has been deleted.");
        return null;
      }
      server = this.defaultServer;
    }
    if (server.id === DEFAULT_SERVER_ID) return server;

    // The superadmin password is an owner-level override: no per-server ban,
    // invite rule or member cap may lock that account out of a server.
    const superadmin = Boolean(account && account.superadmin);
    if (!superadmin && (server.bans.some(entry => entry.key === account.key) || (clientId && server.clientBans[clientId]))) {
      this.deny(id, "banned", "You are banned from this server.", { serverId: server.id });
      return null;
    }
    let role = this.serverRole(server, account);
    if (!role) {
      const inviteMatches = invite && invite === server.inviteCode;
      if (!superadmin && server.visibility !== "public" && !inviteMatches) {
        this.deny(id, "server", "That server is invite-only. Ask a member for an invite link.", { serverId: server.id });
        return null;
      }
      if (!superadmin && Object.keys(server.members).length >= CALLS_LIMITS.serverMembersMax) {
        this.deny(id, "full", "That server has reached its member limit.", { serverId: server.id });
        return null;
      }
      this.addServerMember(server, account, "member");
      role = superadmin ? "admin" : "member";
    }
    if (account.superadmin || account.role === "admin") {
      if (role !== "owner") role = "admin";
    }
    return server;
  }

  currentServer(member) {
    return member ? this.serverById(member.serverId) : null;
  }

  async createServer(member, data) {
    const account = this.accounts[member.key];
    if (!account) return;
    if (!account.hash) {
      this.send(member.id, { t: "error", message: "Set a password for your name before creating a server." });
      return;
    }
    if (Object.keys(this.servers).length >= CALLS_LIMITS.serversMax) {
      this.send(member.id, { t: "error", message: "The server limit has been reached. Try again later." });
      return;
    }
    const name = cleanServerName(data.name);
    if (!name) {
      this.send(member.id, { t: "error", message: "Server names need 2–32 characters." });
      return;
    }
    const adminCode = cleanServerCode(data.adminCode);
    if (data.adminCode && !adminCode) {
      this.send(member.id, { t: "error", message: "Admin codes need 6–64 characters." });
      return;
    }
    let id = "";
    do { id = "s-" + randomHex(6); } while (this.servers[id]);
    const channels = CUSTOM_CHANNELS.map(channel => ({ ...channel }));
    const server = {
      id,
      name,
      icon: cleanServerIcon(data.icon),
      color: cleanServerColor(data.color),
      description: cleanServerDescription(data.description),
      background: "",
      visibility: data.visibility === "private" ? "private" : "public",
      ownerKey: account.key,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      inviteCode: randomHex(6),
      adminCodeHash: "",
      adminCodeSalt: "",
      adminCodeIterations: CALLS_LIMITS.iterations,
      channels,
      roles: [],
      members: Object.create(null),
      rankBlocked: Object.create(null),
      bans: [],
      clientBans: Object.create(null),
      timeouts: Object.create(null),
      histories: Object.create(null),
      announcements: []
    };
    for (const channel of channels) if (channel.kind === "text") server.histories[channel.id] = [];
    server.members[account.key] = { role: "owner", joinedAt: Date.now() };
    if (adminCode) {
      server.adminCodeSalt = randomHex(16);
      server.adminCodeHash = await pbkdf2Hex(adminCode, server.adminCodeSalt, CALLS_LIMITS.iterations);
    }
    this.servers[id] = server;
    this.persist();
    this.send(member.id, { t: "serverCreated", server: this.publicServer(server, account) });
    this.broadcastServerList();
  }

  updateServer(member, data) {
    const server = this.currentServer(member);
    const account = this.accounts[member.key];
    if (!server || server.id === DEFAULT_SERVER_ID || !this.isServerAdmin(server, account)) {
      this.send(member.id, { t: "error", message: "Only the owner or an admin can change this server." });
      return;
    }
    // Validate every field that can fail before assigning any of them, so a
    // rejected background cannot leave a half-saved name or visibility behind.
    let name;
    if (Object.prototype.hasOwnProperty.call(data, "name")) {
      name = cleanServerName(data.name);
      if (!name) {
        this.send(member.id, { t: "error", message: "Server names need 2–32 characters." });
        return;
      }
    }
    let background;
    if (Object.prototype.hasOwnProperty.call(data, "background")) {
      if (data.background === "") {
        background = "";
      } else {
        background = cleanServerBackground(data.background);
        if (!background) {
          this.send(member.id, { t: "error", message: "Server backgrounds must be a PNG under the size limit." });
          return;
        }
      }
    }
    if (name !== undefined) server.name = name;
    if (background !== undefined) server.background = background;
    if (Object.prototype.hasOwnProperty.call(data, "icon")) server.icon = cleanServerIcon(data.icon);
    if (Object.prototype.hasOwnProperty.call(data, "color")) server.color = cleanServerColor(data.color);
    if (Object.prototype.hasOwnProperty.call(data, "description")) server.description = cleanServerDescription(data.description);
    if (Object.prototype.hasOwnProperty.call(data, "visibility")) server.visibility = data.visibility === "private" ? "private" : "public";
    server.updatedAt = Date.now();
    this.persist();
    this.broadcastServer(server.id, { t: "serverUpdated", server: this.publicServer(server, account) });
    this.broadcastServerList();
  }

  resetServerInvite(member) {
    const server = this.currentServer(member);
    const account = this.accounts[member.key];
    if (!server || server.id === DEFAULT_SERVER_ID || !this.isServerAdmin(server, account)) {
      this.send(member.id, { t: "error", message: "Only the owner or an admin can reset this invite." });
      return;
    }
    server.inviteCode = randomHex(6);
    this.persist();
    this.broadcastServer(server.id, { t: "serverUpdated", server: this.publicServer(server, account) });
    this.send(member.id, { t: "notice", message: "A new invite code is ready." });
  }

  // Server admins created by an admin code can be revoked. The owner (or a
  // global admin) rotates or clears the code, and every code-granted admin
  // loses the role. Owner and dynamic global/superadmin access is untouched.
  demoteCodeAdmins(server) {
    const demoted = new Set();
    for (const [key, member] of Object.entries(server.members)) {
      if (member.role !== "admin" || member.source !== "code") continue;
      member.role = "member";
      delete member.source;
      demoted.add(key);
    }
    for (const live of this.members.values()) {
      if (live.serverId !== server.id || !demoted.has(live.key)) continue;
      const account = this.accounts[live.key];
      if (account && (account.superadmin || account.role === "admin")) continue;
      if (live.role === "admin") live.role = "member";
      this.send(live.id, { t: "notice", message: "Your server admin access was removed." });
    }
    return demoted.size;
  }

  async setServerAdminCode(member, data) {
    const server = this.currentServer(member);
    const account = this.accounts[member.key];
    const role = server ? this.serverRole(server, account) : "";
    if (!server || server.id === DEFAULT_SERVER_ID || (role !== "owner" && !account.superadmin && account.role !== "admin")) {
      this.send(member.id, { t: "error", message: "Only the owner or a site admin can set this code." });
      return;
    }
    if (data.code === "" || data.code == null) {
      const demoted = this.demoteCodeAdmins(server);
      server.adminCodeHash = "";
      server.adminCodeSalt = "";
      this.persist();
      this.announceUsers(server.id);
      this.broadcastServer(server.id, { t: "serverUpdated", server: this.publicServer(server, account) });
      this.send(member.id, { t: "notice", message: demoted ? "The admin code was cleared and " + demoted + " admin" + (demoted === 1 ? " was" : "s were") + " demoted." : "The server admin code was cleared." });
      return;
    }
    const code = cleanServerCode(data.code);
    if (!code) {
      this.send(member.id, { t: "error", message: "Admin codes need 6–64 characters." });
      return;
    }
    const salt = randomHex(16);
    const iterations = CALLS_LIMITS.iterations;
    const hash = await pbkdf2Hex(code, salt, iterations);
    const demoted = this.demoteCodeAdmins(server);
    server.adminCodeSalt = salt;
    server.adminCodeIterations = iterations;
    server.adminCodeHash = hash;
    server.updatedAt = Date.now();
    this.persist();
    this.announceUsers(server.id);
    this.broadcastServer(server.id, { t: "serverUpdated", server: this.publicServer(server, account) });
    this.send(member.id, { t: "notice", message: demoted ? "New admin code set; " + demoted + " old admin" + (demoted === 1 ? " was" : "s were") + " demoted." : "Admin code set. Share it only with people you trust." });
  }

  async claimServerAdmin(member, data) {
    const server = this.currentServer(member);
    const account = this.accounts[member.key];
    if (!account || !account.hash) {
      this.send(member.id, { t: "error", message: "Set a password for your name before claiming server admin." });
      return;
    }
    if (!server || server.id === DEFAULT_SERVER_ID) {
      this.send(member.id, { t: "error", message: "The public lounge has no admin code." });
      return;
    }
    if (!server.adminCodeHash) {
      this.send(member.id, { t: "error", message: "This server has no admin code." });
      return;
    }
    if (server.rankBlocked && server.rankBlocked[account.key]) {
      this.send(member.id, { t: "error", message: "The owner removed your admin rank. Ask the owner to restore it." });
      return;
    }
    const attemptKey = server.id + ":" + account.key;
    const now = Date.now();
    const failures = (this.adminCodeFailures.get(attemptKey) || [])
      .filter(at => now - at < CALLS_LIMITS.serverAdminCodeWindowMs);
    if (failures.length >= CALLS_LIMITS.serverAdminCodeTries) {
      this.send(member.id, { t: "error", message: "Too many incorrect admin codes. Try again later." });
      return;
    }
    this.adminCodeFailures.set(attemptKey, failures);
    const code = String(data.code || "").slice(0, CALLS_LIMITS.serverAdminCodeMax);
    if (!code) {
      this.send(member.id, { t: "error", message: "Enter the server admin code first." });
      return;
    }
    const hash = await pbkdf2Hex(code, server.adminCodeSalt, server.adminCodeIterations);
    if (!timingSafeEqualHex(hash, server.adminCodeHash)) {
      failures.push(Date.now());
      this.adminCodeFailures.set(attemptKey, failures);
      if (this.adminCodeFailures.size > 500) {
        for (const [key, times] of this.adminCodeFailures) {
          if (!times.some(at => Date.now() - at < CALLS_LIMITS.serverAdminCodeWindowMs)) this.adminCodeFailures.delete(key);
        }
      }
      this.send(member.id, { t: "error", message: "That admin code is not correct." });
      return;
    }
    this.adminCodeFailures.delete(attemptKey);
    if (server.members[account.key] && server.members[account.key].role !== "owner") {
      server.members[account.key].role = "admin";
      server.members[account.key].source = "code";
    }
    for (const live of this.members.values()) {
      if (live.serverId === server.id && live.key === account.key) {
        if (live.role !== "owner") live.role = "admin";
        this.send(live.id, { t: "notice", message: "You are now an admin of " + server.name + "." });
      }
    }
    this.persist();
    this.announceUsers(server.id);
    this.broadcastServer(server.id, { t: "serverUpdated", server: this.publicServer(server, account) });
    this.sendServerList(member);
  }

  createChannel(member, data) {
    const server = this.currentServer(member);
    const account = this.accounts[member.key];
    if (!server || server.id === DEFAULT_SERVER_ID || !this.isServerAdmin(server, account)) {
      this.send(member.id, { t: "error", message: "Only the owner or an admin can add channels." });
      return;
    }
    if (server.channels.length >= CALLS_LIMITS.serverChannelsMax) {
      this.send(member.id, { t: "error", message: "This server already has the maximum number of channels." });
      return;
    }
    const name = cleanChannelName(data.name);
    if (!name) {
      this.send(member.id, { t: "error", message: "Channel names need at least one letter or number." });
      return;
    }
    if (server.channels.some(channel => channel.name.toLowerCase() === name.toLowerCase())) {
      this.send(member.id, { t: "error", message: "This server already has a channel with that name." });
      return;
    }
    let id = "c-" + randomHex(4);
    while (this.channelById(server, id)) id = "c-" + randomHex(5);
    const channel = { id, name, kind: "text", topic: cleanServerDescription(data.topic) };
    server.channels.push(channel);
    server.histories[id] = [];
    server.updatedAt = Date.now();
    this.persist();
    this.broadcastServer(server.id, { t: "serverUpdated", server: this.publicServer(server, account) });
  }

  updateChannel(member, data) {
    const server = this.currentServer(member);
    const account = this.accounts[member.key];
    if (!server || server.id === DEFAULT_SERVER_ID || !this.isServerAdmin(server, account)) {
      this.send(member.id, { t: "error", message: "Only the owner or an admin can edit channels." });
      return;
    }
    const channel = this.channelById(server, data.channelId);
    if (!channel) {
      this.send(member.id, { t: "error", message: "That channel no longer exists." });
      return;
    }
    if (Object.prototype.hasOwnProperty.call(data, "name")) {
      const name = cleanChannelName(data.name);
      if (!name) {
        this.send(member.id, { t: "error", message: "Channel names need at least one letter or number." });
        return;
      }
      if (server.channels.some(item => item.id !== channel.id && item.name.toLowerCase() === name.toLowerCase())) {
        this.send(member.id, { t: "error", message: "This server already has a channel with that name." });
        return;
      }
      channel.name = name;
    }
    if (Object.prototype.hasOwnProperty.call(data, "topic")) channel.topic = cleanServerDescription(data.topic);
    server.updatedAt = Date.now();
    this.persist();
    this.broadcastServer(server.id, { t: "serverUpdated", server: this.publicServer(server, account) });
  }

  deleteChannel(member, data) {
    const server = this.currentServer(member);
    const account = this.accounts[member.key];
    if (!server || server.id === DEFAULT_SERVER_ID || !this.isServerAdmin(server, account)) {
      this.send(member.id, { t: "error", message: "Only the owner or an admin can remove channels." });
      return;
    }
    const channel = this.channelById(server, data.channelId);
    if (!channel) return;
    if (["general", "announcements", "voice"].includes(channel.id)) {
      this.send(member.id, { t: "error", message: "The three default channels cannot be removed." });
      return;
    }
    server.channels = server.channels.filter(item => item.id !== channel.id);
    delete server.histories[channel.id];
    server.updatedAt = Date.now();
    this.persist();
    this.broadcastServer(server.id, { t: "serverUpdated", server: this.publicServer(server, account) });
  }

  leaveServer(member) {
    const server = this.currentServer(member);
    const account = this.accounts[member.key];
    if (!server || server.id === DEFAULT_SERVER_ID) return;
    if (server.ownerKey === account.key) {
      this.send(member.id, { t: "error", message: "The owner cannot leave this server. Delete it from settings if you no longer want it." });
      return;
    }
    if (account.superadmin || account.role === "admin") {
      this.send(member.id, { t: "error", message: "Global admins stay in every server. Use another name to join as a regular member." });
      return;
    }
    // A leave is account-wide for this server. Every open tab for the account
    // must stop being a member, or a second tab can keep chatting after the
    // first one leaves.
    const affected = [...this.members.values()].filter(live => live.serverId === server.id && live.key === account.key);
    delete server.members[account.key];
    delete server.timeouts[account.key];
    this.persist();
    for (const live of affected) {
      this.send(live.id, { t: "serverLeft", serverId: server.id });
      this.sendServerList(live);
      this.members.delete(live.id);
    }
    this.broadcastServer(server.id, { t: "serverUpdated", server: this.publicServer(server, account) });
    this.announceUsers(server.id);
  }

  deleteServer(member) {
    const server = this.currentServer(member);
    const account = this.accounts[member.key];
    if (!server || server.id === DEFAULT_SERVER_ID || server.ownerKey !== account.key) {
      this.send(member.id, { t: "error", message: "Only the owner can delete this server." });
      return;
    }
    delete this.servers[server.id];
    this.persist();
    this.broadcastServer(server.id, { t: "serverDeleted", serverId: server.id });
    this.broadcastServerList();
  }

  // A claim invalidates every other session and live connection for that name,
  // so the person who set the password is the only one left using it.
  revokeOthers(accountKey, keepTokenRequest) {
    for (const [token, session] of Object.entries(this.sessions)) {
      if (session.key === accountKey && token !== keepTokenRequest) delete this.sessions[token];
    }
    const affectedServers = new Set();
    for (const member of [...this.members.values()]) {
      if (member.key !== accountKey) continue;
      affectedServers.add(member.serverId);
      this.members.delete(member.id);
      this.send(member.id, {
        t: "denied",
        reason: "claimed",
        message: "This username was just claimed with a password. Join again with that password."
      });
      if (typeof this.close === "function") this.close(member.id, "claimed");
    }
    for (const serverId of affectedServers) this.announceUsers(serverId);
  }

  // Never add a member for a socket that closed while PBKDF2 was running.
  socketOpen(id) {
    if (this.departed.has(id)) return false;
    if (typeof this.isOpen !== "function") return true;
    try {
      return this.isOpen(id) !== false;
    } catch {
      return true;
    }
  }

  // A kick or ban reaches every live session of the account and every tab in
  // the same browser, not just the socket the admin clicked.
  relatedMembers(target) {
    return [...this.members.values()].filter(member =>
      member.serverId === target.serverId && (
        member.id === target.id ||
        member.key === target.key ||
        (target.clientId && member.clientId === target.clientId)
      )
    );
  }

  // Called once per socket, before anything else. Never throws at the host: a
  // bad join becomes a `denied` message plus a close.
  async join(id, payload) {
    if (this.members.has(id) || this.departed.has(id)) return;
    const now = Date.now();
    const attempts = (this.authTimes.get(id) || []).filter(at => now - at < CALLS_LIMITS.authWindowMs);
    if (attempts.length >= CALLS_LIMITS.authPerWindow) {
      this.deny(id, "invalid", "Too many sign-in attempts. Wait a minute and try again.");
      return;
    }
    attempts.push(now);
    this.authTimes.set(id, attempts);

    if (this.members.size >= CALLS_LIMITS.membersMax) {
      this.deny(id, "full", "The room is full right now. Try again in a moment.");
      return;
    }

    const clientId = cleanClientId(payload.clientId);
    if (clientId && this.clientBans[clientId]) {
      this.denyBanned(id, "This browser is banned from Seuss Calls.");
      return;
    }

    const requestedToken = typeof payload.token === "string" ? payload.token.slice(0, 96) : "";
    let account = null;
    let token = "";
    if (requestedToken && this.sessions[requestedToken]) {
      account = this.accounts[this.sessions[requestedToken].key] || null;
      // Accounts created by an older guest build have no password yet. Do not
      // let an old session token keep using a name after passwords became
      // required; the owner claims it once by signing in with a password.
      if (account && !account.hash) account = null;
      if (account) token = requestedToken;
      else delete this.sessions[requestedToken];
    }

    let createdToken = false;
    let accessCodeGrant = false;
    let headDevGrant = false;
    if (!account) {
      const name = cleanName(payload.name);
      if (!name) {
        this.deny(id, "invalid", "Pick a username of 2–24 characters.");
        return;
      }
      const password = cleanPassword(payload.password);
      if (!password) {
        this.deny(id, "invalid", "A password is required. Pick a password to protect this username.", { name });
        return;
      }
      if (password.length < CALLS_LIMITS.passwordMin) {
        this.deny(id, "invalid", "Passwords need at least " + CALLS_LIMITS.passwordMin + " characters.", { name });
        return;
      }
      // Slow password guessing per browser without touching IP addresses. A
      // reconnect with a session token never comes through here.
      if (clientId && password) {
        const tries = (this.clientAuth.get(clientId) || []).filter(at => now - at < CALLS_LIMITS.authWindowMs);
        if (tries.length >= 15) {
          this.deny(id, "invalid", "Too many password attempts. Wait a minute and try again.", { name });
          return;
        }
        tries.push(now);
        this.clientAuth.set(clientId, tries);
        if (this.clientAuth.size > 400) {
          for (const [key, times] of this.clientAuth) {
            if (!times.some(at => now - at < CALLS_LIMITS.authWindowMs)) this.clientAuth.delete(key);
          }
        }
      }
      const key = name.toLocaleLowerCase();
      account = this.accounts[key] || null;
      if (account && account.banned) {
        this.denyBanned(id, "This account is banned from Seuss Calls.");
        return;
      }
      // One claim per name at a time. This reservation is synchronous, so two
      // tabs cannot both hash and overwrite each other's password/role pair.
      if (account && account.claiming) {
        this.deny(id, "invalid", "That username is being claimed right now. Try again.", { name: account.name });
        return;
      }

      if (account && account.hash) {
        const failures = (this.passwordFailures.get(key) || []).filter(at => now - at < CALLS_LIMITS.passwordLockWindowMs);
        if (failures.length >= CALLS_LIMITS.passwordLockTries) {
          this.deny(id, "password", "Too many failed password attempts. Wait a few minutes.", { name: account.name });
          return;
        }
        const ok = await verifyPassword(password, account);
        // The socket may have closed while PBKDF2 was running. Never leave a
        // ghost member behind for a connection that is already gone.
        if (!this.socketOpen(id)) return;
        if (!ok) {
          failures.push(now);
          this.passwordFailures.set(key, failures);
          if (this.passwordFailures.size > 300) {
            for (const [failedKey, times] of this.passwordFailures) {
              if (!times.some(at => now - at < CALLS_LIMITS.passwordLockWindowMs)) this.passwordFailures.delete(failedKey);
            }
          }
          this.deny(id, "password", "That password does not match this username.", { name: account.name });
          return;
        }
        this.passwordFailures.delete(key);
        if (await this.isAdminPassword(password)) {
          account.role = "admin";
          account.adminEpoch = await this.adminHashPromise;
        }
      }

      // Validate the optional owner code before allocating a new account. A
      // wrong guess must not create a claimed name that can exhaust the cap.
      const accessCode = cleanPassword(payload.accessCode);
      const codeKey = account ? account.key : key;
      if (accessCode) {
        const codeFailures = (this.accessCodeFailures.get(codeKey) || [])
          .filter(at => now - at < CALLS_LIMITS.accessCodeWindowMs);
        if (codeFailures.length >= CALLS_LIMITS.accessCodeTries) {
          this.deny(id, "invalid", "Too many extra code attempts. Wait a few minutes.", { name: account ? account.name : name });
          return;
        }
        const headDevMatch = this.headDevConfigured && (await this.isHeadDevCode(accessCode));
        if (!headDevMatch && !(await this.isSuperadminCode(accessCode))) {
          codeFailures.push(now);
          this.accessCodeFailures.set(codeKey, codeFailures);
          if (this.accessCodeFailures.size > 300) {
            for (const [failedKey, times] of this.accessCodeFailures) {
              if (!times.some(at => now - at < CALLS_LIMITS.accessCodeWindowMs)) this.accessCodeFailures.delete(failedKey);
            }
          }
          this.deny(id, "invalid", "That extra code is not valid.", { name: account ? account.name : name });
          return;
        }
        this.accessCodeFailures.delete(codeKey);
        if (headDevMatch) headDevGrant = true;
        else accessCodeGrant = true;
        if (!this.socketOpen(id)) return;
      }

      if (!account) {
        // Trim old guest names and sessions before deciding the room is full.
        this.prune();
        if (Object.keys(this.accounts).length >= CALLS_LIMITS.accountsMax) {
          this.deny(id, "full", "This room has reached its account limit.");
          return;
        }
        account = {
          key,
          name,
          salt: randomHex(16),
          iterations: CALLS_LIMITS.iterations,
          hash: "",
          role: "member",
          superadmin: false,
          createdAt: now,
          lastSeenAt: now,
          claimedAt: 0,
          timeoutUntil: 0,
          displayName: name,
          avatar: "",
          color: "",
          status: "",
          description: "",
          friends: [],
          friendIn: [],
          friendOut: [],
          claiming: false,
          banned: null
        };
        this.accounts[key] = account;
      }

      if (!account.hash && password) {
        account.claiming = true;
        try {
          await this.setPassword(account, password);
        } finally {
          account.claiming = false;
        }
        account.claimedAt = now;
        if (!this.socketOpen(id)) {
          // The claim still belongs to that password; drop every old guest
          // session and let the account sign in normally next time.
          this.revokeOthers(account.key, "");
          this.persist();
          return;
        }
        token = randomHex(24);
        createdToken = true;
        this.sessions[token] = { key: account.key, at: now };
        this.revokeOthers(account.key, token);
      }
    }

    if (!this.socketOpen(id)) {
      if (createdToken && this.sessions[token]) delete this.sessions[token];
      return;
    }
    if (account.banned) {
      this.denyBanned(id, "This account is banned from Seuss Calls.");
      return;
    }

    // The optional extra code is separate from the account password. It was
    // validated above, before a new account was allocated.
    if (headDevGrant) {
      await this.grantHeadDev(account);
      if (!this.socketOpen(id)) return;
    } else if (accessCodeGrant) {
      await this.grantSuperadmin(account);
      if (!this.socketOpen(id)) return;
    }

    // An admin role only survives while the password that minted it is still
    // current. A superadmin rotation revokes both its superadmin flag and any
    // admin role it alone minted; a real admin-password holder can sign in to
    // restore the admin role. Head Dev has its own epoch, so it survives a
    // change to the separate owner code until its own code is rotated. Both
    // checks run on the next join, including a token reconnect.
    const adminEpoch = await this.adminHashPromise;
    const superadminEpoch = await this.superadminHashPromise;
    const headDevEpoch = await this.headDevHashPromise;
    if (!this.socketOpen(id)) return;
    const keepsHeadDev = Boolean(account.headDev && this.headDevConfigured && account.headDevEpoch === headDevEpoch);
    if (account.headDev && !keepsHeadDev) {
      account.headDev = false;
      account.headDevEpoch = "";
    }
    if (keepsHeadDev) {
      account.superadmin = true;
      account.role = "admin";
    }
    if (account.superadmin && !keepsHeadDev && (!this.superadminConfigured || account.superadminEpoch !== superadminEpoch)) {
      const keepsAdmin = Boolean(account.adminEpoch && account.adminEpoch === adminEpoch);
      account.superadmin = false;
      account.superadminEpoch = "";
      account.role = keepsAdmin ? "admin" : "member";
      if (!keepsAdmin) account.adminEpoch = "";
    }
    if (account.role === "admin" && !account.superadmin && account.adminEpoch !== adminEpoch) {
      account.role = "member";
      account.adminEpoch = "";
    }
    account.lastSeenAt = now;

    if (!token) {
      token = randomHex(24);
      this.sessions[token] = { key: account.key, at: now };
    }
    const server = this.joinServerFor(id, account, payload, clientId);
    if (!server) return;
    const role = this.serverRole(server, account) || "member";
    const timeoutUntil = this.timeoutFor(server, account);
    if (server.id === DEFAULT_SERVER_ID && !timeoutUntil) account.timeoutUntil = 0;
    const member = {
      id,
      key: account.key,
      name: account.name,
      role,
      serverId: server.id,
      clientId,
      voice: false,
      muted: false,
      camera: false,
      screen: false,
      timeoutUntil,
      joined: now,
      chatTimes: [],
      announceTimes: [],
      controlTimes: []
    };
    this.members.set(id, member);
    const histories = Object.create(null);
    for (const channel of this.channelsFor(server)) {
      if (channel.kind === "text") histories[channel.id] = this.historyFor(server, channel.id).map(message => historyTransportMessage(message, member.key));
    }
    const currentChannel = this.firstTextChannel(server);
    this.send(id, {
      t: "welcome",
      you: {
        id,
        key: member.key,
        name: member.name,
        role: member.role,
        customRole: publicRole(this.customRoleFor(server, account)),
        superadmin: Boolean(account.superadmin),
        headDev: Boolean(account.headDev),
        globalAdmin: account.role === "admin",
        claimed: Boolean(account.hash),
        token,
        mutedUntil: timeoutUntil,
        serverId: server.id,
        displayName: account.displayName || account.name,
        avatar: account.avatar || "",
        color: account.color || "",
        status: account.status || "",
        description: account.description || ""
      },
      // Friends and pending requests are per account, so they travel with the
      // welcome instead of the room-wide user list.
      social: this.socialFor(account),
      // The DM inbox travels with the welcome, so the client can open on it.
      dmThreads: this.dmThreadsFor(account),
      // The PNG background travels in the serverUpdated frame immediately
      // after this welcome. Keeping it out of the welcome leaves room for the
      // histories and the online user list in the opening frame.
      server: this.publicServer(server, account),
      servers: this.serverListFor(account),
      channel: currentChannel ? currentChannel.id : "",
      histories,
      history: currentChannel ? this.historyFor(server, currentChannel.id).map(message => historyTransportMessage(message, member.key)) : [],
      announcements: this.announcementsFor(server),
      users: this.users(server.id, CALLS_LIMITS.welcomeAvatarMax),
      bans: member.role === "admin" || member.role === "owner" ? this.banEntries(server) : []
    });
    if (server.background) {
      this.send(id, { t: "serverUpdated", server: this.publicServer(server, account, { background: true }) });
    }
    this.announceUsers(server.id);
    this.persist();
  }

  /* ---------------------------------------------------------------- socket */
  async handle(id, raw) {
    let data;
    try {
      data = JSON.parse(typeof raw === "string" ? raw : String(raw));
    } catch {
      return;
    }
    if (!data || typeof data.t !== "string") return;
    if (data.t === "join") {
      await this.join(id, data);
      return;
    }
    const member = this.members.get(id);
    if (!member) return;

    // Chat has its own window; presence shares a loose one so a script cannot
    // flood every client with users broadcasts. Signaling is exempt: a mesh
    // join sends one ICE candidate per message, and dropping those would break
    // a legitimate call. Its size and voice-only rules still apply.
    if (data.t !== "chat" && data.t !== "signal") {
      const now = Date.now();
      member.controlTimes = member.controlTimes.filter(at => now - at < CALLS_LIMITS.controlWindowMs);
      if (member.controlTimes.length >= CALLS_LIMITS.controlPerWindow) return;
      member.controlTimes.push(now);
    }

    switch (data.t) {
      case "chat": return this.chat(member, data);
      case "poll": return this.createPoll(member, data);
      case "vote": return this.vote(member, data);
      case "image": return this.sendImage(member, data);
      case "edit": return this.editMessage(member, data);
      case "delete": return this.deleteMessage(member, data);
      case "announce": return this.announce(member, data.text);
      case "react": return this.react(member, data);
      case "typing": return this.typing(member, data.channel);
      case "profile": return this.setProfile(member, data);
      case "friendRequest": return this.friendRequest(member, data);
      case "friendAccept": return this.friendAccept(member, data);
      case "friendDecline": return this.friendDecline(member, data);
      case "friendRemove": return this.friendRemove(member, data);
      case "dm": return this.dm(member, data);
      case "dmOpen": return this.dmOpen(member, data);
      case "dmInbox": return this.dmInbox(member);
      case "voice": return this.voice(member, data.on === true);
      case "mute": return this.mute(member, data.muted === true);
      case "camera": return this.camera(member, data.on === true, data.screen === true, typeof data.cam === "boolean" ? data.cam : undefined);
      case "signal": return this.signal(member, data);
      case "moderate": return this.moderate(member, data);
      case "setServerRank": return this.setServerRank(member, data);
      case "createServerRole": return this.createServerRole(member, data);
      case "updateServerRole": return this.updateServerRole(member, data);
      case "deleteServerRole": return this.deleteServerRole(member, data);
      case "setMemberRole": return this.setMemberRole(member, data);
      case "createServer": return this.createServer(member, data);
      case "updateServer": return this.updateServer(member, data);
      case "resetServerInvite": return this.resetServerInvite(member);
      case "setServerAdminCode": return this.setServerAdminCode(member, data);
      case "claimServerAdmin": return this.claimServerAdmin(member, data);
      case "createChannel": return this.createChannel(member, data);
      case "updateChannel": return this.updateChannel(member, data);
      case "deleteChannel": return this.deleteChannel(member, data);
      case "leaveServer": return this.leaveServer(member);
      case "deleteServer": return this.deleteServer(member);
      case "serverList": return this.sendServerList(member);
      default: return undefined;
    }
  }

  canSpeak(member) {
    if (member.timeoutUntil <= Date.now()) return true;
    this.send(member.id, {
      t: "error",
      message: "You are muted by an admin until " + new Date(member.timeoutUntil).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + "."
    });
    return false;
  }

  chat(member, data) {
    if (!this.canSpeak(member)) return;
    const server = this.currentServer(member);
    if (!server) return;
    const channel = data.channel ? this.channelById(server, data.channel) : this.firstTextChannel(server);
    if (!channel || channel.kind !== "text") {
      this.send(member.id, { t: "error", message: "Pick a text channel before sending a message." });
      return;
    }
    const text = cleanText(data.text);
    const image = cleanChatImage(data.image);
    if (data.image && !image) {
      this.send(member.id, { t: "error", message: "That image could not be sent. Use a PNG, JPG or WebP under the size limit." });
      return;
    }
    if (!text && !image) return;
    const now = Date.now();
    member.chatTimes = member.chatTimes.filter(at => now - at < CALLS_LIMITS.chatWindowMs);
    if (member.chatTimes.length >= CALLS_LIMITS.chatPerWindow) {
      this.send(member.id, { t: "error", message: "You are sending messages too quickly. Wait a moment." });
      return;
    }
    member.chatTimes.push(now);
    const mentions = rankMentions(text);
    const message = {
      id: newId(),
      from: member.key,
      name: member.name,
      displayName: (this.accounts[member.key] && this.accounts[member.key].displayName) || member.name,
      role: member.role,
      headDev: Boolean(this.accounts[member.key] && this.accounts[member.key].headDev),
      roleId: this.roleById(server, server.members[member.key]?.roleId)?.id || "",
      channel: channel.id,
      text,
      ...(image ? { image } : {}),
      mention: mentions[0] || "",
      mentions,
      ts: now,
      reactions: []
    };
    if (server.id === DEFAULT_SERVER_ID) {
      this.history.push(message);
      if (this.history.length > CALLS_LIMITS.historyMax) this.history = this.history.slice(-CALLS_LIMITS.historyMax);
    } else {
      const history = server.histories[channel.id] || (server.histories[channel.id] = []);
      history.push(message);
      if (history.length > CALLS_LIMITS.historyMax) server.histories[channel.id] = history.slice(-CALLS_LIMITS.historyMax);
    }
    this.broadcastServer(server.id, { t: "chat", msg: message });
    this.trimImageBudget();
    this.persist();
  }

  createPoll(member, data) {
    if (!this.canSpeak(member)) return;
    const server = this.currentServer(member);
    if (!server) return;
    const channel = this.channelById(server, String(data.channel || ""));
    if (!channel || channel.kind !== "text") {
      this.send(member.id, { t: "error", message: "Polls can only be posted in a text channel." });
      return;
    }
    const question = cleanPollQuestion(data.question);
    const rawOptions = Array.isArray(data.options) ? data.options : [];
    const options = [];
    for (const raw of rawOptions.slice(0, CALLS_LIMITS.pollOptionsMax)) {
      const text = cleanPollOption(raw);
      if (!text) continue;
      if (options.some(option => option.text.toLowerCase() === text.toLowerCase())) {
        this.send(member.id, { t: "error", message: "Poll options must be different." });
        return;
      }
      options.push({ id: String(options.length), text, votes: [] });
    }
    if (question.length < 2) {
      this.send(member.id, { t: "error", message: "Poll questions need at least 2 characters." });
      return;
    }
    if (options.length < CALLS_LIMITS.pollOptionsMin) {
      this.send(member.id, { t: "error", message: "Polls need at least two options." });
      return;
    }
    const now = Date.now();
    member.chatTimes = member.chatTimes.filter(at => now - at < CALLS_LIMITS.chatWindowMs);
    if (member.chatTimes.length >= CALLS_LIMITS.chatPerWindow) {
      this.send(member.id, { t: "error", message: "You are sending messages too quickly. Wait a moment." });
      return;
    }
    member.chatTimes.push(now);
    const message = {
      id: newId(),
      from: member.key,
      name: member.name,
      displayName: (this.accounts[member.key] && this.accounts[member.key].displayName) || member.name,
      role: member.role,
      headDev: Boolean(this.accounts[member.key] && this.accounts[member.key].headDev),
      roleId: this.roleById(server, server.members[member.key]?.roleId)?.id || "",
      channel: channel.id,
      text: question,
      poll: { question, options, closed: false },
      mention: "",
      mentions: [],
      ts: now,
      reactions: []
    };
    if (server.id === DEFAULT_SERVER_ID) {
      this.history.push(message);
      if (this.history.length > CALLS_LIMITS.historyMax) this.history = this.history.slice(-CALLS_LIMITS.historyMax);
    } else {
      const history = server.histories[channel.id] || (server.histories[channel.id] = []);
      history.push(message);
      if (history.length > CALLS_LIMITS.historyMax) server.histories[channel.id] = history.slice(-CALLS_LIMITS.historyMax);
    }
    this.broadcastServer(server.id, { t: "chat", msg: message });
    this.persist();
  }

  vote(member, data) {
    if (!this.canSpeak(member)) return;
    const server = this.currentServer(member);
    if (!server) return;
    const channel = this.channelById(server, String(data.channel || ""));
    if (!channel || channel.kind !== "text") return;
    const message = this.messageById(server, channel.id, String(data.id || ""));
    if (!message || message.deleted || !message.poll) {
      this.send(member.id, { t: "error", message: "That poll is no longer available." });
      return;
    }
    if (message.poll.closed) {
      this.send(member.id, { t: "error", message: "That poll has ended." });
      return;
    }
    const option = message.poll.options.find(item => item.id === String(data.option || ""));
    if (!option) return;
    const now = Date.now();
    member.voteTimes = (Array.isArray(member.voteTimes) ? member.voteTimes : []).filter(at => now - at < CALLS_LIMITS.voteWindowMs);
    if (member.voteTimes.length >= CALLS_LIMITS.votePerWindow) {
      this.send(member.id, { t: "error", message: "You are voting too quickly. Wait a moment." });
      return;
    }
    member.voteTimes.push(now);
    const hadVote = option.votes.includes(member.key);
    for (const item of message.poll.options) {
      const at = item.votes.indexOf(member.key);
      if (at >= 0) item.votes.splice(at, 1);
    }
    // One choice per account. Clicking the selected choice again removes it.
    if (!hadVote) option.votes.push(member.key);
    this.persist();
    this.broadcastServer(server.id, {
      t: "pollUpdated",
      channel: channel.id,
      id: message.id,
      poll: message.poll
    });
  }

  // Images stay in the room's stored history but are fetched one at a time.
  // Only current members of this server can read a channel's image bytes.
  sendImage(member, data) {
    const server = this.currentServer(member);
    if (!server) return;
    const channel = this.channelById(server, String(data.channel || ""));
    if (!channel || channel.kind !== "text") return;
    const id = String(data.id || "");
    const message = this.messageById(server, channel.id, id);
    if (!message || message.deleted || !message.image) {
      // The image may have expired or been deleted after the welcome listed it.
      // Answer instead of leaving the client's lazy-load row stuck forever.
      this.send(member.id, {
        t: "imageData", channel: channel.id, id, image: "",
        missing: true, deleted: Boolean(message && message.deleted)
      });
      return;
    }
    this.send(member.id, { t: "imageData", channel: channel.id, id: message.id, image: message.image });
  }

  messageById(server, channelId, id) {
    if (!id) return null;
    // The list itself is channel-scoped, so its messages need no channel field
    // (cleanHistory does not keep one). Requiring one here made every reaction
    // on restored history silently fail.
    const list = server.id === DEFAULT_SERVER_ID
      ? this.history
      : (server.histories[channelId] || []);
    return list.find(message => message.id === id) || null;
  }

  // Authors edit their own text; nobody gets to rewrite someone else's words.
  // The edit keeps the original timestamp, id and reactions, and records when it
  // happened so every client can show Discord's "(edited)" marker.
  editMessage(member, data) {
    const server = this.currentServer(member);
    if (!server) return;
    const channel = this.channelById(server, String(data.channel || ""));
    if (!channel || channel.kind !== "text") return;
    if (!this.canSpeak(member)) return;
    const message = this.messageById(server, channel.id, String(data.id || ""));
    if (!message) {
      this.send(member.id, { t: "error", message: "That message is no longer in this channel's history." });
      return;
    }
    if (message.deleted) {
      this.send(member.id, { t: "error", message: "That message was deleted." });
      return;
    }
    if (message.poll) {
      this.send(member.id, { t: "error", message: "Poll questions cannot be edited. Delete it and start a new poll." });
      return;
    }
    if (message.from !== member.key) {
      this.send(member.id, { t: "error", message: "You can only edit your own messages." });
      return;
    }
    const text = cleanText(data.text);
    if (!text || text === message.text) return;
    const mentions = rankMentions(text);
    message.text = text;
    message.mention = mentions[0] || "";
    message.mentions = mentions;
    message.editedAt = Date.now();
    this.persist();
    this.broadcastServer(server.id, {
      t: "messageEdit",
      channel: channel.id,
      id: message.id,
      text: message.text,
      mention: message.mention,
      mentions,
      editedAt: message.editedAt
    });
  }

  // Authors delete their own messages; server admins and owners may delete any
  // message in their server. The text and reactions are wiped immediately, but
  // the row stays as a tombstone so history does not silently change shape.
  deleteMessage(member, data) {
    const server = this.currentServer(member);
    if (!server) return;
    const channel = this.channelById(server, String(data.channel || ""));
    if (!channel || channel.kind !== "text") return;
    const message = this.messageById(server, channel.id, String(data.id || ""));
    if (!message) {
      this.send(member.id, { t: "error", message: "That message is no longer in this channel's history." });
      return;
    }
    if (message.deleted) {
      this.send(member.id, { t: "error", message: "That message was deleted." });
      return;
    }
    const own = message.from === member.key;
    const canModerate = member.role === "admin" || member.role === "owner";
    if (!own && !canModerate) {
      this.send(member.id, { t: "error", message: "You can only delete your own messages." });
      return;
    }
    // A muted admin may still clean up their own messages, but not moderate
    // other people's while the timeout is running.
    if (!own && member.timeoutUntil > Date.now()) {
      this.send(member.id, { t: "error", message: "You are muted and cannot delete other people's messages right now." });
      return;
    }
    message.deleted = true;
    message.deletedBy = own ? "" : member.name;
    message.text = "";
    message.image = "";
    message.mention = "";
    message.mentions = [];
    message.reactions = [];
    message.poll = null;
    message.editedAt = 0;
    this.persist();
    this.broadcastServer(server.id, {
      t: "messageDelete",
      channel: channel.id,
      id: message.id,
      by: message.deletedBy
    });
  }

  // One reaction per person per emoji; clicking the same one removes it. Names
  // are public already, so the stored reaction list never carries account keys.
  react(member, data) {
    const server = this.currentServer(member);
    if (!server) return;
    const channel = this.channelById(server, String(data.channel || ""));
    if (!channel || channel.kind !== "text") return;
    // Muting silences reactions and typing too, not just chat.
    if (!this.canSpeak(member)) return;
    const emoji = REACTIONS.includes(data.emoji) ? data.emoji : "";
    if (!emoji) return;
    const message = this.messageById(server, channel.id, String(data.id || ""));
    if (!message || message.deleted) return;
    const reactions = cleanReactions(message.reactions);
    let entry = reactions.find(item => item.emoji === emoji);
    if (!entry) {
      if (reactions.length >= CALLS_LIMITS.reactionEmojiMax) return;
      entry = { emoji, names: [] };
      reactions.push(entry);
    }
    const at = entry.names.indexOf(member.name);
    if (at >= 0) entry.names.splice(at, 1);
    else if (entry.names.length < CALLS_LIMITS.reactionNamesMax) entry.names.push(member.name);
    else return;
    message.reactions = reactions.filter(item => item.names.length);
    this.persist();
    this.broadcastServer(server.id, {
      t: "reaction",
      channel: channel.id,
      id: message.id,
      reactions: message.reactions
    });
  }

  // Ephemeral presence only: no history, no persistence, and each member is
  // rate-limited so a script cannot flood every client.
  typing(member, rawChannel) {
    const server = this.currentServer(member);
    if (!server) return;
    const channel = this.channelById(server, String(rawChannel || ""));
    if (!channel || channel.kind !== "text") return;
    if (!this.canSpeak(member)) return;
    const now = Date.now();
    if (now - (member.typingAt || 0) < CALLS_LIMITS.typingWindowMs) return;
    member.typingAt = now;
    for (const other of this.members.values()) {
      if (other.id === member.id || other.serverId !== server.id) continue;
      const account = this.accounts[member.key];
      this.send(other.id, {
        t: "typing",
        channel: channel.id,
        name: member.name,
        displayName: (account && account.displayName) || member.name
      });
    }
  }

  setProfile(member, data) {
    const account = this.accounts[member.key];
    if (!account) return;
    // Validate every supplied field before assigning any of them. A profile
    // request with a good display name and a bad picture must not half-apply.
    let displayName = account.displayName;
    if (Object.prototype.hasOwnProperty.call(data, "displayName")) {
      displayName = cleanName(data.displayName);
      if (!displayName) {
        this.send(member.id, { t: "error", message: "Display names need 2–24 characters." });
        return;
      }
    }
    let avatar = account.avatar;
    if (Object.prototype.hasOwnProperty.call(data, "avatar")) {
      if (data.avatar === "") {
        avatar = "";
      } else {
        avatar = cleanAvatar(data.avatar);
        if (!avatar) {
          this.send(member.id, { t: "error", message: "That profile picture could not be saved. Use a small PNG, JPG or WebP image." });
          return;
        }
      }
    }
    account.displayName = displayName;
    account.avatar = avatar;
    if (Object.prototype.hasOwnProperty.call(data, "color")) account.color = cleanProfileColor(data.color);
    if (Object.prototype.hasOwnProperty.call(data, "status")) account.status = cleanStatus(data.status);
    if (Object.prototype.hasOwnProperty.call(data, "description")) account.description = cleanDescription(data.description);
    this.persist();
    this.announceUsers(member.serverId);
    this.send(member.id, {
      t: "profile",
      name: account.name,
      displayName: account.displayName || account.name,
      avatar: account.avatar || "",
      color: account.color,
      status: account.status,
      description: account.description
    });
  }

  announce(member, rawText) {
    if (member.role !== "admin" && member.role !== "owner") {
      this.send(member.id, { t: "error", message: "Only admins can post announcements." });
      return;
    }
    const server = this.currentServer(member);
    if (!server) return;
    if (!this.canSpeak(member)) return;
    const text = cleanText(rawText);
    if (!text) return;
    const now = Date.now();
    member.announceTimes = member.announceTimes.filter(at => now - at < CALLS_LIMITS.announceWindowMs);
    if (member.announceTimes.length >= CALLS_LIMITS.announcePerWindow) {
      this.send(member.id, { t: "error", message: "Announcements are limited to a few per minute." });
      return;
    }
    member.announceTimes.push(now);
    const message = {
      id: newId(),
      from: member.key,
      name: member.name,
      displayName: (this.accounts[member.key] && this.accounts[member.key].displayName) || member.name,
      role: member.role === "owner" ? "owner" : "admin",
      headDev: Boolean(this.accounts[member.key] && this.accounts[member.key].headDev),
      roleId: this.roleById(server, server.members[member.key]?.roleId)?.id || "",
      channel: "announcements",
      text,
      ts: now
    };
    if (server.id === DEFAULT_SERVER_ID) {
      this.announcements.push(message);
      if (this.announcements.length > CALLS_LIMITS.announcementsMax) {
        this.announcements = this.announcements.slice(-CALLS_LIMITS.announcementsMax);
      }
    } else {
      server.announcements.push(message);
      if (server.announcements.length > CALLS_LIMITS.announcementsMax) {
        server.announcements = server.announcements.slice(-CALLS_LIMITS.announcementsMax);
      }
    }
    this.broadcastServer(server.id, { t: "announcement", msg: message });
    this.persist();
  }

  voice(member, on) {
    if (on) {
      if (member.timeoutUntil > Date.now()) {
        this.send(member.id, { t: "error", message: "You cannot join voice while an admin has you muted." });
        this.send(member.id, { t: "voice", on: false });
        return;
      }
      if (!member.voice) {
        const inVoice = [...this.members.values()].filter(other => other.voice && other.serverId === member.serverId).length;
        if (inVoice >= CALLS_LIMITS.voiceMax) {
          this.send(member.id, {
            t: "error",
            message: "The voice channel is full (" + CALLS_LIMITS.voiceMax + " people)."
          });
          this.send(member.id, { t: "voice", on: false });
          return;
        }
      }
    }
    member.voice = on;
    if (!on) {
      member.muted = false;
      member.camera = false;
      member.screen = false;
    }
    this.announceUsers(member.serverId);
  }

  camera(member, on, screen = false, cam) {
    if (!member.voice) return;
    // `on` still means "some video is live". Old clients send no `cam`, so a
    // screen share without it keeps its historical meaning: screen only.
    const wantScreen = on === true && screen === true;
    const wantCamera = on === true && (typeof cam === "boolean" ? cam : !wantScreen);
    if (member.camera === wantCamera && member.screen === wantScreen) return;
    member.camera = wantCamera;
    member.screen = wantScreen;
    this.announceUsers(member.serverId);
  }

  mute(member, muted) {
    if (member.muted === muted) return;
    member.muted = muted;
    this.announceUsers(member.serverId);
  }

  signal(member, data) {
    const to = typeof data.to === "string" ? data.to : "";
    const target = this.members.get(to);
    if (!target || to === member.id) return;
    if (target.serverId !== member.serverId) return;
    if (!member.voice || !target.voice) return;
    let serialized;
    try {
      serialized = JSON.stringify(data.data);
    } catch {
      return;
    }
    if (typeof serialized !== "string" || serialized.length > CALLS_LIMITS.signalChars) return;
    this.send(to, { t: "signal", from: member.id, data: data.data });
  }

  /* ------------------------------------------------------------ moderation */
  // Server owners can promote a member to the server admin rank or return them
  // to member. Site admins can do the same. Server admins created by a code
  // cannot mint ranks of their own.
  setServerRank(actor, data) {
    const server = this.currentServer(actor);
    const account = this.accounts[actor.key];
    if (!account) return;
    if (!server || server.id === DEFAULT_SERVER_ID) {
      this.send(actor.id, { t: "error", message: "Ranks are available inside a custom server." });
      return;
    }
    if (!server.rankBlocked) server.rankBlocked = Object.create(null);
    const canRank = server.ownerKey === account.key || account.superadmin || account.role === "admin";
    if (!canRank) {
      this.send(actor.id, { t: "error", message: "Only the server owner or a site admin can change ranks." });
      return;
    }
    const requested = typeof data.target === "string" ? data.target : "";
    const liveTarget = this.members.get(requested);
    const liveTargetHere = liveTarget && liveTarget.serverId === server.id ? liveTarget : null;
    const targetAccount = liveTargetHere ? this.accounts[liveTargetHere.key] : this.accounts[requested];
    if (!targetAccount) {
      this.send(actor.id, { t: "error", message: "That account does not exist." });
      return;
    }
    if (targetAccount.superadmin || targetAccount.role === "admin") {
      this.send(actor.id, { t: "error", message: "Site admins keep their access in every server." });
      return;
    }
    const membership = server.members[targetAccount.key];
    if (!membership) {
      this.send(actor.id, { t: "error", message: "That account does not belong to this server." });
      return;
    }
    if (server.ownerKey === targetAccount.key || membership.role === "owner") {
      this.send(actor.id, { t: "error", message: "The server owner cannot be demoted." });
      return;
    }
    const targetName = targetAccount.name;
    const role = data.role === "admin" ? "admin" : "member";
    if (membership.role === role) {
      this.send(actor.id, { t: "notice", message: targetName + " already has the " + role + " rank." });
      return;
    }
    const previousRole = membership.role;
    membership.role = role;
    if (role === "admin") {
      membership.source = "owner";
      delete server.rankBlocked[targetAccount.key];
    } else {
      delete membership.source;
      if (previousRole === "admin") server.rankBlocked[targetAccount.key] = Date.now();
    }
    const affected = [...this.members.values()].filter(live => live.serverId === server.id && live.key === targetAccount.key);
    for (const live of affected) {
      live.role = role;
      this.send(live.id, {
        t: "moderated",
        action: "rank",
        role,
        by: actor.name,
        message: role === "admin" ? "You are now a server admin." : "Your server admin rank was removed."
      });
      this.sendServerList(live);
    }
    this.announceUsers(server.id);
    this.persist();
    // Refresh the owner/site-admin settings list and every open rank view.
    this.broadcastServer(server.id, { t: "serverUpdated", server: this.publicServer(server, account) });
    this.send(actor.id, { t: "notice", message: targetName + (role === "admin" ? " is now a server admin." : " is now a member.") });
  }

  finishRoleChange(server, actor, message) {
    server.updatedAt = Date.now();
    this.persist();
    this.broadcastServer(server.id, { t: "serverUpdated", server: this.publicServer(server, this.accounts[actor.key]) });
    this.announceUsers(server.id);
    this.send(actor.id, { t: "notice", message });
  }

  createServerRole(actor, data) {
    const editor = this.serverRoleEditor(actor);
    if (!editor) return;
    const { server } = editor;
    if (server.roles.length >= CALLS_LIMITS.serverRolesMax) {
      this.send(actor.id, { t: "error", message: "This server already has the maximum number of custom roles." });
      return;
    }
    const name = cleanName(data.name);
    if (!name) {
      this.send(actor.id, { t: "error", message: "Role names need 2–24 characters." });
      return;
    }
    if (server.roles.some(role => role.name.toLowerCase() === name.toLowerCase())) {
      this.send(actor.id, { t: "error", message: "A role with that name already exists." });
      return;
    }
    const badge = newRoleBadge(data.badge, name);
    if (!badge) {
      this.send(actor.id, { t: "error", message: "That badge is reserved for a real rank. Pick another one." });
      return;
    }
    const color = data.color ? String(data.color).toLowerCase() : "#f0b232";
    if (!SERVER_COLOR.test(color)) {
      this.send(actor.id, { t: "error", message: "Pick a six-digit colour for this role." });
      return;
    }
    let id = "";
    do { id = "r-" + randomHex(4); } while (server.roles.some(role => role.id === id));
    server.roles.push({
      id,
      name,
      color,
      badge,
      style: cleanRoleStyle(data.style)
    });
    this.finishRoleChange(server, actor, "Created the " + name + " role.");
  }

  updateServerRole(actor, data) {
    const editor = this.serverRoleEditor(actor);
    if (!editor) return;
    const { server } = editor;
    const role = this.roleById(server, data.id);
    if (!role) {
      this.send(actor.id, { t: "error", message: "That custom role no longer exists." });
      return;
    }
    const name = cleanName(data.name);
    if (!name) {
      this.send(actor.id, { t: "error", message: "Role names need 2–24 characters." });
      return;
    }
    if (server.roles.some(entry => entry.id !== role.id && entry.name.toLowerCase() === name.toLowerCase())) {
      this.send(actor.id, { t: "error", message: "A role with that name already exists." });
      return;
    }
    const badge = newRoleBadge(data.badge, name);
    if (!badge) {
      this.send(actor.id, { t: "error", message: "That badge is reserved for a real rank. Pick another one." });
      return;
    }
    const color = data.color ? String(data.color).toLowerCase() : role.color;
    if (!SERVER_COLOR.test(color)) {
      this.send(actor.id, { t: "error", message: "Pick a six-digit colour for this role." });
      return;
    }
    role.name = name;
    role.badge = badge;
    role.color = color;
    role.style = cleanRoleStyle(data.style);
    this.finishRoleChange(server, actor, "Saved the " + name + " role.");
  }

  deleteServerRole(actor, data) {
    const editor = this.serverRoleEditor(actor);
    if (!editor) return;
    const { server } = editor;
    const role = this.roleById(server, data.id);
    if (!role) {
      this.send(actor.id, { t: "error", message: "That custom role no longer exists." });
      return;
    }
    server.roles = server.roles.filter(entry => entry.id !== role.id);
    for (const membership of Object.values(server.members)) {
      if (membership.roleId === role.id) delete membership.roleId;
    }
    this.finishRoleChange(server, actor, "Deleted the " + role.name + " role.");
  }

  setMemberRole(actor, data) {
    const editor = this.serverRoleEditor(actor);
    if (!editor) return;
    const { server } = editor;
    const requested = typeof data.target === "string" ? data.target : "";
    const liveTarget = this.members.get(requested);
    const liveTargetHere = liveTarget && liveTarget.serverId === server.id ? liveTarget : null;
    const targetAccount = liveTargetHere ? this.accounts[liveTargetHere.key] : this.accounts[requested];
    if (!targetAccount) {
      this.send(actor.id, { t: "error", message: "That account does not exist." });
      return;
    }
    const membership = server.members[targetAccount.key];
    if (!membership) {
      this.send(actor.id, { t: "error", message: "That account does not belong to this server." });
      return;
    }
    const roleId = typeof data.roleId === "string" ? data.roleId : "";
    const role = roleId ? this.roleById(server, roleId) : null;
    if (roleId && !role) {
      this.send(actor.id, { t: "error", message: "That custom role no longer exists." });
      return;
    }
    if ((membership.roleId || "") === roleId) {
      this.send(actor.id, { t: "notice", message: targetAccount.name + (role ? " already has the " + role.name + " role." : " does not have a custom role.") });
      return;
    }
    if (role) membership.roleId = role.id;
    else delete membership.roleId;
    const targetName = targetAccount.name;
    if (targetAccount.key !== actor.key) {
      for (const live of this.members.values()) {
        if (live.serverId === server.id && live.key === targetAccount.key) {
          this.send(live.id, {
            t: "notice",
            message: role ? "You were given the " + role.name + " role." : "Your custom role was removed."
          });
        }
      }
    }
    this.finishRoleChange(server, actor, targetName + (role ? " now has the " + role.name + " role." : " no longer has a custom role."));
  }

  moderate(admin, data) {
    if (admin.role !== "admin" && admin.role !== "owner") {
      this.send(admin.id, { t: "error", message: "Only admins can moderate the room." });
      return;
    }
    if (admin.timeoutUntil > Date.now()) {
      this.send(admin.id, { t: "error", message: "You are muted and cannot moderate right now." });
      return;
    }
    const server = this.currentServer(admin);
    if (!server) return;
    const action = String(data.action || "");
    if (action === "unban") return this.unban(admin, server, data.key);

    const target = this.members.get(typeof data.target === "string" ? data.target : "");
    if (!target) {
      this.send(admin.id, { t: "error", message: "That person is no longer in the room." });
      return;
    }
    if (target.serverId !== server.id) {
      this.send(admin.id, { t: "error", message: "That person is not in this server." });
      return;
    }
    const targetAccount = this.accounts[target.key];
    if (targetAccount && targetAccount.superadmin) {
      this.send(admin.id, { t: "error", message: "A Head Dev or superadmin cannot be muted, kicked or banned." });
      return;
    }
    if (target.role === "owner") {
      this.send(admin.id, { t: "error", message: "The server owner cannot be moderated." });
      return;
    }
    // A second tab of the same account, or a sibling name in the same browser,
    // is still the admin themselves. Refuse before a ban locks them out.
    if (target.id === admin.id || target.key === admin.key || (target.clientId && target.clientId === admin.clientId)) {
      this.send(admin.id, { t: "error", message: "You cannot mute, kick or ban your own account or browser." });
      return;
    }

    if (action === "mute" || action === "unmute") {
      const minutes = Math.min(
        CALLS_LIMITS.timeoutMaxMinutes,
        Math.max(1, Math.round(Number(data.minutes) || CALLS_LIMITS.timeoutMinutes))
      );
      const until = action === "mute" ? Date.now() + minutes * 60 * 1000 : 0;
      const account = this.accounts[target.key];
      if (account) {
        if (server.id === DEFAULT_SERVER_ID) account.timeoutUntil = until;
        else if (until) server.timeouts[account.key] = until;
        else delete server.timeouts[account.key];
      }
      // A mute belongs to the account, so reloading or opening another tab
      // cannot shake it off; every live session gets the same deadline.
      const affected = [...this.members.values()].filter(member => member.serverId === server.id && member.key === target.key);
      for (const member of affected) {
        member.timeoutUntil = until;
        if (until) {
          member.voice = false;
          member.muted = false;
          member.camera = false;
          member.screen = false;
        }
        this.send(member.id, {
          t: "moderated",
          action: until ? "mute" : "unmute",
          until,
          by: admin.name,
          message: until
            ? "An admin muted you for " + minutes + " minute" + (minutes === 1 ? "" : "s") + "."
            : "An admin removed your mute."
        });
      }
      this.announceUsers(server.id);
      this.persist();
      this.send(admin.id, { t: "notice", message: until ? target.name + " is muted." : target.name + " can talk again." });
      return;
    }

    if (action === "kick") {
      const affected = this.relatedMembers(target);
      for (const member of affected) {
        this.send(member.id, {
          t: "kicked",
          by: admin.name,
          serverId: server.id,
          message: server.id === DEFAULT_SERVER_ID
            ? "An admin kicked you from Seuss Calls. You can join again."
            : "An admin kicked you from " + server.name + "."
        });
        this.members.delete(member.id);
        if (typeof this.close === "function") this.close(member.id, "kicked");
      }
      if (server.id !== DEFAULT_SERVER_ID) delete server.members[target.key];
      this.announceUsers(server.id);
      this.sendServerList(admin);
      this.send(admin.id, { t: "notice", message: target.name + " was kicked." });
      this.persist();
      return;
    }

    if (action === "ban") {
      const serverBanList = server.id === DEFAULT_SERVER_ID ? this.bans : server.bans;
      const serverClientBans = server.id === DEFAULT_SERVER_ID ? this.clientBans : server.clientBans;
      const existingIndex = serverBanList.findIndex(existing => existing.key === target.key);
      // Never mint a ban that does not fit in the list: the account ban would
      // outlive the entry and the admin could no longer unban it.
      if (existingIndex === -1 && serverBanList.length >= CALLS_LIMITS.bansMax) {
        this.send(admin.id, { t: "error", message: "The ban list is full. Unban someone before adding another." });
        return;
      }
      const now = Date.now();
      const previous = existingIndex === -1 ? null : serverBanList[existingIndex];
      const clientId = target.clientId || (previous && previous.clientId) || "";
      const entry = {
        key: target.key,
        name: target.name,
        clientId,
        at: now,
        by: admin.name
      };
      const account = this.accounts[target.key];
      if (account && server.id === DEFAULT_SERVER_ID) account.banned = { at: now, by: admin.name };
      if (clientId) {
        // A re-ban from a new browser replaces the account's old browser ban
        // instead of growing clientBans past the ban list.
        if (previous && previous.clientId && previous.clientId !== clientId) delete serverClientBans[previous.clientId];
        serverClientBans[clientId] = { at: now, name: target.name };
      }
      if (server.id === DEFAULT_SERVER_ID) {
        this.bans = [entry, ...this.bans.filter(existing => existing.key !== entry.key)];
      } else {
        server.bans = [entry, ...server.bans.filter(existing => existing.key !== entry.key)];
        delete server.members[target.key];
        delete server.timeouts[target.key];
      }
      // Every live session of the account goes, plus every tab in the banned
      // browser (even one signed in under another name), so a second tab cannot
      // keep chatting after its account is banned.
      const affected = this.relatedMembers(target);
      for (const member of affected) {
        this.send(member.id, {
          t: "denied",
          reason: "banned",
          message: server.id === DEFAULT_SERVER_ID
            ? "You are banned from Seuss Calls. An admin has to lift it."
            : "You are banned from " + server.name + ". Its admins have to lift it."
        });
        this.members.delete(member.id);
        if (typeof this.close === "function") this.close(member.id, "banned");
      }
      this.announceUsers(server.id);
      this.sendBans(server);
      this.sendServerList(admin);
      this.send(admin.id, { t: "notice", message: target.name + " was banned." });
      this.persist();
      return;
    }

    this.send(admin.id, { t: "error", message: "Unknown moderation action." });
  }

  unban(admin, server, rawKey) {
    const key = typeof rawKey === "string" ? rawKey : "";
    const list = server.id === DEFAULT_SERVER_ID ? this.bans : server.bans;
    const entry = list.find(item => item.key === key);
    if (!entry) {
      this.send(admin.id, { t: "error", message: "That account is not on the ban list." });
      return;
    }
    if (server.id === DEFAULT_SERVER_ID) this.bans = this.bans.filter(item => item.key !== key);
    else server.bans = server.bans.filter(item => item.key !== key);
    const account = this.accounts[key];
    if (account && server.id === DEFAULT_SERVER_ID) account.banned = null;
    const clientBans = server.id === DEFAULT_SERVER_ID ? this.clientBans : server.clientBans;
    if (entry.clientId) delete clientBans[entry.clientId];
    this.sendBans(server);
    this.send(admin.id, { t: "notice", message: entry.name + " was unbanned." });
    this.persist();
  }

  banEntries(server) {
    const list = server && server.id !== DEFAULT_SERVER_ID ? server.bans : this.bans;
    return list.map(entry => ({
      key: entry.key,
      name: entry.name,
      at: entry.at,
      by: entry.by
    }));
  }

  sendBans(server = this.defaultServer) {
    const bans = this.banEntries(server);
    for (const member of this.members.values()) {
      if (member.serverId === server.id && (member.role === "admin" || member.role === "owner")) {
        this.send(member.id, { t: "bans", bans });
      }
    }
  }

  /* ---------------------------------------------------------------- state */
  leave(id) {
    this.departed.add(id);
    if (this.departed.size > 200) this.departed.delete(this.departed.values().next().value);
    this.authTimes.delete(id);
    const member = this.members.get(id);
    if (!member) return;
    this.members.delete(id);
    this.announceUsers(member.serverId);
  }

  users(serverId = DEFAULT_SERVER_ID, avatarBudget = Infinity) {
    let avatarsLeft = avatarBudget;
    const server = this.serverById(serverId);
    return [...this.members.values()]
      .filter(member => member.serverId === serverId)
      .map(member => {
        const account = this.accounts[member.key];
        const storedAvatar = (account && account.avatar) || "";
        const avatar = storedAvatar && storedAvatar.length <= avatarsLeft ? storedAvatar : "";
        if (avatar) avatarsLeft -= avatar.length;
        const customRole = this.customRoleFor(server, account);
        return {
          id: member.id,
          name: member.name,
          displayName: (account && account.displayName) || member.name,
          avatar,
          role: member.role,
          customRole: publicRole(customRole),
          superadmin: Boolean(account && account.superadmin),
          headDev: Boolean(account && account.headDev),
          globalAdmin: Boolean(account && account.role === "admin"),
          voice: member.voice,
          muted: member.muted,
          camera: Boolean(member.camera),
          screen: Boolean(member.screen),
          timeoutUntil: member.timeoutUntil > Date.now() ? member.timeoutUntil : 0,
          color: (account && account.color) || "",
          status: (account && account.status) || "",
          description: (account && account.description) || ""
        };
      })
      .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "en", { sensitivity: "base" }) || String(a.id).localeCompare(String(b.id)));
  }

  announceUsers(serverId = DEFAULT_SERVER_ID) {
    this.broadcastServer(serverId, { t: "users", users: this.users(serverId) });
  }

  broadcast(message) {
    for (const id of this.members.keys()) this.send(id, message);
  }
}
