"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import {
  ArrowLeft,
  Trash2,
  Calendar,
  Store,
  MapPin,
  Loader2,
  Pencil,
} from "lucide-react";
import { Receipt, ReceiptItem, GROCERY_SECTIONS, GrocerySection } from "@/lib/types";
import {
  getReceipt,
  deleteReceipt,
  deleteReceiptItem,
  updateReceiptItem,
  ReceiptItemUpdates,
} from "@/lib/receiptsStorage";

function formatCurrency(value: number | undefined, code = "USD"): string {
  if (value === undefined || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: code }).format(value);
}

function formatDate(value: string | undefined): string {
  if (!value) return "Date unknown";
  try {
    return new Date(value).toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return value;
  }
}

interface ItemDraft {
  normalizedName: string;
  rawLabel: string;
  quantity: string;
  unit: string;
  packageSizeText: string;
  brand: string;
  section: string;
  unitPrice: string;
  totalPrice: string;
}

function draftFromItem(item: ReceiptItem): ItemDraft {
  return {
    normalizedName: item.normalizedName,
    rawLabel: item.rawLabel,
    quantity: item.quantity !== undefined ? String(item.quantity) : "",
    unit: item.unit ?? "",
    packageSizeText: item.packageSizeText ?? "",
    brand: item.brand ?? "",
    section: item.section ?? "",
    unitPrice: item.unitPrice !== undefined ? String(item.unitPrice) : "",
    totalPrice: String(item.totalPrice),
  };
}

