-- Награды месяца. Считаются в приложении; администратор кнопкой «Подвести итоги» сохраняет
-- снимок: название, цифру и двоих следом. Потом правки формул и событий их не меняют —
-- пока администратор не подведёт итоги месяца заново.
-- Вставить целиком в Supabase → SQL Editor → Run (после 001–019)

create table if not exists public.month_awards (
  id          uuid primary key default gen_random_uuid(),
  month       text not null check (month ~ '^\d{4}-\d{2}$'),   -- «2026-11»
  award       text not null,                                    -- ключ награды: top_scorer, clutch…
  ord         integer not null default 0,
  category    text not null check (category in ('main', 'fun')),
  emoji       text not null,
  title       text not null,
  description text not null default '',
  player_id   uuid not null references public.players on delete cascade,
  partner_id  uuid references public.players on delete set null,  -- партнёр по связке, соперник, вратарь
  value       text not null,
  runners_up  jsonb not null default '[]',                      -- [{name, value}]
  note        text,
  created_at  timestamptz not null default now(),
  unique (month, award)
);
create index if not exists month_awards_player_idx on public.month_awards (player_id);
create index if not exists month_awards_partner_idx on public.month_awards (partner_id);

alter table public.month_awards enable row level security;
drop policy if exists "read" on public.month_awards;
create policy "read" on public.month_awards for select using (true);
-- писать — только через save_month_awards / clear_month_awards (администратор)

-- Сохранить итоги месяца целиком: старые награды месяца заменяются новыми
create or replace function public.save_month_awards(p_month text, p_awards jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare
  n integer;
begin
  if not public.is_admin() then
    raise exception 'Подвести итоги месяца может только администратор';
  end if;
  if p_month !~ '^\d{4}-\d{2}$' then raise exception 'Неверный месяц'; end if;
  delete from month_awards where month = p_month;
  insert into month_awards (month, award, ord, category, emoji, title, description, player_id, partner_id, value, runners_up, note)
  select p_month, a->>'award', (ord - 1)::int, a->>'category', a->>'emoji', a->>'title', coalesce(a->>'description', ''),
         (a->>'player_id')::uuid, nullif(a->>'partner_id', '')::uuid, a->>'value', coalesce(a->'runners_up', '[]'::jsonb), a->>'note'
  from jsonb_array_elements(p_awards) with ordinality as x(a, ord);
  get diagnostics n = row_count;
  return n;
end $$;
grant execute on function public.save_month_awards(text, jsonb) to authenticated;

-- Отменить итоги месяца
create or replace function public.clear_month_awards(p_month text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Отменить итоги месяца может только администратор';
  end if;
  delete from month_awards where month = p_month;
end $$;
grant execute on function public.clear_month_awards(text) to authenticated;
