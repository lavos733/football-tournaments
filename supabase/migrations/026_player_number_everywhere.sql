-- Игровой номер живёт только у игрока (players.number), 1–100. Его ставит сам игрок (или создатель / админ),
-- и он подтягивается везде: состав турнира, страница матча, графика трансляций.
-- Повторы разрешены: два игрока могут взять один номер, приложение только предупреждает.
-- Разово, при переходе, всем раздаются номера без повторов.

-- 1. Диапазон 1–100 (было 0–99)
alter table public.players drop constraint if exists players_number_check;
update public.players set number = null where number is not null and number not between 1 and 100;
alter table public.players add constraint players_number_check check (number between 1 and 100);

-- 2. Номер в составе турнира больше не задаётся: старые значения остаются как история,
--    ограничение «номера в команде не повторяются» снимаем
alter table public.roster_entries drop constraint if exists roster_entries_tournament_team_id_number_key;

-- 3. Разовая раздача номеров без повторов
do $$
begin
  create temp table _want on commit drop as
  with roster_use as (
    -- как часто игрок играл под каждым номером
    select player_id, number, count(*) as uses, max(t.created_at) as last_used
    from public.roster_entries r join public.tournaments t on t.id = r.tournament_id
    where r.number between 1 and 100
    group by player_id, number
  ),
  best_roster as (
    select distinct on (player_id) player_id, number, uses
    from roster_use
    order by player_id, uses desc, last_used desc
  )
  select p.id, p.created_at,
         coalesce(p.number, b.number) as want,
         (p.number is not null) as explicit,
         coalesce(b.uses, 0) as uses
  from public.players p
  left join best_roster b on b.player_id = p.id;

  -- номер остаётся у одного: кто поставил его сам, потом кто чаще под ним играл, потом кто раньше в базе
  create temp table _kept on commit drop as
  select id, want as number from (
    select id, want, row_number() over (partition by want order by explicit desc, uses desc, created_at) as rn
    from _want where want is not null
  ) x where rn = 1;

  -- остальным — свободные номера по порядку (если номеров не хватит, остаток останется без номера)
  with free as (
    select n, row_number() over (order by n) as k
    from generate_series(1, 100) n
    where n not in (select number from _kept)
  ),
  rest as (
    select id, row_number() over (order by created_at, id) as k
    from _want where id not in (select id from _kept)
  )
  update public.players p set number = coalesce(
    (select number from _kept where _kept.id = p.id),
    (select free.n from rest join free using (k) where rest.id = p.id)
  );
end $$;

-- 4. Свой номер меняет сам игрок: политика update уже пускает linked_profile_id = auth.uid(),
--    право на колонку number выдано в 025 — повторяем на случай, если 025 применялась без него.
grant update (number) on public.players to authenticated;
