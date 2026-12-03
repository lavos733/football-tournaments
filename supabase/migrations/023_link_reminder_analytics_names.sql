-- 1) Напоминание «найди себя в игроках»: когда и сколько раз бот уже писал человеку без привязки к игроку.
--    Пишет функция link-reminder (не чаще раза в 3 дня, не больше 3 раз).
-- 2) Аналитика: в списке «Кто заходил» — привязанный игрок, а не имя из Telegram.
-- Вставить целиком в Supabase → SQL Editor → Run (после 001–022)

alter table public.profiles add column if not exists link_reminded_at timestamptz;
alter table public.profiles add column if not exists link_reminders integer not null default 0;

create or replace function public.analytics_report(p_tz text default 'Europe/Moscow')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_from timestamptz := now() - interval '30 days';
  res    jsonb;
begin
  if not public.is_admin() then
    raise exception 'Аналитика доступна только администратору';
  end if;

  delete from app_events where created_at < now() - interval '180 days';

  with ev as (
    select e.*, (e.created_at at time zone p_tz)::date as day
    from app_events e where e.created_at >= v_from
  ),
  sess as (
    select session_id, user_id, min(day) as day,
           extract(epoch from max(created_at) - min(created_at))::int as sec
    from ev group by session_id, user_id
  ),
  udays as (select count(*) as n from (select distinct user_id, day from ev) x)
  select jsonb_build_object(
    'today',   (select count(distinct user_id) from ev where day = (now() at time zone p_tz)::date),
    'wau',     (select count(distinct user_id) from ev where created_at >= now() - interval '7 days'),
    'mau',     (select count(distinct user_id) from ev),
    'sessions',(select count(*) from sess),
    'avg_session_sec', (select coalesce(round(avg(sec)), 0) from sess),
    'avg_day_sec', (select coalesce(round(sum(sec)::numeric / nullif((select n from udays), 0)), 0) from sess),
    'days', (
      select coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'users', coalesce(x.users, 0), 'sessions', coalesce(x.sessions, 0)) order by d.day), '[]')
      from (select (now() at time zone p_tz)::date - g as day from generate_series(0, 29) as g) d
      left join (select day, count(distinct user_id) as users, count(distinct session_id) as sessions from ev group by day) x on x.day = d.day
    ),
    'pages', (
      select coalesce(jsonb_agg(jsonb_build_object('path', path, 'views', views, 'users', users) order by views desc), '[]')
      from (select path, count(*) as views, count(distinct user_id) as users from ev where name = 'page' group by path order by views desc limit 20) x
    ),
    'clicks', (
      select coalesce(jsonb_agg(jsonb_build_object('label', label, 'path', path, 'clicks', clicks, 'users', users) order by clicks desc), '[]')
      from (select label, path, count(*) as clicks, count(distinct user_id) as users from ev where name = 'click' group by label, path order by clicks desc limit 30) x
    ),
    'users', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'name', coalesce(nullif(trim(concat_ws(' ', pl.first_name, pl.last_name)), ''), p.display_name),
               'player_id', pl.id,
               'tg', case when pl.id is null then p.display_name end,
               'username', p.username,
               'days', u.days, 'sessions', u.sessions, 'sec', u.sec, 'last', u.last) order by u.last desc), '[]')
      from (
        select ev.user_id, count(distinct ev.day) as days, count(distinct ev.session_id) as sessions, max(ev.created_at) as last,
               (select coalesce(sum(s.sec), 0) from sess s where s.user_id = ev.user_id) as sec
        from ev group by ev.user_id
      ) u
      left join profiles p on p.id = u.user_id
      left join players pl on pl.linked_profile_id = u.user_id
    )
  ) into res;
  return res;
end $$;
grant execute on function public.analytics_report(text) to authenticated;
