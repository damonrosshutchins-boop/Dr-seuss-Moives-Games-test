// One global Seuss Calls room: accounts, #global chat, an announcements
// channel, voice presence and WebRTC signaling. The Cloudflare Durable Object
// in cloudflare/arcade and the local dev server in server.mjs both drive this
// module, so the room behaves the same in production and on a laptop.
//
// Accounts are server-side. A name may be claimed with an optional password;
// claimed names can only be used again with that password (or a session token
// the room issued on sign-in). Bans attach to the account AND to the random
// client id the browser keeps in localStorage, so reloading or picking another
// name in the same browser cannot shake a ban. There is deliberately no IP or
// hardware fingerprinting: a brand-new browser with a brand-new name is a new
// person as far as this room can tell.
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

export const CALLS_LIMITS = Object.freeze({
  nameMin: 2,
  nameMax: 24,
  textMax: 500,
  passwordMin: 6,
  passwordMax: 64,
  historyMax: 50,
  announcementsMax: 30,
  voiceMax: 8,
  chatPerWindow: 5,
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
  timeoutMinutes: 10,
  timeoutMaxMinutes: 1440,
  iterations: 80000
});

// Control characters would let a name or message break the chat layout.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

export function cleanName(value) {
  const name = String(value ?? "")
    .replace(CONTROL, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, CALLS_LIMITS.nameMax);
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

function cleanPassword(value) {
  const password = String(value ?? "").slice(0, CALLS_LIMITS.passwordMax);
  return /[\u0000-\u001f]/.test(password) ? "" : password;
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
      role: message.role === "admin" ? "admin" : "member",
      text: String(message.text).slice(0, CALLS_LIMITS.textMax),
      ts: Number(message.ts) || Date.now()
    }));
}

