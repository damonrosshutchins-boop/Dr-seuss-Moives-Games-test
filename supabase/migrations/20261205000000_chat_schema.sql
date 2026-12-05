-- Seuss Calls chat schema for Supabase.
--
-- This is the first, project-side half of the Supabase chat setup. The existing
-- Seuss Calls lobby still runs on its Cloudflare Durable Object; nothing in the
-- browser points at these tables yet. The schema is shaped for the same lobby:
-- a global text channel, admin-only announcements, member roles, mutes, kicks,
-- bans, presence (Realtime) and WebRTC signalling (Realtime broadcast).
--
-- Accounts use Supabase anonymous sign-ins. The browser signs in anonymously
-- with a username in the user metadata; the trigger below creates a profile.
-- There is no service-role key in the client: every write goes through a
-- security-definer RPC, and every table has RLS enabled. Treat the service-role
-- key as server-only (Edge Function or trusted admin script), never in the page.
--
-- Apply with:
--   npx supabase@latest link --project-ref <project-ref>
--   npx supabase@latest db push --remote
--
-- The local supabase/config.jsonc enables anonymous sign-ins; enable them in
-- the hosted dashboard too, then add the project URL + anon key to the page.

create schema if not exists calls;

grant usage on schema calls to anon, authenticated;

/* --------------------------------------------------------------- profiles */

create table if not exists calls.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null,
  role text not null default 'member' check (role in ('member', 'admin')),
  client_id text,
  banned boolean not null default false,
  timeout_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_username_length check (char_length(username) between 2 and 24),
  constraint profiles_username_no_control check (username !~ '[[:cntrl:]]'),
  constraint profiles_client_id_format check (
    client_id is null or client_id ~ '^[A-Za-z0-9_-]{8,64}$'
  )
);

create unique index if not exists profiles_username_lower_key
  on calls.profiles (lower(username));

/* --------------------------------------------------------------- messages */

create table if not exists calls.messages (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references calls.profiles (id) on delete cascade,
  author_name text not null,
  role text not null default 'member' check (role in ('member', 'admin')),
  channel text not null default 'global' check (channel in ('global')),
  body text not null,
  created_at timestamptz not null default now(),
  constraint messages_body_length check (char_length(body) between 1 and 500),
  -- Keep the newline/tab characters cleanText preserves; reject other controls.
  constraint messages_body_no_control check (
    translate(body, E'\t\n\r', '') !~ '[[:cntrl:]]'
  ),
  constraint messages_author_name_length check (char_length(author_name) between 2 and 24)
);

create index if not exists messages_channel_created_idx
  on calls.messages (channel, created_at desc, id desc);

create index if not exists messages_created_id_idx
  on calls.messages (created_at desc, id desc);

create index if not exists messages_author_created_idx
  on calls.messages (author_id, created_at desc);

/* ---------------------------------------------------------- announcements */

create table if not exists calls.announcements (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references calls.profiles (id) on delete cascade,
  author_name text not null,
  body text not null,
  created_at timestamptz not null default now(),
  constraint announcements_body_length check (char_length(body) between 1 and 500),
  -- Keep the newline/tab characters cleanText preserves; reject other controls.
  constraint announcements_body_no_control check (
    translate(body, E'\t\n\r', '') !~ '[[:cntrl:]]'
  ),
  constraint announcements_author_name_length check (char_length(author_name) between 2 and 24)
);

create index if not exists announcements_created_idx
  on calls.announcements (created_at desc, id desc);

create index if not exists announcements_author_created_idx
  on calls.announcements (author_id, created_at desc);

/* ------------------------------------------------------------------ bans */

create table if not exists calls.bans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references calls.profiles (id) on delete cascade,
  reason text not null default '',
  created_by uuid references calls.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint bans_reason_length check (char_length(reason) <= 200)
);

create unique index if not exists bans_user_key on calls.bans (user_id);

/* ------------------------------------------------------ moderation events */

