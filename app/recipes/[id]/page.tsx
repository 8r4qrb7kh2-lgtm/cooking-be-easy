"use client";

import { formatStepUnits } from "@/components/StepUnits";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { buildMyNetDiaryRecipeExport } from "@/lib/mynetdiary";
import { Recipe } from "@/lib/types";
import { RecipePriceEstimate } from "@/lib/recipePricing";
import { getRecipe, saveRecipe } from "@/lib/storage";
import { findReceiptItemsByName } from "@/lib/receiptsStorage";
import { markRecipeViewed } from "@/lib/recentViews";
import IngredientEditor, { IngredientEditorMeta } from "@/components/IngredientEditor";
import StepEditor from "@/components/StepEditor";
import RecipeRatingPanel from "@/components/RecipeRatingPanel";
import RecipeCookTimePanel from "@/components/RecipeCookTimePanel";
import Link from "next/link";
import {
  AlertCircle,
  ArrowLeft,
  Banknote,
  Check,
  Copy,
  Camera,
  X,
  ChevronDown,
  ChevronUp,
  UtensilsCrossed,
  Link2,
  ListOrdered,
  Loader2,
  ExternalLink,
  Share2,
  Flame,
  ShoppingCart,
  RefreshCw,
} from "lucide-react";

// The grocery price estimate is computed once per recipe and stored locally. It
// is never refreshed automatically (not on edits, not on a timer) — only the
// Refresh button recomputes it and overwrites the stored value.
const PRICING_CACHE_PREFIX = "cooking-be-easy-grocery-pricing-v3";

function buildPricingCacheKey(recipeId: string): string {
  return `${PRICING_CACHE_PREFIX}:${recipeId}`;
}

