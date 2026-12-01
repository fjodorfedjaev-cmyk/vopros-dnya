-- ТОЛЬКО ДЛЯ ТЕСТОВОГО ПРОЕКТА (vopros-dnya-test). Подготовка к avatar-flow.js (после company-reset.sql):
-- у тестовых участников (A, B, C, D, модератор) — стандартные аватарки, нет запретов и ограничений, лимит смен «сброшен»
-- (прошлые загрузки — двое суток назад); временный аккаунт E (avatar-del@test.invalid) — заново, с профилем (для проверки удаления).
do $$
declare
  ids uuid[] := array['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333',
                      '44444444-4444-4444-8444-444444444444', 'b32760ec-071c-48a0-8468-fa669ea1cb74']::uuid[];
  old uuid; e uuid;
begin
  update public.avatar_files f set removed_at = coalesce(f.removed_at, now()), removed_reason = coalesce(f.removed_reason, 'reset')
   where f.user_id = any(ids) and f.removed_at is null;
  update public.profiles set avatar_path = null where id = any(ids);
  update public.avatar_files set created_at = now() - interval '2 days' where user_id = any(ids);
  delete from public.avatar_bans where user_id = any(ids);
  delete from public.user_restrictions where user_id = any(ids);
  insert into public.user_restrictions (user_id) values (ids[4]);   -- D ограничен (шаг 7); снять после сценария: delete from public.user_restrictions where user_id = '44444444-4444-4444-8444-444444444444';
  delete from public.user_blocks where blocker = any(ids) or blocked = any(ids);
  -- жалобы на аватарки тестовых участников — закрыть, чтобы список модератора был чистым
  update public.reports set status = 'dismissed', resolved_at = now() - interval '100 days' where target_kind = 'avatar' and target_user = any(ids) and status = 'open';

  select id into old from auth.users where email = 'avatar-del@test.invalid';
  if old is not null then perform public.account_wipe(old); end if;
  e := public._test_create_user('avatar-del@test.invalid', 'AvatarDel-2026', '{}'::jsonb);
  insert into public.profiles (id, display_name, color) values (e, 'Удаляшка', '#12806F');
  insert into public.friendships (user_a, user_b) values (least(e, ids[2]), greatest(e, ids[2])) on conflict do nothing;   -- друг B
end $$;
