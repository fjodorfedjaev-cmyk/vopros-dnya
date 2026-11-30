-- Заглушки для локальной проверки миграции друзей (supabase/friends/01_friends.sql): ставится после moderation-stub.sql и 01_moderation.sql.
create or replace function public.member_points() returns table(user_id uuid, balance integer) language sql stable
as 'select p.id, 0 from public.profiles p';
