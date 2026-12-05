-- A banned account can keep a valid auth session, so the channel-level policy
-- must also check the ban flag. The calls table RLS still filters the rows
-- delivered through Postgres Changes; this check also covers presence and
-- broadcast/voice signalling.
drop policy if exists "seuss calls realtime read" on realtime.messages;
create policy "seuss calls realtime read"
  on realtime.messages for select
  to authenticated
  using (
    realtime.topic() = 'seuss-calls'
    and exists (
      select 1
      from calls.profiles p
      where p.id = auth.uid()
        and p.banned = false
    )
  );

drop policy if exists "seuss calls realtime write" on realtime.messages;
create policy "seuss calls realtime write"
  on realtime.messages for insert
  to authenticated
  with check (
    realtime.topic() = 'seuss-calls'
    and exists (
      select 1
      from calls.profiles p
      where p.id = auth.uid()
        and p.banned = false
    )
  );
