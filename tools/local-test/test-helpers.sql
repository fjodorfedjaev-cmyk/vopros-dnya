-- ТОЛЬКО ДЛЯ ТЕСТОВОГО ПРОЕКТА (vopros-dnya-test), НИКОГДА НЕ НА РАБОЧИЙ.
-- _test_create_user: создать аккаунт с подтверждённой почтой и данными регистрации (как сделал бы сервер входа после письма).
-- Нужен, когда письма тестового проекта не уходят (истёк ящик Ethereal): invite-flow.js перехватывает настоящий запрос регистрации
-- и создаёт такой же аккаунт этой функцией.
create or replace function public._test_create_user(p_email text, p_password text, p_meta jsonb)
 returns uuid language plpgsql security definer set search_path to '' as $$
declare uid uuid := gen_random_uuid();
begin
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at,
                          raw_app_meta_data, raw_user_meta_data, confirmation_token, recovery_token, email_change_token_new, email_change)
  values ('00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated', lower(p_email), extensions.crypt(p_password, extensions.gen_salt('bf')),
          now(), now(), now(), '{"provider":"email","providers":["email"]}', coalesce(p_meta, '{}'::jsonb), '', '', '', '');
  insert into auth.identities (id, user_id, provider_id, provider, identity_data, created_at, updated_at, last_sign_in_at)
  values (gen_random_uuid(), uid, uid::text, 'email', jsonb_build_object('sub', uid::text, 'email', lower(p_email), 'email_verified', true), now(), now(), now());
  return uid;
end $$;
grant execute on function public._test_create_user(text, text, jsonb) to anon;
