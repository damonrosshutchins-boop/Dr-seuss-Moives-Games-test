// Protocol tests for the shared Seuss Calls room. No network or browser is
// involved: the room is driven directly with a fake send/close so the same
// module the Worker and the dev server use is covered here.
//
// The admin password in these tests is a test value, not the room's real one.
import assert from "node:assert/strict";
import { CallsRoom, CALLS_LIMITS } from "../calls-room.js";
import { loadCallsState, saveCallsState } from "../cloudflare/arcade/calls-store.mjs";

class MemoryStorage {
  constructor() {
    this.values = new Map();
  }
  async get(key) {
    if (Array.isArray(key)) return new Map(key.map(item => [item, this.values.get(item)]));
    return this.values.get(key);
  }
  async put(entries) {
    for (const [key, value] of Object.entries(entries)) this.values.set(key, value);
  }
  async delete(keys) {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.values.delete(key);
  }
  async list({ prefix = "" } = {}) {
    return new Map([...this.values].filter(([key]) => key.startsWith(prefix)));
  }
}

const ADMIN = "test-admin-password";
const MEMBER = "member-password";
const SUPERADMIN = "test-superadmin-password";
const HEAD_DEV = "test-head-dev-code";
const DEFAULT_PASSWORD = "test-account-password";

function makeRoom(options = {}) {
  const outbox = [];
  const closed = [];
  const room = new CallsRoom({
    send: (id, message) => outbox.push({ id, message }),
    close: (id, reason) => closed.push({ id, reason }),
    adminPassword: ADMIN,
    superadminPassword: SUPERADMIN,
    headDevCode: HEAD_DEV,
    ...options
  });
  return { room, outbox, closed };
}

function outcome(outbox, id) {
  const messages = outbox.filter(entry => entry.id === id).map(entry => entry.message);
  return messages.find(message => message.t === "welcome" || message.t === "denied" || message.t === "kicked");
}

async function joinRaw(context, id, payload) {
  context.outbox.length = 0;
  await context.room.handle(id, JSON.stringify({ t: "join", ...payload }));
  return outcome(context.outbox, id);
}

async function join(context, id, payload) {
  // Every named sign-in now needs a password; tests that specifically check
  // the refusal use joinRaw instead.
  const next = !payload.token && payload.password === undefined
    ? { ...payload, password: DEFAULT_PASSWORD }
    : payload;
  return joinRaw(context, id, next);
}

async function act(context, id, type, extra = {}) {
  context.outbox.length = 0;
  await context.room.handle(id, JSON.stringify({ t: type, ...extra }));
  const messages = context.outbox.filter(entry => entry.id === id).map(entry => entry.message);
  return messages.at(-1);
}

/* ---------------------------------------------------------------- accounts */
{
  const context = makeRoom();
  const admin = await join(context, "admin", { name: "Ada", password: ADMIN, clientId: "client-admin" });
  assert.equal(admin.t, "welcome");
  assert.equal(admin.you.role, "admin", "the admin password grants the admin role");
  assert.match(admin.you.token, /^[a-f0-9]{48}$/);

  const member = await join(context, "member", { name: "Bo", password: MEMBER, clientId: "client-member" });
  assert.equal(member.t, "welcome");
  assert.equal(member.you.role, "member");

  const wrong = await join(context, "wrong", { name: "Bo", password: "wrong-password", clientId: "client-wrong" });
  assert.equal(wrong.t, "denied");
  assert.equal(wrong.reason, "password", "a claimed name rejects a wrong password");

  const noPassword = await joinRaw(context, "quiet", { name: "Bo", clientId: "client-quiet" });
  assert.equal(noPassword.reason, "invalid", "a password is required even for a claimed name");
  assert.match(noPassword.message, /password is required/i);

  const caseVariant = await joinRaw(context, "case-variant", { name: "ada", password: "different-password", clientId: "client-case" });
  assert.equal(caseVariant.reason, "password", "username uniqueness is case-insensitive");
  assert.equal(Object.keys(context.room.accounts).filter(key => key === "ada").length, 1, "a case variant does not create a second account");

  assert.equal((await act(context, "member", "announce", { text: "not allowed" })).t, "error");
  assert.equal(context.room.announcements.length, 0, "members cannot post announcements");

  await act(context, "admin", "announce", { text: "The lobby is open." });
  assert.equal(context.room.announcements.length, 1);
  assert.ok(context.outbox.some(entry => entry.id === "member" && entry.message.t === "announcement"), "members receive announcements");

  console.log("accounts and announcements: ok");
}

/* ----------------------------------------- account mute survives a restart */
{
  const context = makeRoom();
  const admin = await join(context, "admin", { name: "Ada", password: ADMIN, clientId: "client-admin" });
  const member = await join(context, "member", { name: "Bo", password: MEMBER, clientId: "client-member" });
  const memberId = member.you.id;

  await act(context, "admin", "moderate", { action: "mute", target: memberId, minutes: 10 });
  const muted = context.room.users().find(user => user.name === "Bo");
  assert.ok(muted.timeoutUntil > Date.now(), "the live member is muted");

  const snapshot = JSON.parse(JSON.stringify(context.room.snapshot()));
  const restarted = makeRoom({ state: snapshot });
  const back = await join(restarted, "member2", { token: member.you.token, clientId: "client-member" });
  assert.equal(back.t, "welcome");
  assert.ok(back.you.mutedUntil > Date.now(), "the mute follows the account through a reconnect");
  const stillMuted = await act(restarted, "member2", "chat", { text: "hello?" });
  assert.equal(stillMuted.t, "error", "a reloaded muted account still cannot chat");

  const adminAgain = await join(restarted, "admin2", { token: admin.you.token, clientId: "client-admin" });
  assert.equal(adminAgain.you.role, "admin");
  await act(restarted, "admin2", "moderate", { action: "unmute", target: "member2" });
  await act(restarted, "member2", "chat", { text: "back" });
  assert.ok(restarted.outbox.some(entry => entry.message.t === "chat" && entry.message.msg.text === "back"), "unmute restores chat");

  console.log("account-level mute: ok");
}

/* ------------------------------------------------------ kick reaches tabs */
{
  const context = makeRoom();
  const admin = await join(context, "admin", { name: "Ada", password: ADMIN, clientId: "client-admin" });
  const member = await join(context, "member", { name: "Bo", password: MEMBER, clientId: "client-member" });
  const second = await join(context, "member-tab", { token: member.you.token, clientId: "client-member" });
  assert.equal(second.t, "welcome", "two tabs can share an account");

  context.outbox.length = 0;
  await act(context, "admin", "moderate", { action: "kick", target: "member-tab" });
  assert.equal(outcome(context.outbox, "member").t, "kicked", "the first tab is kicked");
  assert.equal(outcome(context.outbox, "member-tab").t, "kicked", "the second tab is kicked");
  assert.ok(!context.room.users().some(user => user.name === "Bo"), "no Bo sessions remain");

  const rejoin = await join(context, "member-back", { name: "Bo", password: MEMBER, clientId: "client-member" });
  assert.equal(rejoin.t, "welcome", "a kicked account can rejoin");

  console.log("kick fan-out: ok");
}

/* --------------------------------------------------------- bans + unban */
{
  const context = makeRoom();
  const admin = await join(context, "admin", { name: "Ada", password: ADMIN, clientId: "client-admin" });
  const member = await join(context, "member", { name: "Bo", password: MEMBER, clientId: "client-member" });
  const other = await join(context, "browser2", { name: "BoTwo", clientId: "client-member" });
  assert.equal(other.t, "welcome");

  await act(context, "admin", "moderate", { action: "ban", target: member.you.id });
  assert.equal(outcome(context.outbox, "member").reason, "banned");
  assert.equal(outcome(context.outbox, "browser2").reason, "banned", "another account in the banned browser goes too");

  const byToken = await join(context, "evade1", { token: member.you.token, clientId: "client-member" });
  assert.equal(byToken.reason, "banned", "reloading with the saved token stays banned");
  const byName = await join(context, "evade2", { name: "BoThree", clientId: "client-member" });
  assert.equal(byName.reason, "banned", "switching names in the same browser stays banned");
  const otherBrowser = await join(context, "clean", { name: "Cy", clientId: "client-other" });
  assert.equal(otherBrowser.t, "welcome", "a different browser is a new person");

  const restart = makeRoom({ state: JSON.parse(JSON.stringify(context.room.snapshot())) });
  const afterRestart = await join(restart, "evade3", { name: "Bo", password: MEMBER, clientId: "client-member" });
  assert.equal(afterRestart.reason, "banned", "the ban survives a room restart");

  const adminAgain = await join(restart, "admin2", { token: admin.you.token, clientId: "client-admin" });
  assert.equal(adminAgain.you.role, "admin");
  assert.ok(adminAgain.bans.some(entry => entry.key === "bo"), "admins see the ban list after a restart");
  await act(restart, "admin2", "moderate", { action: "unban", key: "bo" });
  const unbanned = await join(restart, "member-back", { name: "Bo", password: MEMBER, clientId: "client-member" });
  assert.equal(unbanned.t, "welcome", "unban restores the account");

  // An older state could have an account ban whose list entry was dropped by
  // the old cap. The list is the source of truth, so restore clears the orphan.
  const legacy = JSON.parse(JSON.stringify(restart.room.snapshot()));
  legacy.accounts.bo.banned = { at: Date.now(), by: "legacy" };
  legacy.bans = [];
  legacy.clientBans = {};
  const repaired = makeRoom({ state: legacy });
  assert.equal(repaired.room.accounts.bo.banned, null, "an orphaned account ban is cleared on restore");

  console.log("bans, persistence and unban: ok");
}

/* --------------------------------------------------------- concurrent claim */
{
  const context = makeRoom();
  await Promise.all([
    context.room.handle("race-a", JSON.stringify({ t: "join", name: "Race", password: ADMIN, clientId: "client-race-a" })),
    context.room.handle("race-b", JSON.stringify({ t: "join", name: "Race", password: MEMBER, clientId: "client-race-b" }))
  ]);
  const welcomes = context.outbox.filter(entry => entry.message.t === "welcome");
  const denials = context.outbox.filter(entry => entry.message.t === "denied");
  assert.equal(welcomes.length, 1, "only one simultaneous claim wins");
  assert.equal(denials.length, 1, "the other claim is refused");
  const winner = welcomes[0];
  const winningPassword = winner.message.you.role === "admin" ? ADMIN : MEMBER;
  const losingPassword = winningPassword === ADMIN ? MEMBER : ADMIN;

  const login = await join(context, "race-login", { name: "Race", password: winningPassword, clientId: "client-race-login" });
  assert.equal(login.t, "welcome");
  assert.equal(login.you.role, winner.message.you.role, "the password and role pair stay consistent");
  const loser = await join(context, "race-loser", { name: "Race", password: losingPassword, clientId: "client-race-loser" });
  assert.equal(loser.reason, "password", "the losing password cannot sign in");

  console.log("claim race: ok");
}

/* -------------------------------------------------- closed socket / ghost */
{
  const context = makeRoom({ isOpen: () => false });
  const ghost = await join(context, "ghost", { name: "Ghost", password: "ghost-password", clientId: "client-ghost" });
  assert.equal(ghost, undefined, "a socket that closed during hashing gets no welcome");
  assert.equal(context.room.members.size, 0, "no ghost member is left behind");
  assert.equal(context.room.accounts.ghost.hash.length, 64, "the claim itself was still stored");

  console.log("closed-socket ghost guard: ok");
}

/* ------------------------------------------------------- password lockout */
{
  const context = makeRoom();
  await join(context, "owner", { name: "Lock", password: MEMBER, clientId: "client-lock-owner" });
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const wrong = await join(context, "lock-" + attempt, {
      name: "Lock",
      password: "wrong-password",
      clientId: "client-lock-" + attempt
    });
    assert.equal(wrong.reason, "password", "each wrong password is refused");
  }
  const locked = await join(context, "lock-final", { name: "Lock", password: MEMBER, clientId: "client-lock-final" });
  assert.equal(locked.reason, "password", "the account is locked after repeated failures");
  assert.match(locked.message, /Too many/i, "the lock explains itself");

  console.log("per-account password lockout: ok");
}

/* -------------------------------------------------------- admin rotation */
{
  const context = makeRoom({ adminPassword: "rotated-secret" });
  const rotated = await join(context, "rot", { name: "Rot", password: "rotated-secret", clientId: "client-rot" });
  assert.equal(rotated.you.role, "admin", "ADMIN_PASSWORD overrides the default digest");
  const old = await join(context, "old", { name: "Old", password: ADMIN, clientId: "client-old" });
  assert.equal(old.you.role, "member", "the default password stops being admin after rotation");

  console.log("admin password rotation: ok");
}

