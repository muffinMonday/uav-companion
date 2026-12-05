-- Rename the ten progression rank display labels without changing stable keys, tiers or XP thresholds.
-- Existing rank-based achievement criteria and earned progression remain unchanged.
update public.progression_ranks as r
set name = v.name
from (values
  ('rookie', 'Rookie'),
  ('trainee', 'Initiate'),
  ('cadet', 'Explorer'),
  ('novice', 'Seeker'),
  ('pilot', 'Adventurer'),
  ('skilled-pilot', 'Pathfinder'),
  ('advanced-pilot', 'Trailblazer'),
  ('expert-pilot', 'Vanguard'),
  ('veteran-pilot', 'Luminary'),
  ('ace', 'Legend')
) as v(key, name)
where r.key = v.key
  and r.name is distinct from v.name;
