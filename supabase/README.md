# Seuss Calls on Supabase

This directory is the Supabase half of the chat setup. It is intentionally
**schema-first**: the working Seuss Calls lobby still uses the Cloudflare
Durable Object and `calls-room.js`, and no browser code points at Supabase yet.
The migration builds the same room model — `#global`, admin announcements,
profiles, mutes, kicks and bans — with Supabase Auth, Postgres RLS and Realtime.

The migrations are:

```text
supabase/migrations/20261205000000_chat_schema.sql
supabase/migrations/20261205000100_realtime_private.sql
supabase/migrations/20261205000200_realtime_ban_check.sql
```

The first creates the schema and RPCs; the second authorizes the private
`seuss-calls` Realtime channel (the project only allows private channels); the
third adds the ban check to that channel. The first two are applied live; the
third is prepared but not applied yet.

The tables and RPCs live in a dedicated **`calls`** schema, not `public`. This
matters on the existing `seuss-talk` project: its public schema already has an
older chat app (`profiles`, `messages`, and unrelated tables), so the new chat
must not collide with it. The old public tables and its auth trigger are left
alone. Clients use `supabase.schema("calls")`.

## Current hosted state

Applied on 2026-12-05 to the existing project `seuss-talk`
(`cihzaevtdoquseoxxdqf`):

- The project was restored from its INACTIVE/free-plan pause and is healthy.
- The `calls` schema, RPCs, RLS policies, auth trigger, Realtime publication
  and private-channel policies are live; the first two migration versions are
  recorded in `supabase_migrations`. The third migration (the Realtime ban
  check) is prepared but not applied; the live channel still authorizes any
  signed-in account.
- The 49 auth users that already existed were backfilled into `calls.profiles`.
  The old public schema still has its 15 tables and was not modified.
- Anonymous sign-ins are enabled; the hosted Site URL is
  `http://127.0.0.1:10008`, and `supabase/config.jsonc` now matches it for
  local work.
- The API exposes `public, storage, graphql_public, calls`.
- The temporary profile/messages/announcements used for verification were
  deleted; no administrator is promoted yet.
- The browser client is still not wired. The existing Seuss Calls lobby remains
  on its Durable Object until the adapter is added.

## What it creates

| Object | Purpose |
| --- | --- |
| `profiles` | One row per Supabase auth user: username, role, client id, ban and mute state. |
| `messages` | `#global` history, at most 500 characters per message; the newest 50 are retained. |
| `announcements` | Admin-only posts; the newest 30 are retained. |
| `bans` | One ban row per profile; admins can re-ban and unban. |
| `moderation_events` | Kick/mute/unmute/ban/unban events, used for live kick notifications. |
| `send_message(text)` | The only way to post chat. Enforces auth, ban/mute state, 5 messages per 4 seconds, a clean 500-character body and the same line-break handling as `calls-room.js`. |
| `post_announcement(text)` | Admin-only announcement insert; muted admins are refused and each admin is limited to 3 per 20 seconds. |
| `moderate_user(uuid, text, integer)` | Admin-only mute, unmute, kick, ban and unban; the ban list is capped at 60. |
| `set_username(text)` / `set_client_id(text)` | Narrow profile updates, so a browser cannot write `role`, `banned` or `timeout_until`. |
| `is_admin(uuid)` / `can_chat(uuid)` | Helpers used by the RPCs and available to the client. |
| Realtime publication | Inserts/updates for messages, announcements, profiles and moderation events, plus the private-channel policies on `realtime.messages` for the `seuss-calls` topic. The pending third migration adds a ban check to those channel policies. |

Accounts use **Supabase anonymous sign-ins**. The browser signs in with
`supabase.auth.signInAnonymously({ options: { data: { username } } })`; the
`on_auth_user_created_calls` trigger makes the matching profile. Username creation is
race-safe: the trigger retries around the case-insensitive unique index, and a
one-time backfill creates profiles for auth users that existed before this
migration. A collision gets a short numeric suffix.