/* ------------------------------------------------- prototype-key usernames */
{
  const context = makeRoom();
  await join(context, "admin", { name: "Ada", password: ADMIN, clientId: "client-admin" });
  const proto = await join(context, "proto", { name: "__proto__", password: MEMBER, clientId: "__proto__" });
  assert.equal(proto.t, "welcome", "a prototype key is an ordinary username");
  const ctor = await join(context, "ctor", { name: "constructor", clientId: "client-ctor" });
  assert.equal(ctor.t, "welcome", "a built-in method name is an ordinary username");
  const tostring = await join(context, "ts", { name: "toString", clientId: "client-tostring" });
  assert.equal(tostring.t, "welcome");
  assert.equal(context.room.users().length, 4);
  assert.equal(Object.prototype.hash, undefined, "no account data reaches Object.prototype");
  assert.equal(Object.prototype.role, undefined);
  const later = await join(context, "later", { name: "Later", clientId: "client-later" });
  assert.equal(later.t, "welcome", "the room still accepts joins afterwards");

  console.log("prototype-key usernames: ok");
}

/* ------------------------------------------------------- self-moderation */
{
  const context = makeRoom();
  const admin = await join(context, "admin", { name: "Ada", password: ADMIN, clientId: "client-admin" });
  const tab = await join(context, "admin-tab", { token: admin.you.token, clientId: "client-admin" });
  assert.equal(tab.t, "welcome");

  for (const action of ["ban", "kick", "mute"]) {
    const self = await act(context, "admin", "moderate", { action, target: "admin-tab" });
    assert.equal(self.t, "error", "a second admin tab cannot " + action + " itself");
  }
  assert.equal(context.room.users().length, 2, "both admin tabs survive");
  assert.equal(context.room.accounts.ada.banned, null, "the admin account is not banned");

  const sibling = await join(context, "sibling", { name: "Sib", clientId: "client-admin" });
  assert.equal(sibling.t, "welcome");
  const siblingBan = await act(context, "admin", "moderate", { action: "ban", target: "sibling" });
  assert.equal(siblingBan.t, "error", "a sibling name in the same browser is still the admin");
  assert.equal(context.room.users().length, 3);

  console.log("self-moderation guard: ok");
}

/* --------------------------------------------------------- ban list cap */
{
  const context = makeRoom();
  await join(context, "admin", { name: "Ada", password: ADMIN, clientId: "client-admin" });
  const member = await join(context, "member", { name: "Bo", clientId: "client-member" });
  context.room.bans = Array.from({ length: CALLS_LIMITS.bansMax }, (_, index) => ({
    key: "old" + index,
    name: "Old" + index,
    clientId: "",
    at: Date.now(),
    by: "test"
  }));
  const refused = await act(context, "admin", "moderate", { action: "ban", target: member.you.id });
  assert.equal(refused.t, "error");
  assert.match(refused.message, /full/i);
  assert.equal(context.room.bans.length, CALLS_LIMITS.bansMax);
  assert.equal(context.room.accounts.bo.banned, null, "a refused ban does not ban the account");
  assert.ok(!context.room.clientBans["client-member"], "a refused ban does not ban the browser");

  console.log("ban list cap: ok");
}

/* -------------------------------------------- admin rotation demotes old */
{
  const context = makeRoom();
  const admin = await join(context, "admin", { name: "Ada", password: ADMIN, clientId: "client-admin" });
  assert.equal(admin.you.role, "admin");
  const snapshot = JSON.parse(JSON.stringify(context.room.snapshot()));
  const rotated = makeRoom({ adminPassword: "rotated-secret", state: snapshot });
  const old = await join(rotated, "old-tab", { token: admin.you.token, clientId: "client-admin" });
  assert.equal(old.t, "welcome");
  assert.equal(old.you.role, "member", "the old admin is demoted after rotation");
  assert.equal(old.bans.length, 0);
  const fresh = await join(rotated, "fresh", { name: "NewAdmin", password: "rotated-secret", clientId: "client-fresh" });
  assert.equal(fresh.you.role, "admin", "the new password mints a new admin");
  const stale = await join(rotated, "stale", { name: "Stale", password: ADMIN, clientId: "client-stale" });
  assert.equal(stale.you.role, "member", "the old password no longer promotes");

  console.log("admin rotation demotion: ok");
}

/* ------------------------------- owner code rotation keeps a real admin */
{
  const context = makeRoom({ adminPassword: ADMIN, superadminPassword: SUPERADMIN });
  const root = await join(context, "admin-root", { name: "Admin Root", password: ADMIN, accessCode: SUPERADMIN, clientId: "client-admin-root" });
  assert.equal(root.you.role, "admin");
  assert.equal(root.you.superadmin, true);
  const snapshot = JSON.parse(JSON.stringify(context.room.snapshot()));
  const rotated = makeRoom({ adminPassword: ADMIN, superadminPassword: "rotated-owner-code", state: snapshot });
  const back = await join(rotated, "admin-root-back", { token: root.you.token, clientId: "client-admin-root" });
  assert.equal(back.you.superadmin, false, "rotating the owner code revokes superadmin");
  assert.equal(back.you.role, "admin", "an admin-password holder keeps the admin role after owner-code rotation");

  console.log("owner code rotation keeps admin: ok");
}

/* ------------------------------------- owner code can be disabled entirely */
{
  const context = makeRoom({ superadminPassword: "" });
  const denied = await joinRaw(context, "disabled-code", { name: "Disabled Code", password: "disabled-password", accessCode: SUPERADMIN, clientId: "client-disabled-code" });
  assert.equal(denied.reason, "invalid", "an unset SUPERADMIN_PASSWORD disables the extra code");
  assert.match(denied.message, /extra code is not valid/i);

  console.log("owner code disabled: ok");
}

/* -------------------------------------------------- head dev access code */
{
  const context = makeRoom({ superadminPassword: "", headDevCode: HEAD_DEV });

  // A site admin owns the private server, so it can also try to moderate the
  // Head Dev and prove the global protection applies.
  const owner = await join(context, "hd-owner", { name: "HD Owner", password: ADMIN, clientId: "client-hd-owner" });
  context.outbox.length = 0;
  await context.room.handle("hd-owner", JSON.stringify({
    t: "createServer",
    name: "Head Dev Vault",
    visibility: "private"
  }));
  const created = context.outbox.find(entry => entry.message.t === "serverCreated");
  assert.ok(created, "the private test server exists");
  const serverId = created.message.server.id;
  const ownerTab = await join(context, "hd-owner-tab", { token: owner.you.token, serverId, clientId: "client-hd-owner" });
  assert.equal(ownerTab.you.role, "owner");

  const headDev = await join(context, "hd", { name: "Dross", password: "head-dev-password", accessCode: HEAD_DEV, clientId: "client-hd" });
  assert.equal(headDev.t, "welcome");
  assert.equal(headDev.you.headDev, true, "the Head Dev code sets the Head Dev identity");
  assert.equal(headDev.you.superadmin, true, "Head Dev carries the global override");
  assert.equal(headDev.you.role, "admin");
  assert.ok(headDev.servers.some(server => server.id === serverId), "Head Dev sees invite-only servers before joining");

  const headDevTab = await join(context, "hd-tab", { token: headDev.you.token, serverId, clientId: "client-hd" });
  assert.equal(headDevTab.t, "welcome");
  assert.equal(headDevTab.server.id, serverId);
  assert.equal(headDevTab.you.role, "admin", "Head Dev gets admin powers in another owner's server");
  const headDevKey = Object.values(context.room.accounts).find(account => account.name === "Dross").key;
  assert.ok(!context.room.servers[serverId].members[headDevKey], "global Head Dev access is not persisted as a server membership");

  // A Head Dev can still own a server. Keep the Head Dev identity visible in
  // that case instead of letting the owner label replace it.
  context.outbox.length = 0;
  await context.room.handle("hd-tab", JSON.stringify({ t: "createServer", name: "Head Dev Owned", visibility: "private" }));
  const owned = context.outbox.find(entry => entry.message.t === "serverCreated");
  assert.ok(owned, "a Head Dev can create a server");
  const ownedTab = await join(context, "hd-own", { token: headDev.you.token, serverId: owned.message.server.id, clientId: "client-hd-owned" });
  assert.equal(ownedTab.you.headDev, true);
  assert.equal(ownedTab.you.role, "owner", "a Head Dev still owns servers it creates");

  const ownerMessage = await act(context, "hd-owner-tab", "chat", { text: "Owner-only note", channel: "general" });
  context.outbox.length = 0;
  await context.room.handle("hd-tab", JSON.stringify({ t: "delete", id: ownerMessage.msg.id, channel: "general" }));
  assert.ok(context.outbox.some(entry => entry.message.t === "messageDelete" && entry.message.id === ownerMessage.msg.id), "Head Dev can delete another member's message in a server it does not own");

  const refusedMute = await act(context, "hd-owner-tab", "moderate", { action: "mute", target: headDevTab.you.id, minutes: 5 });
  assert.equal(refusedMute.t, "error", "even a site admin cannot mute the Head Dev");
  assert.match(refusedMute.message, /head dev|superadmin/i);

  const snapshot = JSON.parse(JSON.stringify(context.room.snapshot()));
  const restarted = makeRoom({ state: snapshot, superadminPassword: "", headDevCode: HEAD_DEV });
  const back = await join(restarted, "hd-back", { token: headDev.you.token, serverId, clientId: "client-hd" });
  assert.equal(back.t, "welcome");
  assert.equal(back.you.headDev, true, "Head Dev survives a restart");
  assert.equal(back.you.superadmin, true);
  assert.equal(back.you.role, "admin");

  const rotated = makeRoom({ state: snapshot, superadminPassword: "", headDevCode: "rotated-head-dev" });
  const revoked = await join(rotated, "hd-revoked", { token: headDev.you.token, clientId: "client-hd" });
  assert.equal(revoked.t, "welcome");
  assert.equal(revoked.you.headDev, false, "rotating HEAD_DEV_CODE revokes the Head Dev badge");
  assert.equal(revoked.you.superadmin, false, "a rotated Head Dev code loses the global override");
  assert.equal(revoked.you.role, "member");

  const disabled = makeRoom({ superadminPassword: "", headDevCode: "" });
  const refused = await joinRaw(disabled, "hd-disabled", { name: "No Head Dev", password: "head-dev-password", accessCode: HEAD_DEV, clientId: "client-hd-disabled" });
  assert.equal(refused.reason, "invalid", "an unset HEAD_DEV_CODE disables the Head Dev code");

  console.log("head dev access code: ok");
}

/* ------------------------------------------------------ password required */
{
  const context = makeRoom();
  const missing = await joinRaw(context, "missing", { name: "No Password", clientId: "client-missing" });
  assert.equal(missing.reason, "invalid");
  assert.match(missing.message, /password is required/i);
  assert.equal(Object.keys(context.room.accounts).length, 0, "a refused password-less join is not stored as an account");

  const short = await joinRaw(context, "short", { name: "Short Password", password: "12345", clientId: "client-short" });
  assert.equal(short.reason, "invalid");
  assert.match(short.message, /at least 6/i);

  console.log("password required: ok");
}

/* ------------------------------------ full room reclaims a dormant account */
{
  const context = makeRoom();
  const oldest = await join(context, "oldest", { name: "Oldest", password: "oldest-password", clientId: "client-oldest" });
  assert.equal(oldest.t, "welcome");
  context.room.leave(oldest.you.id);
  context.room.accounts.oldest.createdAt = 1;
  context.room.accounts.oldest.lastSeenAt = 1;
  for (let index = 0; index < CALLS_LIMITS.accountsMax - 1; index += 1) {
    const key = "synthetic-" + index;
    context.room.accounts[key] = {
      key,
      name: "Synthetic " + index,
      salt: "00",
      iterations: CALLS_LIMITS.iterations,
      hash: "dummy",
      role: "member",
      superadmin: false,
      superadminEpoch: "",
      adminEpoch: "",
      createdAt: index + 10,
      lastSeenAt: index + 10,
      claimedAt: index + 10,
      timeoutUntil: 0,
      claiming: false,
      banned: null
    };
  }
  assert.equal(Object.keys(context.room.accounts).length, CALLS_LIMITS.accountsMax);
  const welcome = await join(context, "new-person", { name: "New Person", password: "new-person-password", clientId: "client-new-person" });
  assert.equal(welcome.t, "welcome", "a full room reclaims a dormant default-only account for a new signup");
  assert.equal(Object.keys(context.room.accounts).length, CALLS_LIMITS.accountsMax, "only the one slot needed for the new signup is reclaimed");
  assert.ok(!context.room.accounts.oldest, "the least recently seen dormant account is the one reclaimed");
  assert.ok(Object.values(context.room.accounts).some(account => account.name === "New Person"));

  console.log("full room reclaims dormant account: ok");
}

