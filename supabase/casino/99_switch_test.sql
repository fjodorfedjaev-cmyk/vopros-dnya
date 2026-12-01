-- ПЕРЕКЛЮЧАТЕЛЬ КАЗИНО: самоотменяющийся тест (база Supabase, после 02_switch.sql). В конце намеренно падает — всё откатывается.
do $test$
declare
  res text := ''; e text; t text; n integer; v jsonb; c0 numeric; c1 numeric; rid uuid; ua uuid := gen_random_uuid();
begin
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values ('00000000-0000-0000-0000-000000000000', ua, 'authenticated', 'authenticated', 'cas-' || left(ua::text, 8) || '@test.invalid', 'x', now(), now(), now(), '{}', '{}');
  insert into public.profiles (id, display_name, color) values (ua, 'Тест казино', '#12806F');
  insert into public.points_ledger (user_id, amount, reason, ref) values (ua, 1000, 'game', 'test:casino');
  update public.app_settings set value = 'true' where key = 'casino_enabled';
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);

  -- 1. По умолчанию включено: ставка проходит; сайт видит «казино есть»
  perform public.casino_double(10, 'red');
  v := public.my_profile_extra();
  res := res || case when public.casino_enabled() and (v->'flags'->>'casino')::boolean
    then E'ok   1 по умолчанию казино включено: ставка проходит, сайту — «казино есть»\n' else E'FAIL 1\n' end;

  -- 2. Начатый Сапёр, потом выключили: новые ставки — «casino_off», монеты не меняются; начатое — можно забрать
  select x.round into rid from public.casino_mines_start(10, 3) x;
  perform public.casino_mines_open(rid, (select i from generate_series(0, 24) i
                                          where not (i = any (select jsonb_array_elements_text(r.secret->'mines')::integer from public.casino_rounds r where r.id = rid)) limit 1));
  update public.app_settings set value = 'false' where key = 'casino_enabled';
  c0 := public.coins_of(ua);
  t := '';
  begin perform public.casino_double(10, 'red'); t := t || 'double '; exception when others then if sqlerrm <> 'casino_off' then t := t || sqlerrm; end if; end;
  begin perform public.casino_crash_start(10, 2); t := t || 'crash '; exception when others then if sqlerrm <> 'casino_off' then t := t || sqlerrm; end if; end;
  c1 := public.coins_of(ua);
  begin perform public.casino_mines_cashout(rid); e := 'ok'; exception when others then e := sqlerrm; end;
  v := public.my_profile_extra();
  res := res || case when t = '' and c1 = c0 and e = 'ok' and not (v->'flags'->>'casino')::boolean
                      and (select state from public.casino_rounds where id = rid) <> 'active'
    then E'ok   2 выключено: новые ставки (Дабл, Краш) — «casino_off», монеты не изменились; начатый Сапёр можно забрать; сайту — «казино нет»\n'
    else E'FAIL 2 [' || t || '] ' || e || ' ' || c0 || '/' || c1 || E'\n' end;

  -- 3. Сайт не может включить казино сам
  perform set_config('role', 'authenticated', true);
  begin update public.app_settings set value = 'true' where key = 'casino_enabled'; e := 'ИЗМЕНИЛ'; exception when others then e := 'нельзя'; end;
  begin perform public.casino_enabled(); e := e || '/ВЫЗВАЛ'; exception when others then e := e || '/нельзя'; end;
  perform set_config('role', 'postgres', true);
  res := res || case when e = 'нельзя/нельзя' and not public.casino_enabled()
    then E'ok   3 настройку казино с сайта не изменить\n' else E'FAIL 3 ' || e || E'\n' end;

  -- 4. Включили обратно — всё как раньше; ключ для платформы переопределяет показ только для неё
  update public.app_settings set value = 'true' where key = 'casino_enabled';
  begin perform public.casino_double(10, 'black'); e := 'ok'; exception when others then e := sqlerrm; end;
  insert into public.app_settings (key, value) values ('casino_enabled_android', 'false');
  res := res || case when e = 'ok' and public.casino_enabled() and public.casino_enabled('web') and not public.casino_enabled('android')
    then E'ok   4 включили — ставки снова работают; casino_enabled_android = false прячет казино только для приложения\n' else E'FAIL 4 ' || e || E'\n' end;

  raise exception E'\n===== РЕЗУЛЬТАТ ТЕСТА «ПЕРЕКЛЮЧАТЕЛЬ КАЗИНО» (всё откатано) =====\n%\nFAIL-строк: %\n',
    res, (length(res) - length(replace(res, 'FAIL', ''))) / 4;
end
$test$;
