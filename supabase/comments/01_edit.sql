-- ПРАВКА СВОЕГО КОММЕНТАРИЯ (миграция comments_01_edit, 26.12.2026).
-- Менять можно только текст (body) своего комментария: не скрытого модератором и не с ограниченного аккаунта,
-- и только пока сам ответ тебе виден. Остальные столбцы с сайта не меняются (права только на body).
-- edited_at ставит база при смене текста — по ней на сайте пометка «изменён». Копия для жалобы (snapshot) не меняется.
-- Пушей и наград за правку нет (уведомление о комментарии — только при создании).

alter table public.comments add column if not exists edited_at timestamptz;

-- права: с сайта — только текст
revoke update on public.comments from anon, authenticated;
grant update (body) on public.comments to authenticated;

drop policy if exists "edit own comment" on public.comments;
create policy "edit own comment" on public.comments for update to authenticated
  using (user_id = auth.uid() and hidden_at is null and not public.is_restricted())
  with check (public.is_member() and user_id = auth.uid() and hidden_at is null and not public.is_restricted()
    and exists (select 1 from public.answers a where a.id = comments.answer_id));

-- пометка «изменён»: только когда текст и правда поменялся
create or replace function public.comments_mark_edited()
returns trigger
language plpgsql set search_path to ''
as $function$
begin
  if new.body is distinct from old.body then new.edited_at := now(); end if;
  return new;
end $function$;
revoke all on function public.comments_mark_edited() from public, anon, authenticated;

drop trigger if exists comments_mark_edited on public.comments;
create trigger comments_mark_edited before update of body on public.comments
  for each row execute function public.comments_mark_edited();