/* --------------------------------------------------------- custom servers */
{
  const context = makeRoom();
  const owner = await join(context, "owner", { name: "Owner", password: "owner-password", clientId: "client-owner" });
  assert.equal(owner.t, "welcome");

  const guest = await joinRaw(context, "guest", { name: "Guest", clientId: "client-guest" });
  assert.equal(guest.t, "denied");
  assert.equal(guest.reason, "invalid", "a password-less guest cannot create an account to own a server");
  assert.equal(Object.keys(context.room.servers).length, 0, "the refused guest did not create a server");

  context.outbox.length = 0;
  await context.room.handle("owner", JSON.stringify({
    t: "createServer",
    name: "Rocket Club",
    icon: "🚀",
    color: "#123abc",
    description: "A private place for rocket people.",
    visibility: "private",
    adminCode: "rocket-admin"
  }));
  const created = context.outbox.map(entry => entry.message).find(message => message.t === "serverCreated");
  assert.ok(created && created.server, "creating a server returns its public metadata");
  const serverId = created.server.id;
  assert.equal(created.server.role, "owner");
  assert.equal(created.server.visibility, "private");
  assert.match(created.server.inviteCode, /^[a-f0-9]{12}$/);
  assert.equal(created.server.channels.length, 3);

  const ownerTab = await join(context, "owner-tab", { token: owner.you.token, serverId, clientId: "client-owner" });
  assert.equal(ownerTab.t, "welcome");
  assert.equal(ownerTab.server.id, serverId);
  assert.equal(ownerTab.you.role, "owner");
  assert.equal(ownerTab.server.isOwner, true);
  assert.ok(ownerTab.servers.some(server => server.id === serverId));

  const background = "data:image/png;base64,AAAA";
  context.outbox.length = 0;
  await context.room.handle("owner-tab", JSON.stringify({ t: "updateServer", background }));
  const backgroundUpdate = context.outbox.find(entry => entry.id === "owner-tab" && entry.message.t === "serverUpdated");
  assert.ok(backgroundUpdate, "setting a server background broadcasts the updated server");
  assert.equal(backgroundUpdate.message.server.background, background, "the owner receives the PNG background");
  const backgroundList = context.outbox.find(entry => entry.id === "owner-tab" && entry.message.t === "serverList");
  assert.ok(backgroundList, "a background change refreshes the server list");
  const listedServer = backgroundList.message.servers.find(server => server.id === serverId);
  assert.equal(listedServer.background, "", "server lists do not copy the background bytes");
  assert.equal(listedServer.hasBackground, true, "server lists flag that a background exists");
  const jpegRefused = await act(context, "owner-tab", "updateServer", { background: "data:image/jpeg;base64,AAAA" });
  assert.equal(jpegRefused.t, "error", "a JPEG cannot be saved as the server background");
  assert.equal(context.room.servers[serverId].background, background, "a refused background leaves the old one in place");

  const outsider = await join(context, "outsider", { name: "Outsider", password: "outside-password", serverId, clientId: "client-outside" });
  assert.equal(outsider.reason, "server", "invite-only servers refuse an outsider");

  const friend = await join(context, "friend", { name: "Friend", password: "friend-password", serverId, invite: created.server.inviteCode, clientId: "client-friend" });
  assert.equal(friend.t, "welcome");
  assert.equal(friend.server.id, serverId);
  assert.equal(friend.you.role, "member", "a valid invite joins a private server as a member");
  assert.equal(friend.server.background, "", "the welcome leaves the background out to stay under the frame limit");
  const friendWelcomeBackground = context.outbox.find(entry => entry.id === "friend" && entry.message.t === "serverUpdated");
  assert.equal(friendWelcomeBackground.message.server.background, background, "the background follows the welcome in its own frame");
  const memberBackground = await act(context, "friend", "updateServer", { background: "data:image/png;base64,BBBB" });
  assert.equal(memberBackground.t, "error", "an ordinary member cannot change the server background");
  const serverName = context.room.servers[serverId].name;
  const halfServer = await act(context, "owner-tab", "updateServer", {
    name: "Not Saved", background: "data:image/jpeg;base64,AAAA"
  });
  assert.equal(halfServer.t, "error", "a non-PNG background is refused");
  assert.equal(context.room.servers[serverId].name, serverName, "a refused background does not half-apply the server name");
  const nextBackground = "data:image/png;base64,CCCC";
  await act(context, "owner-tab", "updateServer", { background: nextBackground });
  const friendBackground = context.outbox.filter(entry => entry.id === "friend" && entry.message.t === "serverUpdated").at(-1);
  assert.equal(friendBackground.message.server.background, nextBackground, "a background change reaches every member");

  const refusedRank = await act(context, "friend", "setServerRank", { target: friend.you.id, role: "admin" });
  assert.equal(refusedRank.t, "error", "an ordinary member cannot assign ranks");
  const promoted = await act(context, "owner-tab", "setServerRank", { target: friend.you.id, role: "admin" });
  assert.equal(promoted.t, "notice");
  assert.equal(context.room.servers[serverId].members.friend.role, "admin", "the owner can promote an account to server admin");
  assert.ok(context.outbox.some(entry => entry.id === "friend" && entry.message.t === "moderated" && entry.message.action === "rank" && entry.message.role === "admin"), "the promoted account is notified");
  const adminBackgroundData = "data:image/png;base64,DDDD";
  await act(context, "friend", "updateServer", { background: adminBackgroundData });
  assert.equal(context.room.servers[serverId].background, adminBackgroundData, "a promoted server admin can set a PNG background");
  await act(context, "owner-tab", "updateServer", { background: nextBackground });
  const demoted = await act(context, "owner-tab", "setServerRank", { target: friend.you.id, role: "member" });
  assert.equal(demoted.t, "notice");
  assert.equal(context.room.servers[serverId].members.friend.role, "member", "the owner can remove the server admin rank");
  assert.ok(context.room.servers[serverId].rankBlocked.friend, "an owner demotion is remembered");
  const blockedClaim = await act(context, "friend", "claimServerAdmin", { code: "rocket-admin" });
  assert.equal(blockedClaim.t, "error", "a demoted admin cannot reclaim with the shared code");
  assert.match(blockedClaim.message, /owner removed/i);
  assert.equal(context.room.servers[serverId].members.friend.role, "member");
  await act(context, "owner-tab", "setServerRank", { target: friend.you.id, role: "admin" });
  assert.ok(!context.room.servers[serverId].rankBlocked.friend, "an explicit owner promotion clears the block");
  await act(context, "owner-tab", "setServerRank", { target: friend.you.id, role: "member" });
  assert.ok(context.room.servers[serverId].rankBlocked.friend);
  const ranked = await join(context, "ranked", { name: "Ranked", password: "ranked-password", serverId, invite: created.server.inviteCode, clientId: "client-ranked" });
  assert.equal(ranked.t, "welcome");
  assert.equal((await act(context, "owner-tab", "setServerRank", { target: ranked.you.id, role: "admin" })).t, "notice");
  assert.equal(context.room.servers[serverId].members.ranked.source, "owner");
  const offline = await join(context, "offline", { name: "Offline", password: "offline-password", serverId, invite: created.server.inviteCode, clientId: "client-offline" });
  assert.equal(offline.t, "welcome");
  context.room.leave(offline.you.id);
  const offlineRank = await act(context, "owner-tab", "setServerRank", { target: "offline", role: "admin" });
  assert.equal(offlineRank.t, "notice", "the owner can rank a member by account while that member is offline");
  assert.equal(context.room.servers[serverId].members.offline.role, "admin");
  const rankUpdate = context.outbox.map(entry => entry.message).find(message => message.t === "serverUpdated" && message.server && message.server.id === serverId);
  assert.ok(rankUpdate && rankUpdate.server.rankMembers.some(member => member.name === "Offline" && member.role === "admin"), "the owner settings payload lists offline members and their rank");

  // A server membership belongs to the claimed account, not to the tab or
  // device that accepted the invite. Persist the room through the same chunked
  // Durable Object store the Worker uses, then sign in on a fresh device with
  // the same name and password and require the private server in the rail.
  const durable = new MemoryStorage();
  await saveCallsState(durable, context.room.snapshot());
  const otherDeviceContext = makeRoom({ state: await loadCallsState(durable) });
  const otherDevice = await join(otherDeviceContext, "friend-other-device", { name: "Friend", password: "friend-password", clientId: "client-friend-device" });
  assert.equal(otherDevice.t, "welcome");
  assert.ok(otherDevice.servers.some(server => server.id === serverId && server.role === "member"), "a private invite membership survives a fresh-device sign-in");
  const ownerOtherDevice = await join(otherDeviceContext, "owner-other-device", { name: "Owner", password: "owner-password", clientId: "client-owner-device" });
  assert.equal(ownerOtherDevice.t, "welcome");
  assert.ok(ownerOtherDevice.servers.some(server => server.id === serverId && server.role === "owner"), "a server you made is still yours after signing back in");

  const guestMember = await joinRaw(context, "guest-member", { name: "Guest Member", invite: created.server.inviteCode, clientId: "client-guest-member" });
  assert.equal(guestMember.t, "denied");
  assert.equal(guestMember.reason, "invalid", "an invite link still requires a password");

  const listedForOutsider = await join(context, "list-check", { name: "List Check", password: "list-password", clientId: "client-list" });
  assert.equal(listedForOutsider.t, "welcome");
  assert.ok(!listedForOutsider.servers.some(server => server.id === serverId), "private servers are not discoverable");

  // Every recipient gets their own role and ownership flags. A server update
  // must never hand a member the owner's controls.
  await act(context, "owner-tab", "updateServer", { visibility: "public", description: "A public place for rocket people." });
  const friendUpdate = context.outbox.find(entry => entry.id === "friend" && entry.message.t === "serverUpdated");
  assert.ok(friendUpdate, "a server update reaches every member");
  assert.equal(friendUpdate.message.server.visibility, "public");
  assert.equal(friendUpdate.message.server.role, "member", "a member keeps their own role in a broadcast");
  assert.equal(friendUpdate.message.server.isOwner, false, "a member is not marked as the owner");

  const seeker = await join(context, "seeker", { name: "Seeker", password: "seeker-password", clientId: "client-seeker" });
  assert.equal(seeker.t, "welcome");
  assert.ok(seeker.servers.some(server => server.id === serverId && server.visibility === "public"), "public servers appear in discovery");
  const seekerServer = await join(context, "seeker-server", { token: seeker.you.token, serverId, clientId: "client-seeker" });
  assert.equal(seekerServer.t, "welcome", "a public server accepts a direct join");
  assert.equal(seekerServer.you.role, "member");
  assert.ok(context.room.servers[serverId].members[Object.values(context.room.accounts).find(account => account.name === "Seeker").key], "the public join is stored as membership");
  const seekerTab = await join(context, "seeker-tab", { token: seeker.you.token, serverId, clientId: "client-seeker" });
  assert.equal(seekerTab.t, "welcome", "a second tab joins the same account");
  context.outbox.length = 0;
  await context.room.handle("seeker-server", JSON.stringify({ t: "leaveServer" }));
  assert.ok(context.outbox.some(entry => entry.id === "seeker-server" && entry.message.t === "serverLeft"), "a member can leave a server");
  assert.ok(context.outbox.some(entry => entry.id === "seeker-tab" && entry.message.t === "serverLeft"), "leaving also removes the account's other tabs");
  assert.ok(!context.room.members.has("seeker-tab"), "the second tab is no longer a live server member");
  assert.ok(!context.room.servers[serverId].members[Object.values(context.room.accounts).find(account => account.name === "Seeker").key], "leaving removes the membership");

  const originalMembers = { ...context.room.servers[serverId].members };
  let filler = 0;
  while (Object.keys(context.room.servers[serverId].members).length < CALLS_LIMITS.serverMembersMax) {
    context.room.servers[serverId].members["filler-" + filler] = { role: "member", joinedAt: Date.now() };
    filler += 1;
  }
  const fullServer = await join(context, "full-seeker", { name: "Full Seeker", password: "full-password", serverId, clientId: "client-full" });
  assert.equal(fullServer.reason, "full", "a custom server at its member cap refuses a join");
  assert.equal(fullServer.serverId, serverId, "the full refusal names the server so the client can fall back");
  context.room.servers[serverId].members = originalMembers;

  await act(context, "owner-tab", "updateServer", { visibility: "private" });
  const oldInvite = context.room.servers[serverId].inviteCode;
  await act(context, "owner-tab", "resetServerInvite");
  const newInvite = context.room.servers[serverId].inviteCode;
  assert.notEqual(newInvite, oldInvite, "resetting the invite creates a new code");
  const staleInvite = await join(context, "stale-invite", { name: "Stale Invite", password: "stale-password", invite: oldInvite, clientId: "client-stale" });
  assert.equal(staleInvite.reason, "server", "the old invite stops working");
  const invited = await join(context, "new-invite", { name: "New Invite", password: "new-password", invite: newInvite, clientId: "client-new" });
  assert.equal(invited.t, "welcome", "the new invite links to the private server");

  const codeMember = await join(context, "code-member", { name: "Code Member", password: "code-member-password", invite: newInvite, clientId: "client-code-member" });
  assert.equal(codeMember.t, "welcome");
  await act(context, "code-member", "claimServerAdmin", { code: "rocket-admin" });
  assert.equal(context.room.servers[serverId].members["code member"].role, "admin", "the server admin code promotes a member");

  context.outbox.length = 0;
  await context.room.handle("owner-tab", JSON.stringify({ t: "createChannel", name: "Launch Pad", topic: "Countdown chatter" }));
  const channelUpdate = context.outbox.map(entry => entry.message).find(message => message.t === "serverUpdated");
  const launch = channelUpdate.server.channels.find(channel => channel.name === "launch-pad");
  assert.ok(launch, "the owner can create a text channel");
  await act(context, "owner-tab", "updateChannel", { channelId: launch.id, name: "Launch Deck", topic: "Countdown notes" });
  assert.equal(context.room.servers[serverId].channels.find(channel => channel.id === launch.id).name, "launch-deck", "the owner can rename a channel");
  assert.equal(context.room.servers[serverId].channels.find(channel => channel.id === launch.id).topic, "Countdown notes", "the owner can set a channel topic");
  assert.equal((await act(context, "owner-tab", "createChannel", { name: "Launch Deck" })).t, "error", "duplicate channel names are refused");

  await act(context, "owner-tab", "createChannel", { name: "Temporary" });
  const temporary = context.room.servers[serverId].channels.find(channel => channel.name === "temporary");
  assert.ok(temporary, "a temporary channel exists");
  await act(context, "owner-tab", "deleteChannel", { channelId: temporary.id });
  assert.ok(!context.room.servers[serverId].channels.some(channel => channel.id === temporary.id), "an added channel can be deleted");
  assert.equal((await act(context, "owner-tab", "deleteChannel", { channelId: "general" })).t, "error", "the default channels cannot be deleted");

  for (let attempt = 0; attempt < CALLS_LIMITS.serverAdminCodeTries; attempt += 1) {
    await act(context, "new-invite", "claimServerAdmin", { code: "wrong-" + attempt });
  }
  const lockedClaim = await act(context, "new-invite", "claimServerAdmin", { code: "rocket-admin" });
  assert.equal(lockedClaim.t, "error", "repeated wrong admin codes are locked out");
  assert.match(lockedClaim.message, /Too many incorrect admin codes/);

  await act(context, "owner-tab", "chat", { channel: launch.id, text: "T-minus ten @all" });
  const launchHistory = context.room.servers[serverId].histories[launch.id];
  assert.equal(launchHistory.at(-1).text, "T-minus ten @all");
  assert.equal(launchHistory.at(-1).mention, "all", "@all is recorded as a rank mention");
  assert.equal(launchHistory.at(-1).channel, launch.id);
  await act(context, "friend", "chat", { channel: launch.id, text: "@admin countdown" });
  assert.equal(context.room.servers[serverId].histories[launch.id].at(-1).mention, "admin", "@admin mentions the server admin rank");
  await act(context, "friend", "chat", { channel: launch.id, text: "@member @admin both" });
  assert.deepEqual(context.room.servers[serverId].histories[launch.id].at(-1).mentions, ["member", "admin"], "one message records every rank mention");
  await act(context, "owner-tab", "chat", { channel: launch.id, text: "@owner note" });
  assert.equal(context.room.servers[serverId].histories[launch.id].at(-1).mention, "owner", "@owner is a rank mention");
  await act(context, "friend", "chat", { channel: launch.id, text: "@member note" });
  assert.equal(context.room.servers[serverId].histories[launch.id].at(-1).mention, "member", "@member is a rank mention");
  assert.ok(!context.outbox.some(entry => entry.id === "list-check" && entry.message.t === "chat"), "server chat does not leak to another server");

  const superadmin = await join(context, "super", { name: "Root", password: "root-account-password", accessCode: SUPERADMIN, clientId: "client-super" });
  assert.equal(superadmin.you.role, "admin");
  assert.equal(superadmin.you.superadmin, true, "the owner access code creates a global superadmin");
  const withoutCode = await join(context, "ordinary", { name: "Ordinary", password: "ordinary-password", clientId: "client-ordinary" });
  assert.equal(withoutCode.you.superadmin, false, "the account password alone does not grant superadmin");
  const wrongExisting = await joinRaw(context, "ordinary-wrong", { name: "Ordinary", password: "ordinary-password", accessCode: "not-the-owner-code", clientId: "client-ordinary-wrong" });
  assert.equal(wrongExisting.reason, "invalid", "a wrong extra code is refused on an existing account");
  assert.equal(context.room.accounts.ordinary.superadmin, false);
  const promotedExisting = await join(context, "ordinary-code", { name: "Ordinary", password: "ordinary-password", accessCode: SUPERADMIN, clientId: "client-ordinary-code" });
  assert.equal(promotedExisting.you.superadmin, true, "the extra code promotes an existing password account");
  const wrongCode = await joinRaw(context, "wrong-code", { name: "Wrong Code", password: "wrong-code-password", accessCode: "not-the-owner-code", clientId: "client-wrong-code" });
  assert.equal(wrongCode.reason, "invalid", "a wrong optional access code is refused");
  assert.ok(!Object.values(context.room.accounts).some(account => account.name === "Wrong Code"), "a wrong extra code does not create a claimed account");
  await join(context, "locked-code", { name: "Locked Code", password: "locked-code-password", clientId: "client-locked-code" });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await joinRaw(context, "locked-code-" + attempt, { name: "Locked Code", password: "locked-code-password", accessCode: "wrong-" + attempt, clientId: "client-locked-code-" + attempt });
  }
  const lockedOut = await joinRaw(context, "locked-code-final", { name: "Locked Code", password: "locked-code-password", accessCode: SUPERADMIN, clientId: "client-locked-code-final" });
  assert.equal(lockedOut.reason, "invalid");
  assert.match(lockedOut.message, /too many extra code attempts/i, "wrong extra codes are rate-limited per account");
  const superTab = await join(context, "super-tab", { token: superadmin.you.token, serverId, clientId: "client-super" });
  assert.equal(superTab.server.id, serverId);
  assert.equal(superTab.you.role, "admin", "superadmin access overrides invite-only");
  assert.ok(!context.room.servers[serverId].members.root, "dynamic superadmin access is not persisted as a server role");

  const globalAdmin = await join(context, "global-admin", { name: "Global Admin", password: ADMIN, clientId: "client-global" });
  const globalAdminTab = await join(context, "global-admin-tab", { token: globalAdmin.you.token, serverId, clientId: "client-global" });
  assert.equal(globalAdminTab.you.role, "admin", "the global admin keeps dynamic server access");
  const globalAdminKey = Object.values(context.room.accounts).find(account => account.name === "Global Admin").key;
  assert.ok(!context.room.servers[serverId].members[globalAdminKey], "global admin access is not persisted as a server role");

  const rejectedBan = await act(context, "code-member", "moderate", { action: "ban", target: superTab.you.id });
  assert.equal(rejectedBan.t, "error", "a server admin cannot ban the superadmin");
  assert.ok(context.room.members.has("super-tab"), "the superadmin stays connected after the refused ban");
  const rootAccount = Object.values(context.room.accounts).find(account => account.name === "Root");
  context.room.servers[serverId].bans.push({ key: rootAccount.key, name: "Root", clientId: "client-super", at: Date.now(), by: "test" });
  const superSnapshot = JSON.parse(JSON.stringify(context.room.snapshot()));
  const rotatedSuperContext = makeRoom({ state: superSnapshot, superadminPassword: "rotated-super-password" });
  const rotatedSuper = await join(rotatedSuperContext, "super-rotated", { token: superadmin.you.token, clientId: "client-super" });
  assert.equal(rotatedSuper.you.superadmin, false, "rotating SUPERADMIN_PASSWORD revokes old superadmin tokens");
  assert.equal(rotatedSuper.you.role, "member", "a superadmin-only admin role is revoked with the superadmin flag");
  assert.ok(context.room.serverModerated(rootAccount.key), "a server ban protects its account from pruning");
  const superBypass = await join(context, "super-bypass", { token: superadmin.you.token, serverId, clientId: "client-super" });
  assert.equal(superBypass.t, "welcome", "the superadmin joins even when a ban entry exists");
  assert.equal(superBypass.you.role, "admin");

  const friendKey = Object.values(context.room.accounts).find(account => account.name === "Friend").key;
  const codeKey = Object.values(context.room.accounts).find(account => account.name === "Code Member").key;
  const rankedKey = Object.values(context.room.accounts).find(account => account.name === "Ranked").key;
  context.room.servers[serverId].clientBans["orphan-client"] = { at: Date.now(), name: "Orphan" };
  const snapshot = JSON.parse(JSON.stringify(context.room.snapshot()));
  const restarted = makeRoom({ state: snapshot });
  const back = await join(restarted, "owner-back", { token: owner.you.token, serverId, clientId: "client-owner" });
  assert.equal(back.you.role, "owner", "server ownership survives a restart");
  assert.equal(back.server.name, "Rocket Club");
  const backBackground = restarted.outbox.filter(entry => entry.id === "owner-back" && entry.message.t === "serverUpdated").at(-1);
  assert.equal(backBackground.message.server.background, nextBackground, "a server background survives a restart");
  assert.equal(restarted.room.servers[serverId].histories[launch.id].at(-1).text, "@member note");
  assert.equal(restarted.room.servers[serverId].histories[launch.id].at(-1).mention, "member");
  assert.equal(restarted.room.servers[serverId].members[codeKey].role, "admin", "a code-granted server admin survives a restart");
  assert.equal(restarted.room.servers[serverId].members[rankedKey].role, "admin", "an owner-granted server admin survives a restart");
  assert.equal(restarted.room.servers[serverId].members[rankedKey].source, "owner");
  assert.equal(restarted.room.servers[serverId].members.offline.role, "admin", "an offline owner-granted rank survives a restart");
  assert.ok(!restarted.room.servers[serverId].clientBans["orphan-client"], "a browser ban without a ban-list entry is dropped on restore");

  const legacy = JSON.parse(JSON.stringify(snapshot));
  legacy.servers[serverId].members[friendKey].role = "admin";
  delete legacy.servers[serverId].members[friendKey].source;
  const migrated = makeRoom({ state: legacy });
  assert.equal(migrated.room.servers[serverId].members[friendKey].role, "member", "an unsourced legacy admin role is demoted on restore");

  const duplicateOwner = JSON.parse(JSON.stringify(snapshot));
  duplicateOwner.servers[serverId].members[friendKey].role = "owner";
  const normalized = makeRoom({ state: duplicateOwner });
  assert.equal(normalized.room.servers[serverId].members[friendKey].role, "member", "a second stored owner role is demoted on restore");

  context.room.removeAccountFromServers(friendKey);
  assert.ok(!context.room.servers[serverId].members[friendKey], "removing an account clears its server membership");

  await act(restarted, "owner-back", "setServerAdminCode", { code: "rotated-admin-code" });
  assert.equal(restarted.room.servers[serverId].members[codeKey].role, "member", "rotating the admin code demotes code-granted admins");
  assert.ok(restarted.outbox.some(entry => entry.id === "owner-back" && entry.message.t === "notice" && /demoted/.test(entry.message.message)), "the owner sees the demotion notice");

  restarted.outbox.length = 0;
  await restarted.room.handle("owner-back", JSON.stringify({ t: "deleteServer" }));
  assert.ok(restarted.outbox.some(entry => entry.id === "owner-back" && entry.message.t === "serverDeleted"), "the owner can delete the server");
  assert.ok(!restarted.room.servers[serverId], "a deleted server is removed from storage");

  console.log("custom servers, invites, admin codes and superadmin: ok");
}

