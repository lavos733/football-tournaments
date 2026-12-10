-- Постоянный игровой номер игрока: показывается в карточке, уходит в графику трансляций (match-feed)
-- и подставляется в состав турнира при добавлении (если номер в команде свободен).
-- Номер в составе турнира (roster_entries.number) по-прежнему можно поменять на один турнир.
alter table public.players add column if not exists number smallint check (number between 0 and 99);

grant update (number) on public.players to authenticated;
