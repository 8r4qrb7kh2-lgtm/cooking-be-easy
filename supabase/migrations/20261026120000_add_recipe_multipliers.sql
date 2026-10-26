-- How many times over each selected recipe is made (e.g. 2 = double batch)
alter table weekly_plans add column if not exists multiplier numeric not null default 1;

-- The multiplier each recipe had when a shopping item was generated, keyed by
-- recipe id, so changing a multiplier marks the affected items for rebuilding.
alter table shopping_list add column if not exists recipe_multipliers jsonb not null default '{}';