/* ---------------------------------------------------------------- polls */
{
  const context = makeRoom();
  const ada = await join(context, "poll-ada", { name: "Ada", password: "poll-ada-pass", clientId: "client-poll-ada" });
  const bo = await join(context, "poll-bo", { name: "Bo", password: "poll-bo-pass", clientId: "client-poll-bo" });
  assert.equal(ada.t, "welcome");
  assert.equal(bo.t, "welcome");
  assert.equal(context.room.hasSession(ada.you.token), true, "a signed-in calls session can request relay credentials");
  assert.equal(context.room.hasSession("not-a-token"), false, "an invented token cannot request relay credentials");

  context.outbox.length = 0;
  await context.room.handle("poll-ada", JSON.stringify({
    t: "poll", channel: "global", question: "Lunch?", options: ["Pizza", "Tacos"]
  }));
  const created = context.outbox.find(entry => entry.id === "poll-bo" && entry.message.t === "chat").message;
  assert.equal(created.msg.poll.question, "Lunch?");
  assert.equal(created.msg.poll.options.length, 2, "a poll carries its options");
  const pollId = created.msg.id;

  context.outbox.length = 0;
  await context.room.handle("poll-bo", JSON.stringify({ t: "vote", channel: "global", id: pollId, option: "1" }));
  const voted = context.outbox.find(entry => entry.id === "poll-ada" && entry.message.t === "pollUpdated").message;
  assert.deepEqual(voted.poll.options.map(option => option.count), [0, 1], "a vote is counted for the chosen option");
  assert.ok(voted.poll.options.every(option => !("votes" in option)), "poll broadcasts expose counts, not voter account keys");
  const ownVote = context.outbox.find(entry => entry.id === "poll-bo" && entry.message.t === "pollUpdated").message;
  assert.equal(ownVote.poll.options[1].voted, true, "only the voter's own payload marks their choice");
  assert.equal(voted.poll.options[1].voted, false, "another member does not learn who voted");

  context.outbox.length = 0;
  await context.room.handle("poll-bo", JSON.stringify({ t: "vote", channel: "global", id: pollId, option: "0" }));
  const moved = context.outbox.find(entry => entry.id === "poll-ada" && entry.message.t === "pollUpdated").message;
  assert.deepEqual(moved.poll.options.map(option => option.count), [1, 0], "a second vote moves the single choice");

  await context.room.handle("poll-bo", JSON.stringify({ t: "vote", channel: "global", id: pollId, option: "0" }));
  assert.deepEqual(context.room.history.find(message => message.id === pollId).poll.options.map(option => option.votes.length), [0, 0], "clicking the selected option removes the vote");

  const boMember = context.room.members.get("poll-bo");
  boMember.timeoutUntil = Date.now() + 60_000;
  context.outbox.length = 0;
  await context.room.handle("poll-bo", JSON.stringify({ t: "vote", channel: "global", id: pollId, option: "1" }));
  assert.equal(context.outbox.filter(entry => entry.message.t === "pollUpdated").length, 0, "a muted account cannot vote");
  assert.ok(context.outbox.some(entry => entry.message.t === "error" && /muted/i.test(entry.message.message)), "a muted voter gets an explanation");
  boMember.timeoutUntil = 0;

  boMember.voteTimes = [];
  for (let index = 0; index < 12; index += 1) {
    await context.room.handle("poll-bo", JSON.stringify({ t: "vote", channel: "global", id: pollId, option: String(index % 2) }));
  }
  context.outbox.length = 0;
  await context.room.handle("poll-bo", JSON.stringify({ t: "vote", channel: "global", id: pollId, option: "1" }));
  assert.equal(context.outbox.filter(entry => entry.message.t === "pollUpdated").length, 0, "rapid poll votes are rate-limited");
  assert.ok(context.outbox.some(entry => entry.message.t === "error" && /voting too quickly/i.test(entry.message.message)), "a rapid voter is told to wait");

  const duplicate = await act(context, "poll-ada", "poll", { channel: "global", question: "Again?", options: ["Same", "same"] });
  assert.equal(duplicate.t, "error", "duplicate poll options are refused");
  const edit = await act(context, "poll-ada", "edit", { channel: "global", id: pollId, text: "Changed?" });
  assert.equal(edit.t, "error", "a poll question cannot be edited into a normal message");

  const snapshot = JSON.parse(JSON.stringify(context.room.snapshot()));
  const restored = makeRoom({ state: snapshot });
  const restoredPoll = restored.room.history.find(message => message.id === pollId);
  assert.equal(restoredPoll.poll.question, "Lunch?", "polls survive a room restart");

  const deleted = await act(context, "poll-ada", "delete", { channel: "global", id: pollId });
  assert.equal(deleted.t, "messageDelete");
  assert.equal(context.room.history.find(message => message.id === pollId).poll, null, "deleting a poll removes its votes too");
  console.log("polls and votes: ok");
}

