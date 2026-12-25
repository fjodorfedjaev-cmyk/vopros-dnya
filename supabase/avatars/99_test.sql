-- АВАТАРКИ: самоотменяющийся тест (база Supabase, после 01_avatars.sql). В конце намеренно падает — всё откатывается.
-- A, B (друг A), C (незнакомый: не друг и не в компании), D (удалит аккаунт), M — модератор. Файлы в хранилище тест не кладёт: проверяет базу
-- (пути, кто может получить ссылку — avatar_can_read, ровно то, что спрашивает политика хранилища).
do $test$
declare
  res text := ''; e text; t text; n integer; v jsonb; p1 text; p2 text; p3 text; pd text; rid bigint;
  ua uuid := gen_random_uuid(); ub uuid := gen_random_uuid(); uc uuid := gen_random_uuid(); ud uuid := gen_random_uuid(); um uuid := gen_random_uuid();
begin
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  select '00000000-0000-0000-0000-000000000000', x, 'authenticated', 'authenticated', 'av-' || left(x::text, 8) || '@test.invalid', 'x', now(), now(), now(), '{}', '{}'
    from unnest(array[ua, ub, uc, ud, um]) x;
  insert into public.profiles (id, display_name, color) select x, 'Тест ' || left(x::text, 4), '#12806F' from unnest(array[ua, ub, uc, ud, um]) x;
  insert into public.moderators (user_id) values (um);
  insert into public.friendships (user_a, user_b) values (least(ua, ub), greatest(ua, ub)), (least(ua, um), greatest(ua, um)), (least(ud, ub), greatest(ud, ub));
  p1 := ua || '/a1.webp'; p2 := ua || '/a2.webp'; p3 := ua || '/a3.webp'; pd := ud || '/d1.webp';

  -- 1. Загрузка (как делает Edge Function): путь своего человека; своя видна, друг видит, незнакомый тоже (с 25.12.2026: видит ник — видит картинку)
  perform public.avatar_set(ua, p1, 12000, 'image/webp');
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  v := public.avatar_status();
  t := (v ->> 'path') || '/' || (v ->> 'left') || '/' || public.avatar_can_read(p1)::text;
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  t := t || '|' || (select count(*) from public.avatar_paths(array[ua, uc]) x where x.path = p1) || '/' || public.avatar_can_read(p1)::text;
  perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
  t := t || '|' || (select count(*) from public.avatar_paths(array[ua])) || '/' || public.avatar_can_read(p1)::text;
  res := res || case when t = p1 || '/2/true|1/true|1/true'
    then E'ok   1 своя картинка: путь и «осталось 2 из 3»; друг и незнакомый видят и могут получить ссылку\n' else E'FAIL 1 ' || t || E'\n' end;

  -- 2. Блокировка скрывает: B заблокировал A — ни пути, ни ссылки
  insert into public.user_blocks (blocker, blocked) values (ub, ua);
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  t := (select count(*) from public.avatar_paths(array[ua]))::text || '/' || public.avatar_can_read(p1)::text;
  delete from public.user_blocks where blocker = ub and blocked = ua;
  t := t || '|' || (select count(*) from public.friendships where user_a = least(ua, ub) and user_b = greatest(ua, ub));
  insert into public.friendships (user_a, user_b) values (least(ua, ub), greatest(ua, ub)) on conflict do nothing;   -- блокировка разрывает дружбу — снова друзья
  t := t || '|' || public.avatar_can_read(p1)::text;
  res := res || case when t = '0/false|0|true' then E'ok   2 блокировка скрывает аватарку (и путь, и ссылку; дружба разорвана); снова друзья — снова видна\n' else E'FAIL 2 ' || t || E'\n' end;

  -- 3. Замена: старая помечена «replaced», не видна; лимит 3 загрузки в сутки
  perform public.avatar_set(ua, p2, 12000, 'image/png');
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  t := (select f.removed_reason from public.avatar_files f where f.path = p1) || '/' || public.avatar_can_read(p1)::text || '/' || public.avatar_can_read(p2)::text;
  perform public.avatar_set(ua, p3, 12000, 'image/jpeg');
  begin perform public.avatar_set(ua, ua || '/a4.webp', 12000, 'image/webp'); e := 'none'; exception when others then e := sqlerrm; end;
  res := res || case when t = 'replaced/false/true' and e = 'avatar_limit' and (select avatar_path from public.profiles where id = ua) = p3
    then E'ok   3 замена: старая «replaced» и не видна, новая видна; четвёртая за сутки — avatar_limit\n' else E'FAIL 3 ' || t || ' ' || e || E'\n' end;

  -- 4. Проверки на сервере: чужая папка, размер, тип
  begin perform public.avatar_set(uc, ua || '/x.webp', 100, 'image/webp'); e := 'none'; exception when others then e := sqlerrm; end;
  begin perform public.avatar_set(uc, uc || '/x.webp', 3000000, 'image/webp'); t := 'none'; exception when others then t := sqlerrm; end;
  begin perform public.avatar_set(uc, uc || '/x.gif', 100, 'image/gif'); t := t || '/' || 'none'; exception when others then t := t || '/' || sqlerrm; end;
  res := res || case when e = 'avatar_bad_path' and t = 'avatar_too_big/avatar_bad_type' and not exists (select 1 from public.avatar_files where user_id = uc)
    then E'ok   4 в чужую папку — avatar_bad_path; больше 2 МБ — avatar_too_big; не картинка — avatar_bad_type\n' else E'FAIL 4 ' || e || ' ' || t || E'\n' end;

  -- 5. Сайт не может сам: avatar_set / avatar_begin / список на стирание, таблицы файлов и запретов, столбец avatar_path
  perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  t := '';
  begin perform public.avatar_set(uc, uc || '/y.webp', 100, 'image/webp'); t := t || 'SET'; exception when others then t := t || '-'; end;
  begin perform public.avatar_begin(uc); t := t || 'BEGIN'; exception when others then t := t || '-'; end;
  begin perform count(*) from public.avatar_purge_list(10); t := t || 'LIST'; exception when others then t := t || '-'; end;
  begin perform count(*) from public.avatar_files; t := t || 'FILES'; exception when others then t := t || '-'; end;
  begin perform count(*) from public.avatar_bans; t := t || 'BANS'; exception when others then t := t || '-'; end;
  begin perform p.avatar_path from public.profiles p limit 1; t := t || 'COL'; exception when others then t := t || '-'; end;
  begin update public.profiles set avatar_path = ua || '/a1.webp' where id = uc; t := t || 'UPD'; exception when others then t := t || '-'; end;
  begin delete from public.profiles where id = uc; t := t || 'DEL'; exception when others then t := t || '-'; end;
  perform set_config('role', 'postgres', true);
  res := res || case when t = '--------' then E'ok   5 с сайта нельзя: avatar_set, avatar_begin, список на стирание, avatar_files, avatar_bans, столбец avatar_path (ни читать, ни менять), удалить профиль\n'
    else E'FAIL 5 ' || t || E'\n' end;

  -- 6. Ограниченный не загружает, но может вернуть стандартную
  insert into public.user_restrictions (user_id) values (ua);
  begin perform public.avatar_begin(ua); e := 'none'; exception when others then e := sqlerrm; end;
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  t := public.avatar_status() ->> 'why';
  perform public.avatar_reset();
  res := res || case when e = 'restricted' and t = 'restricted' and (select avatar_path from public.profiles where id = ua) is null
      and (select removed_reason from public.avatar_files where path = p3) = 'reset'
    then E'ok   6 ограниченный: загрузка — restricted; «Вернуть стандартную» работает (файл — «reset»)\n' else E'FAIL 6 ' || e || ' ' || coalesce(t, '-') || E'\n' end;
  delete from public.user_restrictions where user_id = ua;

  -- 7. Жалоба на аватарку: путь запоминается; повтор — report_duplicate; файл из жалобы не стирается; модератор видит картинку
  update public.avatar_files set created_at = now() - interval '2 days' where user_id = ua;   -- лимит сутки — прошли
  perform public.avatar_set(ua, ua || '/a5.webp', 12000, 'image/webp');
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  perform public.report_content('avatar', ua::text, 'nsfw', 'картинка');
  begin perform public.report_content('avatar', ua::text, 'abuse'); e := 'none'; exception when others then e := sqlerrm; end;
  begin perform public.report_content('avatar', uc::text, 'abuse'); t := 'none'; exception when others then t := sqlerrm; end;
  select r.id into rid from public.reports r where r.reporter = ub and r.target_kind = 'avatar';
  perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
  begin perform public.report_content('avatar', ua::text, 'abuse'); t := t || '/none'; exception when others then t := t || '/' || sqlerrm; end;
  perform set_config('request.jwt.claims', json_build_object('sub', um, 'role', 'authenticated')::text, true);
  v := (select x from jsonb_array_elements(public.mod_reports('open')) x where (x ->> 'id')::bigint = rid);
  res := res || case when (select target_id from public.reports where id = rid) = ua || '/a5.webp' and e = 'report_duplicate' and t = 'report_not_found/none'
      and (v -> 'current' ->> 'same') = 'true' and public.avatar_can_read(ua || '/a5.webp')
    then E'ok   7 жалоба запомнила картинку; повтор — report_duplicate; без своей картинки — report_not_found; незнакомый тоже может пожаловаться; модератор видит её в списке\n'
    else E'FAIL 7 ' || e || ' ' || t || ' ' || coalesce(v::text, '-') || E'\n' end;

  -- 8. Человек сменил картинку — старая (из жалобы) остаётся для модератора и не стирается
  perform public.avatar_set(ua, ua || '/a6.webp', 12000, 'image/webp');
  v := (select x from jsonb_array_elements(public.mod_reports('open')) x where (x ->> 'id')::bigint = rid);
  res := res || case when (v -> 'current' ->> 'same') = 'false' and public.avatar_can_read(ua || '/a5.webp')
      and not exists (select 1 from public.avatar_purge_list(500) x where x.path = ua || '/a5.webp')
    then E'ok   8 сменил картинку после жалобы: модератор всё равно видит ту, на что жаловались; она не стирается, пока жалоба открыта\n'
    else E'FAIL 8 ' || coalesce(v::text, '-') || E'\n' end;

  -- 9. «Убрать аватарку» (на текущую картинку): стандартная, 7 дней запрета, журнал, все жалобы на неё закрыты
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  perform public.report_content('avatar', ua::text, 'abuse');
  select r.id into rid from public.reports r where r.reporter = ub and r.target_kind = 'avatar' and r.target_id = ua || '/a6.webp';
  perform set_config('request.jwt.claims', json_build_object('sub', um, 'role', 'authenticated')::text, true);
  perform public.mod_decide(rid, 'avatar_remove', 'неприлично');
  begin perform public.avatar_begin(ua); e := 'none'; exception when others then e := sqlerrm; end;
  perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
  t := (select count(*) from public.avatar_paths(array[ua]))::text || '/' || public.avatar_can_read(ua || '/a6.webp')::text;
  res := res || case when (select avatar_path from public.profiles where id = ua) is null and e = 'avatar_banned' and t = '0/false'
      and (select until from public.avatar_bans where user_id = ua) between now() + interval '6 days 23 hours' and now() + interval '7 days 1 hour'
      and exists (select 1 from public.moderation_log l where l.report_id = rid and l.action = 'avatar_remove' and l.moderator = um)
      and (select status from public.reports where id = rid) = 'actioned' and (select removed_reason from public.avatar_files where path = ua || '/a6.webp') = 'moderator'
    then E'ok   9 «Убрать аватарку»: стандартная, незнакомому больше не видна, загрузка 7 дней — avatar_banned, решение в журнале, жалоба закрыта\n' else E'FAIL 9 ' || e || ' ' || t || E'\n' end;

  -- 10. Стирание: картинка из закрытой жалобы хранится 90 дней, потом — в список; отметка «стёрт»
  t := (select count(*) from public.avatar_purge_list(500) x where x.path = ua || '/a6.webp')::text;
  update public.reports set resolved_at = now() - interval '91 days' where target_kind = 'avatar' and target_id = ua || '/a6.webp';
  t := t || '/' || (select count(*) from public.avatar_purge_list(500) x where x.path = ua || '/a6.webp');
  n := public.avatar_mark_purged(array(select f.id from public.avatar_files f where f.path in (p1, p2)));
  res := res || case when t = '0/1' and n = 2 and not exists (select 1 from public.avatar_purge_list(500) x where x.path in (p1, p2))
    then E'ok   10 из закрытой жалобы — стирается через 90 дней; заменённые — сразу в список; стёртые больше не в списке\n' else E'FAIL 10 ' || t || ' ' || n || E'\n' end;

  -- 11. Удаление аккаунта: картинка сразу не видна, все файлы (и из жалобы) — на стирание
  perform public.avatar_set(ud, pd, 9000, 'image/webp');
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  perform public.report_content('avatar', ud::text, 'spam');
  t := public.avatar_can_read(pd)::text;
  perform public.account_wipe(ud);
  t := t || '/' || public.avatar_can_read(pd)::text || '/' || (select count(*) from public.avatar_paths(array[ud]));
  res := res || case when t = 'true/false/0' and (select avatar_path from public.profiles where id = ud) is null
      and (select removed_reason from public.avatar_files where path = pd) = 'account_deleted'
      and exists (select 1 from public.avatar_purge_list(500) x where x.path = pd)
    then E'ok   11 удаление аккаунта: аватарка сразу не видна, файл (даже из жалобы) — в список на стирание\n' else E'FAIL 11 ' || t || E'\n' end;

  -- 12. Старые жалобы и решения работают как раньше (обёртки): жалоба на профиль, «Отклонить»; предупреждение за аватарку — свой текст
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  perform public.report_content('profile', ua::text, 'spam');
  select r.id into rid from public.reports r where r.reporter = ub and r.target_kind = 'profile' and r.target_id = ua::text;
  perform set_config('request.jwt.claims', json_build_object('sub', um, 'role', 'authenticated')::text, true);
  perform public.mod_decide(rid, 'dismiss');
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  update public.avatar_bans set until = now() - interval '1 minute' where user_id = ua;
  update public.avatar_files set created_at = now() - interval '2 days' where user_id = ua;
  perform public.avatar_set(ua, ua || '/a7.webp', 12000, 'image/webp');
  perform public.report_content('avatar', ua::text, 'abuse');
  select r.id into n from public.reports r where r.reporter = ub and r.target_kind = 'avatar' and r.target_id = ua || '/a7.webp';
  perform set_config('request.jwt.claims', json_build_object('sub', um, 'role', 'authenticated')::text, true);
  perform public.mod_decide(n, 'warn');
  begin perform public.mod_decide(n, 'hide'); e := 'none'; exception when others then e := sqlerrm; end;
  res := res || case when (select status from public.reports where id = rid) = 'dismissed'
      and (select w.message from public.user_warnings w where w.report_id = n) like 'Твоя аватарка нарушает правила%' and e = 'bad_action'
      and (select avatar_path from public.profiles where id = ua) = ua || '/a7.webp'
    then E'ok   12 старые виды жалоб и «Отклонить» — как раньше; «Предупредить» за аватарку — свой текст; «Скрыть» к аватарке нельзя\n'
    else E'FAIL 12 ' || e || E'\n' end;

  -- 14. Незнакомый заблокировал — картинку не видит и пожаловаться не может; в обратную сторону тоже скрыто (с 25.12.2026)
  perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
  insert into public.user_blocks (blocker, blocked) values (uc, ua);
  t := (select count(*) from public.avatar_paths(array[ua]))::text || '/' || public.avatar_can_read(ua || '/a7.webp')::text;
  begin perform public.report_content('avatar', ua::text, 'spam'); t := t || '/none'; exception when others then t := t || '/' || sqlerrm; end;
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  t := t || '|' || (select count(*) from public.avatar_paths(array[ub, uc]))::text;
  res := res || case when t = '0/false/report_not_found|0' then E'ok   14 незнакомый заблокировал: картинку не видит и пожаловаться не может; в обратную сторону тоже скрыто\n' else E'FAIL 14 ' || t || E'\n' end;

  -- 13. Гость не может ничего
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('role', 'anon', true);
  t := '';
  begin perform public.avatar_status(); t := t || 'S'; exception when others then t := t || '-'; end;
  begin perform count(*) from public.avatar_paths(array[ua]); t := t || 'P'; exception when others then t := t || '-'; end;
  begin perform public.avatar_can_read(p1); t := t || 'R'; exception when others then t := t || '-'; end;
  perform set_config('role', 'postgres', true);
  res := res || case when t = '---' then E'ok   13 гость: ни статуса, ни путей, ни проверки ссылок\n' else E'FAIL 13 ' || t || E'\n' end;

  raise exception E'\n===== РЕЗУЛЬТАТ ТЕСТА «АВАТАРКИ» (всё откатано) =====\n%\nFAIL-строк: %\n',
    res, (length(res) - length(replace(res, 'FAIL', ''))) / 4;
end
$test$;