function parseCachedPricing(rawValue: string | null): RecipePriceEstimate | null {
  if (!rawValue) return null;

  try {
    const parsed = JSON.parse(rawValue) as RecipePriceEstimate;
    if (!parsed || typeof parsed.estimatedAt !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

function buildReceiptItemHref(receiptId: string, receiptItemId?: string): string {
  const base = `/receipts/${encodeURIComponent(receiptId)}`;
  return receiptItemId ? `${base}#item-${encodeURIComponent(receiptItemId)}` : base;
}

export default function RecipeDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [recipe, setRecipe] = useState<Recipe | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [name, setName] = useState("");
  const [showIngredients, setShowIngredients] = useState(true);
  const [showSteps, setShowSteps] = useState(true);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [pricingStale, setPricingStale] = useState(false);
  const loadedRecipeIdRef = useRef<string | null>(null);
  const [myNetDiaryCopied, setMyNetDiaryCopied] = useState(false);
  const [sharingToMyNetDiary, setSharingToMyNetDiary] = useState(false);
  const [priceEstimate, setPriceEstimate] = useState<RecipePriceEstimate | null>(null);
  const [pricingLoading, setPricingLoading] = useState(false);
  const [pricingRefreshing, setPricingRefreshing] = useState(false);
  const [pricingError, setPricingError] = useState("");
  const activePricingRecipeIdRef = useRef<string | null>(null);

  useEffect(() => {
    getRecipe(id).then((r) => {
      if (!r) {
        router.replace("/recipes");
        return;
      }
      setRecipe(r);
      setName(r.name);
      markRecipeViewed(r.id);
    });
  }, [id, router]);

  // Auto-save: persist edits shortly after they stop — no manual Save button.
  // The first render for a given recipe is its initial load, not an edit, so we
  // skip saving then to avoid a redundant write on open.
  useEffect(() => {
    if (!recipe) return;
    if (loadedRecipeIdRef.current !== recipe.id) {
      loadedRecipeIdRef.current = recipe.id;
      return;
    }

    setSaveStatus("saving");
    const timer = setTimeout(async () => {
      try {
        await saveRecipe({ ...recipe, name, updatedAt: new Date().toISOString() });
        setSaveStatus("saved");
      } catch {
        setSaveStatus("idle");
      }
    }, 700);
    return () => clearTimeout(timer);
  }, [recipe, name]);

  const loadOrComputePricing = useCallback(
    async (targetRecipe: Recipe, mode: "auto" | "manual") => {
      const targetId = targetRecipe.id;
      const cacheKey = buildPricingCacheKey(targetId);
      const isStale = () => activePricingRecipeIdRef.current !== targetId;

      // Auto mode: show the stored estimate if one exists and never recompute.
      if (mode === "auto" && typeof window !== "undefined") {
        const cached = parseCachedPricing(window.localStorage.getItem(cacheKey));
        if (cached) {
          if (!isStale()) {
            setPriceEstimate(cached);
            setPricingError("");
            setPricingStale(false);
          }
          return;
        }
      }

      if (mode === "manual") {
        setPricingRefreshing(true);
      } else {
        setPricingLoading(true);
      }
      setPricingError("");

      try {
        const response = await fetch("/api/recipe-pricing", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            recipeName: targetRecipe.name,
            ingredients: targetRecipe.ingredients,
          }),
        });

        const data = await response.json();
        if (!response.ok) {
          throw new Error(
            typeof data?.error === "string"
              ? data.error
              : "Failed to estimate ingredient prices"
          );
        }

        if (isStale()) return;
        setPriceEstimate(data as RecipePriceEstimate);
        setPricingError("");
        setPricingStale(false);

        if (typeof window !== "undefined") {
          window.localStorage.setItem(cacheKey, JSON.stringify(data));
        }
      } catch (error) {
        if (isStale()) return;
        setPricingError(
          error instanceof Error
            ? error.message
            : "Failed to estimate ingredient prices"
        );
      } finally {
        if (!isStale()) {
          setPricingLoading(false);
          setPricingRefreshing(false);
        }
      }
    },
    []
  );

  // Load the stored estimate once when the recipe opens, computing it a single
  // time if none exists yet. Editing ingredients does NOT trigger a recompute.
  useEffect(() => {
    if (!recipe) {
      activePricingRecipeIdRef.current = null;
      setPricingLoading(false);
      setPricingRefreshing(false);
      return;
    }

    activePricingRecipeIdRef.current = recipe.id;
    void loadOrComputePricing(recipe, "auto");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipe?.id, loadOrComputePricing]);

  function refreshPricing() {
    if (!recipe) return;
    void loadOrComputePricing(recipe, "manual");
  }

  function updateIngredients(ingredients: Recipe["ingredients"]) {
    if (!recipe) return;
    setRecipe({ ...recipe, ingredients });
    setPricingStale(true);
  }

  function updateSteps(steps: Recipe["steps"]) {
    if (!recipe) return;
    setRecipe({ ...recipe, steps });
  }

  function updateServings(servingsYielded: number | undefined) {
    if (!recipe) return;
    setRecipe({ ...recipe, servingsYielded });
  }

  function updateRecipeNotes(notes: string) {
    if (!recipe) return;
    setRecipe({ ...recipe, notes });
  }

  // The rating panel owns per-user ratings; it reports the new cached average so
  // recipe.rating (used by list/shopping sorts) stays in sync and auto-saves.
  function handleAverageChange(average: number | null) {
    setRecipe((prev) =>
      prev ? { ...prev, rating: average === null ? undefined : average } : prev
    );
  }

  function addDishPhoto(base64: string) {
    if (!recipe) return;
    setRecipe({ ...recipe, dishPhotos: [...recipe.dishPhotos, base64] });
  }

  function removeDishPhoto(index: number) {
    if (!recipe) return;
    setRecipe({
      ...recipe,
      dishPhotos: recipe.dishPhotos.filter((_, i) => i !== index),
    });
  }

  // Prices cached before estimates recorded their source receipt have no
  // receiptId; resolve those by matching the receipt line's name and store.
  const [legacyReceiptLinks, setLegacyReceiptLinks] = useState<Record<string, string>>({});
  useEffect(() => {
    const missing = (priceEstimate?.ingredients ?? []).filter(
      (estimate) => estimate.source === "receipt" && !estimate.receiptId && estimate.matchTitle
    );
    if (missing.length === 0) return;
    let cancelled = false;
    findReceiptItemsByName(missing.map((estimate) => estimate.matchTitle!))
      .then((refs) => {
        if (cancelled) return;
        const links: Record<string, string> = {};
        for (const estimate of missing) {
          const candidates = refs.filter((ref) => ref.normalizedName === estimate.matchTitle);
          const ref =
            candidates.find((c) => !estimate.matchStore || c.storeName === estimate.matchStore) ??
            candidates[0];
          if (ref) {
            links[estimate.ingredientId] = buildReceiptItemHref(ref.receiptId, ref.id);
          }
        }
        setLegacyReceiptLinks(links);
      })
      .catch((error) => console.error("Receipt link lookup failed:", error));
    return () => {
      cancelled = true;
    };
  }, [priceEstimate]);

  const ingredientPricingMetaById = useMemo<Record<string, IngredientEditorMeta>>(() => {
    if (!recipe) return {};

    const estimatesById = new Map(
      (priceEstimate?.ingredients ?? []).map((estimate) => [estimate.ingredientId, estimate])
    );

    return recipe.ingredients.reduce<Record<string, IngredientEditorMeta>>((acc, ingredient) => {
      const estimate = estimatesById.get(ingredient.id);

      if (estimate?.adjustedPriceText) {
        if (estimate.source === "receipt") {
          acc[ingredient.id] = {
            label: `${estimate.adjustedPriceText} from receipt`,
            detail:
              estimate.explanation ??
              [estimate.matchStore, estimate.packageSizeText].filter(Boolean).join(" · "),
            href: estimate.receiptId
              ? buildReceiptItemHref(estimate.receiptId, estimate.receiptItemId)
              : legacyReceiptLinks[ingredient.id] ?? estimate.matchUrl,
          };
          return acc;
        }

        const detailParts = [
          estimate.matchTitle,
          estimate.matchStore,
          estimate.packageSizeText,
        ].filter(Boolean);

        acc[ingredient.id] = {
          label: `Est. ${estimate.adjustedPriceText}`,
          detail:
            detailParts.length > 0
              ? detailParts.join(" · ")
              : estimate.explanation ?? "Estimated from US grocery price averages.",
          href: estimate.matchUrl,
        };
        return acc;
      }

      if (estimate?.unavailableReason) {
        acc[ingredient.id] = {
          label: "Price unavailable",
          detail: estimate.unavailableReason,
        };
        return acc;
      }

      if (pricingLoading && !priceEstimate) {
        acc[ingredient.id] = {
          label: "Checking prices...",
          detail: "Estimating US grocery costs for this ingredient.",
        };
        return acc;
      }

      if (pricingStale) {
        acc[ingredient.id] = {
          label: "Estimate may be stale",
          detail: "Tap Refresh to update this ingredient price.",
        };
      }

      return acc;
    }, {});
  }, [pricingStale, priceEstimate, pricingLoading, recipe, legacyReceiptLinks]);

  if (!recipe) return null;

  const myNetDiaryExport = buildMyNetDiaryRecipeExport(recipe);
  const recipeSourceUrl = recipe.sourceUrl;
  const sourceSteps = recipe.sourceSteps.length > 0 ? recipe.sourceSteps : recipe.steps;
  const canShareToMyNetDiary =
    typeof navigator !== "undefined" &&
    typeof navigator.share === "function" &&
    Boolean(recipeSourceUrl);
  const pricingSummary =
    "Prices come from your receipt photos — scaled by price-per-quantity to this recipe's amounts. USDA produce averages and Claude estimates fill in only what your receipts don't cover. Calculated once; tap Refresh to recompute.";

  async function copyMyNetDiaryExport() {
    try {
      await navigator.clipboard.writeText(myNetDiaryExport.fullText);
      setMyNetDiaryCopied(true);
      setTimeout(() => setMyNetDiaryCopied(false), 2000);
    } catch {
      // silently fail
    }
  }

  async function shareToMyNetDiary() {
    if (!canShareToMyNetDiary || !recipeSourceUrl) return;

    setSharingToMyNetDiary(true);
    try {
      await navigator.share({
        title: myNetDiaryExport.title,
        text: myNetDiaryExport.fullText,
        url: recipeSourceUrl,
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      await copyMyNetDiaryExport();
    } finally {
      setSharingToMyNetDiary(false);
    }
  }

  return (
    <div className="max-w-lg mx-auto">
      {/* Header */}
      <div className="flex items-start gap-3 mb-6">
        <Link href="/recipes" className="p-1.5 hover:bg-gray-100 rounded-lg transition-colors mt-0.5 shrink-0">
          <ArrowLeft size={20} />
        </Link>
        <div className="flex-1 min-w-0">
          {editingName ? (
            <input
              autoFocus
              className="w-full text-xl font-bold text-gray-900 border-b-2 border-brand-500 focus:outline-none bg-transparent"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => setEditingName(false)}
              onKeyDown={(e) => e.key === "Enter" && setEditingName(false)}
            />
          ) : (
            <h1
              className="text-xl font-bold text-gray-900 cursor-pointer hover:text-brand-700 truncate"
              onClick={() => setEditingName(true)}
              title="Click to edit name"
            >
              {name}
            </h1>
          )}
          <p className="text-xs text-gray-400 mt-0.5">
            {recipe.ingredients.length} ingredients
            {recipe.steps?.length ? ` · ${recipe.steps.length} steps` : ""}
            {" · "}{new Date(recipe.updatedAt).toLocaleDateString()}
          </p>
          {recipe.sourceUrl && (
            <a
              href={recipe.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs text-brand-600 hover:underline mt-0.5"
            >
              <Link2 size={11} />
              Source
            </a>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <Link
              href={`/cook/${recipe.id}`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-brand-200 bg-brand-50 px-2.5 py-1 text-xs font-medium text-brand-700 hover:bg-brand-100 transition-colors"
            >
              <Flame size={12} />
              Cooking mode
            </Link>
            <Link
              href={`/shopping?add=${recipe.id}`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 transition-colors"
            >
              <ShoppingCart size={12} />
              Add to shopping
            </Link>
          </div>
        </div>
        {saveStatus !== "idle" && (
          <span className="flex items-center gap-1.5 text-xs text-gray-400 shrink-0 mt-1">
            {saveStatus === "saving" ? (
              <>
                <Loader2 size={13} className="animate-spin" />
                Saving
              </>
            ) : (
              <>
                <Check size={13} className="text-brand-600" />
                Saved
              </>
            )}
          </span>
        )}
      </div>

      {/* Dish Photos */}
      <div className="mb-6">
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-semibold text-gray-900 flex items-center gap-2">
            <UtensilsCrossed size={18} className="text-brand-600" />
            Dish Photos
          </h2>
          <span className="text-xs text-gray-400">{recipe.dishPhotos.length} photos</span>
        </div>

        <div className="grid grid-cols-3 gap-2">
          {recipe.dishPhotos.map((photo, i) => (
            <div key={i} className="relative aspect-square group">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={photo}
                alt={`Dish photo ${i + 1}`}
                className="w-full h-full object-cover rounded-xl border border-gray-200"
              />
              <button
                onClick={() => removeDishPhoto(i)}
                className="absolute top-1 right-1 p-1 bg-black/60 text-white rounded-full opacity-0 group-hover:opacity-100 transition-opacity"
              >
                <X size={12} />
              </button>
            </div>
          ))}

          {/* Add photo button */}
          <label className="aspect-square flex flex-col items-center justify-center border-2 border-dashed border-gray-300 rounded-xl cursor-pointer hover:border-brand-400 hover:bg-brand-50 transition-colors">
            <Camera size={22} className="text-gray-400" />
            <span className="text-xs text-gray-400 mt-1">Add photo</span>
            <input
              type="file"
              accept="image/*"
              className="hidden"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (file) {
                  const { compressImage } = await import("@/lib/utils");
                  const base64 = await compressImage(file);
                  addDishPhoto(base64);
                }
              }}
            />
          </label>
        </div>
      </div>

      <div className="mb-6 bg-white border border-gray-200 rounded-xl p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-semibold text-gray-900 flex items-center gap-2">
              <Banknote size={18} className="text-brand-600" />
              Grocery Price Estimate
            </h2>
            <p className="text-sm text-gray-500 mt-1">
              {pricingSummary}
            </p>
          </div>
          <button
            type="button"
            onClick={refreshPricing}
            disabled={pricingLoading || pricingRefreshing}
            className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50 disabled:opacity-60"
          >
            {pricingLoading || pricingRefreshing ? (
              <Loader2 size={15} className="animate-spin" />
            ) : (
              <RefreshCw size={15} />
            )}
            Refresh
          </button>
        </div>

        <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3">
          <p className="text-[11px] font-medium uppercase tracking-wide text-emerald-700">
            {priceEstimate?.unresolvedIngredientCount ? "Partial total" : "Recipe total"}
          </p>
          <p className="mt-1 text-2xl font-semibold text-gray-900">
            {priceEstimate ? priceEstimate.totalAdjustedPriceText : pricingLoading ? "Estimating..." : "--"}
          </p>
          <p className="mt-1 text-xs text-gray-500">
            {priceEstimate
              ? `${priceEstimate.resolvedIngredientCount}/${recipe.ingredients.length} ingredients priced${
                  priceEstimate.unresolvedIngredientCount
                    ? ` · ${priceEstimate.unresolvedIngredientCount} need a manual check`
                    : ""
                } · Updated ${new Date(priceEstimate.estimatedAt).toLocaleString()}`
              : "Grocery pricing results will appear here after the lookup finishes."}
          </p>
        </div>

        {pricingStale && (
          <p className="mt-3 text-xs text-amber-700">
            Ingredient edits aren&apos;t reflected in the price until you tap Refresh.
          </p>
        )}

        {pricingError && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
            <AlertCircle size={16} className="mt-0.5 shrink-0" />
            <p>{pricingError}</p>
          </div>
        )}
      </div>

      {/* Ingredients */}
      <div className="mb-6 bg-white border border-gray-200 rounded-xl p-4 space-y-4">
        <h2 className="font-semibold text-gray-900">Recipe Profile</h2>

        <RecipeRatingPanel recipeId={recipe.id} onAverageChange={handleAverageChange} />

        <RecipeCookTimePanel recipeId={recipe.id} />

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1.5">
            Servings yielded
          </label>
          <input
            type="number"
            min="0"
            step="0.25"
            value={recipe.servingsYielded ?? ""}
            onChange={(e) => {
              const value = e.target.value;
              if (value === "") {
                updateServings(undefined);
                return;
              }

              const parsed = Number(value);
              if (!Number.isFinite(parsed) || parsed < 0) return;

              updateServings(parsed);
            }}
            placeholder="e.g. 4"
            className="w-full max-w-[12rem] px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1.5">
            Notes
          </label>
          <textarea
            value={recipe.notes}
            onChange={(e) => updateRecipeNotes(e.target.value)}
            placeholder="Add your notes here..."
            rows={4}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 resize-y"
          />
        </div>
      </div>

      <div className="mb-6 bg-white border border-gray-200 rounded-xl p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-semibold text-gray-900">MyNetDiary Export</h2>
            <p className="text-sm text-gray-500 mt-1">
              Export this recipe into MyNetDiary&apos;s recipe import flow, then log it there as a meal.
            </p>
          </div>
          <span className="text-[11px] font-medium uppercase tracking-wide text-gray-400">
            Recipe import
          </span>
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          {canShareToMyNetDiary && (
            <button
              type="button"
              onClick={shareToMyNetDiary}
              disabled={sharingToMyNetDiary}
              className="inline-flex items-center gap-1.5 rounded-lg border border-brand-200 bg-brand-50 px-3 py-2 text-sm font-medium text-brand-700 transition-colors hover:bg-brand-100 disabled:opacity-60"
            >
              {sharingToMyNetDiary ? (
                <Loader2 size={15} className="animate-spin" />
              ) : (
                <Share2 size={15} />
              )}
              Share to MyNetDiary
            </button>
          )}

          <button
            type="button"
            onClick={copyMyNetDiaryExport}
            className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50"
          >
            {myNetDiaryCopied ? <Check size={15} /> : <Copy size={15} />}
            {myNetDiaryCopied ? "Copied" : "Copy for MyNetDiary"}
          </button>

          <a
            href="https://www.mynetdiary.com/recipe-import-help.html"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50"
          >
            <ExternalLink size={15} />
            Import Help
          </a>
        </div>

        <p className="mt-3 text-xs text-gray-400">
          Share sends the source URL so MyNetDiary&apos;s import extension can parse it directly. For manual or photo recipes without a source URL, use Copy and paste into MyNetDiary&apos;s &quot;Paste Ingredients and Cooking Directions&quot; flow.
        </p>
      </div>

      <div>
        <button
          className="w-full flex items-center justify-between font-semibold text-gray-900 mb-3"
          onClick={() => setShowIngredients(!showIngredients)}
        >
          <span>Ingredients ({recipe.ingredients.length})</span>
          {showIngredients ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
        </button>

        {showIngredients && (
          <>
            <IngredientEditor
              ingredients={recipe.ingredients}
              metaByIngredientId={ingredientPricingMetaById}
              onChange={(ings) => {
                updateIngredients(ings);
              }}
            />
          </>
        )}
      </div>

      <div className="mt-6">
        <button
          className="mb-3 flex w-full items-center justify-between font-semibold text-gray-900"
          onClick={() => setShowSteps(!showSteps)}
        >
          <span className="flex items-center gap-2">
            <ListOrdered size={18} className="text-brand-600" />
            Steps{recipe.steps.length > 0 ? ` (${recipe.steps.length})` : ""}
          </span>
          {showSteps ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
        </button>
        {showSteps && (
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-gray-200 bg-white p-4">
              <div className="mb-3">
                <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
                  Source Steps
                </p>
                <p className="mt-1 text-xs text-gray-400">
                  Read-only snapshot of the imported or original recipe steps.
                </p>
              </div>
              <div className="space-y-2">
                {sourceSteps.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-gray-200 bg-gray-50 px-3 py-3 text-sm text-gray-500">
                    No source steps were saved for this recipe.
                  </div>
                ) : (
                  sourceSteps.map((sourceStep, index) => (
                    <div
                      key={`${index}-${sourceStep}`}
                      className="flex items-start gap-2 rounded-lg border border-gray-200 bg-gray-50 p-2.5"
                    >
                      <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-gray-200 text-xs font-bold text-gray-700">
                        {index + 1}
                      </span>
                      <p className="text-sm leading-relaxed text-gray-700">
                        {formatStepUnits(sourceStep)}
                      </p>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="rounded-xl border border-brand-200 bg-brand-50/30 p-4">
              <div className="mb-3">
                <p className="text-xs font-medium uppercase tracking-wide text-brand-700">
                  Cooking Mode Steps
                </p>
                <p className="mt-1 text-xs text-gray-500">
                  These are the steps used in cooking mode. Edit this column only.
                </p>
              </div>
              <StepEditor
                steps={recipe.steps}
                onChange={updateSteps}
                emptyLabel="No cooking steps saved yet. Add the first one below."
              />
            </div>
          </div>
        )}
      </div>

      {/* Original ingredient photo */}
      {recipe.ingredientPhoto && (
        <div className="mt-6">
          <h3 className="text-sm font-medium text-gray-500 mb-2">Original ingredient list</h3>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={recipe.ingredientPhoto}
            alt="Original ingredient list"
            className="w-full rounded-xl border border-gray-200"
          />
        </div>
      )}
    </div>
  );
}
