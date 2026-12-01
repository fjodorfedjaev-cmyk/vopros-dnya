-- КОМПАНИИ: самоотменяющийся тест (база Supabase, после 01_companies.sql). В конце намеренно падает — всё откатывается.
-- A, B, C, D, E — новые участники; M — модератор; L1, L2 — старые (для отметки «для старых»).
do $test$
declare
  res text := ''; e text; t text; n integer; n2 integer; v jsonb; cid bigint; cid2 bigint; code text; code2 text;
  ua uuid := gen_random_uuid(); ub uuid := gen_random_uuid(); uc uuid := gen_random_uuid(); ud uuid := gen_random_uuid();
  ue uuid := gen_random_uuid(); um uuid := gen_random_uuid(); l1 uuid; l2 uuid;
  qa bigint; qc bigint; qd bigint; qe bigint; la bigint; cm bigint; rid bigint;
  today date := public.today_tallinn();
begin
  select p.id into l1 from public.profiles p where p.created_at < public.legacy_cutoff() and p.deleted_at is null order by p.created_at limit 1;
  select p.id into l2 from public.profiles p where p.created_at < public.legacy_cutoff() and p.deleted_at is null and p.id <> l1 order by p.created_at limit 1;
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  select '00000000-0000-0000-0000-000000000000', x, 'authenticated', 'authenticated', 'co-' || left(x::text, 8) || '@test.invalid', 'x', now(), now(), now(), '{}', '{}'
    from unnest(array[ua, ub, uc, ud, ue, um]) x;
  insert into public.profiles (id, display_name, color) select x, 'Тест ' || left(x::text, 4), '#12806F' from unnest(array[ua, ub, uc, ud, ue, um]) x;
  insert into public.moderators (user_id) values (um);
  insert into public.friendships (user_a, user_b) values (least(ua, uc), greatest(ua, uc)), (least(ua, ud), greatest(ua, ud));
  set local session_replication_role = replica;
  insert into public.answers (user_id, day, kind, body, visibility) values (l1, date '2000-01-02', 'question', 'Старый ответ', 'legacy') returning id into la;
  set local session_replication_role = origin;

  -- 1. Создать, имя, переименовать; не владелец — не может; лимит создания
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  begin perform public.company_create(' x '); e := 'none'; exception when others then e := sqlerrm; end;
  cid := public.company_create('  Наша   компания ');
  perform public.company_rename('Весёлые');
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  begin perform public.company_rename('Чужое'); t := 'none'; exception when others then t := sqlerrm; end;
  insert into public.rate_log (user_id, kind) select ub, 'company_create' from generate_series(1, 3);
  begin perform public.company_create('Ещё'); t := t || '/none'; exception when others then t := t || '/' || sqlerrm; end;
  delete from public.rate_log where user_id = ub;
  res := res || case when e = 'company_name' and t = 'not_owner/company_create_limit' and (select name from public.companies where id = cid) = 'Весёлые'
    then E'ok   1 создать (имя чистится), переименовать; короткое имя — нельзя; чужую — нельзя; 4-я за сутки — лимит\n' else E'FAIL 1 ' || e || ' ' || t || E'\n' end;

  -- 2. Ссылка: видит только владелец; превью; смена ссылки отключает старую; вступить по ссылке
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  code := public.my_company()->>'join_code';
  code2 := public.company_new_link();
  perform set_config('request.jwt.claims', json_build_object('sub', ue, 'role', 'authenticated')::text, true);
  begin perform public.company_preview(code); e := 'none'; exception when others then e := sqlerrm; end;
  v := public.company_preview(code2);
  perform public.company_join(code2);
  t := coalesce(public.my_company()->>'join_code', 'скрыта');
  res := res || case when e = 'company_not_found' and (v->>'members')::int = 1 and v->>'name' = 'Весёлые' and public.company_of(ue) = cid and t = 'скрыта'
    then E'ok   2 ссылка: старая после смены — не работает; превью (название, 1 участник); вступил; ссылку видит только владелец\n' else E'FAIL 2 ' || e || ' ' || t || E'\n' end;

  -- 3. Приглашение из друзей: не другу — нельзя; друг принимает; лимит 20 в сутки
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  begin perform public.company_invite(ub); e := 'none'; exception when others then e := sqlerrm; end;
  t := public.company_invite(uc);
  perform set_config('request.jwt.claims', json_build_object('sub', ue, 'role', 'authenticated')::text, true);
  begin perform public.company_invite(uc); t := t || '/none'; exception when others then t := t || '/' || sqlerrm; end;
  perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
  n := jsonb_array_length(public.my_company_invites());
  perform public.company_invite_accept(cid);
  insert into public.rate_log (user_id, kind) select ua, 'company_invite' from generate_series(1, 20);
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  begin perform public.company_invite(ud); t := t || '/none'; exception when others then t := t || '/' || sqlerrm; end;
  delete from public.rate_log where user_id = ua;
  res := res || case when e = 'not_friends' and t = 'invited/not_owner/company_invite_limit' and n = 1 and public.company_of(uc) = cid
    then E'ok   3 приглашение: не другу — нельзя, не владелец — нельзя; друг видит и принимает; 21-е за сутки — лимит\n' else E'FAIL 3 ' || e || ' ' || t || ' ' || n || E'\n' end;

  -- 4. Две компании нельзя; принять приглашение, будучи в другой, — нельзя
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  cid2 := public.company_create('Вторая');
  begin perform public.company_join(code2); e := 'none'; exception when others then e := sqlerrm; end;
  perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
  begin perform public.company_create('Третья'); t := 'none'; exception when others then t := sqlerrm; end;
  res := res || case when e = 'already_in_company' and t = 'already_in_company'
    then E'ok   4 быть в двух компаниях нельзя (вступить в чужую и создать свою — «already_in_company»)\n' else E'FAIL 4 ' || e || ' ' || t || E'\n' end;

  -- 5. Видимость «Компания»: участник видит, чужой — нет (таблица, лента, комментарии); без компании выбрать нельзя
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.answers (user_id, day, kind, body, visibility) values (ua, today, 'question', 'Для компании', 'company') returning id into qa;
  perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
  insert into public.answers (user_id, day, kind, body, visibility) values (uc, today, 'question', 'Ответ C', 'company') returning id into qc;
  select count(*) into n from public.answers where id = qa;
  insert into public.comments (answer_id, user_id, body) values (qa, uc, 'Комментарий в компании') returning id into cm;
  perform set_config('request.jwt.claims', json_build_object('sub', ud, 'role', 'authenticated')::text, true);
  begin insert into public.answers (user_id, day, kind, body, visibility) values (ud, today, 'question', 'x', 'company'); e := 'none'; exception when others then e := sqlerrm; end;
  insert into public.answers (user_id, day, kind, body, visibility) values (ud, today, 'question', 'Ответ D', 'all') returning id into qd;
  select count(*) into n2 from public.answers where id = qa;          -- D — друг A, но не в компании
  select n2 + count(*) into n2 from public.comments where id = cm;
  perform set_config('role', 'postgres', true);
  v := public.feed_answers(today, 'question', 50, null);
  select n2 + count(*) into n2 from jsonb_array_elements(v->'items') x where (x->>'id')::bigint in (qa, qc);
  res := res || case when n = 1 and n2 = 0 and e = 'no_company'
    then E'ok   5 «Компания»: участник видит ответ; друг вне компании — нет (таблица, комментарий, лента); без компании выбрать нельзя\n' else E'FAIL 5 ' || n || '/' || n2 || ' ' || e || E'\n' end;

  -- 6. Прошлые ответы «Компания» видны новичку только после вступления; лента — компания в первой группе
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  perform public.company_invite(ud);
  perform set_config('request.jwt.claims', json_build_object('sub', ud, 'role', 'authenticated')::text, true);
  v := public.company_answers(50, null);
  n := jsonb_array_length(v->'items');
  perform public.company_invite_accept(cid);
  v := public.company_answers(50, null);
  n2 := (select count(*) from jsonb_array_elements(v->'items') x where (x->>'id')::bigint in (qa, qc));
  v := public.feed_answers(today, 'question', 1, null);
  t := coalesce(v->'items'->0->>'is_friend', '-') || '/' || coalesce(v->'items'->0->>'in_company', '-');
  res := res || case when n = 0 and n2 = 2 and t = 'true/true'
    then E'ok   6 до вступления ответов компании не видно, после — видны прошлые; в ленте компания — в первой группе\n' else E'FAIL 6 ' || n || ' ' || n2 || ' ' || t || E'\n' end;

  -- 7. Больше 20 нельзя
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  select '00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', 'cobulk' || i || '@test.invalid', 'x', now(), now(), '{}', '{}' from generate_series(1, 16) i;
  insert into public.company_members (company_id, user_id) select cid, u.id from auth.users u where u.email like 'cobulk%@test.invalid';   -- 4 + 16 = 20
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  perform public.company_leave();                                                  -- B был один во «Второй» — компания удалена
  begin perform public.company_join(code2); e := 'none'; exception when others then e := sqlerrm; end;
  delete from public.company_members where user_id in (select u.id from auth.users u where u.email like 'cobulk%@test.invalid');
  res := res || case when e = 'company_full' and not exists (select 1 from public.companies where id = cid2)
    then E'ok   7 21-й не вступит («company_full»); последний вышел — компания удалена\n' else E'FAIL 7 ' || e || E'\n' end;

  -- 8. Выход: ответы «Компания» → «Только я», настройка по умолчанию «Компания» → «Только я»; компания их больше не видит
  perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
  perform public.set_default_visibility('company');
  perform public.company_leave();
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  select count(*) into n from public.answers where id = qc;
  perform set_config('role', 'postgres', true);
  res := res || case when (select visibility from public.answers where id = qc) = 'private' and (select answer_visibility from public.profiles where id = uc) = 'private' and n = 0
    then E'ok   8 вышел: его ответы «Компания» стали «Только я», настройка — «Только я», компания их не видит\n' else E'FAIL 8 ' || n || E'\n' end;

  -- 9. Исключение: только владелец; ответы исключённого → «Только я»
  perform set_config('request.jwt.claims', json_build_object('sub', ud, 'role', 'authenticated')::text, true);
  perform public.set_answer_visibility(qd, 'company');
  begin perform public.company_kick(ue); e := 'none'; exception when others then e := sqlerrm; end;
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  perform public.company_kick(ud);
  res := res || case when e = 'not_owner' and public.company_of(ud) is null and (select visibility from public.answers where id = qd) = 'private'
    then E'ok   9 исключить может только владелец; ответы исключённого — «Только я»\n' else E'FAIL 9 ' || e || E'\n' end;

  -- 10. Блокировка внутри компании: оба остаются, но не видят ответы и друг друга в списке
  perform set_config('request.jwt.claims', json_build_object('sub', ue, 'role', 'authenticated')::text, true);
  perform public.block_user(ua);
  perform set_config('role', 'authenticated', true);
  select count(*) into n from public.answers where id = qa;
  select count(*) into n2 from public.profiles where id = ua;
  perform set_config('role', 'postgres', true);
  v := public.my_company();
  t := (select count(*) from jsonb_array_elements(v->'members') x where x->>'user_id' = ua::text)::text;
  perform public.unblock_user(ua);
  res := res || case when n = 0 and n2 = 0 and t = '0' and public.company_of(ue) = cid
    then E'ok   10 блокировка в одной компании: оба остаются, ответы и профиль друг друга не видны\n' else E'FAIL 10 ' || n || ' ' || n2 || ' ' || t || E'\n' end;

  -- 11. Ограниченный: создать, вступить, пригласить — нельзя
  insert into public.user_restrictions (user_id) values (ub), (ua);
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  begin perform public.company_create('Б'); e := 'none'; exception when others then e := sqlerrm; end;
  begin perform public.company_join(code2); e := e || '/none'; exception when others then e := e || '/' || sqlerrm; end;
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  begin perform public.company_invite(ud); e := e || '/none'; exception when others then e := e || '/' || sqlerrm; end;
  delete from public.user_restrictions where user_id in (ua, ub);
  res := res || case when e = 'restricted/restricted/restricted'
    then E'ok   11 ограниченный аккаунт: создать, вступить, пригласить — нельзя\n' else E'FAIL 11 ' || e || E'\n' end;

  -- 12. Владелец ушёл — владелец следующий по вступлению (E); удаление аккаунта — выход и «Только я»
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  perform public.company_leave();
  t := (select owner::text from public.companies where id = cid);
  perform set_config('request.jwt.claims', json_build_object('sub', ue, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.answers (user_id, day, kind, body, visibility) values (ue, today, 'question', 'Ответ E', 'company') returning id into qe;
  perform set_config('role', 'postgres', true);
  perform public.delete_my_account();
  res := res || case when t = ue::text and (select visibility from public.answers where id = qa) = 'private'
                      and not exists (select 1 from public.companies where id = cid) and (select visibility from public.answers where id = qe) = 'private'
    then E'ok   12 ушёл владелец — владелец следующий; удалил аккаунт последний — компании нет, его ответы «Только я»\n' else E'FAIL 12 ' || t || E'\n' end;

  -- 13. Жалоба на компанию → модератор видит → «Переименовать» и «Распустить» — в журнале
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  cid := public.company_create('Плохое имя');
  perform public.company_invite(uc);
  perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
  perform public.company_invite_accept(cid);
  perform public.set_answer_visibility(qc, 'company');
  perform set_config('request.jwt.claims', json_build_object('sub', ud, 'role', 'authenticated')::text, true);
  perform public.report_content('company', cid::text, 'abuse', 'Название');
  perform set_config('request.jwt.claims', json_build_object('sub', um, 'role', 'authenticated')::text, true);
  select (x->>'id')::bigint into rid from jsonb_array_elements(public.mod_reports('open')) x where x->>'target_kind' = 'company' and x->>'target_id' = cid::text;
  perform public.mod_decide(rid, 'company_rename', 'тест');
  t := (select name from public.companies where id = cid);
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  perform public.report_content('company', cid::text, 'other', null);
  perform set_config('request.jwt.claims', json_build_object('sub', um, 'role', 'authenticated')::text, true);
  select (x->>'id')::bigint into rid from jsonb_array_elements(public.mod_reports('open')) x where x->>'target_kind' = 'company' and x->>'target_id' = cid::text;
  perform public.mod_decide(rid, 'company_dissolve', 'тест');
  select count(*) into n from public.moderation_log where target_kind = 'company' and target_id = cid::text and action in ('company_rename', 'company_dissolve');
  res := res || case when t = 'Компания №' || cid and n = 2 and not exists (select 1 from public.companies where id = cid)
                      and public.company_of(uc) is null and (select visibility from public.answers where id = qc) = 'private'
    then E'ok   13 жалоба на компанию дошла; модератор переименовал и распустил — оба решения в журнале, ответы «Только я»\n' else E'FAIL 13 ' || coalesce(t, '-') || ' ' || n || E'\n' end;

  -- 14. Отметка «для старых» — как раньше; прямой доступ к таблицам компаний закрыт
  perform set_config('request.jwt.claims', json_build_object('sub', l2, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  select count(*) into n from public.answers where id = la;
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  select count(*) into n2 from public.answers where id = la;
  begin perform 1 from public.companies; e := 'none'; exception when others then e := 'denied'; end;
  begin perform 1 from public.company_members; e := e || '/none'; exception when others then e := e || '/denied'; end;
  perform set_config('role', 'postgres', true);
  res := res || case when n = 1 and n2 = 0 and e = 'denied/denied'
    then E'ok   14 «для старых»: старый видит, новый — нет; таблицы компаний напрямую не прочитать\n' else E'FAIL 14 ' || n || '/' || n2 || ' ' || e || E'\n' end;

  raise exception E'\n===== РЕЗУЛЬТАТ ТЕСТА «КОМПАНИИ» (всё откатано) =====\n%\nFAIL-строк: %\n',
    res, (length(res) - length(replace(res, 'FAIL', ''))) / 4;
end
$test$;
