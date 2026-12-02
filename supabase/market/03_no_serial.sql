-- Миграция market_03_no_serial (02.12.2026): витрины (cards_showcases), лоты Лавки (market_lots) и история сделок (market_history)
-- больше не отдают сайту номера копий (serial). Номер ни в одной из них не был идентификатором: лот — listing_id, копия — copy_id
-- (они остались); сайт номер не показывает (с 20261202a). Номера в базе (card_copies.serial) не тронуты.
-- Меняется набор столбцов, поэтому функции пересоздаются (drop + create) в одной транзакции; права — как были.

drop function if exists public.cards_showcases();
drop function if exists public.cards_showcases_core();
create function public.cards_showcases_core()
 returns table (user_id uuid, slot integer, copy_id bigint, card_id integer)
 language sql stable security definer set search_path to ''
as $$
  select sc.user_id, sc.slot::integer, k.id, k.card_id
  from public.card_showcase sc join public.card_copies k on k.id = sc.copy_id
  where public.is_member() and k.state = 'owned' and k.owner_id = sc.user_id
  order by sc.user_id, sc.slot
$$;
revoke all on function public.cards_showcases_core() from public, anon, authenticated;
create function public.cards_showcases()
 returns table (user_id uuid, slot integer, copy_id bigint, card_id integer)
 language sql stable security definer set search_path to ''
as $$ select x.* from public.cards_showcases_core() x where public.profile_visible(x.user_id) $$;

drop function if exists public.market_lots();
create function public.market_lots()
 returns table (listing_id bigint, copy_id bigint, card_id integer, price numeric, seller_id uuid, seller_name text, seller_color text,
                seller_avatar text, mine boolean, listed_at timestamptz, last_price numeric)
 language sql stable security definer set search_path to ''
as $$
  select l.id, l.copy_id, k.card_id, l.price,
         l.seller_id, p.display_name, p.color, p.avatar,
         l.seller_id = auth.uid(), l.created_at,
         (select s.price from public.card_listings s join public.card_copies x on x.id = s.copy_id
           where s.status = 'sold' and x.card_id = k.card_id order by s.closed_at desc limit 1)
  from public.card_listings l
  join public.card_copies k on k.id = l.copy_id
  left join public.profiles p on p.id = l.seller_id
  where l.status = 'active' and public.is_member()
  order by l.price, l.created_at
$$;

drop function if exists public.market_history();
create function public.market_history()
 returns table (listing_id bigint, at timestamptz, side text, card_id integer, price numeric, net numeric, other_name text, via_bid boolean)
 language sql stable security definer set search_path to ''
as $$
  select l.id, l.closed_at, case when l.seller_id = auth.uid() then 'sold' else 'bought' end,
         k.card_id, l.price, l.price - l.fee, coalesce(p.display_name, 'Кто-то'),
         exists (select 1 from public.card_bids b where b.listing_id = l.id)
  from public.card_listings l
  join public.card_copies k on k.id = l.copy_id
  left join public.profiles p on p.id = case when l.seller_id = auth.uid() then l.buyer_id else l.seller_id end
  where l.status = 'sold' and (l.seller_id = auth.uid() or l.buyer_id = auth.uid()) and public.is_member()
  order by l.closed_at desc, l.id desc
  limit 60
$$;

do $$
declare n text;
begin
  foreach n in array array['cards_showcases()', 'market_lots()', 'market_history()'] loop
    execute format('revoke all on function public.%s from public, anon', n);
    execute format('grant execute on function public.%s to authenticated', n);
  end loop;
end $$;
