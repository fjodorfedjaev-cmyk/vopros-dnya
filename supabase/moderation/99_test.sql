-- МОДЕРАЦИЯ: самоотменяющийся тест (база Supabase, после 01_moderation.sql; дуэли на время теста включает сам). В конце намеренно падает — всё откатывается.
-- Участники: A, B (будут заблокированы друг с другом), C (третий), D (будет ограничен), M — модератор (первый из moderators).
do $test$
declare
  res text := ''; e text; n integer; n2 integer; t text; v jsonb; r bigint; rep bigint; rep2 bigint; rep3 bigint;
  ua uuid := gen_random_uuid(); ub uuid := gen_random_uuid(); uc uuid := gen_random_uuid(); ud uuid := gen_random_uuid(); um uuid;
  aa bigint; ab bigint; ac bigint; cb bigint; duel bigint; room bigint; b0 numeric;
  today date := public.today_tallinn();
begin
  -- Дуэли с 01.12.2026 выключены (duels_enabled = 'false'). Проверки блокировок и ограничений для дуэлей остаются:
  -- внутри теста дуэли включаются (всё откатится вместе с тестом).
  update public.app_settings set value = 'true' where key = 'duels_enabled';
  select m.user_id into um from public.moderators m limit 1;
  insert into public.profiles (id, display_name, color) values (um, 'Модератор', '#12806F') on conflict (id) do nothing;
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  select '00000000-0000-0000-0000-000000000000', x, 'authenticated', 'authenticated', 'mod-' || left(x::text, 8) || '@test.invalid', 'x', now(), now(), now(), '{}', '{}'
    from unnest(array[ua, ub, uc, ud]) x;
  insert into public.profiles (id, display_name, color, avatar, zodiac)
  select x, 'Тест ' || left(x::text, 4), '#12806F', '🤖', 'leo' from unnest(array[ua, ub, uc, ud]) x;
  insert into public.points_ledger (user_id, amount, reason, ref) select x, 1000, 'game', 'test:mod' from unnest(array[ua, ub, uc, ud]) x;
  insert into public.answers (user_id, day, kind, body) values (ua, today, 'question', 'Ответ A') returning id into aa;
  insert into public.answers (user_id, day, kind, body) values (ub, today, 'question', 'Ответ B') returning id into ab;
  insert into public.answers (user_id, day, kind, body) values (uc, today, 'question', 'Ответ C') returning id into ac;
  insert into public.comments (answer_id, user_id, body) values (ac, ub, 'Комментарий B под ответом C') returning id into cb;
  insert into public.reactions (answer_id, user_id, emoji) values (ac, ub, 'fire');

  -- 1. Таблицы модерации закрыты для сайта; роль модератора себе не выдать
  n := 0;
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin perform 1 from public.reports; n := n + 1; exception when others then null; end;
  begin perform 1 from public.moderation_log; n := n + 1; exception when others then null; end;
  begin perform 1 from public.moderators; n := n + 1; exception when others then null; end;
  begin perform 1 from public.user_blocks; n := n + 1; exception when others then null; end;
  begin perform 1 from public.user_warnings; n := n + 1; exception when others then null; end;
  begin perform 1 from public.user_restrictions; n := n + 1; exception when others then null; end;
  begin insert into public.moderators (user_id) values (ub); n := n + 1; exception when others then null; end;
  perform set_config('role', 'postgres', true);
  begin perform public.mod_reports('open'); n := n + 1; exception when others then null; end;   -- B — не модератор
  begin perform public.mod_log(10); n := n + 1; exception when others then null; end;
  res := res || case when n = 0 and not exists (select 1 from public.moderators where user_id = ub)
    then E'ok   1 жалобы, журнал, модераторы, блокировки закрыты; модератором себя не сделать\n' else E'FAIL 1 открыто: ' || n || E'\n' end;

  -- 2. До блокировки B видит ответ A
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  select count(*) into n from public.answers where id = aa;
  perform set_config('role', 'postgres', true);
  -- вызов на дуэль от A к B до блокировки (потом должен отмениться со возвратом)
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  b0 := public.coins_of(ua);
  duel := public.duel_create(ub, 10);
  -- нельзя заблокировать себя
  begin perform public.block_user(ua); e := 'none'; exception when others then e := sqlerrm; end;
  perform public.block_user(ub);
  res := res || case when n = 1 and e = 'block_self'
      and (select status from public.sector_duels where id = duel) = 'cancelled' and public.coins_of(ua) = b0
    then E'ok   2 себя не заблокировать; блокировка отменила вызов на дуэль, ставка вернулась\n' else E'FAIL 2 ' || n || ' ' || e || E'\n' end;

  -- 3. После блокировки: ответы, комментарии, реакции, профиль, «Уже ответили», мини-профиль — в обе стороны
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  select count(*) into n from public.answers where id = aa;                            -- B не видит A
  select n + count(*) into n from public.profiles where id = ua;
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  select n + count(*) into n from public.answers where id = ab;                        -- A не видит B
  select n + count(*) into n from public.comments where id = cb;                       -- …и комментарий B под ответом C
  select n + count(*) into n from public.reactions where answer_id = ac and user_id = ub;
  select n + count(*) into n from public.profiles where id = ub;
  select count(*) into n2 from public.answers where id = ac;                            -- а ответ C видит
  perform set_config('role', 'postgres', true);
  select n + count(*) into n from public.who_answered(today, 'question') w where w.user_id = ub;
  if public.member_profile(ub) is not null then n := n + 1; end if;
  res := res || case when n = 0 and n2 = 1
    then E'ok   3 после блокировки A и B не видят ответы, комментарии, реакции, профили друг друга (в обе стороны); C — виден\n' else E'FAIL 3 видно: ' || n || E'\n' end;

  -- 4. Позвать в дуэль и войти в комнату — нельзя; комнату в списке не видно
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  begin perform public.duel_create(ua, 10); e := 'none'; exception when others then e := sqlerrm; end;
  room := public.durak_create(10);
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  begin perform public.durak_join(room); t := 'none'; exception when others then t := sqlerrm; end;
  v := public.durak_list();
  select count(*) into n from jsonb_array_elements(v) x where (x->>'id')::bigint = room;
  begin perform public.durak_view(room); t := t || '/none'; exception when others then t := t || '/' || sqlerrm; end;
  res := res || case when e = 'user_unavailable' and t = 'room_unavailable/room_unavailable' and n = 0
    then E'ok   4 B не может вызвать A на дуэль; A не может войти и смотреть комнату B, в списке её нет\n' else E'FAIL 4 ' || e || ' ' || t || ' ' || n || E'\n' end;
  -- C (не заблокирован) — может войти
  perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
  begin perform public.durak_join(room); e := 'ok'; exception when others then e := sqlerrm; end;
  res := res || case when e = 'ok' then E'ok   5 третий человек в комнату B входит как обычно\n' else E'FAIL 5 ' || e || E'\n' end;

  -- 6. Жалобы: себя — нельзя, дубль — нельзя, копия текста сохраняется
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  t := public.report_content('answer', ac::text, 'abuse', 'грубо');
  select id into rep from public.reports where reporter = ua and target_id = ac::text;
  begin perform public.report_content('answer', ac::text, 'spam', null); e := 'none'; exception when others then e := sqlerrm; end;
  begin perform public.report_content('answer', aa::text, 'spam', null); t := t || '/none'; exception when others then t := t || '/' || sqlerrm; end;
  begin perform public.report_content('answer', ab::text, 'spam', null); t := t || '/none'; exception when others then t := t || '/' || sqlerrm; end;  -- заблокированного не видит
  update public.answers set body = 'Изменённый ответ C' where id = ac;
  res := res || case when t = 'ok/report_self/report_not_found' and e = 'report_duplicate'
      and (select snapshot->>'body' from public.reports where id = rep) = 'Ответ C'
    then E'ok   6 жалоба: себя и дубль — нельзя, на невидимое — нельзя; копия текста не меняется после правки\n' else E'FAIL 6 ' || t || ' ' || e || E'\n' end;

  -- 7. Не больше 10 жалоб в сутки
  insert into public.reports (reporter, target_kind, target_id, reason) select ua, 'profile', gen_random_uuid()::text, 'spam' from generate_series(1, 9);
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  begin perform public.report_content('profile', ud::text, 'spam', null); e := 'none'; exception when others then e := sqlerrm; end;
  res := res || case when e = 'report_limit' then E'ok   7 одиннадцатая жалоба за сутки — «report_limit»\n' else E'FAIL 7 ' || e || E'\n' end;

  -- 8. Модератор видит жалобу (и кто пожаловался), скрывает ответ: виден только автору; вернуть — снова виден
  perform set_config('request.jwt.claims', json_build_object('sub', um, 'role', 'authenticated')::text, true);
  v := public.mod_reports('open');
  select count(*) into n from jsonb_array_elements(v) x where (x->>'id')::bigint = rep and x->>'reporter' = ua::text and x->'snapshot'->>'body' = 'Ответ C';
  t := public.mod_decide(rep, 'hide', 'оскорбление');
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  select count(*) into n2 from public.answers where id = ac;                          -- A не видит
  perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
  select n2 * 10 + count(*) into n2 from public.answers where id = ac;               -- автор видит
  perform set_config('role', 'postgres', true);
  res := res || case when n = 1 and n2 = 1 and (select status from public.reports where id = rep) = 'actioned'
    then E'ok   8 модератор видит жалобу и автора жалобы; скрытый ответ виден только автору\n' else E'FAIL 8 ' || n || ' ' || n2 || E'\n' end;
  perform set_config('request.jwt.claims', json_build_object('sub', um, 'role', 'authenticated')::text, true);
  perform public.mod_unhide('answer', ac::text, 'вернул');
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  select count(*) into n from public.answers where id = ac;
  perform set_config('role', 'postgres', true);
  res := res || case when n = 1 then E'ok   9 «Вернуть» — ответ снова виден всем\n' else E'FAIL 9\n' end;

  -- 10. Предупреждение: B видит текст (без имени того, кто жаловался), «Понятно» — больше не показывается
  perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
  perform public.report_content('comment', cb::text, 'abuse', null);
  select id into rep2 from public.reports where reporter = uc and target_kind = 'comment';
  perform set_config('request.jwt.claims', json_build_object('sub', um, 'role', 'authenticated')::text, true);
  perform public.mod_decide(rep2, 'warn', 'первое', 'Будь аккуратнее');
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  select count(*) into n from public.my_warnings() w where w.message = 'Будь аккуратнее';
  v := (select to_jsonb(w) from public.my_warnings() w limit 1);
  perform public.warning_seen((v->>'id')::bigint);
  select count(*) into n2 from public.my_warnings();
  res := res || case when n = 1 and n2 = 0 and not (v ? 'reporter') and not v::text like '%' || uc::text || '%'
    then E'ok   10 предупреждение: человек видит только текст, после «Понятно» — больше не показывается\n' else E'FAIL 10 ' || n || ' ' || n2 || E'\n' end;

  -- 11. Ограничение: D пишет ответ — он сразу скрыт; комментарий, имя, «Свой вопрос», комнаты, дуэли — нельзя; войти в чужую комнату — можно
  perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
  perform public.report_content('profile', ud::text, 'abuse', null);
  select id into rep3 from public.reports where reporter = uc and target_kind = 'profile' and target_id = ud::text;
  perform set_config('request.jwt.claims', json_build_object('sub', um, 'role', 'authenticated')::text, true);
  perform public.mod_decide(rep3, 'restrict', 'спам');
  perform set_config('request.jwt.claims', json_build_object('sub', ud, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.answers (user_id, day, kind, body) values (ud, today, 'question', 'Ответ ограниченного');
  select count(*) into n from public.answers where user_id = ud and day = today;          -- сам видит
  t := '';
  begin insert into public.comments (answer_id, user_id, body) values (ac, ud, 'нельзя'); t := t || 'comment '; exception when others then null; end;
  update public.profiles set display_name = 'Новое имя' where id = ud;
  get diagnostics n2 = row_count;
  if n2 > 0 then t := t || 'name '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  select n * 10 + count(*) into n from public.answers where user_id = ud and day = today;  -- A не видит
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', json_build_object('sub', ud, 'role', 'authenticated')::text, true);
  begin perform public.durak_create(10); t := t || 'durak '; exception when others then if sqlerrm <> 'restricted' then t := t || sqlerrm; end if; end;
  begin perform public.duel_create(null, 10); t := t || 'duel '; exception when others then if sqlerrm <> 'restricted' then t := t || sqlerrm; end if; end;
  begin perform public.suggest_question('question', 'Тестовый вопрос ограниченного?', null, false); t := t || 'suggest '; exception when others then if sqlerrm <> 'restricted' then t := t || sqlerrm; end if; end;
  begin perform public.durak_join(room); exception when others then t := t || 'join:' || sqlerrm; end;
  res := res || case when n = 10 and t = '' and exists (select 1 from public.points_ledger l where l.user_id = ud and l.reason = 'question' and l.day = today and l.amount = 50)
    then E'ok   11 ограниченный: ответ скрыт сразу (монеты за него есть), комментарий/имя/«Свой вопрос»/комнаты/дуэли — нельзя, в чужую комнату — можно\n'
    else E'FAIL 11 ' || n || ' [' || t || E']\n' end;

  -- 12. Модератор не может предупредить или ограничить сам себя
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  delete from public.reports where reporter = ua and target_kind = 'profile' and target_user is null;   -- освободить лимит A
  perform public.report_content('profile', um::text, 'other', 'проверка');
  select id into r from public.reports where reporter = ua and target_id = um::text;
  perform set_config('request.jwt.claims', json_build_object('sub', um, 'role', 'authenticated')::text, true);
  begin perform public.mod_decide(r, 'restrict', null); e := 'none'; exception when others then e := sqlerrm; end;
  begin perform public.mod_decide(r, 'warn', null, 'x'); t := 'none'; exception when others then t := sqlerrm; end;
  res := res || case when e = 'mod_self' and t = 'mod_self' and not public.user_is_restricted(um)
    then E'ok   12 модератор не может ограничить или предупредить сам себя\n' else E'FAIL 12 ' || e || ' ' || t || E'\n' end;

  -- 13. Журнал: все решения записаны, править и удалять нельзя
  select count(*) into n from public.moderation_log where report_id in (rep, rep2, rep3) or (action = 'unhide' and target_id = ac::text);
  begin update public.moderation_log set note = 'x' where report_id = rep; e := 'none'; exception when others then e := sqlerrm; end;
  begin delete from public.moderation_log where report_id = rep; t := 'none'; exception when others then t := sqlerrm; end;
  res := res || case when n = 4 and e = 'log_readonly' and t = 'log_readonly'
    then E'ok   13 журнал: 4 решения записаны (скрыть, вернуть, предупредить, ограничить), правка и удаление — «log_readonly»\n' else E'FAIL 13 ' || n || ' ' || e || ' ' || t || E'\n' end;

  -- 14. Снять ограничение и разблокировать
  perform set_config('request.jwt.claims', json_build_object('sub', um, 'role', 'authenticated')::text, true);
  perform public.mod_unrestrict(ud, 'хватит');
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  select count(*) into n from public.my_blocks();
  perform public.unblock_user(ub);
  perform set_config('role', 'authenticated', true);
  select count(*) into n2 from public.answers where id = ab;
  perform set_config('role', 'postgres', true);
  res := res || case when n = 1 and n2 = 1 and not public.user_is_restricted(ud)
    then E'ok   14 «Мои блокировки» — 1; разблокировал — снова видно; ограничение снято\n' else E'FAIL 14 ' || n || ' ' || n2 || E'\n' end;

  -- 15. Удалённого участника нельзя заблокировать и пожаловаться на профиль
  update public.profiles set deleted_at = now(), display_name = 'Удалённый участник' where id = ud;
  perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
  begin perform public.block_user(ud); e := 'none'; exception when others then e := sqlerrm; end;
  begin perform public.report_content('profile', ud::text, 'spam', null); t := 'none'; exception when others then t := sqlerrm; end;
  res := res || case when e = 'block_unavailable' and t in ('report_deleted', 'report_duplicate')
    then E'ok   15 удалённого нельзя заблокировать и пожаловаться на его профиль\n' else E'FAIL 15 ' || e || ' ' || t || E'\n' end;

  raise exception E'\n===== РЕЗУЛЬТАТ ТЕСТА «МОДЕРАЦИЯ» (всё откатано) =====\n%\nFAIL-строк: %\n',
    res, (length(res) - length(replace(res, 'FAIL', ''))) / 4;
end
$test$;
