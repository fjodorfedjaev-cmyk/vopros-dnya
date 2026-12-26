-- Локальная база для сценария answers-redesign.js: ответы дня, комментарии и реакции (только локально).
delete from public.comment_reactions; delete from public.comments; delete from public.reactions;
delete from public.answers where day = public.today_tallinn();
insert into public.answers (user_id, day, kind, body, visibility, created_at)
select p.id, public.today_tallinn(), 'question', x.body, 'all', now() - x.ago
from (values
  ('Никита', 'Конечно, если кот согласен.', interval '50 min'),
  ('Соня', 'Только по пятницам и только с музыкой из девяностых — иначе не считается.', interval '40 min'),
  ('Настя', 'Нет.', interval '30 min'),
  ('Тая', 'Это очень длинный ответ, чтобы проверить перенос строк: я бы сначала подумала, потом посоветовалась с бабушкой, потом ещё раз подумала, а потом всё равно сделала бы по-своему, потому что так веселее и интереснее, и вообще жизнь одна, а вопросов дня много — так что почему бы и нет, правда?', interval '20 min')
) x(name, body, ago) join public.profiles p on p.display_name = x.name;
insert into public.answers (user_id, day, kind, body, visibility, created_at)
select p.id, public.today_tallinn(), 'fill', x.body, 'all', now() - interval '10 min'
from (values ('Никита', 'котом'), ('Соня', 'музыкой')) x(name, body) join public.profiles p on p.display_name = x.name;
-- комментарии: у Сони 1, у Насти 2, у Таи 4 (последний длинный)
insert into public.comments (answer_id, user_id, body, created_at)
select a.id, p.id, x.body, now() - x.ago
from (values
  ('Соня', 'Никита', 'Девяностые — святое', interval '35 min'),
  ('Настя', 'Тая', 'Коротко и ясно', interval '25 min'),
  ('Настя', 'Соня', 'Жёстко', interval '24 min'),
  ('Тая', 'Никита', 'Бабушка плохого не посоветует', interval '15 min'),
  ('Тая', 'Соня', 'Согласна', interval '14 min'),
  ('Тая', 'Настя', 'А кот?', interval '13 min'),
  ('Тая', 'Никита', 'И ещё очень длинный комментарий, который точно не поместится в одну строку на телефоне шириной триста шестьдесят точек', interval '12 min')
) x(owner, author, body, ago)
join public.profiles o on o.display_name = x.owner
join public.answers a on a.user_id = o.id and a.day = public.today_tallinn() and a.kind = 'question'
join public.profiles p on p.display_name = x.author;
-- реакции на ответы
insert into public.reactions (answer_id, user_id, emoji)
select a.id, p.id, x.emoji
from (values ('Никита', 'Соня', 'laugh'), ('Никита', 'Настя', 'laugh'), ('Никита', 'Тая', 'fire'),
             ('Тая', 'Никита', 'heart'), ('Тая', 'Соня', 'heart'), ('Тая', 'Настя', 'wow'), ('Соня', 'Тая', 'party')) x(owner, who, emoji)
join public.profiles o on o.display_name = x.owner
join public.answers a on a.user_id = o.id and a.day = public.today_tallinn() and a.kind = 'question'
join public.profiles p on p.display_name = x.who;
