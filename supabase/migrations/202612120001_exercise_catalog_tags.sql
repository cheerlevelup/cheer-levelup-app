-- Tagi (kategorie) ćwiczeń w katalogu. Tagi są zapisywane małymi literami.
-- Aplikacja sama przypisuje istniejące tagi do nowych ćwiczeń,
-- gdy nazwa ćwiczenia zawiera słowo tagu (np. „Box Squat” → tag „squat”).

alter table public.exercise_catalog
  add column if not exists tags text[] not null default '{}';

create index if not exists exercise_catalog_tags_idx
  on public.exercise_catalog using gin (tags);

notify pgrst, 'reload schema';
