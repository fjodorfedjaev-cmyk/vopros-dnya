-- ТОЛЬКО ДЛЯ ТЕСТОВОГО ПРОЕКТА (vopros-dnya-test). Подготовка к c-flow.js (после company-reset.sql):
-- в самый ранний прошедший день вопроса — ответ A «Только я» и ответ C «Все» (для проверки видимости в истории по дате);
-- заявки C → D нет, журнал пушей для тестовых пар очищен; у D — тестовая подписка на уведомления (для проверки пуша).
do $$
declare
  ids uuid[] := array['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333',
                      '44444444-4444-4444-8444-444444444444']::uuid[];
  d date;
begin
  select min(day) into d from public.daily_questions where day < public.today_tallinn();
  delete from public.answers where day = d and kind = 'question' and user_id = any(ids);
  set local session_replication_role = replica;
  insert into public.answers (user_id, day, kind, body, visibility) values
    (ids[1], d, 'question', 'История: ответ A только для себя', 'private'),
    (ids[3], d, 'question', 'История: ответ C для всех', 'all');
  set local session_replication_role = origin;
  delete from public.friend_requests where sender = any(ids) and receiver = any(ids) and not (sender = ids[1] or receiver = ids[1]);
  delete from public.friend_push_log where sender = any(ids) or receiver = any(ids);
  delete from public.push_subscriptions where user_id = ids[4];
  insert into public.push_subscriptions (endpoint, user_id, p256dh, auth) values ('https://test.invalid/push-c/' || ids[4], ids[4], repeat('k', 60), repeat('a', 16));
end $$;