-- Kick is an event rather than a stored flag. The target subscribes to its own
-- events and disconnects; mute/ban also live on the profile so the rule is
-- enforced on every message and announcement.
create table if not exists calls.moderation_events (
  id bigint generated always as identity primary key,
  target_id uuid not null references calls.profiles (id) on delete cascade,
  action text not null check (action in ('kick', 'mute', 'unmute', 'ban', 'unban')),
  until timestamptz,
  created_by uuid references calls.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists moderation_events_target_created_idx
  on calls.moderation_events (target_id, created_at desc);

/* -------------------------------------------------------------- utilities */

create or replace function calls.clean_chat_body(p_body text)
returns text
language plpgsql
immutable
as $$
declare
  value text;
begin
  value := coalesce(p_body, '');
  -- Match calls-room.js cleanText: drop controls but keep tab, LF and CR long
  -- enough to normalise line endings; do not collapse ordinary spaces.
  value := translate(
    value,
    chr(1) || chr(2) || chr(3) || chr(4) || chr(5) || chr(6) || chr(7) ||
    chr(8) || chr(11) || chr(12) || chr(14) || chr(15) || chr(16) ||
    chr(17) || chr(18) || chr(19) || chr(20) || chr(21) || chr(22) ||
    chr(23) || chr(24) || chr(25) || chr(26) || chr(27) || chr(28) ||
    chr(29) || chr(30) || chr(31) || chr(127),
    ''
  );
  value := regexp_replace(value, E'\r\n?', E'\n', 'g');
  value := regexp_replace(value, E'\n{3,}', E'\n\n', 'g');
  value := btrim(value, E' \t\n\r');
  return left(value, 500);
end;
$$;

create or replace function calls.clean_username(p_username text)
returns text
language sql
immutable
as $$
  with cleaned as (
    select btrim(
      regexp_replace(
        regexp_replace(coalesce(p_username, ''), '[[:cntrl:]]', '', 'g'),
        '[[:space:]]+', ' ', 'g'
      )
    ) as value
  )
  select case
    when char_length(value) between 2 and 24 then value
    when char_length(value) > 24 then left(value, 24)
    else ''
  end
  from cleaned;
$$;

-- Internal helper shared by the auth trigger, the one-time backfill below, and
-- the username RPC. It retries around the case-insensitive username unique
-- index, so two simultaneous sign-ups asking for the same name cannot make the
-- whole auth insert fail. Clients cannot execute it.
create or replace function calls.ensure_profile(
  p_user uuid,
  p_username text default null
)
returns void
language plpgsql
security definer
set search_path = calls
as $$
declare
  base text;
  candidate text;
  suffix integer := 0;
begin
  if p_user is null then
    raise exception 'user id required' using errcode = '22023';
  end if;
  if exists (select 1 from calls.profiles where id = p_user) then
    return;
  end if;

  base := nullif(calls.clean_username(p_username), '');
  if base is null then
    base := 'guest-' || left(p_user::text, 8);
  end if;
  base := left(base, 24);

  loop
    suffix := suffix + 1;
    if suffix = 1 then
      candidate := base;
    else
      candidate := left(base, greatest(2, 24 - char_length(suffix::text) - 1))
        || '-' || suffix::text;
    end if;

    begin
      insert into calls.profiles (id, username) values (p_user, candidate);
      return;
    exception
      when unique_violation then
        if exists (select 1 from calls.profiles where id = p_user) then
          return;
        end if;
        if suffix >= 99 then
          insert into calls.profiles (id, username)
          values (p_user, 'guest-' || left(replace(p_user::text, '-', ''), 18))
          on conflict (id) do nothing;
          return;
        end if;
    end;
  end loop;
end;
$$;

create or replace function calls.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists profiles_touch_updated_at on calls.profiles;
create trigger profiles_touch_updated_at
before update on calls.profiles
for each row execute function calls.touch_updated_at();

/* ---------------------------------------------------------- new auth user */

-- Supabase creates the auth user first; this trigger creates the matching
-- profile. Names are unique case-insensitively. A collision gets a short numeric
-- suffix, and a missing/too-short name becomes guest-<id prefix>.
create or replace function calls.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = calls
as $$
begin
  -- ensure_profile retries on a username race, so simultaneous sign-ups with
  -- the same requested name cannot fail the auth insert.
  perform calls.ensure_profile(new.id, new.raw_user_meta_data ->> 'username');
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_calls on auth.users;
create trigger on_auth_user_created_calls
after insert on auth.users
for each row execute function calls.handle_new_user();

-- Auth users created before this migration also need a profile. The trigger
-- only covers new sign-ups; this one-time loop fills the gap without changing
-- an existing profile.
do $$
declare
  existing record;
begin
  for existing in
    select u.id, u.raw_user_meta_data
    from auth.users u
    where not exists (
      select 1 from calls.profiles p where p.id = u.id
    )
  loop
    perform calls.ensure_profile(
      existing.id,
      existing.raw_user_meta_data ->> 'username'
    );
  end loop;
end;
$$;

/* --------------------------------------------------------------- helpers */

create or replace function calls.is_admin(p_user uuid default auth.uid())
returns boolean
language sql
stable
security definer
set search_path = calls
as $$
  select exists (
    select 1
    from calls.profiles p
    where p.id = p_user
      and p.role = 'admin'
      and p.banned = false
  );
$$;

create or replace function calls.can_chat(p_user uuid default auth.uid())
returns boolean
language sql
stable
security definer
set search_path = calls
as $$
  select exists (
    select 1
    from calls.profiles p
    where p.id = p_user
      and p.banned = false
      and (p.timeout_until is null or p.timeout_until <= now())
  );
$$;

/* ---------------------------------------------------------- profile RPCs */

create or replace function calls.set_username(p_username text)
returns text
language plpgsql
security definer
set search_path = calls
as $$
declare
  actor_id uuid := auth.uid();
  cleaned text;
begin
  if actor_id is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  cleaned := calls.clean_username(p_username);
  if cleaned is null or char_length(cleaned) < 2 then
    raise exception 'name too short' using errcode = '22023';
  end if;
  update calls.profiles
    set username = cleaned
    where id = actor_id;
  return cleaned;
exception
  when unique_violation then
    raise exception 'name already taken' using errcode = '23505';
end;
$$;

create or replace function calls.set_client_id(p_client_id text)
returns void
language plpgsql
security definer
set search_path = calls
as $$
declare
  actor_id uuid := auth.uid();
  cleaned text := nullif(btrim(coalesce(p_client_id, '')), '');
begin
  if actor_id is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if cleaned is not null and cleaned !~ '^[A-Za-z0-9_-]{8,64}$' then
    raise exception 'invalid client id' using errcode = '22023';
  end if;
  update calls.profiles set client_id = cleaned where id = actor_id;
end;
$$;

/* ------------------------------------------------------------- send chat */

create or replace function calls.send_message(p_body text)
returns calls.messages
language plpgsql
security definer
set search_path = calls
as $$
declare
  actor_id uuid := auth.uid();
  actor calls.profiles;
  body text;
  recent bigint;
  message calls.messages;
begin
  if actor_id is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  -- Serialise one account's sends so two tabs cannot both pass the rate check.
  perform pg_advisory_xact_lock(hashtext('seuss-calls:' || actor_id::text)::bigint);

  select * into actor from calls.profiles where id = actor_id;
  if not found then
    raise exception 'profile missing' using errcode = 'P0001';
  end if;
  if actor.banned or exists (
    select 1 from calls.bans b where b.user_id = actor_id
  ) then
    raise exception 'banned' using errcode = 'P0001';
  end if;
  if actor.timeout_until is not null and actor.timeout_until > now() then
    raise exception 'muted until %', actor.timeout_until using errcode = 'P0001';
  end if;

  select count(*) into recent
    from calls.messages
    where author_id = actor_id
      and created_at > now() - interval '4 seconds';
  if recent >= 5 then
    raise exception 'sending too quickly' using errcode = 'P0001';
  end if;

  body := calls.clean_chat_body(p_body);
  if body is null or char_length(body) < 1 then
    raise exception 'empty message' using errcode = '22023';
  end if;

  insert into calls.messages (author_id, author_name, role, body)
  values (actor_id, actor.username, actor.role, body)
  returning * into message;

  -- Match the existing in-memory room: keep only the newest 50 messages.
  delete from calls.messages
  where id not in (
    select id
    from calls.messages
    order by created_at desc, id desc
    limit 50
  );

  return message;
end;
$$;

/* ---------------------------------------------------------- announcements */

create or replace function calls.post_announcement(p_body text)
returns calls.announcements
language plpgsql
security definer
set search_path = calls
as $$
declare
  actor_id uuid := auth.uid();
  actor calls.profiles;
  body text;
  recent bigint;
  announcement calls.announcements;
begin
  if actor_id is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not calls.is_admin(actor_id) then
    raise exception 'admin only' using errcode = '42501';
  end if;

  select * into actor from calls.profiles where id = actor_id;
  if not found then
    raise exception 'profile missing' using errcode = 'P0001';
  end if;
  -- A muted admin cannot announce.
  if not calls.can_chat(actor_id) then
    raise exception 'muted or banned' using errcode = 'P0001';
  end if;

  -- The existing room allows three announcements per admin per 20 seconds.
  perform pg_advisory_xact_lock(hashtext('seuss-announce:' || actor_id::text)::bigint);
  select count(*) into recent
    from calls.announcements
    where author_id = actor_id
      and created_at > now() - interval '20 seconds';
  if recent >= 3 then
    raise exception 'announcing too quickly' using errcode = 'P0001';
  end if;

  body := calls.clean_chat_body(p_body);
  if body is null or char_length(body) < 1 then
    raise exception 'empty announcement' using errcode = '22023';
  end if;

  insert into calls.announcements (author_id, author_name, body)
  values (actor_id, actor.username, body)
  returning * into announcement;

  -- Match the existing in-memory room: keep only the newest 30 announcements.
  delete from calls.announcements
  where id not in (
    select id
    from calls.announcements
    order by created_at desc, id desc
    limit 30
  );

  return announcement;
end;
$$;

/* ------------------------------------------------------------- moderation */

create or replace function calls.moderate_user(
  p_target uuid,
  p_action text,
  p_minutes integer default 10
)
returns jsonb
language plpgsql
security definer
set search_path = calls
as $$
declare
  actor_id uuid := auth.uid();
  action text := lower(btrim(coalesce(p_action, '')));
  target calls.profiles;
  minutes integer := greatest(1, least(coalesce(p_minutes, 10), 1440));
  until_at timestamptz;
begin
  if actor_id is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not calls.is_admin(actor_id) then
    raise exception 'admin only' using errcode = '42501';
  end if;
  -- Match calls-room.js: a muted admin cannot moderate until the mute expires.
  if not calls.can_chat(actor_id) then
    raise exception 'muted' using errcode = 'P0001';
  end if;
  if p_target is null or p_target = actor_id then
    raise exception 'cannot moderate yourself' using errcode = '22023';
  end if;

  select * into target from calls.profiles where id = p_target for update;
  if not found then
    raise exception 'target not found' using errcode = 'P0001';
  end if;

  if action = 'mute' then
    until_at := now() + make_interval(mins => minutes);
    update calls.profiles set timeout_until = until_at where id = p_target;
    insert into calls.moderation_events (target_id, action, until, created_by)
      values (p_target, 'mute', until_at, actor_id);
  elsif action = 'unmute' then
    update calls.profiles set timeout_until = null where id = p_target;
    insert into calls.moderation_events (target_id, action, created_by)
      values (p_target, 'unmute', actor_id);
  elsif action = 'kick' then
    insert into calls.moderation_events (target_id, action, created_by)
      values (p_target, 'kick', actor_id);
  elsif action = 'ban' then
    -- Match calls-room.js: refuse a new ban once the 60-entry list is full.
    -- Re-banning an existing entry is allowed; the lock prevents two admins
    -- from both passing the cap check in parallel.
    if not exists (select 1 from calls.bans where user_id = p_target) then
      lock table calls.bans in share row exclusive mode;
      if (select count(*) from calls.bans) >= 60 then
        raise exception 'ban list is full' using errcode = 'P0001';
      end if;
    end if;
    update calls.profiles set banned = true, timeout_until = null where id = p_target;
    insert into calls.bans (user_id, reason, created_by)
      values (p_target, 'Banned by an admin', actor_id)
      on conflict (user_id) do update
        set reason = excluded.reason,
            created_by = excluded.created_by,
            created_at = now();
    insert into calls.moderation_events (target_id, action, created_by)
      values (p_target, 'ban', actor_id);
  elsif action = 'unban' then
    update calls.profiles set banned = false where id = p_target;
    delete from calls.bans where user_id = p_target;
    insert into calls.moderation_events (target_id, action, created_by)
      values (p_target, 'unban', actor_id);
  else
    raise exception 'unknown moderation action' using errcode = '22023';
  end if;

  return jsonb_build_object(
    'action', action,
    'target', p_target,
    'until', until_at
  );
end;
$$;

/* --------------------------------------------------------- access control */

alter table calls.profiles enable row level security;
alter table calls.messages enable row level security;
alter table calls.announcements enable row level security;
alter table calls.bans enable row level security;
alter table calls.moderation_events enable row level security;

-- Profiles are the public member list. Writes go through the RPCs above.
drop policy if exists "profiles readable by signed-in members" on calls.profiles;
create policy "profiles readable by signed-in members"
  on calls.profiles for select
  to authenticated
  using (auth.uid() is not null);

-- Messages and announcements are read-only to the browser. Banned members do
-- not receive history or new rows; the RPC also refuses their writes.
drop policy if exists "messages readable by signed-in unbanned members" on calls.messages;
create policy "messages readable by signed-in unbanned members"
  on calls.messages for select
  to authenticated
  using (
    exists (
      select 1 from calls.profiles p
      where p.id = auth.uid() and p.banned = false
    )
  );

drop policy if exists "announcements readable by signed-in unbanned members" on calls.announcements;
create policy "announcements readable by signed-in unbanned members"
  on calls.announcements for select
  to authenticated
  using (
    exists (
      select 1 from calls.profiles p
      where p.id = auth.uid() and p.banned = false
    )
  );

drop policy if exists "bans readable by admins" on calls.bans;
create policy "bans readable by admins"
  on calls.bans for select
  to authenticated
  using (calls.is_admin(auth.uid()));

drop policy if exists "moderation events readable by target or admin" on calls.moderation_events;
create policy "moderation events readable by target or admin"
  on calls.moderation_events for select
  to authenticated
  using (target_id = auth.uid() or calls.is_admin(auth.uid()));

/* --------------------------------------------------------------- grants */

revoke all on table calls.profiles from anon, authenticated;
revoke all on table calls.messages from anon, authenticated;
revoke all on table calls.announcements from anon, authenticated;
revoke all on table calls.bans from anon, authenticated;
revoke all on table calls.moderation_events from anon, authenticated;

grant select on table calls.profiles to authenticated;
grant select on table calls.messages to authenticated;
grant select on table calls.announcements to authenticated;
grant select on table calls.bans to authenticated;
grant select on table calls.moderation_events to authenticated;

revoke all on function calls.is_admin(uuid) from public, anon;
revoke all on function calls.can_chat(uuid) from public, anon;
revoke all on function calls.send_message(text) from public, anon;
revoke all on function calls.post_announcement(text) from public, anon;
revoke all on function calls.moderate_user(uuid, text, integer) from public, anon;
revoke all on function calls.set_username(text) from public, anon;
revoke all on function calls.set_client_id(text) from public, anon;
revoke all on function calls.clean_chat_body(text) from public, anon, authenticated;
revoke all on function calls.clean_username(text) from public, anon, authenticated;
revoke all on function calls.ensure_profile(uuid, text) from public, anon, authenticated;
-- Trigger functions keep their default EXECUTE grant: the auth service fires
-- handle_new_user as supabase_auth_admin, and revoking PUBLIC here can make
-- anonymous sign-ups fail. They return trigger and cannot be called directly.

grant execute on function calls.is_admin(uuid) to authenticated;
grant execute on function calls.can_chat(uuid) to authenticated;
grant execute on function calls.send_message(text) to authenticated;
grant execute on function calls.post_announcement(text) to authenticated;
grant execute on function calls.moderate_user(uuid, text, integer) to authenticated;
grant execute on function calls.set_username(text) to authenticated;
grant execute on function calls.set_client_id(text) to authenticated;

/* --------------------------------------------------------------- realtime */

-- Postgres changes carry new chat, announcements, profile mutes/bans and kick
-- events. Realtime applies the same select policies above. Voice signalling and
-- presence use Realtime broadcast/presence channels, not tables.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'calls'
        and tablename = 'messages'
    ) then
      execute 'alter publication supabase_realtime add table calls.messages';
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'calls'
        and tablename = 'announcements'
    ) then
      execute 'alter publication supabase_realtime add table calls.announcements';
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'calls'
        and tablename = 'profiles'
    ) then
      execute 'alter publication supabase_realtime add table calls.profiles';
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'calls'
        and tablename = 'moderation_events'
    ) then
      execute 'alter publication supabase_realtime add table calls.moderation_events';
    end if;
  end if;
end;
$$;

comment on table calls.profiles is
  'Seuss Calls member profiles, one per Supabase auth user.';
comment on function calls.send_message(text) is
  'Validates auth, ban/mute state, rate limit and body, then inserts a #global message.';
comment on function calls.moderate_user(uuid, text, integer) is
  'Admin-only mute, unmute, kick, ban and unban for a Seuss Calls profile.';