export class CallsRoom {
  constructor({ send = () => {}, close = null, saveState = null, state = null, adminPassword = "", isOpen = null } = {}) {
    this.send = send;
    this.close = close;
    this.saveState = saveState;
    this.isOpen = isOpen;
    this.adminHashPromise = adminPassword
      ? pbkdf2Hex(String(adminPassword), ADMIN_PASSWORD_SALT, CALLS_LIMITS.iterations)
      : Promise.resolve(ADMIN_PASSWORD_HASH);

    this.members = new Map();
    this.authTimes = new Map();
    this.clientAuth = new Map();
    this.passwordFailures = new Map();
    this.departed = new Set();
    this.history = [];
    this.announcements = [];
    // Null-prototype tables: a username such as "__proto__" or "constructor"
    // is just a key here and can never reach Object.prototype.
    this.accounts = Object.create(null);
    this.sessions = Object.create(null);
    this.bans = [];
    this.clientBans = Object.create(null);
    this.saveChain = Promise.resolve();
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
        salt: salt || randomHex(16),
        iterations: Math.min(200000, Math.max(10000, Number(value.iterations) || CALLS_LIMITS.iterations)),
        hash,
        role: value.role === "admin" ? "admin" : "member",
        adminEpoch: typeof value.adminEpoch === "string" ? value.adminEpoch : "",
        createdAt: Number(value.createdAt) || Date.now(),
        claimedAt: Number(value.claimedAt) || 0,
        timeoutUntil: Math.max(0, Number(value.timeoutUntil) || 0),
        claiming: false,
        banned: value.banned && typeof value.banned === "object" ? { at: Number(value.banned.at) || Date.now(), by: String(value.banned.by || "") } : null
      };
    }

    for (const [token, session] of Object.entries(state.sessions || {})) {
      if (!session || typeof session.key !== "string" || !this.accounts[session.key]) continue;
      this.sessions[token] = { key: session.key, at: Number(session.at) || Date.now() };
    }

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

    this.prune();
  }

  snapshot() {
    return {
      version: 2,
      history: this.history,
      announcements: this.announcements,
      accounts: this.accounts,
      sessions: this.sessions,
      bans: this.bans,
      clientBans: this.clientBans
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
    if (accountKeys.length > CALLS_LIMITS.accountsMax - 20) {
      // Only a live connection protects an unclaimed guest name. A session
      // alone lets 120 sequential guest joins close the room to new names for
      // 30 days, so inactive guests are pruned near the cap.
      const live = new Set([...this.members.values()].map(member => member.key));
      const removable = accountKeys
        .filter(key => !this.accounts[key].hash && !this.accounts[key].banned && !live.has(key))
        .sort((left, right) => this.accounts[left].createdAt - this.accounts[right].createdAt);
      for (const key of removable) {
        if (Object.keys(this.accounts).length <= CALLS_LIMITS.accountsMax - 20) break;
        delete this.accounts[key];
      }
    }
  }

  /* ------------------------------------------------------------------ auth */
  async isAdminPassword(password) {
    const hash = await pbkdf2Hex(password, ADMIN_PASSWORD_SALT, CALLS_LIMITS.iterations);
    return timingSafeEqualHex(hash, await this.adminHashPromise);
  }

  async setPassword(account, password) {
    // A claim always starts as a member; the admin digest is what promotes it.
    account.role = "member";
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

  // A claim invalidates every other session and live connection for that name,
  // so the person who set the password is the only one left using it.
  revokeOthers(accountKey, keepTokenRequest) {
    for (const [token, session] of Object.entries(this.sessions)) {
      if (session.key === accountKey && token !== keepTokenRequest) delete this.sessions[token];
    }
    for (const member of [...this.members.values()]) {
      if (member.key !== accountKey) continue;
      this.members.delete(member.id);
      this.send(member.id, {
        t: "denied",
        reason: "claimed",
        message: "This username was just claimed with a password. Join again with that password."
      });
      if (typeof this.close === "function") this.close(member.id, "claimed");
    }
    this.announceUsers();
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
      member.id === target.id ||
      member.key === target.key ||
      (target.clientId && member.clientId === target.clientId)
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
      if (account) token = requestedToken;
      else delete this.sessions[requestedToken];
    }

    let createdToken = false;
    if (!account) {
      const name = cleanName(payload.name);
      if (!name) {
        this.deny(id, "invalid", "Pick a username of 2–24 characters.");
        return;
      }
      const password = cleanPassword(payload.password);
      if (password && password.length < CALLS_LIMITS.passwordMin) {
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
        if (!password) {
          this.deny(id, "password", "That username is claimed. Enter its password.", { name: account.name });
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
          createdAt: now,
          claimedAt: 0,
          timeoutUntil: 0,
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
      } else if (!account.hash) {
        // An unclaimed guest name: reconnecting needs no password.
        account.claimedAt = 0;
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

    // An admin role only survives while the admin password that minted it is
    // still the current one. Rotation demotes the old account on its next join.
    const adminEpoch = await this.adminHashPromise;
    if (!this.socketOpen(id)) return;
    if (account.role === "admin" && account.adminEpoch !== adminEpoch) {
      account.role = "member";
      account.adminEpoch = "";
    }

    if (!token) {
      token = randomHex(24);
      this.sessions[token] = { key: account.key, at: now };
    }
    const timeoutUntil = account.timeoutUntil > Date.now() ? account.timeoutUntil : 0;
    if (!timeoutUntil) account.timeoutUntil = 0;
    const member = {
      id,
      key: account.key,
      name: account.name,
      role: account.role,
      clientId,
      voice: false,
      muted: false,
      timeoutUntil,
      joined: now,
      chatTimes: [],
      announceTimes: [],
      controlTimes: []
    };
    this.members.set(id, member);
    this.send(id, {
      t: "welcome",
      you: { id, name: member.name, role: member.role, token, mutedUntil: timeoutUntil },
      users: this.users(),
      history: this.history,
      announcements: this.announcements,
      bans: member.role === "admin" ? this.banEntries() : []
    });
    this.announceUsers();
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
      case "chat": return this.chat(member, data.text);
      case "announce": return this.announce(member, data.text);
      case "voice": return this.voice(member, data.on === true);
      case "mute": return this.mute(member, data.muted === true);
      case "signal": return this.signal(member, data);
      case "moderate": return this.moderate(member, data);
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

  chat(member, rawText) {
    if (!this.canSpeak(member)) return;
    const text = cleanText(rawText);
    if (!text) return;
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
      role: member.role,
      text,
      ts: now
    };
    this.history.push(message);
    if (this.history.length > CALLS_LIMITS.historyMax) this.history = this.history.slice(-CALLS_LIMITS.historyMax);
    this.broadcast({ t: "chat", msg: message });
    this.persist();
  }

  announce(member, rawText) {
    if (member.role !== "admin") {
      this.send(member.id, { t: "error", message: "Only admins can post announcements." });
      return;
    }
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
      role: "admin",
      text,
      ts: now
    };
    this.announcements.push(message);
    if (this.announcements.length > CALLS_LIMITS.announcementsMax) {
      this.announcements = this.announcements.slice(-CALLS_LIMITS.announcementsMax);
    }
    this.broadcast({ t: "announcement", msg: message });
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
        const inVoice = [...this.members.values()].filter(other => other.voice).length;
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
    if (!on) member.muted = false;
    this.announceUsers();
  }

  mute(member, muted) {
    if (member.muted === muted) return;
    member.muted = muted;
    this.announceUsers();
  }

  signal(member, data) {
    const to = typeof data.to === "string" ? data.to : "";
    const target = this.members.get(to);
    if (!target || to === member.id) return;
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
  moderate(admin, data) {
    if (admin.role !== "admin") {
      this.send(admin.id, { t: "error", message: "Only admins can moderate the room." });
      return;
    }
    if (admin.timeoutUntil > Date.now()) {
      this.send(admin.id, { t: "error", message: "You are muted and cannot moderate right now." });
      return;
    }
    const action = String(data.action || "");
    if (action === "unban") return this.unban(admin, data.key);

    const target = this.members.get(typeof data.target === "string" ? data.target : "");
    if (!target) {
      this.send(admin.id, { t: "error", message: "That person is no longer in the room." });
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
      if (account) account.timeoutUntil = until;
      // A mute belongs to the account, so reloading or opening another tab
      // cannot shake it off; every live session gets the same deadline.
      const affected = [...this.members.values()].filter(member => member.key === target.key);
      for (const member of affected) {
        member.timeoutUntil = until;
        if (until) {
          member.voice = false;
          member.muted = false;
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
      this.announceUsers();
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
          message: "An admin kicked you from Seuss Calls. You can join again."
        });
        this.members.delete(member.id);
        if (typeof this.close === "function") this.close(member.id, "kicked");
      }
      this.announceUsers();
      this.send(admin.id, { t: "notice", message: target.name + " was kicked." });
      return;
    }

    if (action === "ban") {
      const existingIndex = this.bans.findIndex(existing => existing.key === target.key);
      // Never mint a ban that does not fit in the list: the account ban would
      // outlive the entry and the admin could no longer unban it.
      if (existingIndex === -1 && this.bans.length >= CALLS_LIMITS.bansMax) {
        this.send(admin.id, { t: "error", message: "The ban list is full. Unban someone before adding another." });
        return;
      }
      const now = Date.now();
      const previous = existingIndex === -1 ? null : this.bans[existingIndex];
      const clientId = target.clientId || (previous && previous.clientId) || "";
      const entry = {
        key: target.key,
        name: target.name,
        clientId,
        at: now,
        by: admin.name
      };
      const account = this.accounts[target.key];
      if (account) account.banned = { at: now, by: admin.name };
      if (clientId) {
        // A re-ban from a new browser replaces the account's old browser ban
        // instead of growing clientBans past the ban list.
        if (previous && previous.clientId && previous.clientId !== clientId) delete this.clientBans[previous.clientId];
        this.clientBans[clientId] = { at: now, name: target.name };
      }
      this.bans = [entry, ...this.bans.filter(existing => existing.key !== entry.key)];
      // Every live session of the account goes, plus every tab in the banned
      // browser (even one signed in under another name), so a second tab cannot
      // keep chatting after its account is banned.
      const affected = this.relatedMembers(target);
      for (const member of affected) {
        this.send(member.id, {
          t: "denied",
          reason: "banned",
          message: "You are banned from Seuss Calls. An admin has to lift it."
        });
        this.members.delete(member.id);
        if (typeof this.close === "function") this.close(member.id, "banned");
      }
      this.announceUsers();
      this.sendBans();
      this.send(admin.id, { t: "notice", message: target.name + " was banned." });
      this.persist();
      return;
    }

    this.send(admin.id, { t: "error", message: "Unknown moderation action." });
  }

  unban(admin, rawKey) {
    const key = typeof rawKey === "string" ? rawKey : "";
    const entry = this.bans.find(item => item.key === key);
    if (!entry) {
      this.send(admin.id, { t: "error", message: "That account is not on the ban list." });
      return;
    }
    this.bans = this.bans.filter(item => item.key !== key);
    const account = this.accounts[key];
    if (account) account.banned = null;
    if (entry.clientId) delete this.clientBans[entry.clientId];
    this.sendBans();
    this.send(admin.id, { t: "notice", message: entry.name + " was unbanned." });
    this.persist();
  }

  banEntries() {
    return this.bans.map(entry => ({
      key: entry.key,
      name: entry.name,
      at: entry.at,
      by: entry.by
    }));
  }

  sendBans() {
    const bans = this.banEntries();
    for (const member of this.members.values()) {
      if (member.role === "admin") this.send(member.id, { t: "bans", bans });
    }
  }

  /* ---------------------------------------------------------------- state */
  leave(id) {
    this.departed.add(id);
    if (this.departed.size > 200) this.departed.delete(this.departed.values().next().value);
    this.authTimes.delete(id);
    if (!this.members.delete(id)) return;
    this.announceUsers();
  }

  users() {
    return [...this.members.values()]
      .map(member => ({
        id: member.id,
        name: member.name,
        role: member.role,
        voice: member.voice,
        muted: member.muted,
        timeoutUntil: member.timeoutUntil > Date.now() ? member.timeoutUntil : 0
      }))
      .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "en", { sensitivity: "base" }) || String(a.id).localeCompare(String(b.id)));
  }

  announceUsers() {
    this.broadcast({ t: "users", users: this.users() });
  }

  broadcast(message) {
    for (const id of this.members.keys()) this.send(id, message);
  }
}
