-- ДУЭЛИ ВЫКЛЮЧЕНЫ: самоотменяющийся тест (база Supabase, после 02_off.sql). В конце намеренно падает — всё откатывается.
do $test$
declare res text := ''; e text; t text; c0 numeric; ua uuid := gen_random_uuid(); ub uuid := gen_random_uuid(); did bigint;
begin
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  select '00000000-0000-0000-0000-000000000000', x, 'authenticated', 'authenticated', 'duel-' || left(x::text, 8) || '@test.invalid', 'x', now(), now(), now(), '{}', '{}'
    from unnest(array[ua, ub]) x;
  insert into public.profiles (id, display_name, color) select x, 'Тест ' || left(x::text, 4), '#12806F' from unnest(array[ua, ub]) x;
  insert into public.points_ledger (user_id, amount, reason, ref) select x, 1000, 'game', 'test:duel' from unnest(array[ua, ub]) x;
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);

  -- 1. Выключено: создать вызов и открытую комнату нельзя, монеты на месте
  c0 := public.coins_of(ua);
  begin perform public.duel_create(ub, 10); e := 'none'; exception when others then e := sqlerrm; end;
  begin perform public.duel_create(null, 10); t := 'none'; exception when others then t := sqlerrm; end;
  res := res || case when e = 'duels_off' and t = 'duels_off' and public.coins_of(ua) = c0 and not exists (select 1 from public.sector_duels where p1 = ua)
    then E'ok   1 дуэли выключены: вызов и открытая комната — «duels_off», монеты не изменились\n' else E'FAIL 1 ' || e || ' ' || t || E'\n' end;

  -- 2. Сайт не может включить дуэли; войти и принять — нельзя
  perform set_config('role', 'authenticated', true);
  begin update public.app_settings set value = 'true' where key = 'duels_enabled'; e := 'ИЗМЕНИЛ'; exception when others then e := 'нельзя'; end;
  begin perform public.duels_enabled(); e := e || '/ВЫЗВАЛ'; exception when others then e := e || '/нельзя'; end;
  perform set_config('role', 'postgres', true);
  -- вызов, созданный, пока дуэли были включены (для проверки «принять / отказаться»)
  update public.app_settings set value = 'true' where key = 'duels_enabled';
  did := public.duel_create(ub, 10);
  update public.app_settings set value = 'false' where key = 'duels_enabled';
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  begin perform public.duel_respond(did, true); t := 'none'; exception when others then t := sqlerrm; end;
  begin perform public.duel_join(did); t := t || '/none'; exception when others then t := t || '/' || sqlerrm; end;
  perform public.duel_respond(did, false);
  res := res || case when e = 'нельзя/нельзя' and t = 'duels_off/duels_off' and public.coins_of(ua) = c0
    then E'ok   2 включить с сайта нельзя; принять и войти — «duels_off»; отказаться можно — ставка вернулась\n' else E'FAIL 2 ' || e || ' ' || t || ' ' || (public.coins_of(ua) - c0) || E'\n' end;

  -- 3. Опыт за дуэли — 0; включили обратно — снова работает (переключатель)
  update public.app_settings set value = 'true' where key = 'duels_enabled';
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  begin did := public.duel_create(ub, 10); e := 'ok'; exception when others then e := sqlerrm; end;
  res := res || case when public.setting_num('xp_duel_per_point', 1) = 0 and e = 'ok'
    then E'ok   3 опыт за дуэли = 0; если включить duels_enabled — дуэли снова создаются\n' else E'FAIL 3 ' || e || E'\n' end;

  raise exception E'\n===== РЕЗУЛЬТАТ ТЕСТА «ДУЭЛИ ВЫКЛЮЧЕНЫ» (всё откатано) =====\n%\nFAIL-строк: %\n',
    res, (length(res) - length(replace(res, 'FAIL', ''))) / 4;
end
$test$;
