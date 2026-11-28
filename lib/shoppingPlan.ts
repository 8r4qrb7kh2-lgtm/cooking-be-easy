import { Recipe, ShoppingListItem } from "./types";
import type { RecipeMultipliers } from "./storage";

/** Recipe id → fingerprint of that recipe's ingredient lines. */
export type RecipeVersions = Record<string, string>;

// A short fingerprint of the ingredient lines that end up on the shopping
// list. Any edit to a name, amount, unit or section changes it, so an item
// built from an older version of the recipe can be spotted and rebuilt.
// Lines are sorted first so reordering ingredients doesn't count as a change.
export function recipeIngredientsVersion(recipe: Pick<Recipe, "ingredients">): string {
  const lines = recipe.ingredients
    .filter((ingredient) => ingredient.name.trim())
    .map((ingredient) =>
      [
        ingredient.name.trim(),
        (ingredient.quantity ?? "").trim(),
        (ingredient.unit ?? "").trim(),
        ingredient.section ?? "",
      ].join("\u0001")
    )
    .sort();
  const text = lines.join("\u0002");

  // djb2: plenty for telling two versions of one recipe apart.
  let hash = 5381;
  for (let index = 0; index < text.length; index++) {
    hash = ((hash << 5) + hash + text.charCodeAt(index)) | 0;
  }
  return `${lines.length}-${(hash >>> 0).toString(36)}`;
}

export function recipeVersionsFor(recipes: Recipe[]): RecipeVersions {
  return Object.fromEntries(
    recipes.map((recipe) => [recipe.id, recipeIngredientsVersion(recipe)])
  );
}

// An item is stale when one of its recipes was deselected, its multiplier
// changed, or its ingredients were edited since the item was generated.
// Items saved before versions were recorded have none, so they count as
// stale and get rebuilt once from the current recipe.
export function isStaleItem(
  item: ShoppingListItem,
  multipliers: RecipeMultipliers,
  versions: RecipeVersions
) {
  return item.recipeIds.some(
    (id) =>
      multipliers[id] === undefined ||
      (item.recipeMultipliers?.[id] ?? 1) !== multipliers[id] ||
      (versions[id] !== undefined && item.recipeVersions?.[id] !== versions[id])
  );
}

// Splits the current list into items that can stay as they are and the
// recipes whose ingredients have to be combined again. Items from removed
// recipes are dropped. An item that also included a removed recipe, a recipe
// whose multiplier changed, or a recipe that was edited, has the wrong
// contents, so every item sharing a recipe with it is rebuilt too.
export function planRegeneration(
  items: ShoppingListItem[],
  selectedIds: string[],
  multipliers: RecipeMultipliers,
  versions: RecipeVersions
) {
  const selected = new Set(selectedIds);
  const current = items.filter((item) => item.recipeIds.some((id) => selected.has(id)));

  const rebuild = new Set<string>();
  for (const item of current) {
    if (isStaleItem(item, multipliers, versions)) {
      item.recipeIds.forEach((id) => selected.has(id) && rebuild.add(id));
    }
  }
  let grew = rebuild.size > 0;
  while (grew) {
    grew = false;
    for (const item of current) {
      if (!item.recipeIds.some((id) => rebuild.has(id))) continue;
      for (const id of item.recipeIds) {
        if (selected.has(id) && !rebuild.has(id)) {
          rebuild.add(id);
          grew = true;
        }
      }
    }
  }

  const keptItems = current.filter((item) => !item.recipeIds.some((id) => rebuild.has(id)));
  const coveredIds = new Set(keptItems.flatMap((item) => item.recipeIds));
  const rawRecipeIds = selectedIds.filter((id) => rebuild.has(id) || !coveredIds.has(id));

  return { keptItems, rawRecipeIds };
}
