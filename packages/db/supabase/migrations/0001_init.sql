-- Supabase / PostgreSQL initial schema for commercial SaaS billing & usage metering

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  plan text not null default 'free' check (plan in ('free', 'pro', 'power')),
  billing_customer_id text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.subscriptions (
  id text primary key, -- Polar.sh or Lemon Squeezy subscription ID
  user_id uuid not null references public.profiles(id) on delete cascade,
  provider text not null check (provider in ('polar', 'lemonsqueezy', 'stripe')),
  plan text not null check (plan in ('free', 'pro', 'power')),
  status text not null check (status in ('active', 'trialing', 'past_due', 'canceled')),
  current_period_start timestamptz not null,
  current_period_end timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.usage_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  model text not null,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  status text not null default 'ok',
  created_at timestamptz not null default now()
);

create index if not exists idx_usage_events_user_created
  on public.usage_events (user_id, created_at desc);

create table if not exists public.desktop_auth_codes (
  code text primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  expires_at timestamptz not null,
  consumed_at timestamptz
);

-- Enable Row-Level Security
alter table public.profiles enable row level security;
alter table public.subscriptions enable row level security;
alter table public.usage_events enable row level security;
alter table public.desktop_auth_codes enable row level security;

-- Users can read their own profile, subscription, and usage
create policy "Users can view own profile"
  on public.profiles for select
  using (auth.uid() = id);

create policy "Users can view own subscriptions"
  on public.subscriptions for select
  using (auth.uid() = user_id);

create policy "Users can view own usage"
  on public.usage_events for select
  using (auth.uid() = user_id);