/* ------------------------------------------------------- voice and camera */
{
  const context = makeRoom();
  const cameraUser = await join(context, "camera-user", { name: "Cam", password: "camera-password", clientId: "client-camera" });
  const otherUser = await join(context, "camera-other", { name: "Other", password: "other-password", clientId: "client-camera-other" });
  assert.equal(cameraUser.t, "welcome");
  assert.equal(otherUser.t, "welcome");

  await act(context, "camera-user", "camera", { on: true });
  assert.equal(context.room.members.get("camera-user").camera, false, "camera cannot be announced before joining voice");

  await act(context, "camera-user", "voice", { on: true });
  await act(context, "camera-other", "voice", { on: true });
  await act(context, "camera-user", "camera", { on: true });
  assert.equal(context.room.members.get("camera-user").camera, true);
  assert.equal(context.room.users().find(user => user.id === "camera-user").camera, true, "camera presence is broadcast to the server");
  assert.equal(context.room.users().find(user => user.id === "camera-other").camera, false);

  await act(context, "camera-user", "camera", { on: true, screen: true });
  assert.equal(context.room.users().find(user => user.id === "camera-user").screen, true, "screen sharing is broadcast as a video presence");
  await act(context, "camera-user", "camera", { on: true, screen: true, cam: true });
  const sharedBoth = context.room.users().find(user => user.id === "camera-user");
  assert.equal(sharedBoth.screen, true, "a screen share and a camera are announced together");
  assert.equal(sharedBoth.camera, true, "the camera stays on beside a screen share");
  await act(context, "camera-user", "camera", { on: true, screen: false, cam: true });
  assert.equal(context.room.members.get("camera-user").screen, false, "turning the screen off keeps the camera");
  assert.equal(context.room.members.get("camera-user").camera, true, "the camera flag survives stopping the screen");
  await act(context, "camera-user", "camera", { on: false });
  assert.equal(context.room.users().find(user => user.id === "camera-user").screen, false, "stopping a screen share clears the screen flag");
  await act(context, "camera-user", "camera", { on: true });

  await act(context, "camera-user", "camera", { on: false });
  assert.equal(context.room.members.get("camera-user").camera, false, "camera can be switched off without leaving voice");
  assert.equal(context.room.members.get("camera-user").voice, true, "switching the camera does not leave voice");

  await act(context, "camera-user", "camera", { on: true });
  await act(context, "camera-user", "voice", { on: false });
  assert.equal(context.room.members.get("camera-user").camera, false, "leaving voice clears an active camera");
  assert.equal(context.room.members.get("camera-user").screen, false, "leaving voice clears an active screen share");
  await act(context, "camera-user", "camera", { on: true });
  assert.equal(context.room.members.get("camera-user").camera, false, "camera cannot be announced after leaving voice");

  await join(context, "camera-admin", { name: "Cam Admin", password: ADMIN, clientId: "client-camera-admin" });
  await act(context, "camera-user", "voice", { on: true });
  await act(context, "camera-user", "camera", { on: true });
  await act(context, "camera-admin", "moderate", { action: "mute", target: "camera-user", minutes: 1 });
  assert.equal(context.room.members.get("camera-user").camera, false, "an admin mute clears camera presence");
  assert.equal(context.room.members.get("camera-user").screen, false, "an admin mute clears screen presence");
  assert.equal(context.room.members.get("camera-user").voice, false, "an admin mute disconnects voice");

  console.log("voice and camera presence: ok");
}

/* --------------------------------------- reactions, typing and profiles */
{
  const context = makeRoom();
  const ada = await join(context, "ada", { name: "Ada", password: "ada-password", clientId: "client-ada" });
  const bo = await join(context, "bo", { name: "Bo", password: "bo-password", clientId: "client-bo" });
  assert.equal(ada.t, "welcome");
  assert.equal(bo.t, "welcome");

  context.outbox.length = 0;
  await context.room.handle("ada", JSON.stringify({ t: "chat", text: "Hello there", channel: "global" }));
  const delivered = context.outbox.find(entry => entry.id === "bo" && entry.message.t === "chat").message;
  const messageId = delivered.msg.id;
  assert.deepEqual(delivered.msg.reactions, [], "new messages start with no reactions");

  context.outbox.length = 0;
  await context.room.handle("bo", JSON.stringify({ t: "react", id: messageId, channel: "global", emoji: "👍" }));
  const reacted = context.outbox.find(entry => entry.id === "ada" && entry.message.t === "reaction").message;
  assert.deepEqual(reacted.reactions, [{ emoji: "👍", names: ["Bo"] }], "a reaction reaches the other members");
  assert.ok(context.outbox.some(entry => entry.id === "bo" && entry.message.t === "reaction"), "the sender sees their own reaction");

  context.outbox.length = 0;
  await context.room.handle("bo", JSON.stringify({ t: "react", id: messageId, channel: "global", emoji: "👍" }));
  const removed = context.outbox.find(entry => entry.id === "ada" && entry.message.t === "reaction").message;
  assert.deepEqual(removed.reactions, [], "clicking the same reaction removes it");

  await context.room.handle("ada", JSON.stringify({ t: "react", id: messageId, channel: "global", emoji: "🔥" }));
  await context.room.handle("bo", JSON.stringify({ t: "react", id: messageId, channel: "global", emoji: "🔥" }));
  const both = context.room.history.find(message => message.id === messageId).reactions;
  assert.deepEqual(both[0].names.sort(), ["Ada", "Bo"], "two people can react with the same emoji");

  context.outbox.length = 0;
  await context.room.handle("ada", JSON.stringify({ t: "react", id: messageId, channel: "global", emoji: "🥳" }));
  const newerReaction = context.outbox.find(entry => entry.id === "bo" && entry.message.t === "reaction");
  assert.ok(newerReaction && newerReaction.message.reactions.some(entry => entry.emoji === "🥳"), "the expanded emoji allowlist is accepted");
  context.outbox.length = 0;
  await context.room.handle("ada", JSON.stringify({ t: "react", id: messageId, channel: "global", emoji: "💥" }));
  await context.room.handle("ada", JSON.stringify({ t: "react", id: "not-a-message", channel: "global", emoji: "👍" }));
  assert.equal(context.outbox.filter(entry => entry.message.t === "reaction").length, 0, "reactions must use the allowlist and a real message");

  const reactedSnapshot = JSON.parse(JSON.stringify(context.room.snapshot()));
  const reactionsKept = makeRoom({ state: reactedSnapshot });
  const keptReactions = reactionsKept.room.history.find(message => message.id === messageId).reactions;
  assert.deepEqual(keptReactions.find(entry => entry.emoji === "🔥"), both.find(entry => entry.emoji === "🔥"), "reactions survive a restart");
  assert.ok(keptReactions.some(entry => entry.emoji === "🥳"), "newly allowed reactions survive a restart");

  // A restored message has no channel field, so the old message lookup rejected
  // every reaction after a routine Durable Object restart.
  const restored = makeRoom({ state: JSON.parse(JSON.stringify(reactedSnapshot)) });
  const restoredAda = await join(restored, "restored-ada", { name: "Ada", password: "ada-password", clientId: "client-restored-ada" });
  assert.equal(restoredAda.t, "welcome");
  restored.outbox.length = 0;
  await restored.room.handle("restored-ada", JSON.stringify({ t: "react", id: messageId, channel: "global", emoji: "🎉" }));
  const restoredReaction = restored.outbox.find(entry => entry.id === "restored-ada" && entry.message.t === "reaction");
  assert.ok(restoredReaction, "restored history still accepts reactions");
  assert.ok(restoredReaction.message.reactions.some(entry => entry.emoji === "🎉" && entry.names.includes("Ada")), "the restored reaction is stored");

  context.outbox.length = 0;
  await context.room.handle("ada", JSON.stringify({ t: "profile", color: "#FF0000", status: "  Hello\nworld  " }));
  const profile = context.outbox.find(entry => entry.id === "ada" && entry.message.t === "profile").message;
  assert.equal(profile.color, "#ff0000", "the accent colour is normalised");
  assert.equal(profile.status, "Hello world", "the custom status is cleaned");
  const listed = context.outbox.find(entry => entry.id === "bo" && entry.message.t === "users").message.users.find(user => user.name === "Ada");
  assert.equal(listed.color, "#ff0000", "members see the accent colour");
  assert.equal(listed.status, "Hello world", "members see the custom status");

  await context.room.handle("ada", JSON.stringify({ t: "profile", color: "javascript:alert(1)", status: "x".repeat(80) }));
  const clamped = context.outbox.filter(entry => entry.id === "ada" && entry.message.t === "profile").at(-1).message;
  assert.equal(clamped.color, "", "a non-colour is rejected");
  assert.equal(clamped.status.length, CALLS_LIMITS.statusMax, "the status is capped");

  const avatar = "data:image/png;base64,AAAA";
  context.outbox.length = 0;
  await context.room.handle("ada", JSON.stringify({ t: "profile", displayName: "Ada Lovelace", avatar }));
  const named = context.outbox.find(entry => entry.id === "ada" && entry.message.t === "profile").message;
  assert.equal(named.displayName, "Ada Lovelace", "the display name is saved separately from the login name");
  assert.equal(named.avatar, avatar, "the avatar is saved");
  const namedUser = context.outbox.find(entry => entry.id === "bo" && entry.message.t === "users").message.users.find(user => user.name === "Ada");
  assert.equal(namedUser.displayName, "Ada Lovelace", "members see the display name");
  assert.equal(namedUser.avatar, avatar, "members see the avatar");
  context.outbox.length = 0;
  await context.room.handle("ada", JSON.stringify({ t: "chat", text: "Named message", channel: "global" }));
  const namedMessage = context.outbox.find(entry => entry.id === "bo" && entry.message.t === "chat").message.msg;
  assert.equal(namedMessage.displayName, "Ada Lovelace", "messages carry the display name");
  assert.equal(namedMessage.name, "Ada", "the login name stays stable for moderation");
  const badAvatar = await act(context, "ada", "profile", { avatar: "data:text/html;base64,AAAA" });
  assert.equal(badAvatar.t, "error", "a non-image avatar is refused");
  assert.equal(context.room.accounts.ada.avatar, avatar, "a refused avatar leaves the old one in place");
  const halfProfile = await act(context, "ada", "profile", {
    displayName: "Not Applied", avatar: "data:text/html;base64,AAAA"
  });
  assert.equal(halfProfile.t, "error", "one invalid profile field refuses the request");
  assert.equal(context.room.accounts.ada.displayName, "Ada Lovelace", "a refused avatar does not half-apply the display name");

  const profiled = makeRoom({ state: JSON.parse(JSON.stringify(context.room.snapshot())) });
  assert.equal(profiled.room.accounts.ada.color, "", "the profile is persisted");
  assert.equal(profiled.room.accounts.ada.status.length, CALLS_LIMITS.statusMax);
  assert.equal(profiled.room.accounts.ada.displayName, "Ada Lovelace", "the display name survives a restart");
  assert.equal(profiled.room.accounts.ada.avatar, avatar, "the avatar survives a restart");

  context.outbox.length = 0;
  await context.room.handle("ada", JSON.stringify({ t: "typing", channel: "global" }));
  const typing = context.outbox.find(entry => entry.id === "bo" && entry.message.t === "typing");
  assert.ok(typing, "other members receive the typing indicator");
  assert.equal(typing.message.name, "Ada");
  assert.ok(!context.outbox.some(entry => entry.id === "ada" && entry.message.t === "typing"), "the typist does not receive their own indicator");
  assert.ok(!context.outbox.some(entry => entry.message.t === "users"), "typing does not broadcast presence");

  context.outbox.length = 0;
  await context.room.handle("ada", JSON.stringify({ t: "typing", channel: "global" }));
  assert.equal(context.outbox.filter(entry => entry.message.t === "typing").length, 0, "typing is throttled per member");

  await new Promise(resolve => setTimeout(resolve, 1600));
  context.outbox.length = 0;
  await context.room.handle("ada", JSON.stringify({ t: "typing", channel: "announcements" }));
  assert.equal(context.outbox.filter(entry => entry.message.t === "typing").length, 0, "only text channels carry typing");

  // Muted members must not drive reactions or typing either.
  context.room.members.get("bo").timeoutUntil = Date.now() + 60000;
  context.outbox.length = 0;
  await context.room.handle("bo", JSON.stringify({ t: "react", id: messageId, channel: "global", emoji: "🎉" }));
  await context.room.handle("bo", JSON.stringify({ t: "typing", channel: "global" }));
  assert.equal(
    context.outbox.filter(entry => entry.message.t === "reaction" || entry.message.t === "typing").length,
    0,
    "timed-out members cannot react or type"
  );
  context.room.members.get("bo").timeoutUntil = 0;

  console.log("reactions, typing and profiles: ok");
}

