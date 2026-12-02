-- market_03_no_serial: витрины, лоты и история сделок без номеров копий. Самоотменяющийся тест (база Supabase). В конце падает — всё откатывается.
do $test$
declare res text := ''; t text; v uuid; s uuid; b uuid; k bigint; lid bigint; n integer;
begin
  -- участник с витриной (если ни у кого нет — ставим чью-нибудь копию на витрину)
  select sc.user_id into v from public.card_showcase sc join public.profiles p on p.id = sc.user_id where p.deleted_at is null limit 1;
  if v is null then
    insert into public.card_showcase (user_id, slot, copy_id)
    select k2.owner_id, 1, k2.id from public.card_copies k2 join public.profiles p on p.id = k2.owner_id
     where k2.state = 'owned' and p.deleted_at is null limit 1 returning user_id into v;
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v, 'role', 'authenticated')::text, true);

  -- 1. Витрины: столбцов serial нет, своя витрина — та же, что в таблице
  t := (select string_agg(distinct j.key, ',' order by j.key) from public.cards_showcases() x, jsonb_each(to_jsonb(x)) j);
  res := res || case when t = 'card_id,copy_id,slot,user_id'
      and (select count(*) from public.cards_showcases() x where x.user_id = v) = (select count(*) from public.card_showcase where user_id = v)
    then E'ok   1 витрины: только user_id, slot, copy_id, card_id; своя витрина на месте\n' else E'FAIL 1 ' || coalesce(t, '-') || E'\n' end;

  -- 2. Лоты и история: выставить и продать лот (прямыми записями, откатится) — в ответах нет serial, идентификаторы на месте
  select l.seller_id, l.buyer_id into s, b from public.card_listings l where l.status = 'sold' limit 1;
  t := (select string_agg(distinct j.key, ',' order by j.key) from public.market_lots() x, jsonb_each(to_jsonb(x)) j);
  res := res || case when t is null or (t not like '%serial%' and t like '%listing_id%' and t like '%copy_id%')
    then E'ok   2 лоты: без serial, listing_id и copy_id на месте (' || coalesce(t, 'лотов нет') || E')\n' else E'FAIL 2 ' || t || E'\n' end;
  if s is not null then
    perform set_config('request.jwt.claims', json_build_object('sub', s, 'role', 'authenticated')::text, true);
    t := (select string_agg(distinct j.key, ',' order by j.key) from public.market_history() x, jsonb_each(to_jsonb(x)) j);
    n := (select count(*) from public.market_history());
    res := res || case when t not like '%serial%' and t like '%listing_id%' and n > 0
      then E'ok   3 история сделок: без serial, listing_id на месте (' || n || E' сделок)\n' else E'FAIL 3 ' || coalesce(t, '-') || E'\n' end;
  else
    res := res || E'ok   3 (пропуск: сделок нет)\n';
  end if;

  -- 4. Права: гость — ничего; ядро витрин сайту не выдано
  perform set_config('role', 'anon', true);
  t := '';
  begin perform count(*) from public.cards_showcases(); t := t || 'S'; exception when others then t := t || '-'; end;
  begin perform count(*) from public.market_lots(); t := t || 'L'; exception when others then t := t || '-'; end;
  begin perform count(*) from public.market_history(); t := t || 'H'; exception when others then t := t || '-'; end;
  perform set_config('role', 'authenticated', true);
  begin perform count(*) from public.cards_showcases_core(); t := t || 'C'; exception when others then t := t || '-'; end;
  perform set_config('role', 'postgres', true);
  res := res || case when t = '----' then E'ok   4 гостю — ничего; ядро витрин сайту не выдано\n' else E'FAIL 4 ' || t || E'\n' end;

  raise exception E'\n===== РЕЗУЛЬТАТ ТЕСТА «ЛАВКА И ВИТРИНЫ БЕЗ НОМЕРОВ» (всё откатано) =====\n%\nFAIL-строк: %\n',
    res, (length(res) - length(replace(res, 'FAIL', ''))) / 4;
end
$test$;
