-- Исправление триггера вебхука (024): условие «у матча изменился только счёт» обращалось к new.status
-- в одном выражении с проверкой таблицы. PL/pgSQL вычисляет выражение целиком, поэтому UPDATE
-- в таблицах без поля status (match_team_stats, правка автора в match_events) падал с ошибкой
-- record "new" has no field "status". Теперь поля матча читаются только для таблицы matches.
create or replace function public.match_webhook_notify()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
begin
  -- у матча интересны только старт/финиш и таймер; счёт приходит вместе с голом
  if tg_table_name = 'matches' and tg_op = 'UPDATE' then
    if v_new -> 'status' is not distinct from v_old -> 'status'
       and v_new -> 'timer_left' is not distinct from v_old -> 'timer_left'
       and v_new -> 'timer_since' is not distinct from v_old -> 'timer_since' then
      return null;
    end if;
  end if;

  -- строка статистики не изменилась (например, «−» на нуле) — слать нечего
  if tg_op = 'UPDATE' and v_new - 'updated_at' = v_old - 'updated_at' then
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
