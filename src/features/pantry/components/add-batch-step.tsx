"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Calendar, Check, MapPin, Plus } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useForm, useWatch } from "react-hook-form";
import { useIsOffline } from "@/components/connection-status-pill";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  FieldError,
  Label,
  TextField,
  describedBy,
  fieldIds,
  inputBaseClass,
} from "@/components/ui/text-field";
import type { FoodBatchResponse, LocationResponse, ProductResponse } from "@/features/pantry/api";
import { computeSemaforo, elapsedCalendarDays, expiryLabel, localDayKey } from "@/features/pantry/fefo";
import {
  isIdempotencyInProgressError,
  useActionMutationId,
  useCreateBatchMutation,
  useCreateLocationMutation,
} from "@/features/pantry/hooks";
import { SemaforoBadge } from "@/features/pantry/components/semaforo-badge";
import { isProblemDetailError, PROBLEM_TYPES } from "@/lib/api/problem";
import {
  createBatchSchema,
  createLocationSchema,
  UNIT_CODES,
  type CreateBatchFormInput,
  type CreateBatchInput,
  type CreateLocationInput,
  type UnitCode,
} from "@/lib/pantry/schemas";
import { cn } from "@/lib/utils";

/**
 * Suma `days` días de calendario a una fecha `AAAA-MM-DD` operando en UTC
 * (inmune a cambios de horario de verano).
 *
 * @param isoDate - Fecha base `AAAA-MM-DD`.
 * @param days - Días a sumar (entero).
 * @returns Nueva fecha `AAAA-MM-DD`.
 */
export function addCalendarDays(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  if (!year || !month || !day) return localDayKey();
  const next = new Date(Date.UTC(year, month - 1, day + days));
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
}

const QUICK_EXPIRY_PRESETS = [
  { days: 3, label: "+3 días" },
  { days: 7, label: "+7 días" },
  { days: 14, label: "+14 días" },
  { days: 30, label: "+30 días" },
] as const;

/** Props de {@link QuickLocationForm}. */
export interface QuickLocationFormProps {
  /** Hogar donde se crea la ubicación. */
  pantryId: string;
  /** Callback al crearse la ubicación. */
  onCreated: (location: LocationResponse) => void;
  /** Callback opcional para cancelar/cerrar el formulario. */
  onCancel?: () => void;
}

/**
 * Formulario compacto para añadir una ubicación física en el hogar
 * (`POST /api/bff/pantries/{id}/locations` con `Idempotency-Key`).
 *
 * @param props - {@link QuickLocationFormProps}.
 * @returns El formulario de nueva ubicación.
 */
