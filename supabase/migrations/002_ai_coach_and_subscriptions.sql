-- Applied Nov 29 2026: AI coach daily limit + AI Coach Pro subscriptions
create table if not exists public.ai_usage (user_id uuid not null references auth.users(id) on delete cascade, day date not null default (now() at time zone 'utc')::date, count int not null default 0, primary key (user_id, day));
alter table public.ai_usage enable row level security;
create policy "ai usage read own" on public.ai_usage for select to authenticated using (user_id = auth.uid());
create or replace function public.bump_ai_usage() returns int language plpgsql security definer set search_path = public as $$
declare n int; begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  insert into public.ai_usage (user_id, day, count) values (auth.uid(), (now() at time zone 'utc')::date, 1)
  on conflict (user_id, day) do update set count = public.ai_usage.count + 1 returning count into n;
  return n; end $$;
revoke execute on function public.bump_ai_usage() from public, anon;
grant execute on function public.bump_ai_usage() to authenticated;
create table if not exists public.subscriptions (user_id uuid primary key references auth.users(id) on delete cascade, status text not null default 'none', current_period_end timestamptz, stripe_customer_id text, stripe_subscription_id text unique, updated_at timestamptz not null default now());
alter table public.subscriptions enable row level security;
create policy "subscription read own" on public.subscriptions for select to authenticated using (user_id = auth.uid());
