-- Counts live in Supabase, not in marked-up PDF versions uploaded to
-- Smartsheet. Every tap appends a row; the latest row per item wins. Both
-- tables are append-only like purlin_events: the publishable key can select
-- and insert, nothing else.

-- One row per count change. stage is 'cut' for a cut length sheet, else the
-- drawing check: 'plates', 'beams' or 'fab'. count is absolute, not a delta.
create table if not exists public.ss_counts (
  id            bigint generated always as identity primary key,
  created_at    timestamptz not null default now(),
  client_at     timestamptz,
  work_order_id text not null,
  row_id        text,
  file_name     text not null,
  stage         text not null check (stage in ('cut', 'plates', 'beams', 'fab')),
  item_key      text not null,
  count         integer not null check (count >= 0),
  device        text
);
create index if not exists ss_counts_wo_idx on public.ss_counts (work_order_id, id);

-- What a tablet read from each file: the item list (mark, qty, ...) that the
-- Operations Board totals against, and which Smartsheet attachment version
-- is being counted (source_id) or was declined as a new revision (skip_id).
create table if not exists public.ss_files (
  id            bigint generated always as identity primary key,
  created_at    timestamptz not null default now(),
  work_order_id text not null,
  row_id        text,
  file_name     text not null,
  kind          text not null check (kind in ('cutlist', 'drawings')),
  items         jsonb not null default '[]'::jsonb,
  source_id     text,
  skip_id       text,
  device        text
);
create index if not exists ss_files_wo_idx on public.ss_files (work_order_id, id);

-- Latest row per item / per file. security_invoker so the tables' RLS
-- applies to whoever reads the view.
create or replace view public.ss_counts_latest with (security_invoker = on) as
  select distinct on (work_order_id, file_name, stage, item_key) *
  from public.ss_counts
  order by work_order_id, file_name, stage, item_key, id desc;

create or replace view public.ss_files_latest with (security_invoker = on) as
  select distinct on (work_order_id, file_name) *
  from public.ss_files
  order by work_order_id, file_name, id desc;

alter table public.ss_counts enable row level security;
alter table public.ss_files  enable row level security;

drop policy if exists "anon can read ss_counts"   on public.ss_counts;
drop policy if exists "anon can insert ss_counts" on public.ss_counts;
drop policy if exists "anon can read ss_files"    on public.ss_files;
drop policy if exists "anon can insert ss_files"  on public.ss_files;
create policy "anon can read ss_counts"   on public.ss_counts for select to anon using (true);
create policy "anon can insert ss_counts" on public.ss_counts for insert to anon with check (true);
create policy "anon can read ss_files"    on public.ss_files  for select to anon using (true);
create policy "anon can insert ss_files"  on public.ss_files  for insert to anon with check (true);

grant select, insert on public.ss_counts, public.ss_files to anon;
grant select on public.ss_counts_latest, public.ss_files_latest to anon;