export function QuickLocationForm({ pantryId, onCreated, onCancel }: QuickLocationFormProps) {
  const uid = useId();
  const offline = useIsOffline();
  const createLocation = useCreateLocationMutation();
  const mutationId = useActionMutationId();
  const [banner, setBanner] = useState<string | null>(null);
  const offlineHintId = `${uid}-offline`;

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<CreateLocationInput>({
    resolver: zodResolver(createLocationSchema),
    defaultValues: { name: "", description: "" },
  });

  const submitValid = (values: CreateLocationInput) => {
    setBanner(null);
    createLocation.mutate(
      {
        pantryId,
        input: { name: values.name, description: values.description || undefined },
        idempotencyKey: mutationId.idFor(["create-location", pantryId, values]),
      },
      {
        onSuccess: (location) => {
          mutationId.release();
          reset();
          onCreated(location);
        },
        onError: (error) => {
          mutationId.release(error);
          if (isIdempotencyInProgressError(error)) {
            setBanner("Tu solicitud anterior aún se está procesando. Espera unos segundos e inténtalo de nuevo.");
            return;
          }
          setBanner("No pudimos crear la ubicación. Inténtalo de nuevo.");
        },
      },
    );
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.stopPropagation();
    if (offline) {
      event.preventDefault();
      return;
    }
    void handleSubmit(submitValid)(event);
  };

  return (
    <form
      onSubmit={onSubmit}
      noValidate
      aria-label="Crear nueva ubicación"
      className="space-y-3 rounded-[4px] border border-border-sand bg-surface-low p-3.5"
    >
      <p className="flex items-center gap-1.5 text-xs font-bold tracking-wider text-primary uppercase">
        <MapPin aria-hidden="true" className="size-3.5" />
        Nueva ubicación
      </p>
      {banner ? <Alert>{banner}</Alert> : null}
      <TextField
        id={`${uid}-loc-name`}
        label="Nombre"
        autoComplete="off"
        enterKeyHint="next"
        required
        minLength={2}
        maxLength={64}
        placeholder="p. ej. Alacena o Congelador"
        error={errors.name?.message}
        {...register("name")}
      />
      <TextField
        id={`${uid}-loc-desc`}
        label="Descripción (opcional)"
        autoComplete="off"
        enterKeyHint="done"
        maxLength={255}
        placeholder="p. ej. Estante superior seco"
        error={errors.description?.message}
        {...register("description")}
      />
      {offline ? (
        <p id={offlineHintId} className="text-xs font-medium text-amber-status">
          Necesitas conexión para crear una ubicación.
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        {onCancel ? (
          <Button variant="secondary" size="md" onClick={onCancel}>
            Cancelar
          </Button>
        ) : null}
        <Button
          type="submit"
          size="md"
          loading={createLocation.isPending}
          loadingText="Creando…"
          aria-disabled={offline || undefined}
          aria-describedby={offline ? offlineHintId : undefined}
        >
          <Plus aria-hidden="true" className="size-4" />
          Guardar ubicación
        </Button>
      </div>
    </form>
  );
}

/** Props de {@link AddBatchStep}. */
export interface AddBatchStepProps {
  pantryId: string;
  product: ProductResponse;
  locations: readonly LocationResponse[];
  onSaved: (batch: FoodBatchResponse, locationName: string) => void;
  onBack: () => void;
}

interface Banner {
  message: string;
  correlationId?: string;
}

/**
 * Paso 3 de la Etapa 3a (Stitch "Flujo 3: Configuración de Caducidad y
 * Alertas"): cantidad, unidad, ubicación (con creación rápida), fechas de
 * compra/caducidad con accesos rápidos, vista previa en vivo del semáforo
 * FEFO y guardado online con `Idempotency-Key`.
 *
 * @param props - {@link AddBatchStepProps}.
 * @returns El formulario de configuración y registro del lote.
 *
 * @see https://developer.chrome.com/docs/modern-web-guidance — guías `forms` y `accessibility`.
 */
export function AddBatchStep({ pantryId, product, locations, onSaved, onBack }: AddBatchStepProps) {
  const uid = useId();
  const offline = useIsOffline();
  const today = localDayKey();
  const suggestedExpiry = addCalendarDays(today, product.estimated_shelf_life_days || 7);
  const initialUnit: UnitCode = (UNIT_CODES as readonly string[]).includes(product.base_unit_code)
    ? (product.base_unit_code as UnitCode)
    : "pza";

  const createBatch = useCreateBatchMutation();
  const mutationId = useActionMutationId();
  const [banner, setBanner] = useState<Banner | null>(null);
  const [showNewLocation, setShowNewLocation] = useState(false);
  const pendingLocationRef = useRef<string | null>(null);

  const locationIdField = `${uid}-location`;
  const unitIdField = `${uid}-unit`;
  const offlineHintId = `${uid}-offline`;

  const {
    register,
    handleSubmit,
    setValue,
    setError,
    control,
    formState: { errors },
  } = useForm<CreateBatchFormInput, unknown, CreateBatchInput>({
    resolver: zodResolver(createBatchSchema),
    defaultValues: {
      location_id: locations[0]?.id ?? "",
      product_id: product.id,
      unit_code: initialUnit,
      quantity: "1",
      purchase_date: today,
      expiration_date: suggestedExpiry,
      unit_cost: "",
    },
  });

  const watchedPurchase = useWatch({ control, name: "purchase_date" }) || today;
  const watchedExpiry = useWatch({ control, name: "expiration_date" }) || suggestedExpiry;
  const previewDays = /^\d{4}-\d{2}-\d{2}$/.test(watchedExpiry)
    ? elapsedCalendarDays(today, watchedExpiry)
    : null;
  const previewSemaforo = previewDays !== null ? computeSemaforo(previewDays) : null;

  useEffect(() => {
    const targetId = pendingLocationRef.current;
    if (targetId && locations.some((location) => location.id === targetId)) {
      setValue("location_id", targetId, { shouldValidate: true });
      pendingLocationRef.current = null;
    }
  }, [locations, setValue]);

  const submitValid = (payload: CreateBatchInput) => {
    setBanner(null);
    createBatch.mutate(
      {
        pantryId,
        input: payload,
        idempotencyKey: mutationId.idFor(["create-batch", pantryId, payload]),
      },
      {
        onSuccess: (batch) => {
          mutationId.release();
          const locationName =
            locations.find((loc) => loc.id === batch.location_id)?.name ?? "Ubicación";
          onSaved(batch, locationName);
        },
        onError: (error) => {
          mutationId.release(error);
          if (isProblemDetailError(error) && error.is(PROBLEM_TYPES.validationError)) {
            setError(
              "expiration_date",
              { type: "server", message: error.detail ?? "Revisa las fechas o los datos del lote." },
              { shouldFocus: true },
            );
            return;
          }
          if (isProblemDetailError(error) && error.is(PROBLEM_TYPES.pantryAccessDenied)) {
            setBanner({ message: "Ya no tienes acceso a este hogar. Recarga tus hogares e inténtalo de nuevo." });
            return;
          }
          if (isIdempotencyInProgressError(error)) {
            setBanner({
              message: "Tu solicitud anterior aún se está procesando. Espera unos segundos e inténtalo de nuevo.",
            });
            return;
          }
          setBanner({
            message: "No pudimos guardar el lote. Inténtalo de nuevo.",
            correlationId: isProblemDetailError(error) ? error.correlation_id : undefined,
          });
        },
      },
    );
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    if (offline) {
      event.preventDefault();
      return;
    }
    void handleSubmit(submitValid)(event);
  };

  return (
    <section aria-labelledby={`${uid}-heading`} className="space-y-4">
      <div className="space-y-1">
        <p className="text-[0.6875rem] font-bold tracking-widest text-muted-foreground uppercase">
          Paso 3 de 3 · Caducidad y lote
        </p>
        <h2
          id={`${uid}-heading`}
          tabIndex={-1}
          className="font-display text-2xl leading-8 font-medium tracking-tight text-primary focus:outline-none"
        >
          Configurar lote y caducidad
        </h2>
        <p className="text-sm text-muted-foreground">
          Producto elegido: <strong className="font-semibold text-foreground">{product.name}</strong> (vida útil
          sugerida: {product.estimated_shelf_life_days}{" "}
          {product.estimated_shelf_life_days === 1 ? "día" : "días"}).
        </p>
      </div>

      {showNewLocation ? (
        <QuickLocationForm
          pantryId={pantryId}
          onCreated={(created) => {
            pendingLocationRef.current = created.id;
            setShowNewLocation(false);
          }}
          onCancel={() => setShowNewLocation(false)}
        />
      ) : null}

      <form
        onSubmit={onSubmit}
        noValidate
        aria-labelledby={`${uid}-heading`}
        className="space-y-4 rounded-[4px] border border-border-sand bg-surface-lowest p-4 shadow-ambient"
      >
        {banner ? (
          <Alert footnote={banner.correlationId ? `Código de soporte: ${banner.correlationId}` : undefined}>
            {banner.message}
          </Alert>
        ) : null}

        <input type="hidden" {...register("product_id")} />

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor={locationIdField}>Ubicación en tu despensa</Label>
            {!showNewLocation ? (
              <button
                type="button"
                onClick={() => setShowNewLocation(true)}
                className="text-xs font-semibold text-primary-container underline underline-offset-4 hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-container"
              >
                + Nueva ubicación
              </button>
            ) : null}
          </div>
          <select
            id={locationIdField}
            required
            aria-invalid={Boolean(errors.location_id)}
            aria-describedby={describedBy(errors.location_id && fieldIds(locationIdField).error)}
            className={cn(inputBaseClass, "appearance-auto")}
            {...register("location_id")}
          >
            {locations.map((location) => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </select>
          <FieldError id={fieldIds(locationIdField).error}>
            {errors.location_id ? "Elige una ubicación." : null}
          </FieldError>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <TextField
            id={`${uid}-qty`}
            label="Cantidad"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            enterKeyHint="next"
            required
            maxLength={11}
            placeholder="1"
            hint="Admite decimales con coma."
            error={errors.quantity?.message}
            {...register("quantity")}
          />

          <div className="space-y-1.5">
            <Label htmlFor={unitIdField}>Unidad</Label>
            <select
              id={unitIdField}
              required
              aria-invalid={Boolean(errors.unit_code)}
              className={cn(inputBaseClass, "appearance-auto")}
              {...register("unit_code")}
            >
              {UNIT_CODES.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <TextField
            id={`${uid}-purchase`}
            label="Fecha de compra"
            type="date"
            required
            error={errors.purchase_date?.message}
            {...register("purchase_date")}
          />
          <TextField
            id={`${uid}-expiry`}
            label="Fecha de caducidad"
            type="date"
            required
            error={errors.expiration_date?.message}
            {...register("expiration_date")}
          />
        </div>

        <div className="space-y-2">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
            <Calendar aria-hidden="true" className="size-3.5" />
            Atajos desde la fecha de compra
          </p>
          <div className="flex flex-wrap gap-2">
            {QUICK_EXPIRY_PRESETS.map((preset) => (
              <button
                key={preset.days}
                type="button"
                onClick={() =>
                  setValue("expiration_date", addCalendarDays(watchedPurchase, preset.days), {
                    shouldValidate: true,
                    shouldDirty: true,
                  })
                }
                className="min-h-11 rounded-[4px] border border-border-sand bg-surface-low px-3 text-xs font-semibold text-foreground hover:bg-surface-high focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-container"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        {previewSemaforo && previewDays !== null ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-border-sand bg-surface-low px-3.5 py-2.5">
            <span className="text-xs font-semibold text-muted-foreground">Estado FEFO estimado</span>
            <SemaforoBadge semaforo={previewSemaforo} detail={expiryLabel(previewDays)} />
          </div>
        ) : null}

        <TextField
          id={`${uid}-cost`}
          label="Coste unitario (opcional)"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          enterKeyHint="done"
          maxLength={11}
          placeholder="p. ej. 24,50"
          hint="Máximo 2 decimales."
          error={errors.unit_cost?.message}
          {...register("unit_cost")}
        />

        {offline ? (
          <p id={offlineHintId} className="text-xs font-medium text-amber-status">
            Necesitas conexión para guardar este lote en tu despensa.
          </p>
        ) : null}

        <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-between">
          <Button variant="secondary" size="md" onClick={onBack}>
            Cambiar producto
          </Button>
          <Button
            type="submit"
            size="md"
            loading={createBatch.isPending}
            loadingText="Guardando lote…"
            aria-disabled={offline || undefined}
            aria-describedby={offline ? offlineHintId : undefined}
          >
            <Check aria-hidden="true" className="size-4" />
            Guardar en despensa
          </Button>
        </div>
      </form>
    </section>
  );
}
