-- Stock Checker account sync: run once in the Supabase SQL editor of your own project.
-- One row per signed-in user. Row-level security means a user can only ever read or write their own row.
create table if not exists public.backups (
  user_id uuid primary key references auth.users (id) on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.backups enable row level security;
drop policy if exists "own row: read" on public.backups;
drop policy if exists "own row: insert" on public.backups;
drop policy if exists "own row: update" on public.backups;
drop policy if exists "own row: delete" on public.backups;
create policy "own row: read" on public.backups for select to authenticated using (auth.uid() = user_id);
create policy "own row: insert" on public.backups for insert to authenticated with check (auth.uid() = user_id);
create policy "own row: update" on public.backups for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own row: delete" on public.backups for delete to authenticated using (auth.uid() = user_id);
-- "Delete my account and data": removes the signed-in user, and the row goes with it (on delete cascade).
create or replace function public.delete_my_account() returns void
language sql security definer set search_path = public, auth as $$
  delete from auth.users where id = auth.uid();
$$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