function parseOptionalNumber(value: string): number | null {
  if (!value.trim()) return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

const fieldClass =
  "w-full h-8 px-2 text-sm border border-gray-200 rounded focus:outline-none focus:ring-1 focus:ring-brand-500";

function ItemEditForm({
  item,
  saving,
  onSave,
  onCancel,
}: {
  item: ReceiptItem;
  saving: boolean;
  onSave: (updates: ReceiptItemUpdates) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<ItemDraft>(() => draftFromItem(item));
  const totalPrice = Number(draft.totalPrice);
  const valid = draft.normalizedName.trim() !== "" && Number.isFinite(totalPrice) && draft.totalPrice.trim() !== "";

  function set<K extends keyof ItemDraft>(key: K, value: ItemDraft[K]) {
    setDraft((prev) => ({ ...prev, [key]: value }));
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    onSave({
      normalizedName: draft.normalizedName.trim().toLowerCase(),
      rawLabel: draft.rawLabel.trim(),
      quantity: parseOptionalNumber(draft.quantity),
      unit: draft.unit.trim() || null,
      packageSizeText: draft.packageSizeText.trim() || null,
      brand: draft.brand.trim() || null,
      section: (draft.section || null) as GrocerySection | null,
      unitPrice: parseOptionalNumber(draft.unitPrice),
      totalPrice,
    });
  }

  return (
    <form onSubmit={handleSubmit} className="grid grid-cols-2 gap-2 text-xs">
      <label className="col-span-2 space-y-0.5">
        <span className="text-gray-500">Item name</span>
        <input
          autoFocus
          value={draft.normalizedName}
          onChange={(e) => set("normalizedName", e.target.value)}
          className={fieldClass}
        />
      </label>
      <label className="col-span-2 space-y-0.5">
        <span className="text-gray-500">Receipt label</span>
        <input
          value={draft.rawLabel}
          onChange={(e) => set("rawLabel", e.target.value)}
          className={`${fieldClass} font-mono`}
        />
      </label>
      <label className="space-y-0.5">
        <span className="text-gray-500">Quantity</span>
        <input
          type="number"
          step="any"
          inputMode="decimal"
          value={draft.quantity}
          onChange={(e) => set("quantity", e.target.value)}
          className={fieldClass}
        />
      </label>
      <label className="space-y-0.5">
        <span className="text-gray-500">Unit</span>
        <input
          value={draft.unit}
          placeholder="lb, oz, each…"
          onChange={(e) => set("unit", e.target.value)}
          className={fieldClass}
        />
      </label>
      <label className="space-y-0.5">
        <span className="text-gray-500">Package size</span>
        <input
          value={draft.packageSizeText}
          placeholder="16 oz bag"
          onChange={(e) => set("packageSizeText", e.target.value)}
          className={fieldClass}
        />
      </label>
      <label className="space-y-0.5">
        <span className="text-gray-500">Brand</span>
        <input
          value={draft.brand}
          onChange={(e) => set("brand", e.target.value)}
          className={fieldClass}
        />
      </label>
      <label className="col-span-2 space-y-0.5">
        <span className="text-gray-500">Section</span>
        <select
          value={draft.section}
          onChange={(e) => set("section", e.target.value)}
          className={`${fieldClass} bg-white`}
        >
          <option value="">—</option>
          {GROCERY_SECTIONS.map((section) => (
            <option key={section} value={section}>
              {section}
            </option>
          ))}
        </select>
      </label>
      <label className="space-y-0.5">
        <span className="text-gray-500">Unit price ($)</span>
        <input
          type="number"
          step="0.01"
          inputMode="decimal"
          value={draft.unitPrice}
          onChange={(e) => set("unitPrice", e.target.value)}
          className={fieldClass}
        />
      </label>
      <label className="space-y-0.5">
        <span className="text-gray-500">Total paid ($)</span>
        <input
          type="number"
          step="0.01"
          inputMode="decimal"
          value={draft.totalPrice}
          onChange={(e) => set("totalPrice", e.target.value)}
          className={`${fieldClass} font-semibold`}
        />
      </label>
      <div className="col-span-2 flex items-center justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={onCancel}
          className="h-8 px-3 rounded-lg text-sm text-gray-600 hover:bg-gray-100"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={!valid || saving}
          className="h-8 px-3 rounded-lg text-sm font-medium bg-brand-600 text-white hover:bg-brand-700 disabled:opacity-50 flex items-center gap-1.5"
        >
          {saving && <Loader2 size={12} className="animate-spin" />}
          Save
        </button>
      </div>
    </form>
  );
}

function updatesToItemFields(updates: ReceiptItemUpdates): Partial<ReceiptItem> {
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(updates)) {
    fields[key] = value === null ? undefined : value;
  }
  return fields as Partial<ReceiptItem>;
}

export default function ReceiptDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingItemId, setSavingItemId] = useState<string | null>(null);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [highlightedItemId, setHighlightedItemId] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    async function load() {
      try {
        const r = await getReceipt(id);
        if (!mounted) return;
        if (!r) {
          router.replace("/receipts");
          return;
        }
        setReceipt(r);
      } finally {
        if (mounted) setLoading(false);
      }
    }
    load();
    return () => {
      mounted = false;
    };
  }, [id, router]);

  // Recipe prices link here as /receipts/<id>#item-<itemId>: scroll to and
  // briefly highlight the line the price was taken from.
  useEffect(() => {
    if (!receipt || typeof window === "undefined") return;
    const match = window.location.hash.match(/^#item-(.+)$/);
    if (!match) return;
    const itemId = decodeURIComponent(match[1]);
    const el = document.getElementById(`item-${itemId}`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    setHighlightedItemId(itemId);
    const timer = setTimeout(() => setHighlightedItemId(null), 2500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receipt?.id]);

  async function handleDelete() {
    if (!receipt) return;
    if (!confirm("Delete this receipt and all its items from your price library?")) return;
    await deleteReceipt(receipt.id);
    router.push("/receipts");
  }

  async function handleRemoveItem(itemId: string) {
    if (!receipt) return;
    await deleteReceiptItem(itemId);
    setReceipt({ ...receipt, items: receipt.items.filter((i) => i.id !== itemId) });
  }

  async function handleUpdateItem(itemId: string, updates: ReceiptItemUpdates) {
    if (!receipt) return;
    setSavingItemId(itemId);
    try {
      await updateReceiptItem(itemId, updates);
      const fields = updatesToItemFields(updates);
      setReceipt((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((i) => (i.id === itemId ? { ...i, ...fields } : i)),
            }
          : prev
      );
      setEditingItemId((current) => (current === itemId ? null : current));
    } catch (error) {
      console.error("Failed to update receipt item:", error);
      alert("Couldn't save that change. Please try again.");
    } finally {
      setSavingItemId(null);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24 text-gray-400">
        <Loader2 size={24} className="animate-spin" />
      </div>
    );
  }
  if (!receipt) return null;

  return (
    <div className="max-w-2xl mx-auto">
      <div className="flex items-center justify-between gap-3 mb-6">
        <div className="flex items-center gap-3 min-w-0">
          <Link href="/receipts" className="p-1.5 hover:bg-gray-100 rounded-lg transition-colors">
            <ArrowLeft size={20} />
          </Link>
          <h1 className="text-xl font-bold text-gray-900 truncate">
            {receipt.storeName || "Receipt"}
          </h1>
        </div>
        <button
          onClick={handleDelete}
          className="p-2 text-gray-400 hover:text-red-500 rounded-lg hover:bg-gray-50"
          title="Delete receipt"
        >
          <Trash2 size={16} />
        </button>
      </div>

      <div className="bg-white border border-gray-200 rounded-xl p-4 mb-5 grid gap-2 sm:grid-cols-[auto_1fr] sm:items-center">
        {receipt.imageBase64 && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={receipt.imageBase64}
            alt="Receipt"
            className="w-24 h-32 object-cover rounded-lg border border-gray-100 sm:mr-2"
          />
        )}
        <div className="space-y-1.5 text-sm">
          <p className="flex items-center gap-2 text-gray-700">
            <Calendar size={14} className="text-gray-400" />
            {formatDate(receipt.purchaseDate)}
          </p>
          {receipt.storeName && (
            <p className="flex items-center gap-2 text-gray-700">
              <Store size={14} className="text-gray-400" />
              {receipt.storeName}
            </p>
          )}
          {receipt.storeLocation && (
            <p className="flex items-center gap-2 text-gray-500">
              <MapPin size={14} className="text-gray-400" />
              {receipt.storeLocation}
            </p>
          )}
          <div className="flex items-center gap-4 pt-1">
            <span className="text-gray-500 text-xs">
              {receipt.items.length} item{receipt.items.length === 1 ? "" : "s"}
            </span>
            {receipt.subtotal !== undefined && (
              <span className="text-gray-500 text-xs">
                Subtotal {formatCurrency(receipt.subtotal, receipt.currencyCode)}
              </span>
            )}
            {receipt.total !== undefined && (
              <span className="font-semibold text-gray-900">
                Total {formatCurrency(receipt.total, receipt.currencyCode)}
              </span>
            )}
          </div>
        </div>
      </div>

      <h2 className="text-sm font-semibold text-gray-700 mb-2">Items in your price library</h2>
      <div className="space-y-2">
        {receipt.items.map((item) => (
          <div
            key={item.id}
            id={`item-${item.id}`}
            className={`bg-white border rounded-xl p-3 scroll-mt-24 transition-shadow duration-500 ${
              highlightedItemId === item.id
                ? "border-brand-400 ring-2 ring-brand-200"
                : "border-gray-200"
            }`}
          >
            {editingItemId === item.id ? (
              <ItemEditForm
                item={item}
                saving={savingItemId === item.id}
                onSave={(updates) => handleUpdateItem(item.id, updates)}
                onCancel={() => setEditingItemId(null)}
              />
            ) : (
              <div className="flex items-start gap-3">
                <button
                  type="button"
                  onClick={() => setEditingItemId(item.id)}
                  className="flex-1 min-w-0 text-left"
                  title="Edit item"
                >
                  <p className="font-medium text-sm text-gray-900 truncate">
                    {item.normalizedName || item.rawLabel || "Untitled item"}
                  </p>
                  <p className="text-xs text-gray-400 mt-0.5 font-mono">{item.rawLabel}</p>
                  <p className="text-xs text-gray-500 mt-1">
                    {[
                      item.quantity !== undefined && item.unit
                        ? `${item.quantity} ${item.unit}`
                        : item.quantity !== undefined
                        ? `${item.quantity}`
                        : null,
                      item.packageSizeText,
                      item.brand,
                      item.section,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </button>
                <div className="flex flex-col items-end gap-1 shrink-0">
                  <span className="text-sm font-semibold text-gray-900">
                    {formatCurrency(item.totalPrice, item.currencyCode || receipt.currencyCode)}
                  </span>
                  <div className="flex items-center">
                    <button
                      onClick={() => setEditingItemId(item.id)}
                      className="text-gray-300 hover:text-brand-600 p-1"
                      title="Edit item"
                    >
                      <Pencil size={14} />
                    </button>
                    <button
                      onClick={() => handleRemoveItem(item.id)}
                      className="text-gray-300 hover:text-red-500 p-1"
                      title="Remove item"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        ))}
        {receipt.items.length === 0 && (
          <p className="text-sm text-gray-500 py-6 text-center border border-dashed rounded-lg">
            No items on this receipt.
          </p>
        )}
      </div>
    </div>
  );
}
