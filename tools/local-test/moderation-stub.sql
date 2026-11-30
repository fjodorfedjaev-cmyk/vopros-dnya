-- Заглушки для локальной проверки миграции модерации (supabase/moderation/01_moderation.sql).
-- Ставится после profile-stub.sql и всех миграций игр, перед 01_moderation.sql.
alter table public.profiles add column if not exists deleted_at timestamptz;
create or replace function public.has_answered_kind(d date, k text) returns boolean language sql stable security definer set search_path to 'public'
as $$ select exists (select 1 from public.answers where user_id = auth.uid() and day = d and kind = k) $$;
create table if not exists public.comment_reactions (comment_id bigint, user_id uuid, emoji text, primary key (comment_id, user_id));
alter table public.answers add column if not exists kind text default 'question';
create or replace function public.game_week_start() returns timestamptz language sql stable as $$ select date_trunc('week', now()) $$;
alter table public.game_sessions add column if not exists valid boolean default true, add column if not exists score integer, add column if not exists perfects integer, add column if not exists finished_at timestamptz;
alter table public.zigzag_sessions add column if not exists valid boolean default true, add column if not exists score integer, add column if not exists coins integer, add column if not exists finished_at timestamptz;
create table if not exists public.push_subscriptions (user_id uuid, endpoint text, active boolean default true);
