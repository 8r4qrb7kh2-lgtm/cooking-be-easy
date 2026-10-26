"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { GROCERY_SECTIONS, Recipe, ShoppingListItem } from "@/lib/types";
import {
  deleteShoppingItem,
  getRecipes,
  getShoppingList,
  getWeeklyPlanMultipliers,
  isManualShoppingItem,
  RecipeMultipliers,
  saveManualShoppingItem,
  saveShoppingList,
  setWeeklyPlanIds,
  setWeeklyPlanMultiplier,
} from "@/lib/storage";
import { formatScaledQuantity, scaleQuantityValue } from "@/lib/recipeSteps";
import { getRecentRecipeViews, RecentRecipeViews } from "@/lib/recentViews";
import { RecipeSortOption, sortRecipes } from "@/lib/recipeSort";
import { groupBySection } from "@/lib/utils";
import type { CombinedGroup } from "@/app/api/combine-ingredients/route";
import PageLoadingScreen from "@/components/PageLoadingScreen";
import { v4 as uuidv4 } from "uuid";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Edit2,
  ImageIcon,
  Plus,
  Loader2,
  Minus,
  Search,
  ShoppingCart,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";

type ShoppingTab = "recipes" | "manual";

// One line sent to Claude: either an ingredient from a selected recipe, or
// an item already on the list whose duplicates were resolved earlier.
interface RecipeEntry {
  name: string;
  quantity: string;
  unit: string;
  section: string;
  recipeIds: string[];
  recipeNames: string[];
  recipeMultipliers: RecipeMultipliers;
  existingItem?: ShoppingListItem;
}

const MULTIPLIER_STEP = 0.5;
const MIN_MULTIPLIER = 0.5;
const MAX_MULTIPLIER = 10;

function formatMultiplier(multiplier: number) {
  return `×${formatScaledQuantity(multiplier)}`;
}

// Amounts that aren't numbers ("a pinch") can't be scaled, so the multiplier
// is spelled out instead.
function scaleQuantity(quantity: string, multiplier: number) {
  if (multiplier === 1 || !quantity.trim()) return quantity;
  const scaled = scaleQuantityValue(quantity, multiplier);
  return scaled === quantity ? `${quantity} ${formatMultiplier(multiplier)}` : scaled;
}

function recipeEntries(recipe: Recipe, multiplier: number): RecipeEntry[] {
  return recipe.ingredients
    .filter((ingredient) => ingredient.name.trim())
    .map((ingredient) => ({
      name: ingredient.name.trim(),
      quantity: scaleQuantity(ingredient.quantity ?? "", multiplier),
      unit: ingredient.unit ?? "",
      section: ingredient.section,
      recipeIds: [recipe.id],
      recipeNames: [recipe.name],
      recipeMultipliers: { [recipe.id]: multiplier },
    }));
}

function recipeLabel(name: string, multiplier: number) {
  return multiplier === 1 ? name : `${name} (${formatMultiplier(multiplier)})`;
}

// An item is stale when one of its recipes was deselected or its multiplier
// changed since the item was generated.
function isStaleItem(item: ShoppingListItem, multipliers: RecipeMultipliers) {
  return item.recipeIds.some(
    (id) =>
      multipliers[id] === undefined ||
      (item.recipeMultipliers?.[id] ?? 1) !== multipliers[id]
  );
}

