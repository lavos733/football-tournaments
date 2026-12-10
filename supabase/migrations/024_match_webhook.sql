-- Вебхук: события матчей уходят во внешнее приложение почти сразу после нажатия судьи.
--
-- Как это устроено:
--   1) триггеры на матчах, событиях, заменах вратаря и полевых отправляют изменение HTTP-запросом через pg_net;
--   2) запрос уходит в функцию match-webhook (Supabase Edge Function) уже после сохранения;
--   3) функция дочитывает названия команд, имена игроков, счёт и отправляет JSON на адрес из секрета
--      MATCH_WEBHOOK_URL, с подписью HMAC-SHA256 (секрет MATCH_WEBHOOK_SIGNING_SECRET).
-- Сбой отправки никогда не мешает судье: ошибки глушатся, событие в базе сохраняется как обычно.
-- Пока MATCH_WEBHOOK_URL не задан, функция просто ничего не отправляет.
--
-- Вставить целиком в Supabase → SQL Editor → Run (после 001–023). Можно запускать повторно.

create extension if not exists pg_net with schema extensions;

-- Общий секрет между базой и функцией: функция принимает вызовы только с ним.
-- Хранится в Vault, наружу не виден; функция читает его через match_webhook_secret() с ключом service_role.
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'match_webhook_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(24), 'hex'), 'match_webhook_secret');
  end if;
end $$;

create or replace function public.match_webhook_secret()
returns text language sql stable security definer set search_path = public as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'match_webhook_secret';
$$;
revoke all on function public.match_webhook_secret() from public, anon, authenticated;
grant execute on function public.match_webhook_secret() to service_role;

-- Один триггер на все таблицы: отправляет { table, op, record, old_record } в функцию
create or replace function public.match_webhook_notify()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
begin
  -- у матча интересны только старт/финиш и таймер; счёт приходит вместе с голом
  if tg_table_name = 'matches' and tg_op = 'UPDATE'
     and new.status is not distinct from old.status
     and new.timer_left is not distinct from old.timer_left
     and new.timer_since is not distinct from old.timer_since then
    return null;
  end if;

  begin
    perform net.http_post(
      url := 'https://zxaaivxhxtrrwhqulooc.supabase.co/functions/v1/match-webhook',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-webhook-secret', public.match_webhook_secret()
      ),
      body := jsonb_build_object(
        'table', tg_table_name,
        'op', tg_op,
        'record', v_new,
        'old_record', v_old,
        'at', now()
      ),
      timeout_milliseconds := 5000
    );
  exception when others then
    -- вебхук — не повод ломать судье матч
    raise warning 'match webhook: %', sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists match_webhook on public.matches;
create trigger match_webhook after update on public.matches
  for each row execute function public.match_webhook_notify();

drop trigger if exists match_webhook on public.match_events;
create trigger match_webhook after insert or update or delete on public.match_events
  for each row execute function public.match_webhook_notify();

drop trigger if exists match_webhook on public.match_gk_changes;
create trigger match_webhook after insert or delete on public.match_gk_changes
  for each row execute function public.match_webhook_notify();

drop trigger if exists match_webhook on public.match_subs;
create trigger match_webhook after insert or delete on public.match_subs
  for each row execute function public.match_webhook_notify();
