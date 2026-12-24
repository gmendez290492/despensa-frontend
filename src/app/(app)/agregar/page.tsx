import type { Metadata } from "next";
import { Suspense } from "react";
import { AddItemFlow } from "@/features/pantry/components/add-item-flow";
import { PantrySkeleton } from "@/features/pantry/components/pantry-states";

/** Metadatos de la página para agregar productos y lotes. */
export const metadata: Metadata = { title: "Agregar" };

/**
 * Alta manual de productos y lotes (Etapa 3a — Stitch Flujo 1, Registro de
 * Producto Fresco, Flujo 3 y Producto Guardado con Éxito). RSC con titular
 * estático y asistente cliente en `<Suspense>` por `cacheComponents`.
 *
 * @returns La página `/agregar`.
 */
export default function AddItemPage() {
  return (
    <main className="flex flex-1 flex-col gap-4">
      <header className="pt-2">
        <p className="text-[0.6875rem] font-bold tracking-widest text-muted-foreground uppercase">
          Nueva entrada
        </p>
        <h1 className="font-display text-[1.75rem] leading-9 font-medium tracking-tight text-primary">
          Agregar a la despensa
        </h1>
      </header>
      <Suspense fallback={<PantrySkeleton label="Cargando asistente de registro" cards={2} />}>
        <AddItemFlow />
      </Suspense>
    </main>
  );
}
