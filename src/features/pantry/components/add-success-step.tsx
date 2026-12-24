"use client";

import { CircleCheck, House, MapPin, Package, Plus } from "lucide-react";
import Link from "next/link";
import { useId } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import type { FoodBatchResponse } from "@/features/pantry/api";
import { expiryLabel, formatQuantity } from "@/features/pantry/fefo";
import { SemaforoBadge } from "@/features/pantry/components/semaforo-badge";

/** Props de {@link AddSuccessStep}. */
export interface AddSuccessStepProps {
  /** Lote recién guardado devuelto por FastAPI. */
  batch: FoodBatchResponse;
  /** Nombre legible de la ubicación donde se guardó. */
  locationName: string;
  /** Reinicia el flujo para agregar otro artículo. */
  onAddAnother: () => void;
}

/**
 * Pantalla final de la Etapa 3a (Stitch "Producto Guardado con Éxito"):
 * resume el lote registrado con su semáforo FEFO y ofrece continuar cargando
 * o ir al inventario/inicio.
 *
 * @param props - {@link AddSuccessStepProps}.
 * @returns La tarjeta de confirmación.
 */
export function AddSuccessStep({ batch, locationName, onAddAnother }: AddSuccessStepProps) {
  const uid = useId();
  return (
    <section
      aria-labelledby={`${uid}-heading`}
      className="space-y-5 rounded-[4px] border border-border-sand bg-surface-lowest p-5 shadow-ambient"
    >
      <div className="space-y-2">
        <span className="inline-flex size-11 items-center justify-center rounded-[4px] bg-semaforo-optimo/15 text-semaforo-optimo-ink">
          <CircleCheck aria-hidden="true" className="size-6" />
        </span>
        <p className="text-[0.6875rem] font-bold tracking-widest text-semaforo-optimo-ink uppercase">
          Lote registrado
        </p>
        <h2
          id={`${uid}-heading`}
          tabIndex={-1}
          className="font-display text-2xl leading-8 font-medium tracking-tight text-primary focus:outline-none"
        >
          Producto guardado con éxito
        </h2>
        <p className="text-sm text-muted-foreground">
          Ya forma parte de tu inventario FEFO y avisaremos antes de su vencimiento.
        </p>
      </div>

      <dl className="space-y-2.5 rounded-[4px] border border-border-sand bg-surface-low p-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <dt className="text-muted-foreground">Producto</dt>
          <dd className="font-semibold text-foreground">{batch.product_name}</dd>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <dt className="text-muted-foreground">Cantidad</dt>
          <dd className="font-semibold text-foreground">
            {formatQuantity(batch.current_quantity, batch.unit_code)}
          </dd>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <dt className="inline-flex items-center gap-1 text-muted-foreground">
            <MapPin aria-hidden="true" className="size-3.5" />
            Ubicación
          </dt>
          <dd className="font-semibold text-foreground">{locationName}</dd>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <dt className="text-muted-foreground">Caducidad</dt>
          <dd className="font-semibold text-foreground">{batch.expiration_date}</dd>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-sand pt-2.5">
          <dt className="text-muted-foreground">Semáforo FEFO</dt>
          <dd>
            <SemaforoBadge semaforo={batch.semaforo} detail={expiryLabel(batch.dias_para_vencer)} />
          </dd>
        </div>
      </dl>

      <div className="flex flex-col gap-2">
        <Button fullWidth size="md" onClick={onAddAnother}>
          <Plus aria-hidden="true" className="size-4" />
          Agregar otro producto
        </Button>
        <div className="grid grid-cols-2 gap-2">
          <Link href="/despensa" className={buttonVariants({ variant: "secondary", size: "md" })}>
            <Package aria-hidden="true" className="size-4" />
            Ver despensa
          </Link>
          <Link href="/" className={buttonVariants({ variant: "secondary", size: "md" })}>
            <House aria-hidden="true" className="size-4" />
            Ir al inicio
          </Link>
        </div>
      </div>
    </section>
  );
}
