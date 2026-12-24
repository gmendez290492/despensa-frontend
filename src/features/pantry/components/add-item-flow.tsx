"use client";

import { Barcode, ChevronRight, Leaf, MapPin, Sparkles } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useStatusAnnouncer } from "@/components/status-announcer";
import type { FoodBatchResponse, PantryResponse, ProductResponse } from "@/features/pantry/api";
import { formatQuantity } from "@/features/pantry/fefo";
import { useLocations } from "@/features/pantry/hooks";
import { AddBatchStep, QuickLocationForm } from "@/features/pantry/components/add-batch-step";
import { AddProductStep } from "@/features/pantry/components/add-product-step";
import { AddSuccessStep } from "@/features/pantry/components/add-success-step";
import { PantryErrorState, PantryGate, PantrySkeleton } from "@/features/pantry/components/pantry-states";
import { cn } from "@/lib/utils";

type AddFlowStep = "hub" | "product" | "batch" | "success";

const PROGRESS_STEPS: readonly { id: Exclude<AddFlowStep, "success">; label: string }[] = [
  { id: "hub", label: "1. Entrada" },
  { id: "product", label: "2. Producto" },
  { id: "batch", label: "3. Lote" },
];

function AddItemFlowContent({ pantry }: { pantry: PantryResponse }) {
  const locationsQuery = useLocations(pantry.id);
  const { announce } = useStatusAnnouncer();
  const containerRef = useRef<HTMLDivElement>(null);

  const [step, setStep] = useState<AddFlowStep>("hub");
  const [selectedProduct, setSelectedProduct] = useState<ProductResponse | null>(null);
  const [savedOutcome, setSavedOutcome] = useState<{ batch: FoodBatchResponse; locationName: string } | null>(null);
  const [showLocationShortcut, setShowLocationShortcut] = useState(false);

  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    // Modern Web Guidance `forms` (§11): al cambiar de paso se mueve el foco al titular del nuevo paso.
    containerRef.current?.querySelector<HTMLElement>("h2[tabindex='-1']")?.focus();
  }, [step]);

  if (locationsQuery.isPending) {
    return <PantrySkeleton label="Cargando ubicaciones del hogar" cards={2} />;
  }
  if (locationsQuery.error) {
    return <PantryErrorState error={locationsQuery.error} onRetry={() => void locationsQuery.refetch()} />;
  }

  const locations = locationsQuery.data ?? [];

  return (
    <div ref={containerRef} className="space-y-5">
      <p className="text-sm text-muted-foreground">
        Hogar activo: <strong className="font-semibold text-foreground">{pantry.name}</strong>
      </p>

      {step !== "success" ? (
        <nav aria-label="Progreso de registro">
          <ol className="grid grid-cols-3 gap-2">
            {PROGRESS_STEPS.map((item) => {
              const current = item.id === step;
              const completed =
                (step === "product" && item.id === "hub") ||
                (step === "batch" && (item.id === "hub" || item.id === "product"));
              return (
                <li
                  key={item.id}
                  aria-current={current ? "step" : undefined}
                  className={cn(
                    "rounded-[4px] border px-2.5 py-2 text-center text-xs font-semibold",
                    current
                      ? "border-primary-container bg-primary-container text-primary-foreground"
                      : completed
                        ? "border-primary-container/30 bg-primary-container/10 text-primary"
                        : "border-border-sand bg-surface-low text-muted-foreground",
                  )}
                >
                  {item.label}
                </li>
              );
            })}
          </ol>
        </nav>
      ) : null}

      {step === "hub" ? (
        <section aria-labelledby="add-hub-heading" className="space-y-4">
          <div className="space-y-1">
            <p className="text-[0.6875rem] font-bold tracking-widest text-muted-foreground uppercase">
              Paso 1 de 3 · Método de entrada
            </p>
            <h2
              id="add-hub-heading"
              tabIndex={-1}
              className="font-display text-2xl leading-8 font-medium tracking-tight text-primary focus:outline-none"
            >
              ¿Cómo quieres agregar a tu despensa?
            </h2>
            <p className="text-sm text-muted-foreground">
              Registra productos frescos o artículos del catálogo con su fecha de caducidad FEFO.
            </p>
          </div>

          <div className="space-y-3">
            <button
              type="button"
              onClick={() => setStep("product")}
              className="flex min-h-20 w-full items-center justify-between gap-3 rounded-[4px] border border-primary-container/40 bg-surface-lowest p-4 text-left shadow-ambient transition-colors hover:bg-surface-low focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-container"
            >
              <span className="flex items-start gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-[4px] bg-primary-container text-primary-foreground">
                  <Leaf aria-hidden="true" className="size-5" />
                </span>
                <span>
                  <span className="block font-display text-lg font-semibold text-foreground">
                    Producto fresco o manual
                  </span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    Elige del catálogo o crea un producto nuevo y configura su lote y caducidad.
                  </span>
                </span>
              </span>
              <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-primary-container" />
            </button>

            <button
              type="button"
              aria-expanded={showLocationShortcut}
              onClick={() => setShowLocationShortcut((prev) => !prev)}
              className="flex min-h-16 w-full items-center justify-between gap-3 rounded-[4px] border border-border-sand bg-surface-lowest p-4 text-left transition-colors hover:bg-surface-low focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-container"
            >
              <span className="flex items-start gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-[4px] bg-surface-low text-primary">
                  <MapPin aria-hidden="true" className="size-5" />
                </span>
                <span>
                  <span className="block font-semibold text-foreground">Crear nueva ubicación</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    Añade zonas como Alacena, Congelador o Frutero ({locations.length}{" "}
                    {locations.length === 1 ? "actual" : "actuales"}).
                  </span>
                </span>
              </span>
              <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            </button>

            {showLocationShortcut ? (
              <QuickLocationForm
                pantryId={pantry.id}
                onCreated={(location) => {
                  setShowLocationShortcut(false);
                  announce(`Ubicación ${location.name} creada.`);
                }}
                onCancel={() => setShowLocationShortcut(false)}
              />
            ) : null}

            <Link
              href="/agregar/escaner"
              className="flex min-h-20 w-full items-center justify-between gap-3 rounded-[4px] border border-primary-container/40 bg-surface-lowest p-4 text-left shadow-ambient transition-colors hover:bg-surface-low focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-container"
            >
              <span className="flex items-start gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-[4px] bg-surface-low text-primary">
                  <Sparkles aria-hidden="true" className="size-5" />
                </span>
                <span>
                  <span className="flex flex-wrap items-center gap-1.5 font-display text-lg font-semibold text-foreground">
                    Escanear código o foto con IA
                    <Barcode aria-hidden="true" className="size-4 text-primary-container" />
                  </span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    Escanea códigos de barras en modo continuo o analiza una foto con IA para cargar varios productos
                    a la vez.
                  </span>
                </span>
              </span>
              <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-primary-container" />
            </Link>
          </div>
        </section>
      ) : null}

      {step === "product" ? (
        <AddProductStep
          selectedProduct={selectedProduct}
          onProductReady={(product) => {
            setSelectedProduct(product);
            setStep("batch");
          }}
          onBack={() => setStep("hub")}
        />
      ) : null}

      {step === "batch" && selectedProduct ? (
        <AddBatchStep
          pantryId={pantry.id}
          product={selectedProduct}
          locations={locations}
          onSaved={(batch, locationName) => {
            setSavedOutcome({ batch, locationName });
            setStep("success");
            announce(
              `Guardado: ${formatQuantity(batch.current_quantity, batch.unit_code)} de ${batch.product_name} en ${locationName}.`,
            );
          }}
          onBack={() => setStep("product")}
        />
      ) : null}

      {step === "success" && savedOutcome ? (
        <AddSuccessStep
          batch={savedOutcome.batch}
          locationName={savedOutcome.locationName}
          onAddAnother={() => {
            setSelectedProduct(null);
            setSavedOutcome(null);
            setStep("hub");
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Flujo multipaso de la Etapa 3a (Stitch: Hub Agregar Producto → Producto
 * Fresco/Catálogo → Configuración de Caducidad y Lote → Producto Guardado con
 * Éxito). Online-first con `Idempotency-Key`.
 *
 * @returns El asistente dentro de {@link PantryGate}.
 *
 * @see https://developer.chrome.com/docs/modern-web-guidance — guía `forms` (§11 Multi-Page Forms).
 */
export function AddItemFlow() {
  return (
    <PantryGate fallback={<PantrySkeleton label="Cargando tus hogares" cards={2} />}>
      {({ pantry }) => <AddItemFlowContent pantry={pantry} />}
    </PantryGate>
  );
}
