-- «ЧТО НОВОГО»: самоотменяющийся тест (база Supabase, после 01_whats_new.sql и 02_initial.sql). В конце падает — всё откатывается.
do $test$
declare
  res text := ''; e text; t text; j jsonb; n integer; up bigint; r bigint; idh bigint; ide bigint; i integer;
  uo uuid := gen_random_uuid(); un uuid := gen_random_uuid(); ua uuid := gen_random_uuid();
begin
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  select '00000000-0000-0000-0000-000000000000', x, 'authenticated', 'authenticated', 'wn-' || left(x::text, 8) || '@test.invalid', 'x', now(), now(), now(), '{}', '{}'
    from unnest(array[uo, ua]) x;
  insert into public.profiles (id, display_name, color) select x, 'Тест ' || left(x::text, 4), '#12806F' from unnest(array[uo, ua]) x;
  insert into public.admins (user_id) values (ua);
  update public.whats_new_seen set last_id = 0 where user_id = uo;   -- «старый» аккаунт: ничего не видел

  -- 1. Старый аккаунт видит все опубликованные записи (до 30), дни новые сверху; «Понятно» — больше ничего; повтор и «меньше» не ломают
  perform set_config('request.jwt.claims', json_build_object('sub', uo, 'role', 'authenticated')::text, true);
  j := public.whats_new_unseen();
  n := (select count(*) from public.whats_new where not hidden);
  t := (select string_agg(x ->> 'day', ',') from jsonb_array_elements(j -> 'items') x);
  r := public.whats_new_mark_seen((j ->> 'upto')::bigint);
  up := public.whats_new_mark_seen((j ->> 'upto')::bigint);
  perform public.whats_new_mark_seen(1);
  res := res || case when (j ->> 'total')::integer = n and jsonb_array_length(j -> 'items') = least(n, 30) and n > 0
      and t = (select string_agg(d::text, ',' order by d desc) from (select w.day d from public.whats_new w where not w.hidden order by w.day desc, w.id desc limit 30) q)
      and r = up and (public.whats_new_unseen() ->> 'total')::integer = 0
      and (select last_id from public.whats_new_seen where user_id = uo) = r
    then E'ok   1 старый аккаунт: все записи (' || n || E'), дни новые сверху; «Понятно» — пусто; повтор и меньший номер ничего не ломают\n'
    else E'FAIL 1 ' || coalesce(j::text, '-') || E'\n' end;

  -- 2. Новый аккаунт: старых записей не видит; новая запись после регистрации — видит
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values ('00000000-0000-0000-0000-000000000000', un, 'authenticated', 'authenticated', 'wn-' || left(un::text, 8) || '@test.invalid', 'x', now(), now(), now(), '{}', '{}');
  insert into public.profiles (id, display_name, color) values (un, 'Тест новичок', '#12806F');
  perform set_config('request.jwt.claims', json_build_object('sub', un, 'role', 'authenticated')::text, true);
  n := (public.whats_new_unseen() ->> 'total')::integer;
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  ide := public.whats_new_save(null, null, '20991231a', 'new', 'Тестовая новинка', 'Текст', false);
  perform set_config('request.jwt.claims', json_build_object('sub', un, 'role', 'authenticated')::text, true);
  j := public.whats_new_unseen();
  res := res || case when n = 0 and (j ->> 'total')::integer = 1 and j -> 'items' -> 0 ->> 'title' = 'Тестовая новинка'
    then E'ok   2 новичок: старых записей нет; запись после регистрации — видна\n' else E'FAIL 2 ' || n || ' ' || j::text || E'\n' end;

  -- 3. Черновик (скрытая) не виден; человек нажал «Понятно»; черновик опубликовали — виден; правка опубликованной не возвращает её
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  idh := public.whats_new_save(null, '2026-11-01', '', 'changed', 'Черновик', '', true);
  perform set_config('request.jwt.claims', json_build_object('sub', uo, 'role', 'authenticated')::text, true);
  j := public.whats_new_unseen();
  t := (select string_agg(x ->> 'title', ',') from jsonb_array_elements(j -> 'items') x);
  perform public.whats_new_mark_seen((j ->> 'upto')::bigint);
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  perform public.whats_new_save(idh, '2026-11-01', '', 'changed', 'Черновик', 'Опубликован', false);
  perform public.whats_new_save(ide, null, '20991231a', 'new', 'Тестовая новинка (правка)', 'Текст', false);
  perform set_config('request.jwt.claims', json_build_object('sub', uo, 'role', 'authenticated')::text, true);
  j := public.whats_new_unseen();
  res := res || case when t = 'Тестовая новинка' and (j ->> 'total')::integer = 1 and j -> 'items' -> 0 ->> 'title' = 'Черновик'
    then E'ok   3 скрытая не видна; опубликовали позже (даже задним числом) — видна тем, кто уже нажал «Понятно»; правка не возвращает запись\n'
    else E'FAIL 3 ' || coalesce(t, '-') || ' ' || j::text || E'\n' end;
  perform public.whats_new_mark_seen((j ->> 'upto')::bigint);

  -- 4. Больше 30 пропущенных: показано 30, total — все, «Понятно» отмечает все
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  for i in 1..35 loop perform public.whats_new_save(null, current_date - i, '', 'stability', 'Запись ' || i, '', false); end loop;
  perform set_config('request.jwt.claims', json_build_object('sub', uo, 'role', 'authenticated')::text, true);
  j := public.whats_new_unseen();
  perform public.whats_new_mark_seen((j ->> 'upto')::bigint);
  res := res || case when (j ->> 'total')::integer = 35 and jsonb_array_length(j -> 'items') = 30
      and j -> 'items' -> 0 ->> 'title' = 'Запись 1' and (public.whats_new_unseen() ->> 'total')::integer = 0
    then E'ok   4 пропущено 35: показано 30 самых новых, total 35; «Понятно» — отмечены все\n' else E'FAIL 4 ' || (j ->> 'total') || E'\n' end;

  -- 5. Обычный человек: не может писать, менять, скрывать, удалять, читать список админа и таблицы; отметка — только себе
  t := '';
  begin perform public.whats_new_save(null, null, '', 'new', 'x', '', false); t := t || 'S'; exception when others then t := t || '-'; end;
  begin perform public.whats_new_save(ide, null, '', 'new', 'x', '', true); t := t || 'H'; exception when others then t := t || '-'; end;
  begin perform public.whats_new_delete(ide); t := t || 'D'; exception when others then t := t || '-'; end;
  begin perform count(*) from public.whats_new_admin_list(); t := t || 'L'; exception when others then t := t || '-'; end;
  perform set_config('role', 'authenticated', true);
  begin perform count(*) from public.whats_new; t := t || 'T'; exception when others then t := t || '-'; end;
  begin insert into public.whats_new (kind, title) values ('new', 'взлом'); t := t || 'I'; exception when others then t := t || '-'; end;
  begin perform count(*) from public.whats_new_seen; t := t || 'R'; exception when others then t := t || '-'; end;
  begin update public.whats_new_seen set last_id = 999999 where user_id = un; t := t || 'U'; exception when others then t := t || '-'; end;
  perform set_config('role', 'postgres', true);
  res := res || case when t = '--------' and (select last_id from public.whats_new_seen where user_id = un) < 999999
      and not exists (select 1 from pg_proc p where p.proname = 'whats_new_mark_seen' and p.pronargs > 1)
      and exists (select 1 from public.whats_new where id = ide and not hidden)
    then E'ok   5 обычный человек: ни создать, ни изменить, ни скрыть, ни удалить, ни прочитать скрытые/таблицы; отметка — только себе\n'
    else E'FAIL 5 ' || t || E'\n' end;

  -- 6. Отметка не уходит дальше последней записи; гость — ничего
  r := public.whats_new_mark_seen(9999999999);
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('role', 'anon', true);
  t := '';
  begin perform public.whats_new_unseen(); t := t || 'U'; exception when others then t := t || '-'; end;
  begin perform public.whats_new_mark_seen(1); t := t || 'M'; exception when others then t := t || '-'; end;
  perform set_config('role', 'postgres', true);
  res := res || case when r = (select max(seq) from public.whats_new) and t = '--'
    then E'ok   6 отметка не дальше последней записи; гостю — ничего\n' else E'FAIL 6 ' || r || ' ' || t || E'\n' end;

  -- 7. Админ: скрыть — люди не видят, удалить — записи нет
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  perform public.whats_new_save(ide, null, '', 'new', 'Тест', '', true);
  e := (select string_agg(title, ',') from public.whats_new_admin_list() where id = ide);
  perform set_config('request.jwt.claims', json_build_object('sub', un, 'role', 'authenticated')::text, true);
  update public.whats_new_seen set last_id = 0 where user_id = un;
  n := (select count(*) from jsonb_array_elements(public.whats_new_unseen() -> 'items') x where (x ->> 'id')::bigint = ide);
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  t := public.whats_new_delete(ide)::text;
  res := res || case when e = 'Тест' and n = 0 and t = 'true' and not exists (select 1 from public.whats_new where id = ide)
    then E'ok   7 админ: скрытая видна только в списке админа; удалённой нет\n' else E'FAIL 7 ' || coalesce(e, '-') || ' ' || n || ' ' || t || E'\n' end;

  raise exception E'\n===== РЕЗУЛЬТАТ ТЕСТА «ЧТО НОВОГО» (всё откатано) =====\n%\nFAIL-строк: %\n',
    res, (length(res) - length(replace(res, 'FAIL', ''))) / 4;
end
$test$;
