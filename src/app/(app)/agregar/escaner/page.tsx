import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PantrySkeleton } from "@/features/pantry/components/pantry-states";
import { ScannerView } from "@/features/pantry/components/scanner-view";

/** Metadatos de la página de escáner de códigos y cámara con IA. */
export const metadata: Metadata = { title: "Escáner e IA" };

/**
 * Ruta `/agregar/escaner` (Etapa 3b): escáner de códigos de barras, captura o
 * carga de foto para análisis multi-proveedor con IA y cola de revisión por
 * lote. RSC con titular estático y cliente en `<Suspense>` por `cacheComponents`.
 *
 * @returns La página `/agregar/escaner`.
 */
export default function ScannerPage() {
  return (
    <main className="flex flex-1 flex-col gap-4">
      <header className="space-y-2 pt-2">
        <Link
          href="/agregar"
          className="inline-flex min-h-9 items-center gap-1.5 text-xs font-semibold text-primary-container underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-container"
        >
          <ArrowLeft aria-hidden="true" className="size-3.5" />
          Volver a métodos de entrada
        </Link>
        <div>
          <p className="text-[0.6875rem] font-bold tracking-widest text-muted-foreground uppercase">
            Escaneo continuo e IA
          </p>
          <h1 className="font-display text-[1.75rem] leading-9 font-medium tracking-tight text-primary">
            Escáner y cámara con IA
          </h1>
        </div>
      </header>
      <Suspense fallback={<PantrySkeleton label="Cargando escáner e IA" cards={2} />}>
        <ScannerView />
      </Suspense>
    </main>
  );
}
