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

function makeRoom(options = {}) {
  const outbox = [];
  const closed = [];
  const room = new CallsRoom({
    send: (id, message) => outbox.push({ id, message }),
    close: (id, reason) => closed.push({ id, reason }),
    adminPassword: ADMIN,
    superadminPassword: SUPERADMIN,
    ...options
  });
  return { room, outbox, closed };
}

function outcome(outbox, id) {
  const messages = outbox.filter(entry => entry.id === id).map(entry => entry.message);
  return messages.find(message => message.t === "welcome" || message.t === "denied" || message.t === "kicked");
}

async function join(context, id, payload) {
  context.outbox.length = 0;
  await context.room.handle(id, JSON.stringify({ t: "join", ...payload }));
  return outcome(context.outbox, id);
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

  const noPassword = await join(context, "quiet", { name: "Bo", clientId: "client-quiet" });
  assert.equal(noPassword.reason, "password", "a claimed name asks for its password");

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

/* ----------------------------------------------- guest flood / account cap */
{
  const context = makeRoom();
  for (let index = 0; index < CALLS_LIMITS.accountsMax; index += 1) {
    const id = "guest-" + index;
    const welcome = await join(context, id, { name: "Guest " + index, clientId: "client-guest-" + index });
    assert.equal(welcome.t, "welcome", "guest " + index + " joins");
    context.room.leave(id);
  }
  const next = await join(context, "guest-next", { name: "Guest Next", clientId: "client-guest-next" });
  assert.equal(next.t, "welcome", "an inactive guest flood cannot close the room to new names");

  console.log("guest flood and account cap: ok");
}

/* --------------------------------------------------------- custom servers */
{
  const context = makeRoom();
  const owner = await join(context, "owner", { name: "Owner", password: "owner-password", clientId: "client-owner" });
  assert.equal(owner.t, "welcome");

  const guest = await join(context, "guest", { name: "Guest", clientId: "client-guest" });
  assert.equal(guest.t, "welcome");
  assert.equal((await act(context, "guest", "createServer", { name: "Guest Club" })).t, "error", "an unclaimed guest cannot own a server");
  assert.equal(Object.keys(context.room.servers).length, 0, "the refused guest server was not stored");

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

  const outsider = await join(context, "outsider", { name: "Outsider", password: "outside-password", serverId, clientId: "client-outside" });
  assert.equal(outsider.reason, "server", "invite-only servers refuse an outsider");

  const friend = await join(context, "friend", { name: "Friend", password: "friend-password", serverId, invite: created.server.inviteCode, clientId: "client-friend" });
  assert.equal(friend.t, "welcome");
  assert.equal(friend.server.id, serverId);
  assert.equal(friend.you.role, "member", "a valid invite joins a private server as a member");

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

  const guestMember = await join(context, "guest-member", { name: "Guest Member", invite: created.server.inviteCode, clientId: "client-guest-member" });
  assert.equal(guestMember.t, "welcome");
  assert.equal((await act(context, "guest-member", "claimServerAdmin", { code: "rocket-admin" })).t, "error", "an unclaimed guest cannot claim server admin");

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

  await act(context, "friend", "claimServerAdmin", { code: "rocket-admin" });
  assert.equal(context.room.servers[serverId].members.friend.role, "admin", "the server admin code promotes a member");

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

  await act(context, "owner-tab", "chat", { channel: launch.id, text: "T-minus ten" });
  const launchHistory = context.room.servers[serverId].histories[launch.id];
  assert.equal(launchHistory.at(-1).text, "T-minus ten");
  assert.equal(launchHistory.at(-1).channel, launch.id);
  assert.ok(!context.outbox.some(entry => entry.id === "list-check" && entry.message.t === "chat"), "server chat does not leak to another server");

  const superadmin = await join(context, "super", { name: "Root", password: SUPERADMIN, clientId: "client-super" });
  assert.equal(superadmin.you.role, "admin");
  assert.equal(superadmin.you.superadmin, true, "the owner password creates a global superadmin");
  const superTab = await join(context, "super-tab", { token: superadmin.you.token, serverId, clientId: "client-super" });
  assert.equal(superTab.server.id, serverId);
  assert.equal(superTab.you.role, "admin", "superadmin access overrides invite-only");
  assert.ok(!context.room.servers[serverId].members.root, "dynamic superadmin access is not persisted as a server role");

  const globalAdmin = await join(context, "global-admin", { name: "Global Admin", password: ADMIN, clientId: "client-global" });
  const globalAdminTab = await join(context, "global-admin-tab", { token: globalAdmin.you.token, serverId, clientId: "client-global" });
  assert.equal(globalAdminTab.you.role, "admin", "the global admin keeps dynamic server access");
  const globalAdminKey = Object.values(context.room.accounts).find(account => account.name === "Global Admin").key;
  assert.ok(!context.room.servers[serverId].members[globalAdminKey], "global admin access is not persisted as a server role");

  const rejectedBan = await act(context, "friend", "moderate", { action: "ban", target: superTab.you.id });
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
  context.room.servers[serverId].clientBans["orphan-client"] = { at: Date.now(), name: "Orphan" };
  const snapshot = JSON.parse(JSON.stringify(context.room.snapshot()));
  const restarted = makeRoom({ state: snapshot });
  const back = await join(restarted, "owner-back", { token: owner.you.token, serverId, clientId: "client-owner" });
  assert.equal(back.you.role, "owner", "server ownership survives a restart");
  assert.equal(back.server.name, "Rocket Club");
  assert.equal(restarted.room.servers[serverId].histories[launch.id].at(-1).text, "T-minus ten");
  assert.equal(restarted.room.servers[serverId].members[friendKey].role, "admin", "a code-granted server admin survives a restart");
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
  assert.equal(restarted.room.servers[serverId].members[friendKey].role, "member", "rotating the admin code demotes code-granted admins");
  assert.ok(restarted.outbox.some(entry => entry.id === "owner-back" && entry.message.t === "notice" && /demoted/.test(entry.message.message)), "the owner sees the demotion notice");

  restarted.outbox.length = 0;
  await restarted.room.handle("owner-back", JSON.stringify({ t: "deleteServer" }));
  assert.ok(restarted.outbox.some(entry => entry.id === "owner-back" && entry.message.t === "serverDeleted"), "the owner can delete the server");
  assert.ok(!restarted.room.servers[serverId], "a deleted server is removed from storage");

  console.log("custom servers, invites, admin codes and superadmin: ok");
}

console.log("Seuss Calls room tests passed.");
