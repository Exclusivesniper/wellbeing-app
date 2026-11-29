-- WellBeing app database (Supabase / Postgres)
-- Run once in the Supabase SQL editor.

-- Profiles: one row per user
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null default '' check (char_length(name) <= 40),
  is_admin boolean not null default false,
  created_at timestamptz not null default now()
);

-- Private per-user app data (goals, workouts, food, journal, etc.) for cross-device sync
create table if not exists public.user_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Community feed
create table if not exists public.posts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  grp text not null default 'Wins' check (grp in ('Wins','Fitness','Mindset','Nutrition','Sleep','Questions')),
  body text not null check (char_length(body) between 1 and 500),
  hidden boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists posts_created_idx on public.posts (created_at desc);

create table if not exists public.post_likes (
  post_id uuid references public.posts(id) on delete cascade,
  user_id uuid references auth.users(id) on delete cascade default auth.uid(),
  primary key (post_id, user_id)
);

create table if not exists public.post_reports (
  post_id uuid references public.posts(id) on delete cascade,
  user_id uuid references auth.users(id) on delete cascade default auth.uid(),
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

-- Group challenges
create table if not exists public.challenge_members (
  challenge_id text not null check (challenge_id in ('sleep7','mantra7','move14','water7')),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  days text[] not null default '{}',
  joined_at timestamptz not null default now(),
  primary key (challenge_id, user_id)
);

-- Helper: is the current user an admin (moderator)?
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false)
$$;

-- Auto-hide a post once 3 different people report it
create or replace function public.hide_reported_post() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from public.post_reports where post_id = new.post_id) >= 3 then
    update public.posts set hidden = true where id = new.post_id;
  end if;
  return new;
end $$;
drop trigger if exists on_post_report on public.post_reports;
create trigger on_post_report after insert on public.post_reports
  for each row execute function public.hide_reported_post();

-- Create a profile automatically on sign-up
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, name)
  values (new.id, left(coalesce(new.raw_user_meta_data->>'name', ''), 40))
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Row level security
alter table public.profiles enable row level security;
alter table public.user_state enable row level security;
alter table public.posts enable row level security;
alter table public.post_likes enable row level security;
alter table public.post_reports enable row level security;
alter table public.challenge_members enable row level security;

drop policy if exists "profiles read" on public.profiles;
create policy "profiles read" on public.profiles for select to authenticated using (true);
drop policy if exists "profiles update own" on public.profiles;
create policy "profiles update own" on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid() and is_admin = (select p.is_admin from public.profiles p where p.id = auth.uid()));

drop policy if exists "state own" on public.user_state;
create policy "state own" on public.user_state for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "posts read" on public.posts;
create policy "posts read" on public.posts for select to authenticated using (not hidden or user_id = auth.uid() or public.is_admin());
drop policy if exists "posts insert own" on public.posts;
create policy "posts insert own" on public.posts for insert to authenticated with check (user_id = auth.uid() and hidden = false);
drop policy if exists "posts delete own or admin" on public.posts;
create policy "posts delete own or admin" on public.posts for delete to authenticated using (user_id = auth.uid() or public.is_admin());
drop policy if exists "posts admin update" on public.posts;
create policy "posts admin update" on public.posts for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "likes read" on public.post_likes;
create policy "likes read" on public.post_likes for select to authenticated using (true);
drop policy if exists "likes own" on public.post_likes;
create policy "likes own" on public.post_likes for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "likes delete own" on public.post_likes;
create policy "likes delete own" on public.post_likes for delete to authenticated using (user_id = auth.uid());

drop policy if exists "reports insert own" on public.post_reports;
create policy "reports insert own" on public.post_reports for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "reports read own or admin" on public.post_reports;
create policy "reports read own or admin" on public.post_reports for select to authenticated using (user_id = auth.uid() or public.is_admin());

drop policy if exists "challenges read" on public.challenge_members;
create policy "challenges read" on public.challenge_members for select to authenticated using (true);
drop policy if exists "challenges own" on public.challenge_members;
create policy "challenges own" on public.challenge_members for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- API access for signed-in users only
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.profiles, public.user_state, public.posts, public.post_likes, public.post_reports, public.challenge_members to authenticated;
revoke all on public.profiles, public.user_state, public.posts, public.post_likes, public.post_reports, public.challenge_members from anon;

-- Helper functions are not callable from the public API
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.hide_reported_post() from public, anon, authenticated;
revoke execute on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- Live updates for the feed and challenges
do $$ begin
  begin alter publication supabase_realtime add table public.posts; exception when others then null; end;
  begin alter publication supabase_realtime add table public.post_likes; exception when others then null; end;
  begin alter publication supabase_realtime add table public.challenge_members; exception when others then null; end;
end $$;
