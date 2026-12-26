-- Тест comments_01_edit и видимости комментариев (превью в ленте берётся одним запросом из таблицы comments).
-- Всё откатывается: в конце raise exception с итогом. Запуск: psql … -c "$(cat supabase/comments/99_test.sql)"
-- Пользователи — три первых участника не-админа; ответы — на старый день 2020-01-01 (там их точно нет).
create function pg_temp.as_(p uuid, q text) returns text language plpgsql as $$
declare n integer;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin
    execute q;
    get diagnostics n = row_count;
    execute 'reset role';
    return 'rows ' || n;
  exception when others then
    execute 'reset role';
    return sqlerrm;
  end;
end $$;
create function pg_temp.cnt(p uuid, q text) returns integer language plpgsql as $$
declare n integer;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  execute q into n;
  execute 'reset role';
  return n;
end $$;

do $test$
declare
  u uuid[]; res text := ''; ok boolean; t text; aB bigint; aC bigint; aP bigint; cA bigint; cB bigint; cC bigint; cH bigint; e timestamptz;
  d date := '2020-01-01';
begin
  select array_agg(x.id order by x.created_at) into u from (
    select p.id, p.created_at from public.profiles p
    where not exists (select 1 from public.admins a where a.user_id = p.id)
      and not public.user_is_restricted(p.id)
    order by p.created_at limit 3) x;
  if coalesce(array_length(u, 1), 0) < 3 then raise exception 'нужно 3 участника-не-админа'; end if;
  delete from public.user_blocks where blocker = any (u) and blocked = any (u);
  -- A = u[1], B = u[2], C = u[3]; ответы B и C — «Все», ещё ответ B — «Только я» (вид fill)
  insert into public.answers (user_id, day, kind, body, visibility) values (u[2], d, 'question', 'ответ B', 'all') returning id into aB;
  insert into public.answers (user_id, day, kind, body, visibility) values (u[3], d, 'question', 'ответ C', 'all') returning id into aC;
  insert into public.answers (user_id, day, kind, body, visibility) values (u[2], d, 'fill', 'тайна', 'private') returning id into aP;
  insert into public.comments (answer_id, user_id, body) values (aB, u[1], 'коммент A') returning id into cA;
  insert into public.comments (answer_id, user_id, body) values (aC, u[2], 'коммент B') returning id into cB;
  insert into public.comments (answer_id, user_id, body) values (aB, u[3], 'коммент C') returning id into cC;
  insert into public.comments (answer_id, user_id, body) values (aB, u[3], 'скрытый C') returning id into cH;
  update public.comments set hidden_at = now(), hidden_reason = 'moderator' where id = cH;
  insert into public.comments (answer_id, user_id, body) values (aP, u[2], 'к тайне');

  -- 1. свой текст меняется, пометка «изменён» ставится базой
  t := pg_temp.as_(u[1], 'update public.comments set body = ''коммент A (правка)'' where id = ' || cA);
  select edited_at into e from public.comments where id = cA;
  ok := t = 'rows 1' and e is not null and (select body from public.comments where id = cA) = 'коммент A (правка)';
  -- тот же текст ещё раз — строка обновлена, но пометка прежняя
  perform pg_temp.as_(u[1], 'update public.comments set body = ''коммент A (правка)'' where id = ' || cA);
  ok := ok and (select edited_at from public.comments where id = cA) = e;
  res := res || case when ok then 'ok 1' else 'FAIL 1 ' || t end || E'\n';

  -- 2. чужой комментарий не меняется
  t := pg_temp.as_(u[1], 'update public.comments set body = ''взлом'' where id = ' || cC);
  res := res || case when t = 'rows 0' and (select body from public.comments where id = cC) = 'коммент C' then 'ok 2' else 'FAIL 2 ' || t end || E'\n';

  -- 3. остальные столбцы с сайта не меняются (права только на текст)
  ok := pg_temp.as_(u[1], 'update public.comments set answer_id = ' || aC || ' where id = ' || cA) like '%permission denied%'
    and pg_temp.as_(u[1], 'update public.comments set edited_at = null where id = ' || cA) like '%permission denied%'
    and pg_temp.as_(u[1], 'update public.comments set hidden_at = null where id = ' || cA) like '%permission denied%'
    and pg_temp.as_(u[1], 'update public.comments set user_id = ''' || u[2] || ''' where id = ' || cA) like '%permission denied%'
    and pg_temp.as_(u[1], 'update public.comments set created_at = now() where id = ' || cA) like '%permission denied%';
  res := res || case when ok then 'ok 3' else 'FAIL 3' end || E'\n';

  -- 4. скрытый модератором — автор не правит; пустой и длинный текст — нельзя
  ok := pg_temp.as_(u[3], 'update public.comments set body = ''вернул'' where id = ' || cH) = 'rows 0'
    and pg_temp.as_(u[1], 'update public.comments set body = '''' where id = ' || cA) like '%comments_body_check%'
    and pg_temp.as_(u[1], 'update public.comments set body = repeat(''я'', 501) where id = ' || cA) like '%comments_body_check%';
  res := res || case when ok then 'ok 4' else 'FAIL 4' end || E'\n';

  -- 5. ограниченный аккаунт не правит
  insert into public.user_restrictions (user_id) values (u[1]);
  t := pg_temp.as_(u[1], 'update public.comments set body = ''нельзя'' where id = ' || cA);
  delete from public.user_restrictions where user_id = u[1];
  res := res || case when t = 'rows 0' then 'ok 5' else 'FAIL 5 ' || t end || E'\n';

  -- 6. скрытие модератором (сервер) работает и не ставит «изменён»
  update public.comments set hidden_at = now(), hidden_reason = 'moderator' where id = cC;
  ok := (select edited_at from public.comments where id = cC) is null;
  update public.comments set hidden_at = null, hidden_reason = null where id = cC;
  res := res || case when ok then 'ok 6' else 'FAIL 6' end || E'\n';

  -- 7. превью одним запросом: A видит к ответу B два комментария (свой и C), скрытый — нет; автор скрытого видит его
  ok := pg_temp.cnt(u[1], 'select count(*)::integer from public.comments where answer_id in (' || aB || ',' || aC || ',' || aP || ')') = 3
    and pg_temp.cnt(u[1], 'select count(*)::integer from public.comments where id = ' || cH) = 0
    and pg_temp.cnt(u[3], 'select count(*)::integer from public.comments where id = ' || cH) = 1
    and pg_temp.cnt(u[1], 'select count(*)::integer from public.comments where answer_id = ' || aP) = 0;
  res := res || case when ok then 'ok 7' else 'FAIL 7' end || E'\n';

  -- 8. блокировка в обе стороны: B заблокировал C — ни C не видит комментариев B, ни B — комментариев C
  insert into public.user_blocks (blocker, blocked) values (u[2], u[3]);
  ok := pg_temp.cnt(u[3], 'select count(*)::integer from public.comments where id = ' || cB) = 0
    and pg_temp.cnt(u[2], 'select count(*)::integer from public.comments where id = ' || cC) = 0
    and pg_temp.cnt(u[1], 'select count(*)::integer from public.comments where id in (' || cB || ',' || cC || ')') = 2
    -- и комментарий, который нельзя видеть, нельзя и поправить, и удалить
    and pg_temp.as_(u[3], 'delete from public.comments where id = ' || cB) = 'rows 0';
  delete from public.user_blocks where blocker = u[2] and blocked = u[3];
  res := res || case when ok then 'ok 8' else 'FAIL 8' end || E'\n';

  -- 9. ответ стал «Только я» — комментарии к нему другим не видны и не правятся
  update public.answers set visibility = 'private' where id = aB;
  ok := pg_temp.cnt(u[3], 'select count(*)::integer from public.comments where answer_id = ' || aB) = 0
    and pg_temp.as_(u[1], 'update public.comments set body = ''после'' where id = ' || cA) = 'rows 0';
  update public.answers set visibility = 'all' where id = aB;
  res := res || case when ok then 'ok 9' else 'FAIL 9' end || E'\n';

  -- 10. аноним ничего не читает и не меняет
  ok := not has_table_privilege('anon', 'public.comments', 'select')
    and not has_column_privilege('anon', 'public.comments', 'body', 'update')
    and has_column_privilege('authenticated', 'public.comments', 'body', 'update')
    and not has_column_privilege('authenticated', 'public.comments', 'edited_at', 'update')
    and not has_column_privilege('authenticated', 'public.comments', 'hidden_at', 'update');
  res := res || case when ok then 'ok 10' else 'FAIL 10' end || E'\n';

  raise exception E'ИТОГ:\n%', res;
end $test$;