// Splits the current list into items that can stay as they are and the
// recipes whose ingredients have to be combined again. Items from removed
// recipes are dropped. An item that also included a removed recipe, or a
// recipe whose multiplier changed, has the wrong amount, so every item
// sharing a recipe with it is rebuilt too.
function planRegeneration(
  items: ShoppingListItem[],
  selectedIds: string[],
  multipliers: RecipeMultipliers
) {
  const selected = new Set(selectedIds);
  const current = items.filter((item) => item.recipeIds.some((id) => selected.has(id)));

  const rebuild = new Set<string>();
  for (const item of current) {
    if (isStaleItem(item, multipliers)) {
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

// A "Generate list" run waiting on the user to confirm each combined item.
interface PendingGeneration {
  entries: RecipeEntry[];
  groups: CombinedGroup[];
  // Indexes into groups that combine more than one line, in review order.
  reviewOrder: number[];
  reviewPosition: number;
}

function formatQty(quantity: string, unit: string) {
  return [quantity, unit].filter((part) => part && part.trim()).join(" ") || "—";
}

function makeManualItem(name: string, quantity = "", unit = ""): ShoppingListItem {
  return {
    id: uuidv4(),
    name: name.trim(),
    quantity: quantity.trim(),
    unit: unit.trim(),
    section: "Other",
    recipeIds: [],
    recipeNames: [],
    recipeMultipliers: {},
    checked: false,
  };
}

export default function ShoppingPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const recipePickerRef = useRef<HTMLDivElement | null>(null);
  const handledQuickAddRef = useRef<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<ShoppingTab>(
    searchParams.get("tab") === "manual" || searchParams.get("addItem")
      ? "manual"
      : "recipes"
  );
  // Recipe-generated items and manually added items are kept apart: the
  // former is rebuilt whenever the recipe selection changes, the latter never.
  const [items, setItems] = useState<ShoppingListItem[]>([]);
  const [manualItems, setManualItems] = useState<ShoppingListItem[]>([]);
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [selectedRecipeIds, setSelectedRecipeIds] = useState<string[]>([]);
  const [multipliers, setMultipliers] = useState<RecipeMultipliers>({});
  const [recipePickerOpen, setRecipePickerOpen] = useState(false);
  const [recipePickerQuery, setRecipePickerQuery] = useState("");
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(new Set());
  // Fully checked-off sections start collapsed; this holds the ones the user
  // opened anyway. It isn't saved, so they're collapsed again on every visit.
  const [openedDoneSections, setOpenedDoneSections] = useState<Set<string>>(new Set());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBuf, setEditBuf] = useState({ quantity: "", unit: "", name: "" });
  const [newItem, setNewItem] = useState({ name: "", quantity: "", unit: "" });
  const [itemSearchQuery, setItemSearchQuery] = useState("");
  const [sortOption, setSortOption] = useState<RecipeSortOption>("recently-viewed");
  const [recentViewsByRecipeId, setRecentViewsByRecipeId] =
    useState<RecentRecipeViews>({});
  const [recipesById, setRecipesById] = useState<Record<string, Recipe>>({});
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingGeneration | null>(null);
  const [reviewBuf, setReviewBuf] = useState({ quantity: "", unit: "" });
  const [reviewEditing, setReviewEditing] = useState(false);

  useEffect(() => {
    let mounted = true;

    async function load() {
      try {
        const [shoppingItems, loadedRecipes, loadedMultipliers] =
          await Promise.all([getShoppingList(), getRecipes(), getWeeklyPlanMultipliers()]);

        if (!mounted) {
          return;
        }

        setItems(shoppingItems.filter((item) => !isManualShoppingItem(item)));
        setManualItems(shoppingItems.filter(isManualShoppingItem));
        setRecipes(loadedRecipes);
        setSelectedRecipeIds(Object.keys(loadedMultipliers));
        setMultipliers(loadedMultipliers);
        setRecipesById(
          Object.fromEntries(loadedRecipes.map((recipe) => [recipe.id, recipe]))
        );
        setRecentViewsByRecipeId(getRecentRecipeViews());
      } finally {
        if (mounted) {
          setLoading(false);
        }
      }
    }

    load();

    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    function handlePointerDown(event: MouseEvent) {
      if (
        recipePickerRef.current &&
        !recipePickerRef.current.contains(event.target as Node)
      ) {
        setRecipePickerOpen(false);
      }
    }

    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, []);

  useEffect(() => {
    if (loading) return;

    const validSelectedRecipeIds = selectedRecipeIds.filter(
      (recipeId) => recipesById[recipeId]
    );

    if (validSelectedRecipeIds.length === selectedRecipeIds.length) {
      return;
    }

    void applySelectedRecipes(validSelectedRecipeIds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, recipesById, selectedRecipeIds]);

  useEffect(() => {
    if (loading) return;

    const addId = searchParams.get("add");
    if (!addId) return;

    if (!recipesById[addId] || selectedRecipeIds.includes(addId)) {
      router.replace("/shopping");
      return;
    }

    void applySelectedRecipes([...selectedRecipeIds, addId]);
    router.replace("/shopping");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, recipesById, router, searchParams, selectedRecipeIds]);

  // The iOS home screen quick action ("Add Ingredient") lands here with
  // ?addItem=<name>.
  useEffect(() => {
    if (loading) return;

    const name = searchParams.get("addItem")?.trim();
    if (!name || handledQuickAddRef.current === name) return;
    handledQuickAddRef.current = name;

    const item = makeManualItem(name);
    setManualItems((prev) => [...prev, item]);
    setActiveTab("manual");
    router.replace("/shopping?tab=manual");
    void saveManualShoppingItem(item);
  }, [loading, router, searchParams]);

  async function persist(next: ShoppingListItem[]) {
    setItems(next);
    await saveShoppingList(next);
  }

  // Selecting recipes only changes the selection; the list itself is rebuilt
  // when the user taps "Generate list".
  async function applySelectedRecipes(nextIds: string[]) {
    const nextMultipliers = Object.fromEntries(
      nextIds.map((id) => [id, multipliers[id] ?? 1])
    );
    setSelectedRecipeIds(nextIds);
    setMultipliers(nextMultipliers);
    setGenerateError(null);
    await setWeeklyPlanIds(nextIds, nextMultipliers);
  }

  function changeMultiplier(recipeId: string, delta: number) {
    const current = multipliers[recipeId] ?? 1;
    const next = Math.min(MAX_MULTIPLIER, Math.max(MIN_MULTIPLIER, current + delta));
    if (next === current) return;
    setMultipliers((prev) => ({ ...prev, [recipeId]: next }));
    setGenerateError(null);
    void setWeeklyPlanMultiplier(recipeId, next);
  }

  function startReviewAt(groups: CombinedGroup[], position: number, order: number[]) {
    const group = groups[order[position]];
    setReviewBuf({ quantity: group.quantity, unit: group.unit });
    setReviewEditing(false);
  }

  async function generateList() {
    if (generating || selectedRecipes.length === 0) return;

    // Keep what's already on the list and only combine the new recipes'
    // ingredients into it, so earlier duplicate reviews aren't repeated.
    // With nothing new to add, tapping Generate rebuilds from scratch.
    const plan = planRegeneration(
      items,
      selectedRecipes.map((recipe) => recipe.id),
      multipliers
    );
    // Only recipes were removed, and no remaining item needs a new amount.
    if (plan.rawRecipeIds.length === 0 && plan.keptItems.length < items.length) {
      setEditingId(null);
      await persist(plan.keptItems);
      return;
    }
    const incremental = plan.keptItems.length > 0 && plan.rawRecipeIds.length > 0;
    const rawRecipes = incremental
      ? selectedRecipes.filter((recipe) => plan.rawRecipeIds.includes(recipe.id))
      : selectedRecipes;
    const entries: RecipeEntry[] = [
      ...(incremental
        ? plan.keptItems.map((item) => ({
            name: item.name,
            quantity: item.quantity,
            unit: item.unit,
            section: item.section,
            recipeIds: item.recipeIds,
            recipeNames: item.recipeNames,
            recipeMultipliers: item.recipeMultipliers ?? {},
            existingItem: item,
          }))
        : []),
      ...rawRecipes.flatMap((recipe) => recipeEntries(recipe, multipliers[recipe.id] ?? 1)),
    ];

    setGenerating(true);
    setGenerateError(null);
    try {
      const response = await fetch("/api/combine-ingredients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entries: entries.map(
            ({ name, quantity, unit, section, recipeIds, recipeNames, existingItem }) => ({
              name,
              quantity,
              unit,
              section,
              recipeName: recipeNames
                .map((recipeName, index) =>
                  recipeLabel(recipeName, multipliers[recipeIds[index]] ?? 1)
                )
                .join(", "),
              existing: Boolean(existingItem),
            })
          ),
        }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const { groups } = (await response.json()) as { groups: CombinedGroup[] };

      const reviewOrder = groups
        .map((group, index) => (group.entryIndexes.length > 1 ? index : -1))
        .filter((index) => index >= 0);

      if (reviewOrder.length === 0) {
        await finishGeneration(entries, groups);
        return;
      }

      setPending({ entries, groups, reviewOrder, reviewPosition: 0 });
      startReviewAt(groups, 0, reviewOrder);
    } catch {
      setGenerateError("Couldn't generate the list. Please try again.");
    } finally {
      setGenerating(false);
    }
  }

  // Save the reviewed quantity for the current duplicate and move on; after
  // the last one, write the finished list.
  function saveReviewedGroup() {
    if (!pending) return;
    const groupIndex = pending.reviewOrder[pending.reviewPosition];
    const groups = pending.groups.map((group, index) =>
      index === groupIndex
        ? { ...group, quantity: reviewBuf.quantity.trim(), unit: reviewBuf.unit.trim() }
        : group
    );
    const nextPosition = pending.reviewPosition + 1;

    if (nextPosition >= pending.reviewOrder.length) {
      setPending(null);
      void finishGeneration(pending.entries, groups);
      return;
    }

    setPending({ ...pending, groups, reviewPosition: nextPosition });
    startReviewAt(groups, nextPosition, pending.reviewOrder);
  }

  function cancelGeneration() {
    setPending(null);
    setReviewEditing(false);
  }

  // Replace the recipe half of the list, keeping checkmarks on items that
  // were already checked under the same name.
  async function finishGeneration(entries: RecipeEntry[], groups: CombinedGroup[]) {
    const itemKey = (name: string) => name.toLowerCase().trim();
    const checkedNames = new Set(
      items.filter((item) => item.checked).map((item) => itemKey(item.name))
    );

    const nextList: ShoppingListItem[] = groups.map((group) => {
      const groupEntries = group.entryIndexes.map((index) => entries[index]);
      // An existing item nothing new was merged into stays exactly as it was.
      const existingItem = groupEntries[0]?.existingItem;
      if (groupEntries.length === 1 && existingItem) return existingItem;

      const recipeIds: string[] = [];
      const recipeNames: string[] = [];
      const recipeMultipliers: RecipeMultipliers = {};
      for (const entry of groupEntries) {
        entry.recipeIds.forEach((recipeId, index) => {
          if (recipeIds.includes(recipeId)) return;
          recipeIds.push(recipeId);
          recipeNames.push(entry.recipeNames[index]);
          recipeMultipliers[recipeId] = entry.recipeMultipliers[recipeId] ?? 1;
        });
      }
      return {
        id: uuidv4(),
        name: group.name,
        quantity: group.quantity,
        unit: group.unit,
        section: group.section,
        recipeIds,
        recipeNames,
        recipeMultipliers,
        checked:
          checkedNames.has(itemKey(group.name)) ||
          groupEntries.some((entry) => checkedNames.has(itemKey(entry.name))),
      };
    });

    setEditingId(null);
    await persist(nextList);
  }

  function toggleCheck(id: string) {
    const next = items.map((item) =>
      item.id === id ? { ...item, checked: !item.checked } : item
    );
    // Checking off the last item in a section collapses it, even if it was
    // opened earlier while already complete.
    const toggled = next.find((item) => item.id === id);
    if (toggled?.checked) {
      const section = Object.entries(groupBySection(next)).find(([, sectionItems]) =>
        sectionItems.some((item) => item.id === id)
      );
      if (section?.[1].every((item) => item.checked)) {
        setOpenedDoneSections((prev) => {
          const updated = new Set(prev);
          updated.delete(section[0]);
          return updated;
        });
      }
    }
    void persist(next);
  }

  function removeItem(id: string) {
    void persist(items.filter((item) => item.id !== id));
  }

  // Checking off a manual item means it's bought, so it just goes away.
  function removeManualItem(id: string) {
    setManualItems((prev) => prev.filter((item) => item.id !== id));
    if (editingId === id) setEditingId(null);
    void deleteShoppingItem(id);
  }

  function startEdit(item: ShoppingListItem) {
    setEditingId(item.id);
    setEditBuf({ quantity: item.quantity, unit: item.unit, name: item.name });
  }

  function saveEdit(id: string) {
    const manualItem = manualItems.find((item) => item.id === id);
    if (manualItem) {
      const updated = {
        ...manualItem,
        quantity: editBuf.quantity,
        unit: editBuf.unit,
        name: editBuf.name.trim() || manualItem.name,
      };
      setManualItems((prev) => prev.map((item) => (item.id === id ? updated : item)));
      void saveManualShoppingItem(updated);
      setEditingId(null);
      return;
    }

    void persist(
      items.map((item) =>
        item.id === id
          ? {
              ...item,
              quantity: editBuf.quantity,
              unit: editBuf.unit,
              name: editBuf.name,
            }
          : item
      )
    );
    setEditingId(null);
  }

  function addManualItem() {
    if (!newItem.name.trim()) return;

    const item = makeManualItem(newItem.name, newItem.quantity, newItem.unit);
    setManualItems((prev) => [...prev, item]);
    setNewItem({ name: "", quantity: "", unit: "" });
    void saveManualShoppingItem(item);
  }

  function toggleSection(section: string) {
    if (doneSections.has(section)) {
      const next = new Set(openedDoneSections);
      if (next.has(section)) {
        next.delete(section);
      } else {
        next.add(section);
      }
      setOpenedDoneSections(next);
      return;
    }

    const next = new Set(collapsedSections);
    if (next.has(section)) {
      next.delete(section);
    } else {
      next.add(section);
    }
    setCollapsedSections(next);
  }

  // Only the recipe items — manual items are cleared by checking them off.
  function clearAll() {
    if (!confirm("Clear all recipe ingredients from the shopping list?")) return;
    void persist([]);
  }

  function addSelectedRecipe(id: string) {
    if (selectedRecipeIds.includes(id)) return;
    setRecipePickerQuery("");
    void applySelectedRecipes([...selectedRecipeIds, id]);
  }

  function removeSelectedRecipe(id: string) {
    void applySelectedRecipes(selectedRecipeIds.filter((recipeId) => recipeId !== id));
  }

  function clearSelectedRecipes() {
    setRecipePickerOpen(false);
    setRecipePickerQuery("");
    void applySelectedRecipes([]);
  }

  function getSortMetricsForItem(item: ShoppingListItem) {
    let recentViewedAt = 0;
    let ratingScore = 0;

    for (const recipeId of item.recipeIds) {
      const recipe = recipesById[recipeId];
      if (!recipe) continue;
      recentViewedAt = Math.max(recentViewedAt, recentViewsByRecipeId[recipeId] ?? 0);
      ratingScore = Math.max(ratingScore, recipe.rating ?? 0);
    }

    return { recentViewedAt, ratingScore };
  }

  const selectedRecipes = useMemo(
    () =>
      selectedRecipeIds
        .map((recipeId) => recipesById[recipeId])
        .filter((recipe): recipe is Recipe => Boolean(recipe)),
    [recipesById, selectedRecipeIds]
  );

  const selectedIngredientCount = useMemo(
    () =>
      selectedRecipes.reduce(
        (sum, recipe) => sum + recipe.ingredients.length,
        0
      ),
    [selectedRecipes]
  );

  const selectableRecipes = useMemo(() => {
    const query = recipePickerQuery.trim().toLowerCase();
    const availableRecipes = recipes.filter(
      (recipe) => !selectedRecipeIds.includes(recipe.id)
    );
    const filteredRecipes = query
      ? availableRecipes.filter((recipe) => {
          const haystack = `${recipe.name} ${recipe.ingredients
            .map((ingredient) => ingredient.name)
            .join(" ")}`.toLowerCase();
          return haystack.includes(query);
        })
      : availableRecipes;

    return sortRecipes(filteredRecipes, "recently-viewed", recentViewsByRecipeId);
  }, [recipePickerQuery, recipes, recentViewsByRecipeId, selectedRecipeIds]);

  const visibleItems = useMemo(() => {
    const query = itemSearchQuery.trim().toLowerCase();
    const filtered = query
      ? items.filter((item) => {
          const haystack = `${item.name} ${item.recipeNames.join(" ")}`.toLowerCase();
          return haystack.includes(query);
        })
      : items;

    return [...filtered].sort((a, b) => {
      const aMetrics = getSortMetricsForItem(a);
      const bMetrics = getSortMetricsForItem(b);

      if (sortOption === "rating-desc") {
        const ratingDiff = bMetrics.ratingScore - aMetrics.ratingScore;
        if (ratingDiff !== 0) return ratingDiff;

        const recentDiff = bMetrics.recentViewedAt - aMetrics.recentViewedAt;
        if (recentDiff !== 0) return recentDiff;
      } else {
        const recentDiff = bMetrics.recentViewedAt - aMetrics.recentViewedAt;
        if (recentDiff !== 0) return recentDiff;

        const ratingDiff = bMetrics.ratingScore - aMetrics.ratingScore;
        if (ratingDiff !== 0) return ratingDiff;
      }

      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    });
  }, [itemSearchQuery, items, recentViewsByRecipeId, recipesById, sortOption]);

  // The list is out of date when the selection no longer matches the
  // recipes the current list was generated from.
  const listOutOfDate = useMemo(() => {
    const generatedIds = new Set(items.flatMap((item) => item.recipeIds));
    const selectedIds = new Set(selectedRecipes.map((recipe) => recipe.id));
    if (generatedIds.size !== selectedIds.size) return true;
    if ([...selectedIds].some((id) => !generatedIds.has(id))) return true;
    return items.some((item) => isStaleItem(item, multipliers));
  }, [items, multipliers, selectedRecipes]);

  const grouped = groupBySection(visibleItems);
  const checkedCount = items.filter((item) => item.checked).length;
  const totalCount = items.length;
  const visibleCount = visibleItems.length;
  const activeSections = GROCERY_SECTIONS.filter((section) => grouped[section].length > 0);
  // Judged on the whole list, not just the items matching the search.
  const allGrouped = groupBySection(items);
  const doneSections = new Set<string>(
    GROCERY_SECTIONS.filter(
      (section) =>
        allGrouped[section].length > 0 && allGrouped[section].every((item) => item.checked)
    )
  );

  function renderItemRow(item: ShoppingListItem) {
    const manual = isManualShoppingItem(item);
    return (
      <li
        key={item.id}
        className={`px-4 py-3 flex items-center gap-3 transition-colors ${
          item.checked ? "bg-gray-50" : ""
        }`}
      >
        <button
          onClick={() => (manual ? removeManualItem(item.id) : toggleCheck(item.id))}
          className={`shrink-0 w-6 h-6 rounded-full border-2 flex items-center justify-center transition-colors ${
            item.checked
              ? "bg-brand-500 border-brand-500"
              : "border-gray-300 hover:border-brand-400"
          }`}
          aria-label={item.checked ? "Uncheck item" : "Check item"}
        >
          {item.checked && <Check size={13} className="text-white" />}
        </button>

        {editingId === item.id ? (
          <div className="flex-1 min-w-0 flex flex-col gap-2">
            <input
              className="w-full min-w-0 text-base px-2 py-1 border border-gray-200 rounded focus:outline-none focus:ring-1 focus:ring-brand-500"
              value={editBuf.name}
              onChange={(event) =>
                setEditBuf({
                  ...editBuf,
                  name: event.target.value,
                })
              }
              placeholder="Name"
            />
            <div className="flex gap-2 items-center">
              <input
                className="w-16 min-w-0 text-base px-2 py-1 border border-gray-200 rounded focus:outline-none focus:ring-1 focus:ring-brand-500"
                value={editBuf.quantity}
                onChange={(event) =>
                  setEditBuf({
                    ...editBuf,
                    quantity: event.target.value,
                  })
                }
                placeholder="Qty"
              />
              <input
                className="flex-1 min-w-0 text-base px-2 py-1 border border-gray-200 rounded focus:outline-none focus:ring-1 focus:ring-brand-500"
                value={editBuf.unit}
                onChange={(event) =>
                  setEditBuf({
                    ...editBuf,
                    unit: event.target.value,
                  })
                }
                placeholder="Unit"
              />
              <button
                onClick={() => saveEdit(item.id)}
                className="shrink-0 p-1.5 text-brand-600 hover:text-brand-700"
                aria-label="Save"
              >
                <Check size={18} />
              </button>
              <button
                onClick={() => setEditingId(null)}
                className="shrink-0 p-1.5 text-gray-400 hover:text-gray-600"
                aria-label="Cancel"
              >
                <X size={18} />
              </button>
            </div>
          </div>
        ) : (
          <div className={`flex-1 min-w-0 ${item.checked ? "opacity-50" : ""}`}>
            <div className="flex items-baseline gap-1.5">
              {(item.quantity || item.unit) && (
                <span className="text-sm font-semibold text-brand-700 shrink-0">
                  {item.quantity}
                  {item.unit && ` ${item.unit}`}
                </span>
              )}
              <span
                className={`text-sm text-gray-800 ${
                  item.checked ? "line-through" : ""
                }`}
              >
                {item.name}
              </span>
            </div>
            {item.recipeNames.length > 0 && (
              <p className="text-xs text-gray-400 truncate">
                {item.recipeNames
                  .map((name, index) =>
                    recipeLabel(name, item.recipeMultipliers?.[item.recipeIds[index]] ?? 1)
                  )
                  .join(", ")}
              </p>
            )}
          </div>
        )}

        {editingId !== item.id && (
          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={() => startEdit(item)}
              className="p-1.5 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded transition-colors"
            >
              <Edit2 size={14} />
            </button>
            <button
              onClick={() => (manual ? removeManualItem(item.id) : removeItem(item.id))}
              className="p-1.5 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded transition-colors"
            >
              <Trash2 size={14} />
            </button>
          </div>
        )}
      </li>
    );
  }

  function renderManualTab() {
    const inputClass =
      "min-w-0 text-sm px-3 h-10 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-500 bg-white";

    return (
      <div className="space-y-4">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            addManualItem();
          }}
          className="bg-white rounded-xl border border-gray-200 p-4 space-y-3"
        >
          <div>
            <h2 className="text-sm font-semibold text-gray-900">Add an item</h2>
            <p className="text-sm text-gray-500 mt-1">
              For things you need that aren&apos;t from a recipe. These stay put
              when you change or clear recipes, and disappear once you check them
              off.
            </p>
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2 sm:grid-cols-[minmax(0,1fr)_5rem_6rem_auto]">
            <input
              className={`${inputClass} col-span-2 sm:col-span-1`}
              value={newItem.name}
              onChange={(event) => setNewItem({ ...newItem, name: event.target.value })}
              placeholder="Item name"
              aria-label="Item name"
            />
            <input
              className={inputClass}
              value={newItem.quantity}
              onChange={(event) => setNewItem({ ...newItem, quantity: event.target.value })}
              placeholder="Qty"
              aria-label="Quantity"
            />
            <input
              className={inputClass}
              value={newItem.unit}
              onChange={(event) => setNewItem({ ...newItem, unit: event.target.value })}
              placeholder="Unit"
              aria-label="Unit"
            />
            <button
              type="submit"
              disabled={!newItem.name.trim()}
              className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-1.5 h-10 rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50 transition-colors"
            >
              <Plus size={15} />
              Add
            </button>
          </div>
        </form>

        {manualItems.length === 0 ? (
          <div className="text-center py-10">
            <ShoppingCart size={40} className="mx-auto text-gray-300 mb-3" />
            <h2 className="text-base font-semibold text-gray-500">Nothing added</h2>
            <p className="text-sm text-gray-400 mt-1">
              Add staples like salt or paper towels above.
            </p>
          </div>
        ) : (
          <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
            <ul className="divide-y divide-gray-50">
              {manualItems.map((item) => renderItemRow(item))}
            </ul>
          </div>
        )}
      </div>
    );
  }

  function renderReviewModal(current: PendingGeneration) {
    const group = current.groups[current.reviewOrder[current.reviewPosition]];
    const sources = group.entryIndexes.map((index) => current.entries[index]);
    const isLast = current.reviewPosition === current.reviewOrder.length - 1;
    const inputClass =
      "min-w-0 text-base px-3 h-10 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-500 bg-white";

    return (
      <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/40 px-4 pb-[calc(6rem_+_env(safe-area-inset-bottom))] sm:pb-0">
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="combine-review-title"
          className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl max-h-[80dvh] overflow-y-auto"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-gray-400">
                Duplicate {current.reviewPosition + 1} of {current.reviewOrder.length}
              </p>
              <h2 id="combine-review-title" className="text-lg font-semibold text-gray-900">
                {group.name}
              </h2>
            </div>
            <button
              type="button"
              onClick={cancelGeneration}
              className="p-1.5 -mr-1.5 text-gray-400 hover:text-gray-600"
              aria-label="Cancel generating list"
            >
              <X size={18} />
            </button>
          </div>

          <div className="mt-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">
              In your recipes
            </p>
            <ul className="mt-2 divide-y divide-gray-100 rounded-lg border border-gray-200">
              {sources.map((entry, index) => (
                <li key={index} className="px-3 py-2 flex items-baseline justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm text-gray-800 truncate">{entry.name}</p>
                    <p className="text-xs text-gray-400 truncate">
                      {entry.existingItem ? "Already on your list · " : ""}
                      {entry.recipeNames
                        .map((name, index) =>
                          recipeLabel(
                            name,
                            entry.recipeMultipliers[entry.recipeIds[index]] ?? 1
                          )
                        )
                        .join(", ")}
                    </p>
                  </div>
                  <span className="text-sm font-medium text-gray-700 shrink-0">
                    {formatQty(entry.quantity, entry.unit)}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <div className="mt-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">
              Combined amount
            </p>
            {reviewEditing ? (
              <div className="mt-2 grid grid-cols-2 gap-2">
                <input
                  autoFocus
                  className={inputClass}
                  value={reviewBuf.quantity}
                  onChange={(event) =>
                    setReviewBuf({ ...reviewBuf, quantity: event.target.value })
                  }
                  placeholder="Qty"
                  aria-label="Combined quantity"
                />
                <input
                  className={inputClass}
                  value={reviewBuf.unit}
                  onChange={(event) => setReviewBuf({ ...reviewBuf, unit: event.target.value })}
                  placeholder="Unit"
                  aria-label="Combined unit"
                />
              </div>
            ) : (
              <div className="mt-2 flex items-center justify-between gap-3 rounded-lg bg-brand-50 border border-brand-200 px-3 py-2.5">
                <span className="text-base font-semibold text-brand-800">
                  {formatQty(reviewBuf.quantity, reviewBuf.unit)}
                </span>
                <span className="text-xs text-brand-700">Suggested</span>
              </div>
            )}
          </div>

          <div className="mt-5 grid grid-cols-2 gap-2">
            {reviewEditing ? (
              <button
                type="button"
                onClick={() => {
                  const group = current.groups[current.reviewOrder[current.reviewPosition]];
                  setReviewBuf({ quantity: group.quantity, unit: group.unit });
                  setReviewEditing(false);
                }}
                className="h-11 rounded-lg border border-gray-200 bg-white text-sm font-medium text-gray-600 hover:bg-gray-50 transition-colors"
              >
                Use suggestion
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setReviewEditing(true)}
                className="inline-flex items-center justify-center gap-1.5 h-11 rounded-lg border border-gray-200 bg-white text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors"
              >
                <Edit2 size={14} />
                Edit
              </button>
            )}
            <button
              type="button"
              onClick={saveReviewedGroup}
              className="inline-flex items-center justify-center gap-1.5 h-11 rounded-lg bg-brand-600 text-sm font-semibold text-white hover:bg-brand-700 transition-colors"
            >
              <Check size={16} />
              {reviewEditing ? "Save" : "Approve"}
              {isLast ? " & finish" : ""}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (loading) {
    return <PageLoadingScreen />;
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Shopping List</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            {activeTab === "recipes" ? (
              <>
                {selectedRecipes.length} recipe{selectedRecipes.length === 1 ? "" : "s"} selected
                {` · ${checkedCount}/${totalCount} items checked`}
                {items.length > 0 ? ` · showing ${visibleCount}` : ""}
              </>
            ) : (
              <>
                {manualItems.length} item{manualItems.length === 1 ? "" : "s"} to buy
              </>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {activeTab === "recipes" && totalCount > 0 && (
            <button
              onClick={clearAll}
              className="flex items-center gap-1.5 text-xs px-3 py-1.5 bg-red-50 text-red-600 rounded-lg hover:bg-red-100 transition-colors"
            >
              <Trash2 size={13} />
              Clear all
            </button>
          )}
        </div>
      </div>

      <div
        role="tablist"
        aria-label="Shopping list"
        className="grid grid-cols-2 gap-1 rounded-xl bg-gray-100 p-1"
      >
        {(
          [
            { id: "recipes", label: "From recipes", count: totalCount - checkedCount },
            { id: "manual", label: "Added by me", count: manualItems.length },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            onClick={() => {
              setActiveTab(tab.id);
              setEditingId(null);
            }}
            className={`flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
              activeTab === tab.id
                ? "bg-white text-gray-900 shadow-sm"
                : "text-gray-500 hover:text-gray-700"
            }`}
          >
            {tab.label}
            {tab.count > 0 && (
              <span
                className={`text-xs px-2 py-0.5 rounded-full ${
                  activeTab === tab.id
                    ? "bg-brand-50 text-brand-700"
                    : "bg-gray-200 text-gray-500"
                }`}
              >
                {tab.count}
              </span>
            )}
          </button>
        ))}
      </div>

      {activeTab === "manual" ? (
        renderManualTab()
      ) : (
      <>
      <section className="bg-white rounded-xl border border-gray-200 p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h2 className="text-sm font-semibold text-gray-900">Recipes</h2>
            <p className="text-sm text-gray-500 mt-1">
              Search and select recipes, then tap Generate list. Claude combines
              ingredients that show up in more than one recipe and asks you to
              confirm each combined amount.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {selectedRecipeIds.length > 0 && (
              <button
                type="button"
                onClick={clearSelectedRecipes}
                className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50 transition-colors"
              >
                <X size={14} />
                Clear selected
              </button>
            )}
          </div>
        </div>

        {recipes.length === 0 ? (
          <div className="mt-4 rounded-lg border border-dashed border-gray-200 bg-gray-50 px-4 py-5 text-sm text-gray-500">
            No recipes saved yet.{" "}
            <Link href="/recipes/new" className="text-brand-700 font-medium hover:underline">
              Add a recipe
            </Link>
            .
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            <div ref={recipePickerRef} className="relative">
              <button
                type="button"
                onClick={() => setRecipePickerOpen((value) => !value)}
                className="w-full flex items-center justify-between rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-left text-sm text-gray-700 hover:border-gray-400 transition-colors"
              >
                <span>
                  {selectedRecipes.length === 0
                    ? "Select recipes"
                    : `${selectedRecipes.length} recipe${selectedRecipes.length === 1 ? "" : "s"} selected`}
                </span>
                <ChevronDown
                  size={16}
                  className={`text-gray-400 transition-transform ${
                    recipePickerOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              {recipePickerOpen && (
                <div className="absolute inset-x-0 top-full z-20 mt-2 rounded-xl border border-gray-200 bg-white p-2 shadow-lg">
                  <label className="relative block">
                    <Search
                      size={16}
                      className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
                    />
                    <input
                      autoFocus
                      value={recipePickerQuery}
                      onChange={(event) => setRecipePickerQuery(event.target.value)}
                      placeholder="Search recipes"
                      className="w-full h-10 pl-9 pr-3 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-500 bg-white"
                    />
                  </label>

                  <div className="mt-2 max-h-72 overflow-y-auto">
                    {selectableRecipes.length === 0 ? (
                      <div className="px-3 py-6 text-center text-sm text-gray-400">
                        {recipePickerQuery.trim()
                          ? "No matching recipes."
                          : "All recipes are already selected."}
                      </div>
                    ) : (
                      <div className="space-y-1">
                        {selectableRecipes.map((recipe) => (
                          <button
                            key={recipe.id}
                            type="button"
                            onClick={() => addSelectedRecipe(recipe.id)}
                            className="w-full flex items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-gray-50 transition-colors"
                          >
                            {recipe.dishPhotos.length > 0 ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={recipe.dishPhotos[0]}
                                alt={recipe.name}
                                className="w-10 h-10 rounded-lg object-cover shrink-0"
                              />
                            ) : (
                              <div className="w-10 h-10 rounded-lg bg-gray-100 flex items-center justify-center shrink-0">
                                <ImageIcon size={16} className="text-gray-300" />
                              </div>
                            )}
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium text-gray-900 truncate">
                                {recipe.name}
                              </p>
                              <p className="text-xs text-gray-400 mt-0.5">
                                {recipe.ingredients.length} ingredients
                              </p>
                            </div>
                            <Plus size={16} className="text-gray-300 shrink-0" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {selectedRecipes.length === 0 ? (
              <p className="text-sm text-gray-400">No recipes selected.</p>
            ) : (
              <>
                <div className="flex flex-wrap gap-2">
                  {selectedRecipes.map((recipe) => {
                    const multiplier = multipliers[recipe.id] ?? 1;
                    return (
                      <div
                        key={recipe.id}
                        className="inline-flex max-w-full items-center gap-1 rounded-lg border border-brand-200 bg-brand-50 pl-3 pr-1 py-1 text-sm text-brand-700"
                      >
                        <span className="min-w-0 truncate">{recipe.name}</span>
                        <div className="ml-1 flex shrink-0 items-center rounded-md bg-white/70">
                          <button
                            type="button"
                            onClick={() => changeMultiplier(recipe.id, -MULTIPLIER_STEP)}
                            disabled={multiplier <= MIN_MULTIPLIER}
                            className="p-1 text-brand-600 hover:text-brand-800 disabled:opacity-30"
                            aria-label={`Make less ${recipe.name}`}
                          >
                            <Minus size={13} />
                          </button>
                          <span
                            className={`min-w-[2.25rem] text-center text-xs font-semibold tabular-nums ${
                              multiplier === 1 ? "text-brand-500" : "text-brand-800"
                            }`}
                            aria-label={`${formatScaledQuantity(multiplier)} times the recipe`}
                          >
                            {formatMultiplier(multiplier)}
                          </span>
                          <button
                            type="button"
                            onClick={() => changeMultiplier(recipe.id, MULTIPLIER_STEP)}
                            disabled={multiplier >= MAX_MULTIPLIER}
                            className="p-1 text-brand-600 hover:text-brand-800 disabled:opacity-30"
                            aria-label={`Make more ${recipe.name}`}
                          >
                            <Plus size={13} />
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeSelectedRecipe(recipe.id)}
                          className="shrink-0 p-1 text-brand-600 hover:text-brand-800"
                          aria-label={`Remove ${recipe.name}`}
                        >
                          <X size={14} />
                        </button>
                      </div>
                    );
                  })}
                </div>
                <p className="text-xs text-gray-500">
                  {selectedRecipes.length} recipe
                  {selectedRecipes.length === 1 ? "" : "s"} selected
                  {` · about ${selectedIngredientCount} ingredients before merging`}
                </p>
              </>
            )}

            {selectedRecipes.length > 0 && (
              <div className="pt-1 space-y-2">
                <button
                  type="button"
                  onClick={() => void generateList()}
                  disabled={generating}
                  className="w-full inline-flex items-center justify-center gap-2 h-11 rounded-lg bg-brand-600 px-4 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-70 transition-colors"
                >
                  {generating ? (
                    <>
                      <Loader2 size={16} className="animate-spin" />
                      Combining ingredients…
                    </>
                  ) : (
                    <>
                      <Sparkles size={16} />
                      Generate list
                    </>
                  )}
                </button>
                {generateError ? (
                  <p className="text-xs text-red-600">{generateError}</p>
                ) : (
                  totalCount > 0 &&
                  listOutOfDate && (
                    <p className="text-xs text-amber-700">
                      Your recipes or amounts changed — tap Generate list to update the
                      list below.
                    </p>
                  )
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {totalCount === 0 && (
        <div className="text-center py-10">
          <ShoppingCart size={40} className="mx-auto text-gray-300 mb-3" />
          <h2 className="text-base font-semibold text-gray-500">No shopping list yet</h2>
          <p className="text-sm text-gray-400 mt-1">
            Select recipes above, then tap Generate list.
          </p>
        </div>
      )}

      {totalCount > 0 && (
        <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
          <label className="relative">
            <Search
              size={16}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
            />
            <input
              value={itemSearchQuery}
              onChange={(event) => setItemSearchQuery(event.target.value)}
              placeholder="Search shopping items"
              className="w-full h-10 pl-9 pr-3 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-500 bg-white"
            />
          </label>
          <select
            value={sortOption}
            onChange={(event) =>
              setSortOption(event.target.value as RecipeSortOption)
            }
            className="h-10 text-sm px-3 border border-gray-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-brand-500"
            aria-label="Sort shopping items"
          >
            <option value="recently-viewed">Recently viewed</option>
            <option value="rating-desc">Rating: high to low</option>
          </select>
        </div>
      )}

      {totalCount > 0 && (
        <div className="bg-gray-100 rounded-full h-2 overflow-hidden">
          <div
            className="bg-brand-500 h-2 rounded-full transition-all"
            style={{ width: `${(checkedCount / totalCount) * 100}%` }}
          />
        </div>
      )}

      {totalCount > 0 && visibleItems.length === 0 ? (
        <div className="text-center py-14">
          <h2 className="text-lg font-semibold text-gray-500">No matching items</h2>
          <p className="text-sm text-gray-400 mt-1">Try a different search term.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {activeSections.map((section) => {
            const sectionItems = grouped[section];
            const collapsed = doneSections.has(section)
              ? !openedDoneSections.has(section)
              : collapsedSections.has(section);
            const sectionChecked = sectionItems.filter((item) => item.checked).length;

            return (
              <div
                key={section}
                className="bg-white rounded-xl border border-gray-200 overflow-hidden"
              >
                <button
                  className="w-full flex items-center justify-between px-4 py-3 hover:bg-gray-50 transition-colors"
                  onClick={() => toggleSection(section)}
                >
                  <div className="flex items-center gap-2">
                    {collapsed ? (
                      <ChevronRight size={16} className="text-gray-400" />
                    ) : (
                      <ChevronDown size={16} className="text-gray-400" />
                    )}
                    <span className="font-semibold text-gray-800 text-sm">{section}</span>
                    <span className="text-xs bg-gray-100 text-gray-500 px-2 py-0.5 rounded-full">
                      {sectionItems.length}
                    </span>
                  </div>
                  {sectionChecked > 0 && (
                    <span className="text-xs text-brand-600 font-medium">
                      {sectionChecked}/{sectionItems.length}
                    </span>
                  )}
                </button>

                {!collapsed && (
                  <ul className="divide-y divide-gray-50">
                    {sectionItems.map((item) => renderItemRow(item))}
                  </ul>
                )}
              </div>
            );
          })}

        </div>
      )}
      </>
      )}

      {pending && renderReviewModal(pending)}
    </div>
  );
}
