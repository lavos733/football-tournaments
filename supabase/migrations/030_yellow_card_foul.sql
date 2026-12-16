-- Жёлтая карточка засчитывается и как фол команды игрока (как гол — как удар и удар в створ, см. 029).
--   жёлтая записана → +1 фол;  жёлтая удалена → −1 фол (не ниже нуля)
-- Карточки, записанные до этой миграции, не пересчитываются.
create or replace function public.match_goal_shot()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.type = 'goal' then
      perform public.team_stat_add(new.match_id, new.team_id, 'shots', 1);
      perform public.team_stat_add(new.match_id, new.team_id, 'shots_on_target', 1);
    elsif new.type = 'yellow' then
      perform public.team_stat_add(new.match_id, new.team_id, 'fouls', 1);
    end if;
  elsif tg_op = 'DELETE' then
    if old.type = 'goal' then
      perform public.team_stat_add(old.match_id, old.team_id, 'shots', -1);
      perform public.team_stat_add(old.match_id, old.team_id, 'shots_on_target', -1);
    elsif old.type = 'yellow' then
      perform public.team_stat_add(old.match_id, old.team_id, 'fouls', -1);
    end if;
  end if;
  return null;
end $$;
