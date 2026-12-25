-- Миграция whatsnew_09_shpion: запись «Что нового» о «Шпионе» лежит скрытой и открывается сама, когда админ включает игру
-- (app_settings.shpion_enabled → 'true'): дата записи — день включения (по Таллину), у людей появляется плашка.
-- Та же связка пригодится для «Мафии» и «Одной карты»: whats_new_on_switch (настройка → запись), срабатывает один раз.
create table if not exists public.whats_new_on_switch (
  setting_key text primary key,
  whats_new_id bigint not null references public.whats_new (id) on delete cascade
);
alter table public.whats_new_on_switch enable row level security;
revoke all on public.whats_new_on_switch from anon, authenticated;

create or replace function public.whats_new_switch_fire()
returns trigger
language plpgsql security definer set search_path to ''
as $function$
begin
  if new.value = 'true' and (tg_op = 'INSERT' or old.value is distinct from new.value) then
    update public.whats_new w set hidden = false, day = (now() at time zone 'Europe/Tallinn')::date, updated_at = now()
     where w.id in (select s.whats_new_id from public.whats_new_on_switch s where s.setting_key = new.key) and w.hidden;
    delete from public.whats_new_on_switch s where s.setting_key = new.key;
  end if;
  return new;
end $function$;
revoke all on function public.whats_new_switch_fire() from public, anon, authenticated;

drop trigger if exists app_settings_whats_new on public.app_settings;
create trigger app_settings_whats_new after insert or update of value on public.app_settings
  for each row execute function public.whats_new_switch_fire();

with x as (
  insert into public.whats_new (day, version, kind, title, body, hidden) values
  ((now() at time zone 'Europe/Tallinn')::date, '20261225b', 'new', 'Настольная игра «Шпион»',
   'В «Настольных играх» появился «Шпион» на 3–10 человек. Все, кроме шпиона, знают место, где «находятся»; шпион слушает и пытается его угадать, остальные — вычислить шпиона. Играется голосом: рядом или на звонке. Открой комнату и позови друзей по коду или ссылке.', true)
  returning id)
insert into public.whats_new_on_switch (setting_key, whats_new_id) select 'shpion_enabled', x.id from x
on conflict (setting_key) do nothing;
