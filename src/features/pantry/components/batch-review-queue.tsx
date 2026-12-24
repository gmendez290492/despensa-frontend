"use client";

import { Barcode, Check, PackageCheck, Sparkles, Trash2 } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";
import { useIsOffline } from "@/components/connection-status-pill";
import { useStatusAnnouncer } from "@/components/status-announcer";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { inputBaseClass } from "@/components/ui/text-field";
import type { CategoryResponse, LocationResponse } from "@/features/pantry/api";
import { SemaforoBadge } from "@/features/pantry/components/semaforo-badge";
import { computeSemaforo, elapsedCalendarDays, expiryLabel, localDayKey } from "@/features/pantry/fefo";
import { useCreateBatchMutation, useCreateProductMutation } from "@/features/pantry/hooks";
import { isProblemDetailError } from "@/lib/api/problem";
import { UNIT_CODES, createBatchSchema, createProductSchema, type UnitCode } from "@/lib/pantry/schemas";
import { cn } from "@/lib/utils";
import { useUiStore, type ScannedDraftItem } from "@/stores/ui-store";

/** Props de {@link BatchReviewQueue}. */
export interface BatchReviewQueueProps {
  /** Hogar activo donde se guardarán los lotes revisados. */
  pantryId: string;
  /** Ubicaciones físicas disponibles del hogar. */
  locations: readonly LocationResponse[];
  /** Categorías del catálogo maestro para crear productos nuevos. */
  categories: readonly CategoryResponse[];
}

function sourceLabel(item: ScannedDraftItem): { text: string; icon: "ai" | "barcode" } {
  if (item.source === "ai") {
    const pct = typeof item.confidence === "number" ? ` · ${Math.round(item.confidence * 100)}%` : "";
    return { text: `IA${pct}`, icon: "ai" };
  }
  return { text: item.barcode ? `Código ${item.barcode}` : "Manual", icon: "barcode" };
}

/**
 * Bandeja de revisión por lote del modo Escaneo Continuo / Cámara IA
 * (`useUiStore.continuousScanQueue`). Permite ajustar nombre, categoría (si el
 * producto es nuevo), ubicación, cantidad, unidad y caducidad antes de guardar
 * todos los artículos en FastAPI con `Idempotency-Key` determinista por borrador.
 *
 * @param props - {@link BatchReviewQueueProps}.
 * @returns Sección de cola editable y guardado masivo online.
 */
