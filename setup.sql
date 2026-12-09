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

-- Folders on the home page. Each user makes their own, in either section, and can nest them.
create table if not exists public.folders (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  section     text not null check (section in ('strategies', 'datasets')),
  name        text not null check (char_length(name) between 1 and 80),
  parent_id   uuid,
  created_at  timestamptz not null default now(),
  constraint folders_id_user unique (id, user_id),
  constraint folders_not_own_parent check (parent_id is null or parent_id <> id)
);

-- Which folder a strategy or CSV sits in (empty = top level).
alter table public.strategies add column if not exists folder_id uuid;
alter table public.datasets   add column if not exists folder_id uuid;

-- Where a CSV came from (TradingView, MetaTrader, …), guessed by the app when it is uploaded.
alter table public.datasets   add column if not exists source text check (char_length(source) <= 80);

-- A folder can only point at a folder that belongs to the same user. If a folder is
-- deleted anyway, what was inside it drops back to the top level.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'folders_parent_own') then
    alter table public.folders add constraint folders_parent_own foreign key (parent_id, user_id)
      references public.folders (id, user_id) on delete set null (parent_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'strategies_folder_own') then
    alter table public.strategies add constraint strategies_folder_own foreign key (folder_id, user_id)
      references public.folders (id, user_id) on delete set null (folder_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'datasets_folder_own') then
    alter table public.datasets add constraint datasets_folder_own foreign key (folder_id, user_id)
      references public.folders (id, user_id) on delete set null (folder_id);
  end if;
end $$;

-- A folder stays in its own section and can never end up inside itself.
create or replace function public.check_folder() returns trigger
language plpgsql set search_path = '' as $$
declare p uuid := new.parent_id; psec text; depth integer := 0;
begin
  if p is null then return new; end if;
  select section into psec from public.folders where id = p;
  if psec is distinct from new.section then
    raise exception 'A folder can only go inside a folder in the same section.';
  end if;
  while p is not null loop
    if p = new.id then raise exception 'A folder cannot go inside itself.'; end if;
    depth := depth + 1;
    if depth > 32 then raise exception 'Folders can be nested up to 32 levels deep.'; end if;
    select parent_id into p from public.folders where id = p;
  end loop;
  return new;
end $$;

drop trigger if exists folders_check on public.folders;
create trigger folders_check before insert or update of parent_id, section on public.folders
  for each row execute function public.check_folder();

create index if not exists folders_user_idx    on public.folders    (user_id, section);
create index if not exists strategies_user_idx on public.strategies (user_id, updated_at desc);
create index if not exists datasets_user_idx   on public.datasets   (user_id, created_at desc);
create index if not exists runs_user_idx       on public.runs       (user_id, created_at desc);

-- keep updated_at current
create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- moving a strategy into a folder is not an edit, so only name and rule changes count
  if tg_op = 'INSERT' or new.name is distinct from old.name or new.spec is distinct from old.spec then
    new.updated_at := now();
  end if;
  return new;
end $$;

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
drop trigger if exists folders_limit on public.folders;
create trigger folders_limit before insert on public.folders for each row execute function public.enforce_row_limit('300');

-- ---------- row level security: each user sees only their own rows ----------

alter table public.strategies enable row level security;
alter table public.datasets   enable row level security;
alter table public.runs       enable row level security;
alter table public.folders    enable row level security;

revoke all on public.strategies, public.datasets, public.runs, public.folders from anon;
grant select, insert, update, delete on public.strategies, public.datasets, public.runs, public.folders to authenticated;

do $$
declare t text;
begin
  foreach t in array array['strategies', 'datasets', 'runs', 'folders'] loop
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

-- ---------- storage quota ----------
-- Each account can keep up to this many bytes of uploaded CSVs. Change the number here and
-- run the file again to raise or lower it; the app reads it from the database.
create or replace function public.storage_quota_bytes() returns bigint
language sql immutable set search_path = '' as $$ select 104857600::bigint $$;   -- 100 MB

-- Bytes the signed-in user's files take up. Runs with the caller's rights, so it only ever
-- sees their own files.
create or replace function public.my_storage_used() returns bigint
language sql stable set search_path = '' as $$
  select coalesce(sum((o.metadata->>'size')::bigint), 0)::bigint from storage.objects o
  where o.bucket_id = 'datasets' and (storage.foldername(o.name))[1] = (select auth.uid())::text
$$;

-- What the home page's storage meter shows.
create or replace function public.my_storage() returns json
language sql stable set search_path = '' as $$
  select json_build_object('used', public.my_storage_used(), 'quota', public.storage_quota_bytes())
$$;

revoke all on function public.storage_quota_bytes(), public.my_storage_used(), public.my_storage() from public, anon;
grant execute on function public.storage_quota_bytes(), public.my_storage_used(), public.my_storage() to authenticated;

drop policy if exists "datasets: read own files" on storage.objects;
drop policy if exists "datasets: add own files" on storage.objects;
drop policy if exists "datasets: change own files" on storage.objects;
drop policy if exists "datasets: remove own files" on storage.objects;

create policy "datasets: read own files" on storage.objects for select to authenticated
  using (bucket_id = 'datasets' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "datasets: add own files" on storage.objects for insert to authenticated
  with check (bucket_id = 'datasets' and (storage.foldername(name))[1] = (select auth.uid())::text
              and public.my_storage_used() < public.storage_quota_bytes());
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
