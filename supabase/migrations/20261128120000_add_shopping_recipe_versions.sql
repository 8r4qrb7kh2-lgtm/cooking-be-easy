-- A fingerprint of each recipe's ingredients when a shopping item was
-- generated, keyed by recipe id, so editing a recipe marks the affected items
-- for rebuilding instead of leaving the old ingredients on the list.
alter table shopping_list add column if not exists recipe_versions jsonb not null default '{}';
