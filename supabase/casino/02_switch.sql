-- Миграция casino_02_switch: переключатель казино (шаг 5; 01.12.2026). Монеты и данные казино не меняются.
--
-- app_settings.casino_enabled = 'true' / 'false' — казино целиком (по умолчанию 'true').
-- Выключено: раздела «Казино» нет в меню, а база отклоняет НОВЫЕ ставки (casino_take_bet — через неё идут Дабл, Сапёр и Краш):
-- ошибка 'casino_off'. Уже начатый Сапёр или Краш можно доиграть и забрать (иначе ставка зависла бы), история видна.
--
-- На будущее (сайт и приложение отдельно): ключ app_settings.casino_enabled_<платформа> (например, casino_enabled_android)
-- переопределяет общий для показа в меню — casino_enabled('android'). Запрет ставок в базе — по общему ключу
-- (базе нельзя доверять, с какой платформы пришёл запрос); чтобы запретить ставки только в приложении, у приложения должен быть
-- свой признак, который база может проверить (например, отдельная роль или подпись запроса), — тогда добавить его в casino_take_bet.

insert into public.app_settings (key, value) values ('casino_enabled', 'true') on conflict (key) do nothing;

create or replace function public.casino_enabled(p_platform text default null)
 returns boolean language sql stable security definer set search_path to ''
as $$
  select coalesce(
    (select s.value = 'true' from public.app_settings s where p_platform is not null and s.key = 'casino_enabled_' || lower(p_platform)),
    (select s.value = 'true' from public.app_settings s where s.key = 'casino_enabled'),
    true)
$$;
revoke all on function public.casino_enabled(text) from public, anon, authenticated;

-- Ставка в казино: проверка «казино включено» + прежние проверки (без изменений).
create or replace function public.casino_take_bet(p_bet numeric)
 returns void language plpgsql security definer set search_path to ''
as $function$
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if not public.casino_enabled() then raise exception 'casino_off'; end if;
  if p_bet is null or p_bet < 0.01 or p_bet <> round(p_bet, 2) then raise exception 'bad_bet'; end if;
  perform pg_advisory_xact_lock(hashtext('points:' || auth.uid()::text));
  if p_bet > public.coins_of(auth.uid()) then raise exception 'not_enough'; end if;
end $function$;
revoke all on function public.casino_take_bet(numeric) from public, anon, authenticated;

-- Мой номер, настройки, компания, подарок новичку, переключатели разделов — для сайта.
create or replace function public.my_profile_extra()
 returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object('tag', p.tag, 'answer_visibility', p.answer_visibility, 'visibility_chosen', p.visibility_chosen,
                            'legacy', public.is_legacy(p.id),
                            'company', (select jsonb_build_object('id', c.id, 'name', c.name, 'is_owner', c.owner = p.id)
                                          from public.companies c where c.id = public.company_of(p.id)),
                            'company_invites', (select count(*) from public.company_invites i where i.user_id = p.id),
                            'invite', public.my_invite_progress(),
                            'flags', jsonb_build_object('casino', public.casino_enabled('web')))
    from public.profiles p where p.id = auth.uid()
$$;
revoke all on function public.my_profile_extra() from public, anon;
grant execute on function public.my_profile_extra() to authenticated;
