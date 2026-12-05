// Protocol tests for the shared Seuss Calls room. No network or browser is
// involved: the room is driven directly with a fake send/close so the same
// module the Worker and the dev server use is covered here.
//
// The admin password in these tests is a test value, not the room's real one.
import assert from "node:assert/strict";
import { CallsRoom, CALLS_LIMITS } from "../calls-room.js";

const ADMIN = "test-admin-password";
const MEMBER = "member-password";

function makeRoom(options = {}) {
  const outbox = [];
  const closed = [];
  const room = new CallsRoom({
    send: (id, message) => outbox.push({ id, message }),
    close: (id, reason) => closed.push({ id, reason }),
    adminPassword: ADMIN,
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

console.log("Seuss Calls room tests passed.");
