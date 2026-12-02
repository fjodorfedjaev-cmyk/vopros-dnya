-- Миграция history_01_by_date (02.12.2026): история вопросов и слов — выбор даты в календаре.
-- past_days(вид) — все прошедшие дни, когда был вопрос (или фраза), и есть ли там мой ответ (для отметок в календаре);
-- past_day(вид, день) — вопрос (фраза) этого дня. Сами ответы сайт читает тем же запросом, что и в обычной истории
-- (таблица answers под RLS: can_see_answer / answer_visible) — правила видимости работают как раньше.

create or replace function public.past_days(p_kind text)
 returns table (q_day date, mine boolean) language sql stable security definer set search_path to ''
as $$
  select d.day, exists (select 1 from public.answers a where a.user_id = auth.uid() and a.day = d.day and a.kind = p_kind)
  from (
    select dq.day from public.daily_questions dq where p_kind = 'question'
    union all
    select df.day from public.daily_fills df where p_kind = 'fill'
  ) d
  where d.day < public.today_tallinn() and public.is_member() and p_kind in ('question', 'fill')
  order by d.day desc
  limit 2000
$$;

create or replace function public.past_day(p_kind text, p_day date)
 returns table (q_day date, q_category text, q_text text) language sql stable security definer set search_path to ''
as $$
  select dq.day, qs.category, qs.text
    from public.daily_questions dq join public.questions qs on qs.id = dq.question_id
   where p_kind = 'question' and dq.day = p_day and dq.day < public.today_tallinn() and public.is_member()
  union all
  select df.day, null::text, fp.text
    from public.daily_fills df join public.fill_prompts fp on fp.id = df.prompt_id
   where p_kind = 'fill' and df.day = p_day and df.day < public.today_tallinn() and public.is_member()
$$;

do $$
declare n text;
begin
  foreach n in array array['past_days(text)', 'past_day(text,date)'] loop
    execute format('revoke all on function public.%s from public, anon', n);
    execute format('grant execute on function public.%s to authenticated', n);
  end loop;
end $$;
