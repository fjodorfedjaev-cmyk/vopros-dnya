-- Сброс тестовых участников перед company-flow.js / moderation-flow.js (ТОЛЬКО тестовый проект). A, B — старые, C, D — новые, M — модератор.
do $$
declare ids uuid[] := array['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333',
                            '44444444-4444-4444-8444-444444444444', 'b32760ec-071c-48a0-8468-fa669ea1cb74']::uuid[];
        d date := public.today_tallinn();
begin
  delete from public.companies c where exists (select 1 from public.company_members m where m.company_id = c.id and m.user_id = any(ids)) or c.owner = any(ids);
  delete from public.company_invites where user_id = any(ids);
  delete from public.rate_log where user_id = any(ids);
  delete from public.friendships where user_a = any(ids) or user_b = any(ids);
  delete from public.friend_requests where sender = any(ids) or receiver = any(ids);
  delete from public.user_blocks where blocker = any(ids) or blocked = any(ids);
  delete from public.user_restrictions where user_id = any(ids);
  delete from public.user_warnings where user_id = any(ids);
  delete from public.reports where reporter = any(ids);
  delete from public.reactions where answer_id in (select id from public.answers where user_id = any(ids) and day = d);
  delete from public.comments where answer_id in (select id from public.answers where user_id = any(ids) and day = d);
  delete from public.answers where user_id = any(ids) and day = d;
  -- сегодняшние монеты за задания — иначе повторный ответ (правильно) не даёт ни монет, ни опыта (для xp-flow.js)
  delete from public.points_ledger where user_id = any(ids) and day = d and reason in ('question', 'fill', 'poll');
  update public.profiles set visibility_chosen = true, answer_visibility = 'all' where id = any(ids);
  insert into public.friendships (user_a, user_b) select least(ids[1], x), greatest(ids[1], x) from unnest(array[ids[2], ids[3], ids[4]]) x;
end $$;
