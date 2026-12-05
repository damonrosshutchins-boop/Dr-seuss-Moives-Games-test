-- This project only allows private Realtime channels. Authorize signed-in
-- members to join the `seuss-calls` topic for chat changes, presence and voice
-- signalling. The calls table RLS policies still decide which rows each member
-- may receive through Postgres Changes.
drop policy if exists "seuss calls realtime read" on realtime.messages;
create policy "seuss calls realtime read"
  on realtime.messages for select
  to authenticated
  using (realtime.topic() = 'seuss-calls');

drop policy if exists "seuss calls realtime write" on realtime.messages;
create policy "seuss calls realtime write"
  on realtime.messages for insert
  to authenticated
  with check (realtime.topic() = 'seuss-calls');
