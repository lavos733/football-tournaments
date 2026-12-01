-- Аналитика: кто и как пользуется приложением (DAU/WAU/MAU, время в приложении, экраны, нажатия).
-- Приложение пишет события в app_events: open — запуск, page — открыт экран, click — нажатие,
-- ping — каждые 30 секунд, пока приложение на экране (из них считается время).
-- Читать события и отчёт может только администратор. События старше 180 дней удаляются при построении отчёта.
-- Вставить целиком в Supabase → SQL Editor → Run (после 001–021)

create table if not exists public.app_events (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  session_id  uuid not null,                                  -- один запуск приложения
  name        text not null check (name in ('open', 'page', 'click', 'ping')),
  path        text check (length(path) <= 100),               -- экран: /tournaments/:id
  label       text check (length(label) <= 80),               -- что нажали
  created_at  timestamptz not null default now()
);
create index if not exists app_events_created_idx on public.app_events (created_at);
create index if not exists app_events_session_idx on public.app_events (session_id);

alter table public.app_events enable row level security;
drop policy if exists "insert own" on public.app_events;
create policy "insert own" on public.app_events for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "admin read" on public.app_events;
create policy "admin read" on public.app_events for select to authenticated using (public.is_admin());
grant insert (session_id, name, path, label) on public.app_events to authenticated;

-- Отчёт за последние 30 дней; дни считаются в часовом поясе p_tz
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
      select coalesce(jsonb_agg(jsonb_build_object('name', p.display_name, 'days', u.days, 'sessions', u.sessions, 'sec', u.sec, 'last', u.last) order by u.last desc), '[]')
      from (
        select ev.user_id, count(distinct ev.day) as days, count(distinct ev.session_id) as sessions, max(ev.created_at) as last,
               (select coalesce(sum(s.sec), 0) from sess s where s.user_id = ev.user_id) as sec
        from ev group by ev.user_id
      ) u
      left join profiles p on p.id = u.user_id
    )
  ) into res;
  return res;
end $$;
grant execute on function public.analytics_report(text) to authenticated;
