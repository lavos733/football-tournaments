-- Командная статистика: удары заблокированы и в каркас; «в створ», «заблокирован», «в каркас» и гол
-- засчитываются и как удар.
--   +1 «в створ» / «заблокирован» / «в каркас» → +1 удар;  −1 → −1 удар (не ниже нуля)
--   гол (не автогол) записан → +1 удар и +1 в створ команде, которой засчитан; гол удалён → −1 и −1
-- Голы, уже записанные до этой миграции, не пересчитываются: судьи вели удары вручную.

alter table public.match_team_stats add column if not exists shots_blocked  smallint not null default 0 check (shots_blocked >= 0);
alter table public.match_team_stats add column if not exists shots_woodwork smallint not null default 0 check (shots_woodwork >= 0);

-- Внутреннее изменение счётчика без проверки прав (вызывают bump_team_stat и триггер голов)
create or replace function public.team_stat_add(p_match uuid, p_team uuid, p_stat text, p_delta int)
returns int language plpgsql security definer set search_path = public as $$
declare
  v int;
begin
  insert into match_team_stats (match_id, team_id) values (p_match, p_team) on conflict do nothing;
  execute format(
    'update match_team_stats set %1$I = %1$I + $3, updated_at = now()
      where match_id = $1 and team_id = $2 and %1$I + $3 >= 0
      returning %1$I',
    p_stat
  ) into v using p_match, p_team, p_delta;
  return v; -- null — уже ноль, уменьшать некуда
end $$;
revoke execute on function public.team_stat_add(uuid, uuid, text, int) from public, anon, authenticated;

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
  if p_stat not in ('shots', 'shots_on_target', 'shots_blocked', 'shots_woodwork', 'corners', 'offsides', 'fouls') then
    raise exception 'Неизвестный показатель: %', p_stat;
  end if;
  if p_delta not in (-1, 1) then
    raise exception 'Шаг — только +1 или −1';
  end if;

  v := public.team_stat_add(p_match, p_team, p_stat, p_delta);
  -- удар в створ / заблокирован / в каркас — это ещё и удар (только если сам показатель изменился)
  if v is not null and p_stat in ('shots_on_target', 'shots_blocked', 'shots_woodwork') then
    perform public.team_stat_add(p_match, p_team, 'shots', p_delta);
  end if;
  return coalesce(v, 0);
end $$;
revoke execute on function public.bump_team_stat(uuid, uuid, text, int) from public, anon;
grant execute on function public.bump_team_stat(uuid, uuid, text, int) to authenticated;

-- Гол → удар + удар в створ
create or replace function public.match_goal_shot()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' and new.type = 'goal' then
    perform public.team_stat_add(new.match_id, new.team_id, 'shots', 1);
    perform public.team_stat_add(new.match_id, new.team_id, 'shots_on_target', 1);
  elsif tg_op = 'DELETE' and old.type = 'goal' then
    perform public.team_stat_add(old.match_id, old.team_id, 'shots', -1);
    perform public.team_stat_add(old.match_id, old.team_id, 'shots_on_target', -1);
  end if;
  return null;
end $$;

drop trigger if exists match_goal_shot on public.match_events;
create trigger match_goal_shot after insert or delete on public.match_events
  for each row execute function public.match_goal_shot();