/* --------------------------------------------------------- chat images */
{
  const context = makeRoom();
  const ada = await join(context, "ada", { name: "Ada", password: "ada-password", clientId: "client-ada-image" });
  const bo = await join(context, "bo", { name: "Bo", password: "bo-password", clientId: "client-bo-image" });
  assert.equal(ada.t, "welcome");
  assert.equal(bo.t, "welcome");

  const image = "data:image/png;base64," + "A".repeat(1200);
  context.outbox.length = 0;
  await context.room.handle("ada", JSON.stringify({ t: "chat", text: "", image, channel: "global" }));
  const live = context.outbox.find(entry => entry.id === "bo" && entry.message.t === "chat").message.msg;
  assert.equal(live.text, "", "an image can be sent without a caption");
  assert.equal(live.image, image, "the live image frame reaches the room");
  assert.equal(live.displayName, "Ada", "an image message carries its author display name");
  const messageId = live.id;

  const snapshot = JSON.parse(JSON.stringify(context.room.snapshot()));
  const restarted = makeRoom({ state: snapshot });
  const back = await join(restarted, "ada-back", { name: "Ada", password: "ada-password", clientId: "client-ada-image" });
  assert.equal(back.t, "welcome");
  const wireMessage = back.histories.global.find(message => message.id === messageId);
  assert.equal(wireMessage.hasImage, true, "a welcome flags a stored image instead of embedding it");
  assert.ok(!("image" in wireMessage), "welcome history does not carry image bytes");

  restarted.outbox.length = 0;
  await restarted.room.handle("ada-back", JSON.stringify({ t: "image", id: messageId, channel: "global" }));
  const loaded = restarted.outbox.find(entry => entry.id === "ada-back" && entry.message.t === "imageData");
  assert.ok(loaded, "a member can request a stored image");
  assert.equal(loaded.message.image, image, "the image request returns the original image");
  assert.equal(loaded.message.channel, "global");

  const invalid = await act(restarted, "ada-back", "chat", { image: "data:image/svg+xml;base64,AAAA", channel: "global" });
  assert.equal(invalid.t, "error", "a non-raster image upload is refused");
  const missing = await act(restarted, "ada-back", "image", { id: messageId, channel: "missing" });
  assert.equal(missing, undefined, "images cannot be fetched from a channel that does not exist");

  const deleted = await act(restarted, "ada-back", "delete", { id: messageId, channel: "global" });
  assert.equal(deleted.t, "messageDelete");
  const stored = restarted.room.history.find(message => message.id === messageId);
  assert.equal(stored.image, "", "deleting a message wipes its stored image");
  restarted.outbox.length = 0;
  await restarted.room.handle("ada-back", JSON.stringify({ t: "image", id: messageId, channel: "global" }));
  const gone = restarted.outbox.find(entry => entry.id === "ada-back" && entry.message.t === "imageData");
  assert.ok(gone, "a deleted image request gets an answer instead of hanging");
  assert.equal(gone.message.missing, true);
  assert.equal(gone.message.deleted, true, "the client can remove the media row for a deleted image");
  assert.equal(gone.message.image, "");

  console.log("chat images, lazy history and image deletion: ok");
}

/* --------------------------------------------------- image storage budget */
{
  const context = makeRoom();
  await join(context, "ada", { name: "Ada", password: "ada-password", clientId: "client-ada-budget" });
  context.room.imageBudget = 250;
  const image = "data:image/png;base64," + "B".repeat(80);
  for (let index = 0; index < 4; index += 1) {
    await act(context, "ada", "chat", { text: "image " + index, image, channel: "global" });
  }
  const history = context.room.history;
  assert.equal(history.length, 4);
  assert.equal(history[0].text, "image 0", "expiring old image bytes does not remove the message");
  assert.equal(history[0].image, "", "the oldest image is expired when the room budget is full");
  assert.equal(history[0].imageEvicted, true, "an expired image is marked for the client");
  assert.ok(history.at(-1).image.length > 0, "the newest image is kept");
  const stored = history.reduce((sum, message) => sum + (message.image ? message.image.length : 0), 0);
  assert.ok(stored <= context.room.imageBudget, "stored chat images stay within the room budget");
  const expired = await act(context, "ada", "image", { id: history[0].id, channel: "global" });
  assert.equal(expired.t, "imageData");
  assert.equal(expired.missing, true, "a request for an expired image is answered");
  assert.equal(expired.deleted, false);

  // A quiet server's images should not be evicted just because the public room
  // is busy; the largest server is trimmed first.
  const quietImage = "data:image/png;base64," + "Q".repeat(80);
  context.room.servers.quiet = {
    id: "quiet",
    histories: { global: [{ id: "quiet-image", text: "quiet", image: quietImage, ts: 1 }] }
  };
  context.room.imageBudget = 350;
  for (let index = 0; index < 3; index += 1) {
    await act(context, "ada", "chat", { text: "more " + index, image, channel: "global" });
  }
  assert.equal(context.room.servers.quiet.histories.global[0].image, quietImage, "a quiet server keeps its images while the public room is trimmed");
  assert.equal(context.room.history[0].image, "", "the busiest server's oldest image is evicted first");

  console.log("chat image storage budget: ok");
}

/* --------------------------------------------------- welcome frame headroom */
{
  const context = makeRoom();
  const owner = await join(context, "owner", { name: "Owner", password: "owner-password", clientId: "client-owner-headroom" });
  const room = context.room;
  const avatar = "data:image/webp;base64," + "A".repeat(5800);
  for (let index = 0; index < 100; index += 1) {
    const key = "u" + index;
    const name = "User " + index;
    room.accounts[key] = {
      key, name, displayName: name, avatar, color: "", status: "", role: "member",
      superadmin: false, headDev: false, timeoutUntil: 0
    };
    room.members.set(key, {
      id: key, key, name, role: "member", serverId: "global", voice: false,
      muted: false, camera: false, timeoutUntil: 0
    });
  }
  const longMessage = index => ({
    id: "h" + index, from: "owner", name: "Owner", displayName: "Owner", role: "member",
    text: "x".repeat(CALLS_LIMITS.textMax), image: "", ts: index, reactions: []
  });
  const histories = {};
  for (let channel = 0; channel < CALLS_LIMITS.serverChannelsMax; channel += 1) {
    histories["channel-" + channel] = Array.from({ length: CALLS_LIMITS.historyMax }, (_, index) => longMessage(index));
  }
  room.defaultServer.background = "data:image/png;base64," + "C".repeat(CALLS_LIMITS.serverBackgroundMax - 22);
  // A site admin can manage every server's ranks, so the welcome also has to
  // account for a full rail. Build the allowed 40 servers with 100 ranks each.
  for (let index = 0; index < 40; index += 1) {
    const members = { owner: { role: "owner" } };
    for (let rank = 0; rank < 100; rank += 1) members["u" + rank] = { role: "member" };
    room.servers["srv" + index] = {
      id: "srv" + index, name: "Server " + index, icon: "S", color: "#5865f2",
      description: "", background: "", visibility: "private", ownerKey: "owner",
      createdAt: index, updatedAt: index, members, inviteCode: "invite" + index,
      channels: [{ id: "global", name: "global", kind: "text", topic: "" }],
      histories: {}, announcements: [], bans: [], timeouts: {}, adminCodeHash: ""
    };
  }
  const users = room.users("global", CALLS_LIMITS.welcomeAvatarMax);
  const welcome = {
    t: "welcome",
    you: { ...owner.you },
    server: room.publicServer(room.defaultServer, room.accounts.owner),
    servers: room.serverListFor(room.accounts.owner),
    channel: "global",
    histories,
    history: histories["channel-0"],
    announcements: [],
    users,
    bans: []
  };
  const avatarChars = users.reduce((sum, user) => sum + user.avatar.length, 0);
  assert.ok(avatarChars <= CALLS_LIMITS.welcomeAvatarMax, "welcome avatars respect their own budget");
  assert.equal(welcome.server.background, "", "the welcome payload excludes the background PNG");
  assert.equal(welcome.server.hasBackground, true, "the welcome still flags the background for the follow-up frame");
  const bytes = new TextEncoder().encode(JSON.stringify(welcome)).length;
  assert.ok(bytes < 2 * 1024 * 1024, "a welcome with a full server rail, histories and avatar cap stays under 2 MiB (" + bytes + " bytes)");

  console.log("welcome frame headroom: ok");
}

