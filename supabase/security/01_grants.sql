-- Миграция security_01_grants: убрать лишние права (аудит 30.11.2026).
-- Ничего в данных не меняет. Сайт и игры работают как раньше: им нужны только права «вошедшего участника».

-- 1. Аноним (без входа) не должен иметь никаких прав на таблицы.
--    Были полные права на fill_prompts и daily_fills (спасала только защита строк).
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;

-- 2. TRUNCATE / REFERENCES / TRIGGER не нужны ни анониму, ни вошедшим.
revoke truncate, references, trigger on all tables in schema public from authenticated;

-- 3. Колонки, которые сайт меняет напрямую (остальное — только через функции базы).
--    answers: сайт сохраняет ответ через upsert (user_id, day, kind, body, updated_at) — их оставляем.
--    id и created_at менять нельзя.
revoke insert, update on public.answers from authenticated;
grant insert (user_id, day, kind, body, updated_at) on public.answers to authenticated;
grant update (user_id, day, kind, body, updated_at) on public.answers to authenticated;

--    profiles: сайт меняет только имя, цвет, аватар и знак. Создаёт профиль только join_with_code.
revoke insert, update on public.profiles from authenticated;
grant update (display_name, color, avatar, zodiac) on public.profiles to authenticated;

--    comments: только добавить (и удалить свой — правило защиты строк). Править нельзя.
revoke insert, update on public.comments from authenticated;
grant insert (answer_id, user_id, body) on public.comments to authenticated;

--    reactions / comment_reactions: upsert (цель, user_id, emoji).
revoke insert, update on public.reactions from authenticated;
grant insert (answer_id, user_id, emoji) on public.reactions to authenticated;
grant update (answer_id, user_id, emoji) on public.reactions to authenticated;
revoke insert, update on public.comment_reactions from authenticated;
grant insert (comment_id, user_id, emoji) on public.comment_reactions to authenticated;
grant update (comment_id, user_id, emoji) on public.comment_reactions to authenticated;

-- 4. Функции: аноним не вызывает ни одну. Кто из вошедших мог вызвать — может и дальше.
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_ok
           from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p') loop
    if f.auth_ok then execute format('grant execute on function %s to authenticated', f.sig); end if;
    execute format('revoke execute on function %s from public, anon', f.sig);
  end loop;
end $$;

-- Триггерную функцию вызывать вручную незачем.
revoke execute on function public.check_poll_answer() from authenticated;

-- 5. Новые таблицы, последовательности и функции больше не получают права анонима сами собой.
alter default privileges for role postgres in schema public revoke all on tables from anon;
alter default privileges for role postgres in schema public revoke all on sequences from anon;
alter default privileges for role postgres in schema public revoke all on functions from anon;
