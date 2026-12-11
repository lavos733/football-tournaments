-- Командная статистика матча без игроков: удары, в створ, угловые, офсайды, фолы.
-- Судья жмёт «+ / −» на странице матча; каждое изменение уходит вебхуком (match-webhook),
-- и графика сразу перезапрашивает match-feed (поле teamStats).

create table if not exists public.match_team_stats (
  match_id         uuid not null references public.matches on delete cascade,
  team_id          uuid not null references public.tournament_teams on delete cascade,
  shots            smallint not null default 0 check (shots >= 0),
  shots_on_target  smallint not null default 0 check (shots_on_target >= 0),
  corners          smallint not null default 0 check (corners >= 0),
  offsides         smallint not null default 0 check (offsides >= 0),
  fouls            smallint not null default 0 check (fouls >= 0),
  updated_at       timestamptz not null default now(),
  primary key (match_id, team_id)
);

alter table public.match_team_stats enable row level security;
drop policy if exists "read" on public.match_team_stats;
create policy "read" on public.match_team_stats for select using (true);
-- менять — только через bump_team_stat (там те же права, что у событий матча)
revoke insert, update, delete on public.match_team_stats from anon, authenticated;

-- +1 / −1 к показателю команды; ниже нуля не уходит. Возвращает новое значение.
create or replace function public.bump_team_stat(p_match uuid, p_team uuid, p_stat text, p_delta int)
returns int language plpgsql security definer set search_path = public as $$
declare
  v int;
begin
  if not public.can_edit_match(p_match) then
    raise exception 'Нет прав вести этот матч';
  end if;
  if not exists (select 1 from matches where id = p_match and p_team in (home_team_id, away_team_id)) then
    raise exception 'Команда не играет в этом матче';
  end if;
  if p_stat not in ('shots', 'shots_on_target', 'corners', 'offsides', 'fouls') then
    raise exception 'Неизвестный показатель: %', p_stat;
  end if;
  if p_delta not in (-1, 1) then
    raise exception 'Шаг — только +1 или −1';
  end if;

  insert into match_team_stats (match_id, team_id) values (p_match, p_team) on conflict do nothing;
  execute format(
    'update match_team_stats set %1$I = greatest(0, %1$I + $3), updated_at = now()
      where match_id = $1 and team_id = $2 and %1$I + $3 >= 0
      returning %1$I',
    p_stat
  ) into v using p_match, p_team, p_delta;
  -- уже ноль и жмут «−» — ничего не меняем (и вебхук не шлём)
  if v is null then
    v := 0;
  end if;
  return v;
end $$;

revoke execute on function public.bump_team_stat(uuid, uuid, text, int) from public, anon;
grant execute on function public.bump_team_stat(uuid, uuid, text, int) to authenticated;

-- Вебхук: тот же триггер, что у событий матча (024). Пустая вставка строки (все нули) не интересна.
drop trigger if exists match_webhook on public.match_team_stats;
create trigger match_webhook after update on public.match_team_stats
  for each row execute function public.match_webhook_notify();