export function BatchReviewQueue({ pantryId, locations, categories }: BatchReviewQueueProps) {
  const uid = useId();
  const offline = useIsOffline();
  const { announce } = useStatusAnnouncer();
  const queue = useUiStore((state) => state.continuousScanQueue);
  const updateItem = useUiStore((state) => state.updateScannedItem);
  const removeItem = useUiStore((state) => state.removeScannedItem);
  const clearQueue = useUiStore((state) => state.clearContinuousScanQueue);

  const createProduct = useCreateProductMutation();
  const createBatch = useCreateBatchMutation();

  const [saving, setSaving] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [savedCount, setSavedCount] = useState<number>(0);

  const today = localDayKey();
  const defaultLocationId = locations[0]?.id ?? "";
  const defaultCategoryId = categories[0]?.id ?? "";
  const offlineHintId = `${uid}-offline`;

  const handleSaveAll = async () => {
    if (offline || saving || queue.length === 0) return;
    setErrorBanner(null);
    setSavedCount(0);
    setSaving(true);

    let completed = 0;
    const failures: string[] = [];

    // Se procesa una instantánea secuencial para conservar progreso si falla un ítem.
    const snapshot = [...queue];
    for (const item of snapshot) {
      const targetLocationId = item.locationId || defaultLocationId;
      const targetCategoryId = item.categoryId || defaultCategoryId;
      const cleanName = item.productName.trim();

      if (cleanName.length < 2) {
        failures.push(`"${item.productName || "Sin nombre"}": el nombre debe tener al menos 2 caracteres.`);
        continue;
      }
      if (!targetLocationId) {
        failures.push(`"${cleanName}": selecciona una ubicación.`);
        continue;
      }

      try {
        let productId = item.productId;
        if (!productId) {
          if (!targetCategoryId) {
            failures.push(`"${cleanName}": selecciona una categoría.`);
            continue;
          }
          const productInput = createProductSchema.parse({
            category_id: targetCategoryId,
            name: cleanName,
            barcode: item.barcode || null,
            base_unit_code: item.unitCode,
            estimated_shelf_life_days: item.estimatedShelfLifeDays ?? 7,
          });
          const created = await createProduct.mutateAsync({
            input: productInput,
            idempotencyKey: `scan-prod-${item.tempId}`,
          });
          productId = created.id;
        }

        const batchInput = createBatchSchema.parse({
          location_id: targetLocationId,
          product_id: productId,
          unit_code: item.unitCode,
          quantity: String(item.quantity),
          purchase_date: today,
          expiration_date: item.expirationDate,
        });
        await createBatch.mutateAsync({
          pantryId,
          input: batchInput,
          idempotencyKey: `scan-batch-${item.tempId}`,
        });

        removeItem(item.tempId);
        completed += 1;
      } catch (error) {
        const detail = isProblemDetailError(error)
          ? error.detail ?? error.title
          : error instanceof Error
            ? error.message
            : "Error inesperado";
        failures.push(`"${cleanName}": ${detail}`);
      }
    }

    setSaving(false);
    setSavedCount(completed);
    if (completed > 0) {
      announce(
        `${completed} ${completed === 1 ? "producto guardado" : "productos guardados"} en tu despensa.`,
      );
    }
    if (failures.length > 0) {
      setErrorBanner(`No pudimos guardar ${failures.length} artículo(s): ${failures[0]}`);
    }
  };

  return (
    <section
      aria-labelledby={`${uid}-queue-heading`}
      className="space-y-4 rounded-[4px] border border-border-sand bg-surface-lowest p-4 shadow-ambient"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-[0.6875rem] font-bold tracking-widest text-muted-foreground uppercase">
            Revisión por lote
          </p>
          <h2 id={`${uid}-queue-heading`} className="font-display text-xl font-medium text-primary">
            Cola por confirmar ({queue.length})
          </h2>
        </div>
        {queue.length > 0 ? (
          <Button
            variant="secondary"
            size="md"
            disabled={saving}
            onClick={() => {
              clearQueue();
              setErrorBanner(null);
              announce("Cola de escaneo vaciada.");
            }}
          >
            Vaciar cola
          </Button>
        ) : null}
      </div>

      {savedCount > 0 ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[4px] border border-primary-container/30 bg-primary-container/10 p-3 text-sm text-primary"
        >
          <span className="flex items-center gap-2 font-semibold">
            <PackageCheck aria-hidden="true" className="size-4 shrink-0" />
            {savedCount === 1
              ? "1 producto guardado en tu despensa."
              : `${savedCount} productos guardados en tu despensa.`}
          </span>
          <Link href="/despensa" className={buttonVariants({ variant: "secondary", size: "md" })}>
            Ver despensa
          </Link>
        </div>
      ) : null}

      {errorBanner ? <Alert>{errorBanner}</Alert> : null}

      {queue.length === 0 ? (
        <p className="rounded-[4px] border border-dashed border-border-sand bg-surface-low p-4 text-sm text-muted-foreground">
          Aún no hay productos en revisión. Escanea un código de barras, escríbelo manualmente o analiza una foto con
          IA para llenar la cola.
        </p>
      ) : (
        <ul className="space-y-3" aria-label="Artículos pendientes de guardar">
          {queue.map((item) => {
            const badge = sourceLabel(item);
            const days = /^\d{4}-\d{2}-\d{2}$/.test(item.expirationDate)
              ? elapsedCalendarDays(today, item.expirationDate)
              : null;
            const semaforo = days !== null ? computeSemaforo(days) : null;
            const itemPrefix = `${uid}-${item.tempId}`;
            const selectedLocation = item.locationId || defaultLocationId;
            const selectedCategory = item.categoryId || defaultCategoryId;

            return (
              <li
                key={item.tempId}
                className="space-y-3 rounded-[4px] border border-border-sand bg-surface-low p-3.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 rounded-[4px] border border-primary-container/30 bg-surface-lowest px-2 py-0.5 text-[0.6875rem] font-bold text-primary">
                      {badge.icon === "ai" ? (
                        <Sparkles aria-hidden="true" className="size-3" />
                      ) : (
                        <Barcode aria-hidden="true" className="size-3" />
                      )}
                      {badge.text}
                    </span>
                    {item.source === "ai" && item.barcode ? (
                      <span className="inline-flex items-center gap-1 rounded-[4px] border border-border-sand bg-surface-lowest px-2 py-0.5 text-[0.6875rem] font-semibold text-foreground">
                        <Barcode aria-hidden="true" className="size-3 text-muted-foreground" />
                        {item.barcode}
                      </span>
                    ) : null}
                    <span className="rounded-[4px] bg-surface-lowest px-2 py-0.5 text-[0.6875rem] font-semibold text-muted-foreground">
                      {item.productId ? "En catálogo" : "Producto nuevo"}
                    </span>
                  </div>

                  <button
                    type="button"
                    disabled={saving}
                    aria-label={`Quitar ${item.productName}`}
                    onClick={() => removeItem(item.tempId)}
                    className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-surface-high hover:text-destructive focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-container"
                  >
                    <Trash2 aria-hidden="true" className="size-4" />
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label
                      htmlFor={`${itemPrefix}-name`}
                      className="block text-xs font-semibold text-muted-foreground"
                    >
                      Nombre
                    </label>
                    <input
                      id={`${itemPrefix}-name`}
                      type="text"
                      value={item.productName}
                      disabled={saving || Boolean(item.productId)}
                      onChange={(e) => updateItem(item.tempId, { productName: e.target.value })}
                      className={cn(inputBaseClass, "min-h-10 py-1.5 text-sm")}
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor={`${itemPrefix}-loc`}
                      className="block text-xs font-semibold text-muted-foreground"
                    >
                      Ubicación
                    </label>
                    <select
                      id={`${itemPrefix}-loc`}
                      value={selectedLocation}
                      disabled={saving}
                      onChange={(e) => updateItem(item.tempId, { locationId: e.target.value })}
                      className={cn(inputBaseClass, "min-h-10 appearance-auto py-1.5 text-sm")}
                    >
                      {locations.map((loc) => (
                        <option key={loc.id} value={loc.id}>
                          {loc.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  {!item.productId ? (
                    <>
                      <div className="space-y-1">
                        <label
                          htmlFor={`${itemPrefix}-cat`}
                          className="block text-xs font-semibold text-muted-foreground"
                        >
                          Categoría (para crear en catálogo)
                        </label>
                        <select
                          id={`${itemPrefix}-cat`}
                          value={selectedCategory}
                          disabled={saving}
                          onChange={(e) => updateItem(item.tempId, { categoryId: e.target.value })}
                          className={cn(inputBaseClass, "min-h-10 appearance-auto py-1.5 text-sm")}
                        >
                          {categories.map((cat) => (
                            <option key={cat.id} value={cat.id}>
                              {cat.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label
                          htmlFor={`${itemPrefix}-barcode`}
                          className="block text-xs font-semibold text-muted-foreground"
                        >
                          Código de barras (opcional)
                        </label>
                        <input
                          id={`${itemPrefix}-barcode`}
                          type="text"
                          inputMode="numeric"
                          maxLength={64}
                          placeholder="p. ej. 7501055300075"
                          value={item.barcode ?? ""}
                          disabled={saving}
                          onChange={(e) =>
                            updateItem(item.tempId, {
                              barcode: e.target.value.trim() || null,
                            })
                          }
                          className={cn(inputBaseClass, "min-h-10 py-1.5 text-sm")}
                        />
                      </div>
                    </>
                  ) : null}

                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <label
                        htmlFor={`${itemPrefix}-qty`}
                        className="block text-xs font-semibold text-muted-foreground"
                      >
                        Cantidad
                      </label>
                      <input
                        id={`${itemPrefix}-qty`}
                        type="number"
                        step="any"
                        min="0.001"
                        value={Number.isFinite(item.quantity) ? item.quantity : 1}
                        disabled={saving}
                        onChange={(e) => {
                          const parsed = Number(e.target.value);
                          if (Number.isFinite(parsed) && parsed > 0) {
                            updateItem(item.tempId, { quantity: parsed });
                          }
                        }}
                        className={cn(inputBaseClass, "min-h-10 py-1.5 text-sm")}
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor={`${itemPrefix}-unit`}
                        className="block text-xs font-semibold text-muted-foreground"
                      >
                        Unidad
                      </label>
                      <select
                        id={`${itemPrefix}-unit`}
                        value={item.unitCode}
                        disabled={saving}
                        onChange={(e) =>
                          updateItem(item.tempId, { unitCode: e.target.value as UnitCode })
                        }
                        className={cn(inputBaseClass, "min-h-10 appearance-auto py-1.5 text-sm")}
                      >
                        {UNIT_CODES.map((code) => (
                          <option key={code} value={code}>
                            {code}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor={`${itemPrefix}-exp`}
                      className="block text-xs font-semibold text-muted-foreground"
                    >
                      Caducidad
                    </label>
                    <input
                      id={`${itemPrefix}-exp`}
                      type="date"
                      value={item.expirationDate}
                      disabled={saving}
                      onChange={(e) => updateItem(item.tempId, { expirationDate: e.target.value })}
                      className={cn(inputBaseClass, "min-h-10 py-1.5 text-sm")}
                    />
                  </div>
                </div>

                {semaforo && days !== null ? (
                  <div className="flex items-center justify-between pt-0.5">
                    <span className="text-xs text-muted-foreground">Semáforo estimado</span>
                    <SemaforoBadge semaforo={semaforo} detail={expiryLabel(days)} />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {offline ? (
        <p id={offlineHintId} className="text-xs font-medium text-amber-status">
          Necesitas conexión para guardar los artículos de la cola en tu despensa.
        </p>
      ) : null}

      {queue.length > 0 ? (
        <Button
          type="button"
          size="md"
          className="w-full"
          loading={saving}
          loadingText="Guardando productos…"
          aria-disabled={offline || undefined}
          aria-describedby={offline ? offlineHintId : undefined}
          onClick={() => void handleSaveAll()}
        >
          <Check aria-hidden="true" className="size-4" />
          {queue.length === 1
            ? "Guardar 1 producto en despensa"
            : `Guardar ${queue.length} productos en despensa`}
        </Button>
      ) : null}
    </section>
  );
}
