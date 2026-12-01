-- Заглушка для локальной проверки с миграцией приглашений (invites/01_invites.sql): поля аккаунта, которые есть в Supabase.
alter table auth.users add column if not exists email text, add column if not exists email_confirmed_at timestamptz default now(),
  add column if not exists raw_user_meta_data jsonb not null default '{}'::jsonb, add column if not exists created_at timestamptz default now();
create table if not exists public.invite_codes (code text primary key);