/* --------------------------------------------------- editing and deleting */
{
  const context = makeRoom();
  const ada = await join(context, "ada", { name: "Ada", password: "ada-password", clientId: "client-ada" });
  await join(context, "bo", { name: "Bo", password: "bo-password", clientId: "client-bo" });
  assert.equal(ada.you.key, "ada", "the welcome payload identifies your own account key");

  context.outbox.length = 0;
  await context.room.handle("ada", JSON.stringify({ t: "chat", text: "Original text", channel: "global" }));
  const msg = context.outbox.find(entry => entry.id === "bo" && entry.message.t === "chat").message.msg;
  assert.equal(msg.from, "ada", "messages carry their author key");

  context.outbox.length = 0;
  await context.room.handle("ada", JSON.stringify({ t: "edit", id: msg.id, channel: "global", text: "  Edited\n\n\ntext  " }));
  const edit = context.outbox.find(entry => entry.id === "bo" && entry.message.t === "messageEdit").message;
  assert.equal(edit.text, "Edited\n\ntext", "the edit is cleaned and delivered");
  assert.equal(edit.id, msg.id);
  assert.ok(edit.editedAt > 0, "the edit records when it happened");
  assert.equal(context.room.history.find(item => item.id === msg.id).text, "Edited\n\ntext", "the edit is stored");

  context.outbox.length = 0;
  await context.room.handle("ada", JSON.stringify({ t: "edit", id: msg.id, channel: "global", text: "@admin look here" }));
  assert.ok(context.outbox.find(entry => entry.id === "bo" && entry.message.t === "messageEdit").message.mentions.includes("admin"), "edits refresh rank mentions");

  context.outbox.length = 0;
  await context.room.handle("bo", JSON.stringify({ t: "edit", id: msg.id, channel: "global", text: "hijacked" }));
  assert.equal(context.outbox.filter(entry => entry.message.t === "messageEdit").length, 0, "only the author can edit");
  assert.equal(context.outbox.find(entry => entry.id === "bo" && entry.message.t === "error").message.message, "You can only edit your own messages.", "a rejected edit explains why");
  assert.equal(context.room.history.find(item => item.id === msg.id).text, "@admin look here", "a rejected edit changes nothing");

  context.outbox.length = 0;
  await context.room.handle("ada", JSON.stringify({ t: "edit", id: "trimmed-away", channel: "global", text: "gone" }));
  assert.match(context.outbox.find(entry => entry.id === "ada" && entry.message.t === "error").message.message, /no longer/);
  context.outbox.length = 0;
  await context.room.handle("ada", JSON.stringify({ t: "delete", id: "trimmed-away", channel: "global" }));
  assert.match(context.outbox.find(entry => entry.id === "ada" && entry.message.t === "error").message.message, /no longer/);

  context.room.members.get("ada").timeoutUntil = Date.now() + 60000;
  context.outbox.length = 0;
  await context.room.handle("ada", JSON.stringify({ t: "edit", id: msg.id, channel: "global", text: "muted edit" }));
  assert.equal(context.outbox.filter(entry => entry.message.t === "messageEdit").length, 0, "a muted author cannot edit");
  assert.match(context.outbox.find(entry => entry.id === "ada" && entry.message.t === "error").message.message, /muted/i);
  context.room.members.get("ada").timeoutUntil = 0;

  context.outbox.length = 0;
  await context.room.handle("bo", JSON.stringify({ t: "delete", id: msg.id, channel: "global" }));
  assert.equal(context.outbox.filter(entry => entry.message.t === "messageDelete").length, 0, "members cannot delete someone else's message");
  assert.equal(context.outbox.find(entry => entry.id === "bo" && entry.message.t === "error").message.message, "You can only delete your own messages.");

  await context.room.handle("ada", JSON.stringify({ t: "react", id: msg.id, channel: "global", emoji: "👍" }));
  context.outbox.length = 0;
  await context.room.handle("ada", JSON.stringify({ t: "delete", id: msg.id, channel: "global" }));
  const deleted = context.outbox.find(entry => entry.id === "bo" && entry.message.t === "messageDelete").message;
  assert.equal(deleted.id, msg.id, "the deletion reaches other members");
  const stored = context.room.history.find(item => item.id === msg.id);
  assert.equal(stored.deleted, true, "the message becomes a tombstone");
  assert.equal(stored.text, "", "deleted text is wiped");
  assert.deepEqual(stored.reactions, [], "deleted reactions are wiped");

  context.outbox.length = 0;
  await context.room.handle("ada", JSON.stringify({ t: "edit", id: msg.id, channel: "global", text: "back" }));
  await context.room.handle("bo", JSON.stringify({ t: "react", id: msg.id, channel: "global", emoji: "👍" }));
  assert.equal(context.outbox.filter(entry => entry.message.t === "messageEdit" || entry.message.t === "reaction").length, 0, "a deleted message cannot be edited or reacted to");
  assert.match(context.outbox.find(entry => entry.id === "ada" && entry.message.t === "error").message.message, /deleted/);

  const restored = makeRoom({ state: JSON.parse(JSON.stringify(context.room.snapshot())) });
  const tombstone = restored.room.history.find(item => item.id === msg.id);
  assert.equal(tombstone.deleted, true, "deletions survive a restart");
  assert.equal(tombstone.text, "", "restored tombstones carry no text");

  const second = makeRoom();
  const admin = await join(second, "admin", { name: "Ann", password: ADMIN, clientId: "client-ann" });
  await join(second, "member", { name: "Ben", password: "ben-password", clientId: "client-ben" });
  assert.equal(admin.you.role, "admin");
  second.outbox.length = 0;
  await second.room.handle("member", JSON.stringify({ t: "chat", text: "Bye", channel: "global" }));
  const memberMsg = second.outbox.find(entry => entry.id === "member" && entry.message.t === "chat").message.msg;
  second.outbox.length = 0;
  await second.room.handle("admin", JSON.stringify({ t: "delete", id: memberMsg.id, channel: "global" }));
  const modDeleted = second.outbox.find(entry => entry.id === "member" && entry.message.t === "messageDelete").message;
  assert.equal(modDeleted.by, "Ann", "an admin deletion names the moderator");
  assert.equal(second.room.history.find(item => item.id === memberMsg.id).deletedBy, "Ann");

  // A timed-out admin may clean up their own messages, but moderation waits.
  second.outbox.length = 0;
  await second.room.handle("admin", JSON.stringify({ t: "chat", text: "Admin note", channel: "global" }));
  const adminMsg = second.outbox.find(entry => entry.id === "admin" && entry.message.t === "chat").message.msg;
  second.room.members.get("admin").timeoutUntil = Date.now() + 60000;
  second.outbox.length = 0;
  await second.room.handle("admin", JSON.stringify({ t: "delete", id: adminMsg.id, channel: "global" }));
  assert.ok(second.outbox.find(entry => entry.id === "admin" && entry.message.t === "messageDelete"), "a muted admin can still delete their own message");

  second.outbox.length = 0;
  await second.room.handle("member", JSON.stringify({ t: "chat", text: "Still here", channel: "global" }));
  const lingering = second.outbox.find(entry => entry.id === "member" && entry.message.t === "chat").message.msg;
  second.outbox.length = 0;
  await second.room.handle("admin", JSON.stringify({ t: "delete", id: lingering.id, channel: "global" }));
  assert.equal(second.outbox.filter(entry => entry.message.t === "messageDelete").length, 0, "a muted admin cannot delete other people's messages");
  assert.match(second.outbox.find(entry => entry.id === "admin" && entry.message.t === "error").message.message, /muted/i);
  second.room.members.get("admin").timeoutUntil = 0;

  console.log("editing and deleting messages: ok");
}

/* ------------------------------------------------------------ custom roles */
{
  const context = makeRoom();
  const owner = await join(context, "owner", { name: "Owner", password: "owner-password", clientId: "client-role-owner" });
  assert.equal(owner.t, "welcome");
  context.outbox.length = 0;
  await context.room.handle("owner", JSON.stringify({ t: "createServer", name: "Role Club", visibility: "private" }));
  const created = context.outbox.find(entry => entry.message.t === "serverCreated").message;
  const serverId = created.server.id;
  const invite = created.server.inviteCode;
  const ownerTab = await join(context, "owner-tab", { token: owner.you.token, serverId, clientId: "client-role-owner" });
  assert.equal(ownerTab.t, "welcome");
  assert.equal(ownerTab.you.role, "owner");
  assert.equal(ownerTab.server.rolesSupported, true, "the room advertises custom role support to the client");
  const mira = await join(context, "mira", { name: "Mira", password: "mira-password", serverId, invite, clientId: "client-role-mira" });
  assert.equal(mira.t, "welcome");

  const memberAttempt = await act(context, "mira", "createServerRole", { name: "Nope" });
  assert.equal(memberAttempt.t, "error", "ordinary members cannot create custom roles");
  assert.equal(context.room.servers[serverId].roles.length, 0);

  const createdRole = await act(context, "owner-tab", "createServerRole", {
    name: "VIP", badge: "vip", color: "#00FF88", style: "bold italic"
  });
  assert.equal(createdRole.t, "notice");
  const roles = context.room.servers[serverId].roles;
  assert.equal(roles.length, 1);
  const role = roles[0];
  assert.match(role.id, /^r-[a-f0-9]{8}$/, "a custom role gets its own id");
  assert.equal(role.name, "VIP");
  assert.equal(role.badge, "vip", "the badge keeps its typed case for the stylesheet");
  assert.equal(role.color, "#00ff88", "the role colour is normalised");
  assert.equal(role.style, "bold italic");
  const roleUpdate = context.outbox.filter(entry => entry.id === "mira" && entry.message.t === "serverUpdated").at(-1);
  assert.ok(roleUpdate && roleUpdate.message.server.roles.some(entry => entry.id === role.id), "members receive the new role list");

  const reserved = await act(context, "owner-tab", "createServerRole", { name: "Boss", badge: "ADMIN" });
  assert.equal(reserved.t, "error", "a badge that imitates a real rank is refused");
  assert.equal(context.room.servers[serverId].roles.length, 1);
  const duplicate = await act(context, "owner-tab", "createServerRole", { name: "vip" });
  assert.equal(duplicate.t, "error", "role names are compared case-insensitively");
  const lookalikeBadges = ["\u200bADMIN", "ADMIN\u200b", "ＡＤＭＩＮ", "OWNER."];
  for (const [index, badge] of lookalikeBadges.entries()) {
    const refusedBadge = await act(context, "owner-tab", "createServerRole", { name: "Look " + index, badge });
    assert.equal(refusedBadge.t, "error", "a lookalike badge is refused: " + JSON.stringify(badge));
  }
  assert.equal(context.room.servers[serverId].roles.length, 1, "lookalike badges create no roles");
  const defaultSpoof = await act(context, "owner-tab", "createServerRole", { name: "\u200bADMIN" });
  assert.equal(defaultSpoof.t, "notice");
  const spoofRole = context.room.servers[serverId].roles.at(-1);
  assert.equal(spoofRole.badge, "ROLE", "a reserved word in the name cannot become the badge");
  assert.equal((await act(context, "owner-tab", "deleteServerRole", { id: spoofRole.id })).t, "notice");
  assert.equal(context.room.servers[serverId].roles.length, 1);

  const assigned = await act(context, "owner-tab", "setMemberRole", { target: mira.you.id, roleId: role.id });
  assert.equal(assigned.t, "notice");
  assert.equal(context.room.servers[serverId].members.mira.roleId, role.id, "the assignment is saved with the membership");
  const usersAfterAssign = context.outbox.find(entry => entry.id === "mira" && entry.message.t === "users");
  const miraUser = usersAfterAssign && usersAfterAssign.message.users.find(user => user.name === "Mira");
  assert.ok(miraUser, "the member list is refreshed after a role change");
  assert.equal(miraUser.customRole.id, role.id);
  assert.equal(miraUser.customRole.badge, "vip");

  context.outbox.length = 0;
  await context.room.handle("mira", JSON.stringify({ t: "chat", text: "Role message", channel: "general" }));
  const chat = context.outbox.find(entry => entry.message.t === "chat").message.msg;
  assert.equal(chat.roleId, role.id, "messages carry the sender's custom role id");
  assert.equal(chat.role, "member", "a custom role does not change the message rank");

  assert.equal((await act(context, "owner-tab", "setMemberRole", { target: ownerTab.you.id, roleId: role.id })).t, "notice");
  context.outbox.length = 0;
  await context.room.handle("owner-tab", JSON.stringify({ t: "announce", text: "Role announcement" }));
  const announcement = context.outbox.find(entry => entry.message.t === "announcement");
  assert.ok(announcement, "the announcement broadcasts to members");
  assert.equal(announcement.message.msg.roleId, role.id, "announcements carry the custom role id");

  const edited = await act(context, "owner-tab", "updateServerRole", {
    id: role.id, name: "Veteran", badge: "VET", color: "#123456", style: "italic"
  });
  assert.equal(edited.t, "notice");
  assert.equal(context.room.servers[serverId].roles[0].name, "Veteran");
  assert.equal(context.room.servers[serverId].roles[0].badge, "VET");
  assert.equal(context.room.servers[serverId].roles[0].color, "#123456");
  assert.equal(context.room.servers[serverId].roles[0].style, "italic");

  const restored = makeRoom({ state: JSON.parse(JSON.stringify(context.room.snapshot())) });
  assert.equal(restored.room.servers[serverId].roles[0].name, "Veteran", "custom roles survive a restart");
  assert.equal(restored.room.servers[serverId].members.mira.roleId, role.id, "role assignments survive a restart");

  const removed = await act(context, "owner-tab", "deleteServerRole", { id: role.id });
  assert.equal(removed.t, "notice");
  assert.equal(context.room.servers[serverId].roles.length, 0);
  assert.equal(context.room.servers[serverId].members.mira.roleId, undefined, "deleting a role clears it from every membership");
  const usersAfterDelete = context.outbox.find(entry => entry.id === "mira" && entry.message.t === "users");
  assert.equal(usersAfterDelete.message.users.find(user => user.name === "Mira").customRole, null, "the deleted role leaves no badge behind");

  console.log("custom roles: ok");
}

