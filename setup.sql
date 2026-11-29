-- Strategy Backtester: one-time database setup.
-- Run this whole file once in Supabase: SQL Editor -> New query -> paste -> Run.
-- It is safe to run again; it only creates what is missing.

-- ---------- tables ----------

create table if not exists public.strategies (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 120),
  spec        jsonb not null check (octet_length(spec::text) < 100000),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.datasets (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name          text not null check (char_length(name) between 1 and 200),
  symbol        text check (char_length(symbol) <= 20),
  bar_seconds   integer check (bar_seconds > 0),
  bar_count     integer check (bar_count >= 0),
  first_bar     timestamptz,
  last_bar      timestamptz,
  size_bytes    bigint check (size_bytes >= 0),
  storage_path  text not null unique,
  created_at    timestamptz not null default now(),
  constraint datasets_path_is_own_folder check (storage_path like user_id::text || '/%')
);

create table if not exists public.runs (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  strategy_name  text not null check (char_length(strategy_name) <= 120),
  strategy       jsonb not null check (octet_length(strategy::text) < 100000),
  dataset_id     uuid references public.datasets (id) on delete set null,
  dataset_name   text check (char_length(dataset_name) <= 200),
  period_from    date,
  period_to      date,
  stats          jsonb not null check (octet_length(stats::text) < 20000),
  created_at     timestamptz not null default now()
);

create index if not exists strategies_user_idx on public.strategies (user_id, updated_at desc);
create index if not exists datasets_user_idx   on public.datasets   (user_id, created_at desc);
create index if not exists runs_user_idx       on public.runs       (user_id, created_at desc);

-- keep updated_at current
create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;

drop trigger if exists strategies_touch on public.strategies;
create trigger strategies_touch before update on public.strategies
  for each row execute function public.touch_updated_at();

-- per-user limits, so one account cannot fill the free tier
create or replace function public.enforce_row_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare n integer; cap integer := tg_argv[0]::integer;
begin
  execute format('select count(*) from %I.%I where user_id = $1', tg_table_schema, tg_table_name) into n using new.user_id;
  if n >= cap then
    raise exception 'Limit reached: you can keep up to % items here. Delete some to make room.', cap;
  end if;
  return new;
end $$;

drop trigger if exists strategies_limit on public.strategies;
create trigger strategies_limit before insert on public.strategies for each row execute function public.enforce_row_limit('200');
drop trigger if exists datasets_limit on public.datasets;
create trigger datasets_limit before insert on public.datasets for each row execute function public.enforce_row_limit('50');
drop trigger if exists runs_limit on public.runs;
create trigger runs_limit before insert on public.runs for each row execute function public.enforce_row_limit('500');

-- ---------- row level security: each user sees only their own rows ----------

alter table public.strategies enable row level security;
alter table public.datasets   enable row level security;
alter table public.runs       enable row level security;

revoke all on public.strategies, public.datasets, public.runs from anon;
grant select, insert, update, delete on public.strategies, public.datasets, public.runs to authenticated;

do $$
declare t text;
begin
  foreach t in array array['strategies', 'datasets', 'runs'] loop
    execute format('drop policy if exists "own rows: read" on public.%I', t);
    execute format('drop policy if exists "own rows: add" on public.%I', t);
    execute format('drop policy if exists "own rows: change" on public.%I', t);
    execute format('drop policy if exists "own rows: remove" on public.%I', t);
    execute format('create policy "own rows: read" on public.%I for select to authenticated using (user_id = (select auth.uid()))', t);
    execute format('create policy "own rows: add" on public.%I for insert to authenticated with check (user_id = (select auth.uid()))', t);
    execute format('create policy "own rows: change" on public.%I for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t);
    execute format('create policy "own rows: remove" on public.%I for delete to authenticated using (user_id = (select auth.uid()))', t);
  end loop;
end $$;

-- ---------- file storage for uploaded CSVs ----------
-- A private bucket. Each user's files live in a folder named after their user id.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('datasets', 'datasets', false, 52428800, array['text/csv', 'text/plain'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "datasets: read own files" on storage.objects;
drop policy if exists "datasets: add own files" on storage.objects;
drop policy if exists "datasets: change own files" on storage.objects;
drop policy if exists "datasets: remove own files" on storage.objects;

create policy "datasets: read own files" on storage.objects for select to authenticated
  using (bucket_id = 'datasets' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "datasets: add own files" on storage.objects for insert to authenticated
  with check (bucket_id = 'datasets' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "datasets: change own files" on storage.objects for update to authenticated
  using (bucket_id = 'datasets' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'datasets' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "datasets: remove own files" on storage.objects for delete to authenticated
  using (bucket_id = 'datasets' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- ---------- account deletion ----------
-- Called by the app after it has removed the user's files through the Storage API.
-- Deleting the auth user also deletes their strategies, datasets and results (on delete cascade).

create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  delete from auth.users where id = auth.uid();
end $$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