## Project setup

The CLI is already available through `npx`; Docker is not available on this
machine, so use the hosted Supabase project rather than a local stack.

1. Log in:
   ```bash
   npx --yes supabase@latest login --no-browser
   ```
   Open the printed link in a browser, approve it and enter the verification
   code in the terminal. If that code prompt expires, create a personal access
   token at <https://supabase.com/dashboard/account/tokens> and export it as
   `SUPABASE_ACCESS_TOKEN`; the CLI reads that variable. Never commit the token.

2. List projects/orgs:
   ```bash
   npx --yes supabase@latest projects list
   npx --yes supabase@latest orgs list
   ```

3. Create the local CLI config if `supabase/config.jsonc` is absent:
   ```bash
   npx --yes supabase@latest init
   ```
   It does not overwrite the migration directory. Recent CLI versions write
   `config.jsonc`; older ones write `config.toml`.

4. Create a project if needed. Store the database password in a gitignored file,
   not in this README or a commit:
   ```bash
   npx --yes supabase@latest projects create seuss-calls \
     --org-id <org-id> --region <region> --db-password "<generated-password>" \
     --yes
   ```
   Then link it, with the database password available to the CLI:
   ```bash
   npx --yes supabase@latest link --project-ref <project-ref>
   ```

5. Push the schema to the linked hosted project (omit `--remote` only if you
   have a local Supabase stack running):
   ```bash
   npx --yes supabase@latest db push --remote
   ```
   Keep the database password ready; the CLI may prompt for it, or pass it via
   `SUPABASE_DB_PASSWORD` rather than putting it in shell history.

6. `supabase/config.jsonc` already sets `enable_anonymous_sign_ins` for the
   local stack. In **Supabase Dashboard → Authentication → Providers**, enable
   **Anonymous Sign-Ins** for the hosted project too. In **Project Settings →
   API → Exposed schemas**, add `calls` (keep `public` if the old app still
   uses it). While testing, set the project's Site URL to the arcade origin (or
   `http://127.0.0.1:10008` for local work).

7. Sign in once. Until the client adapter exists, the Auth REST endpoint works
   for the first anonymous profile (use the project URL and the public anon key
   from the dashboard):
   ```bash
   curl -sS -X POST "https://<project-ref>.supabase.co/auth/v1/signup" \
     -H "apikey: <anon-key>" \
     -H "Content-Type: application/json" \
     -d '{"data":{"username":"your-name"}}'
   ```
   Then make the first administrator from the SQL editor:
   ```sql
   update calls.profiles
      set role = 'admin'
    where lower(username) = lower('your-name');
   ```
   There is deliberately no public RPC that grants admin. Never use the
   service-role key in the browser or in the REST call above.

8. Add the public project URL and anon key to the page environment when the
   client is wired in. **Never** put the service-role key in the browser, a
   committed file or this directory. The anon key is public; the service-role
   key is server-only.

## Client calls (for the next step)

```js
// Anonymous sign-in with a display name.
await supabase.auth.signInAnonymously({
  options: { data: { username: "Ada" } }
});

// Send chat through the guarded RPC in the calls schema.
const { data: message, error } = await supabase
  .schema("calls")
  .rpc("send_message", { p_body: text });

// Admin-only.
await supabase.schema("calls").rpc("post_announcement", { p_body: text });
await supabase.schema("calls").rpc("moderate_user", {
  p_target: userId, p_action: "mute", p_minutes: 10
});
```

Realtime for messages and moderation. The project only allows private channels;
the second migration adds the `realtime.messages` policies for this topic, and
the pending third migration adds a ban check to them. Clients must pass
`{ config: { private: true } }`:

```js
supabase
  .channel("seuss-calls", { config: { private: true } })
  .on("postgres_changes",
    { event: "INSERT", schema: "calls", table: "messages" },
    payload => appendMessage(payload.new))
  .on("postgres_changes",
    { event: "INSERT", schema: "calls", table: "moderation_events",
      filter: `target_id=eq.${userId}` },
    payload => handleModeration(payload.new))
  .on("postgres_changes",
    { event: "UPDATE", schema: "calls", table: "profiles",
      filter: `id=eq.${userId}` },
    payload => applyProfileState(payload.new))
  .subscribe();
```

Voice remains WebRTC audio-only. Use the private Realtime
**broadcast/presence** channel for signalling and member presence; the existing
`RTCPeerConnection` code, STUN server and 8-person limit can move over
unchanged. Apply the third migration before enabling voice: until then the
channel does not exclude banned accounts. Supabase does not provide a TURN
relay, so restrictive networks may still need one.

## Security model

- Every table has RLS enabled. The browser receives `select` only for the tables
  it may read; there are no direct insert/update/delete grants.
- All writes are security-definer RPCs with `search_path = calls`. Chat rate
  limiting is enforced inside `send_message` under a per-user advisory lock.
- History is bounded like the old room: `send_message` keeps the newest 50
  messages and `post_announcement` keeps the newest 30 announcements.
- Messages and announcements are hidden from banned profiles; the RPCs refuse
  banned profiles, and both message and announcement RPCs refuse muted profiles.
  A muted admin cannot moderate either, matching the existing room.
- Admins cannot moderate themselves. The `is_admin` check requires
  `role = 'admin'` and `banned = false`. The ban list is capped at 60, matching
  the existing room; re-banning an existing entry updates it instead.
- Bans are attached to the Supabase user. The old custom room also banned the
  random browser client id; this schema stores `profiles.client_id` so an admin
  can see it, but does not yet enforce browser-id bans. A determined visitor can
  create a new anonymous account. If that matters, the next step is an Edge
  Function or a server-side admin check that revokes the auth user as well.
- `moderate_user` keeps `profiles.banned` and the `bans` row in sync; the
  message/announcement RLS reads `profiles.banned`, while the RPCs check both.
  Do not write either table directly: a direct `bans` insert without the flag
  (or the reverse) leaves an inconsistent ban. There is no trigger enforcing
  this for manual SQL.
- Kick is a `moderation_events` row that the client must act on; the schema
  cannot disconnect a socket. The project only allows private Realtime
  channels. The live channel policy authorizes any authenticated account, so a
  banned account can join presence/voice and send broadcast payloads even
  though `calls` RLS hides chat and announcement rows and the RPCs refuse its
  posts. The prepared third migration adds a `profiles.banned` check to the
  channel policy; apply it before enabling voice. Treat every broadcast payload
  as untrusted, and remember that the chat mute is chat-only: a muted account
  can still join voice.
- Anonymous accounts have no password recovery. The current name/password claim
  flow in `calls.js` is not represented here; if password accounts are required,
  use Supabase email/password (or link an identity) instead of anonymous users.

## Current integration status

Not wired on purpose. The existing Seuss Calls lobby, its Durable Object, its
protocol tests (`npm run test:calls`) and the routing audit are untouched and
still working. `scripts/check-arcade-routing.mjs` currently rejects Supabase
references in the root page, `calls.js` and the root README; this directory is
outside that check. The next step is a client adapter (or a replacement of the
old room).

## Verification

After `db push --remote`, run:

```bash
npx --yes supabase@latest db lint --remote --schema calls
```

The 2026-12-05 live suite covered sign-in/profile creation, username changes,
mute/unmute, ban/unban and banned history denial, the 5/4s and 3/20s limits, the
50/30 retention, a private-channel `postgres_changes` delivery, and cleanup.
It did not exercise the kick event, the 60-ban cap, a muted admin, self or
non-admin moderation, announcement/profile/moderation Realtime, or
`client_id`/username collisions. Run those before treating the schema as fully
verified.