/* --------------------------------------------- profiles, friends and DMs */
{
  const context = makeRoom();
  const ada = await join(context, "ada", { name: "Ada", clientId: "client-ada" });
  assert.equal(ada.t, "welcome");
  assert.equal(ada.you.description, "", "a new account starts without a description");
  assert.deepEqual(ada.social, { friends: [], incoming: [], outgoing: [] });

  const bo = await join(context, "bo", { name: "Bo", clientId: "client-bo" });
  const cy = await join(context, "cy", { name: "Cy", clientId: "client-cy" });
  assert.equal(bo.t, "welcome");
  assert.equal(cy.t, "welcome");

  // A description is flattened to one clean line and shared through users().
  context.outbox.length = 0;
  await context.room.handle("ada", JSON.stringify({ t: "profile", description: "  Writes\nstories  " }));
  const profileFrame = context.outbox.find(entry => entry.id === "ada" && entry.message.t === "profile");
  assert.equal(profileFrame.message.description, "Writes stories");
  const usersFrame = context.outbox.find(entry => entry.id === "bo" && entry.message.t === "users");
  const adaUser = usersFrame.message.users.find(user => user.name === "Ada");
  assert.equal(adaUser.description, "Writes stories", "other members see the description in the user list");

  const longDescription = await act(context, "ada", "profile", { description: "x".repeat(400) });
  assert.equal(longDescription.description.length, CALLS_LIMITS.descriptionMax, "a long description is trimmed");
  assert.equal(context.room.accounts.ada.description.length, CALLS_LIMITS.descriptionMax);

  // Friend request, accept, mutual request and removal.
  const requested = await act(context, "ada", "friendRequest", { key: "bo" });
  assert.equal(requested.t, "social", "the requester gets their updated social state");
  assert.deepEqual(context.room.accounts.ada.friendOut, ["bo"]);
  assert.deepEqual(context.room.accounts.bo.friendIn, ["ada"]);
  const boIncoming = context.outbox.find(entry => entry.id === "bo" && entry.message.t === "social");
  assert.equal(boIncoming.message.social.incoming[0].name, "Ada", "the request names the sender");
  const boNotice = context.outbox.find(entry => entry.id === "bo" && entry.message.t === "friendRequest");
  assert.equal(boNotice.message.from.key, "ada");

  const duplicateRequest = await act(context, "ada", "friendRequest", { key: "bo" });
  assert.equal(duplicateRequest, undefined, "a repeated request sends nothing");
  assert.equal(context.outbox.filter(entry => entry.id === "bo" && entry.message.t === "friendRequest").length, 0, "a repeated request does not notify twice");

  const accepted = await act(context, "bo", "friendAccept", { key: "ada" });
  assert.equal(accepted.t, "friend", "accepting tells the accepter about the new friend");
  assert.equal(accepted.friend.key, "ada");
  assert.deepEqual(context.room.accounts.ada.friends, ["bo"]);
  assert.deepEqual(context.room.accounts.bo.friends, ["ada"]);
  assert.deepEqual(context.room.accounts.ada.friendOut, [], "accepting clears the pending request");
  assert.deepEqual(context.room.accounts.bo.friendIn, []);

  const dan = await join(context, "dan", { name: "Dan", clientId: "client-dan" });
  assert.equal(dan.t, "welcome");
  await act(context, "ada", "friendRequest", { key: "dan" });
  const mutual = await act(context, "dan", "friendRequest", { key: "ada" });
  assert.equal(mutual.t, "friend", "a request back auto-accepts");
  assert.deepEqual(context.room.accounts.ada.friends, ["bo", "dan"]);
  assert.deepEqual(context.room.accounts.dan.friends, ["ada"]);

  const eve = await join(context, "eve", { name: "Eve", clientId: "client-eve" });
  assert.equal(eve.t, "welcome");
  await act(context, "ada", "friendRequest", { key: "eve" });
  const declined = await act(context, "eve", "friendDecline", { key: "ada" });
  assert.equal(declined.t, "social");
  assert.deepEqual(context.room.accounts.ada.friendOut, [], "a declined request is cleared for the sender");
  assert.deepEqual(context.room.accounts.eve.friendIn, []);

  await act(context, "bo", "friendRemove", { key: "ada" });
  assert.deepEqual(context.room.accounts.ada.friends, ["dan"], "removing a friend is mutual");
  assert.deepEqual(context.room.accounts.bo.friends, []);

  // Requests cannot target yourself and unknown names do nothing.
  assert.equal(await act(context, "ada", "friendRequest", { key: "ada" }), undefined);
  assert.equal(await act(context, "ada", "friendRequest", { key: "nobody" }), undefined);
  assert.equal(await act(context, "ada", "friendAccept", { key: "nobody" }), undefined);
  assert.deepEqual(context.room.accounts.ada.friends, ["dan"]);

  // Private messages are stored per account pair and delivered to both sides.
  const sent = await act(context, "ada", "dm", { to: "bo", text: "  Secret\nhello  " });
  assert.equal(sent.t, "dm");
  assert.equal(sent.message.text, "Secret\nhello", "private messages keep chat's line handling and trim the edges");
  assert.equal(sent.key, "bo", "the sender sees the receiver as the thread key");
  const boDm = context.outbox.find(entry => entry.id === "bo" && entry.message.t === "dm");
  assert.equal(boDm.message.key, "ada", "the receiver sees the sender as the thread key");
  assert.equal(boDm.message.from.name, "Ada");
  assert.deepEqual(await (async () => {
    const history = await act(context, "bo", "dmOpen", { key: "ada" });
    return history.messages.map(message => message.text);
  })(), ["Secret\nhello"], "the conversation loads from either side");
  assert.equal((await act(context, "bo", "dmOpen", { key: "cy" })).messages.length, 0, "a fresh pair starts empty");
  const inbox = context.room.dmThreadsFor(context.room.accounts.ada);
  const boThread = inbox.find(entry => entry.key === "bo");
  assert.equal(boThread && boThread.person.name, "Bo", "the DM inbox names the other person");
  assert.equal(boThread && boThread.last.text, "Secret\nhello", "the DM inbox carries the last message");
  assert.equal(boThread && boThread.last.mine, true, "the DM inbox marks the latest message as sent");
  assert.equal(context.room.dmThreadsFor(context.room.accounts.cy).length, 0, "a stranger has no inbox until a message is sent");
  const boWelcomeAgain = await join(context, "bo-inbox", { name: "Bo", clientId: "client-bo-inbox" });
  assert.equal(boWelcomeAgain.t, "welcome");
  assert.deepEqual(boWelcomeAgain.dmThreads.map(entry => entry.key), ["ada"], "the welcome carries the DM inbox");

  // A DM cannot target yourself, and retyped account keys still resolve.
  assert.equal(await act(context, "ada", "dm", { to: "ada", text: "loop" }), undefined);
  const typedKey = await act(context, "cy", "dm", { to: "ADA", text: "case test" });
  assert.equal(typedKey.t, "dm", "the target key is case-insensitive");
  const adaDm = context.outbox.find(entry => entry.id === "ada" && entry.message.t === "dm");
  assert.equal(adaDm.message.from.key, "cy");

  // Thin the thread so the burst below starts from a known count.
  context.room.threads[Object.keys(context.room.threads)[0]].messages.length = 0;

  // A DM burst is throttled by the same per-window budget as chat.
  let limited = null;
  for (let i = 0; i < CALLS_LIMITS.chatPerWindow + 2; i += 1) {
    limited = await act(context, "cy", "dm", { to: "bo", text: "burst " + i });
    if (limited && limited.t === "error") break;
  }
  assert.equal(limited && limited.t, "error", "a private-message burst is rate limited");

  // Descriptions, friendships and threads survive a snapshot restore.
  const snapshot = JSON.parse(JSON.stringify(context.room.snapshot()));
  assert.equal(snapshot.version, 5, "the snapshot version records the new state");
  const restored = makeRoom({ state: snapshot });
  const restoredBo = await join(restored, "bo-restored", { name: "Bo", clientId: "client-bo-restored" });
  assert.equal(restoredBo.t, "welcome");
  assert.equal(restoredBo.you.description, "", "Bo never set a description");
  assert.deepEqual(restored.room.accounts.bo.friends, []);
  const restoredAda = await join(restored, "ada-restored", { name: "Ada", clientId: "client-ada-restored" });
  assert.equal(restoredAda.you.description, "x".repeat(CALLS_LIMITS.descriptionMax), "the description survives a restart");
  assert.deepEqual(restoredAda.social.friends.map(person => person.key), ["dan"], "friendships survive a restart");
  const danPeek = await act(context, "dan", "dmOpen", { key: "ada" });
  assert.deepEqual(danPeek.messages, [], "a third account cannot read another pair's history");

  // A name cut in the middle of an emoji must still get a usable thread key.
  const emojiName = "a".repeat(23) + "😀";
  const emojiJoin = await join(context, "emoji-user", { name: emojiName, clientId: "client-emoji" });
  assert.equal(emojiJoin.t, "welcome");
  const emojiDm = await act(context, "emoji-user", "dm", { to: "bo", text: "surrogate safe" });
  assert.equal(emojiDm.t, "dm", "a surrogate-boundary name still opens a private thread");
  const emojiHistory = await act(context, "emoji-user", "dmOpen", { key: "bo" });
  assert.deepEqual(emojiHistory.messages.map(message => message.text), ["surrogate safe"]);

  const restoredHistory = await act(restored, "ada-restored", "dmOpen", { key: "bo" });
  assert.deepEqual(restoredHistory.messages.map(message => message.text), [], "the emptied thread is kept as an empty conversation");
  const restoredCy = await join(restored, "cy-restored", { name: "Cy", clientId: "client-cy-restored" });
  assert.equal(restoredCy.t, "welcome");
  const cyHistory = await act(restored, "cy-restored", "dmOpen", { key: "ada" });
  assert.deepEqual(cyHistory.messages.map(message => message.text), ["case test"], "private history survives a restart");

  // A full friends list refuses the friendship instead of writing one side.
  const capContext = makeRoom();
  const capAda = await join(capContext, "cap-ada", { name: "CapAda", clientId: "client-cap-ada" });
  const capBo = await join(capContext, "cap-bo", { name: "CapBo", clientId: "client-cap-bo" });
  assert.equal(capAda.t, "welcome");
  assert.equal(capBo.t, "welcome");
  await act(capContext, "cap-ada", "friendRequest", { key: "capbo" });
  capContext.room.accounts.capbo.friends = Array.from({ length: CALLS_LIMITS.friendMax }, (_, index) => "filler-" + index);
  const cappedAccept = await act(capContext, "cap-bo", "friendAccept", { key: "capada" });
  assert.equal(cappedAccept.t, "error", "accepting into a full list is refused");
  assert.deepEqual(capContext.room.accounts.capada.friends, [], "the requester is not made a one-sided friend");
  assert.ok(capContext.room.accounts.capbo.friendIn.includes("capada"), "the pending request is left for a decline");
  capContext.room.accounts.capbo.friends = [];
  assert.equal((await act(capContext, "cap-bo", "friendDecline", { key: "capada" })).t, "social");

  // A timeout that stops chat also stops private messages.
  context.room.members.get("ada").timeoutUntil = Date.now() + 60000;
  const timedOutDm = await act(context, "ada", "dm", { to: "bo", text: "should not send" });
  assert.equal(timedOutDm.t, "error", "a timed-out account cannot send private messages");
  context.room.members.get("ada").timeoutUntil = 0;

  // The thread table evicts its least recently used conversation instead of
  // blocking every new pair once it fills up.
  const evictContext = makeRoom();
  const evictAda = await join(evictContext, "evict-ada", { name: "EvictAda", clientId: "client-evict-ada" });
  const evictBo = await join(evictContext, "evict-bo", { name: "EvictBo", clientId: "client-evict-bo" });
  assert.equal(evictAda.t, "welcome");
  assert.equal(evictBo.t, "welcome");
  for (let index = 0; index < CALLS_LIMITS.dmThreadsMax; index += 1) {
    evictContext.room.threads["seed-" + index + "|seed-pair"] = { messages: [], updatedAt: index + 1 };
  }
  const evictSent = await act(evictContext, "evict-ada", "dm", { to: "evictbo", text: "new thread" });
  assert.equal(evictSent.t, "dm", "a new pair still opens at the thread cap");
  assert.equal(Object.keys(evictContext.room.threads).length, CALLS_LIMITS.dmThreadsMax, "the table stays capped");
  assert.equal(evictContext.room.threads["seed-0|seed-pair"], undefined, "the oldest thread is evicted");
  assert.ok(Object.values(evictContext.room.threads).some(thread => thread.messages[0] && thread.messages[0].text === "new thread"));

  // A repaired one-sided friendship must not also appear as a pending request.
  const ghostState = JSON.parse(JSON.stringify(context.room.snapshot()));
  ghostState.accounts.ada.friends = ["bo"];
  ghostState.accounts.bo.friends = [];
  ghostState.accounts.ada.friendIn = ["bo"];
  ghostState.accounts.ada.friendOut = [];
  ghostState.accounts.bo.friendIn = [];
  ghostState.accounts.bo.friendOut = ["ada"];
  const ghostRoom = makeRoom({ state: ghostState });
  assert.deepEqual(ghostRoom.room.accounts.bo.friends, ["ada"], "a one-sided friendship is repaired both ways");
  assert.deepEqual(ghostRoom.room.accounts.ada.friendIn, [], "a promoted friendship is not also incoming");
  assert.deepEqual(ghostRoom.room.accounts.bo.friendOut, [], "a promoted friendship is not also outgoing");

  // If the missing side's list is already full, the stray link is dropped so
  // the pair cannot get stuck as "already friends" on one side only.
  const cappedGhost = JSON.parse(JSON.stringify(context.room.snapshot()));
  cappedGhost.accounts.ada.friends = ["bo"];
  cappedGhost.accounts.ada.friendIn = [];
  cappedGhost.accounts.ada.friendOut = [];
  cappedGhost.accounts.bo.friends = [];
  cappedGhost.accounts.bo.friendIn = [];
  cappedGhost.accounts.bo.friendOut = [];
  for (let index = 0; index < CALLS_LIMITS.friendMax; index += 1) {
    const key = "fill" + index;
    cappedGhost.accounts[key] = {
      ...cappedGhost.accounts.bo,
      key,
      name: "Fill" + index,
      friends: [],
      friendIn: [],
      friendOut: []
    };
    cappedGhost.accounts.bo.friends.push(key);
  }
  const cappedGhostRoom = makeRoom({ state: cappedGhost });
  assert.ok(!cappedGhostRoom.room.accounts.ada.friends.includes("bo"), "a friendship that cannot fit both sides is dropped");
  assert.equal(cappedGhostRoom.room.accounts.bo.friends.length, CALLS_LIMITS.friendMax, "the full list is left intact");

  console.log("profiles, friends and DMs: ok");
}

console.log("Seuss Calls room tests passed.");
