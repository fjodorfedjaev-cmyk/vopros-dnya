-- Миграция cards_04_pack_price (01.12.2026): цена пака у сайта — 500 монет (было 600) и теперь в настройке app_settings.pack_price.
-- Действует «с этого момента»: уже купленные паки, лоты и сделки в Лавке не меняются. Опыт за пак (10 за открытие) от цены не зависит,
-- бесплатные паки (подарки, награда новичку) — без цены. Поменять цену: update public.app_settings set value = '500' where key = 'pack_price';

insert into public.app_settings (key, value) values ('pack_price', '500') on conflict (key) do nothing;

create or replace function public.cards_pack_sale(p_series integer default 1)
returns table (series_id integer, price integer, moves_at timestamptz, ends_at timestamptz, now_at timestamptz)
language sql stable security definer set search_path to ''
as $function$
  select s.id::integer, greatest(1, public.setting_num('pack_price', 500))::integer, s.closed_at + interval '7 days', s.closed_at + interval '14 days', now()
  from public.card_series s
  where s.id = p_series and s.closed_at is not null and now() < s.closed_at + interval '14 days'
    and exists (select 1 from public.cards c where c.series_id = s.id and c.rarity = 'pack')
    and public.is_member()
$function$;
revoke all on function public.cards_pack_sale(integer) from public, anon;
grant execute on function public.cards_pack_sale(integer) to authenticated;
