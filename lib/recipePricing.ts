import type { Ingredient } from "@/lib/types";

export interface RecipePricingRequest {
  recipeName?: string;
  ingredients?: Ingredient[];
}

export interface IngredientPriceEstimate {
  ingredientId: string;
  ingredientName: string;
  quantity: string;
  unit: string;
  adjustedPrice: number | null;
  adjustedPriceText: string | null;
  packagePrice: number | null;
  packagePriceText: string | null;
  packageSizeText?: string;
  matchTitle?: string;
  matchStore?: string;
  matchUrl?: string;
  confidence: number | null;
  explanation?: string;
  unavailableReason?: string | null;
  /** Where the price came from: a receipt photo, USDA averages, or a Claude estimate. */
  source?: "receipt" | "usda" | "estimate";
  /** For receipt-sourced prices: the receipt and line item the price came from. */
  receiptId?: string;
  receiptItemId?: string;
}

export interface RecipePriceEstimate {
  provider: "open-food-facts" | "spoonacular" | "hybrid";
  estimatedAt: string;
  currencyCode: "USD";
  totalAdjustedPrice: number;
  totalAdjustedPriceText: string;
  resolvedIngredientCount: number;
  unresolvedIngredientCount: number;
  ingredients: IngredientPriceEstimate[];
}
