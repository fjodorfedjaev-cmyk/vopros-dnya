-- Локально: ответы, реакции и комментарии — как в рабочей базе (столбцы, ограничения, права, правила RLS),
-- чтобы сайт через shim (localStorage 'local-feed' = '1') писал и читал их по-настоящему, от имени «вошедшего».
-- Порядок: ./full-db.sh ИМЯ && psql … -f feed-stub.sql && psql … -f ../../supabase/comments/01_edit.sql
alter table public.answers add column if not exists updated_at timestamptz not null default now();
update public.answers set body = 'ответ' where body is null;
alter table public.answers alter column body set not null, alter column user_id set not null, alter column day set not null;
do $$ begin
  alter table public.answers add constraint answers_one_per_day unique (user_id, day, kind);
exception when others then null; end $$;
alter table public.reactions add column if not exists created_at timestamptz not null default now();
alter table public.comment_reactions add column if not exists created_at timestamptz not null default now();
alter table public.comments add column if not exists created_at timestamptz not null default now();
do $$ begin
  alter table public.reactions add constraint reactions_one unique (answer_id, user_id);
exception when others then null; end $$;
do $$ begin
  alter table public.comment_reactions add constraint comment_reactions_one unique (comment_id, user_id);
exception when others then null; end $$;
do $$ begin
  alter table public.comments add constraint comments_body_check check (char_length(body) between 1 and 500);
exception when others then null; end $$;

alter table public.answers enable row level security;
alter table public.reactions enable row level security;
alter table public.comments enable row level security;
alter table public.comment_reactions enable row level security;

revoke all on public.answers, public.reactions, public.comments, public.comment_reactions from anon, authenticated;
grant select, delete on public.answers, public.reactions, public.comments, public.comment_reactions to authenticated;
grant insert (body, day, kind, updated_at, user_id, visibility), update (body, day, kind, updated_at, user_id, visibility) on public.answers to authenticated;
grant insert (answer_id, emoji, user_id), update (answer_id, emoji, user_id) on public.reactions to authenticated;
grant insert (comment_id, emoji, user_id), update (comment_id, emoji, user_id) on public.comment_reactions to authenticated;
grant insert (answer_id, body, user_id) on public.comments to authenticated;

drop policy if exists "delete own answer today" on public.answers;
create policy "delete own answer today" on public.answers for delete to authenticated using (user_id = auth.uid() and day = public.today_tallinn());
drop policy if exists "insert own answer today" on public.answers;
create policy "insert own answer today" on public.answers for insert to authenticated with check (public.is_member() and user_id = auth.uid() and day = public.today_tallinn());
drop policy if exists "update own answer today" on public.answers;
create policy "update own answer today" on public.answers for update to authenticated using (user_id = auth.uid() and day = public.today_tallinn())
  with check (user_id = auth.uid() and day = public.today_tallinn());

drop policy if exists "add own reaction" on public.reactions;
create policy "add own reaction" on public.reactions for insert to authenticated with check (public.is_member() and user_id = auth.uid()
  and exists (select 1 from public.answers a where a.id = reactions.answer_id and a.user_id <> auth.uid()));
drop policy if exists "change own reaction" on public.reactions;
create policy "change own reaction" on public.reactions for update to authenticated using (user_id = auth.uid()) with check (public.is_member() and user_id = auth.uid()
  and exists (select 1 from public.answers a where a.id = reactions.answer_id and a.user_id <> auth.uid()));
drop policy if exists "remove own reaction" on public.reactions;
create policy "remove own reaction" on public.reactions for delete to authenticated using (user_id = auth.uid());

drop policy if exists "add own comment reaction" on public.comment_reactions;
create policy "add own comment reaction" on public.comment_reactions for insert to authenticated with check (public.is_member() and user_id = auth.uid()
  and exists (select 1 from public.comments c where c.id = comment_reactions.comment_id and c.user_id <> auth.uid()));
drop policy if exists "change own comment reaction" on public.comment_reactions;
create policy "change own comment reaction" on public.comment_reactions for update to authenticated using (user_id = auth.uid()) with check (public.is_member() and user_id = auth.uid()
  and exists (select 1 from public.comments c where c.id = comment_reactions.comment_id and c.user_id <> auth.uid()));
drop policy if exists "remove own comment reaction" on public.comment_reactions;
create policy "remove own comment reaction" on public.comment_reactions for delete to authenticated using (user_id = auth.uid());

drop policy if exists "delete own comment" on public.comments;
create policy "delete own comment" on public.comments for delete to authenticated using (user_id = auth.uid());

-- сайт получает профиль автора вместе со своим ответом (profiles!answers_user_id_fkey)
grant select on public.profiles to authenticated;
