"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Check, Plus, Search } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { useForm } from "react-hook-form";
import { useIsOffline } from "@/components/connection-status-pill";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  FieldError,
  Input,
  Label,
  TextField,
  describedBy,
  fieldIds,
  inputBaseClass,
} from "@/components/ui/text-field";
import type { CategoryResponse, ProductResponse } from "@/features/pantry/api";
import {
  isIdempotencyInProgressError,
  useActionMutationId,
  useCategories,
  useCreateProductMutation,
  useProducts,
} from "@/features/pantry/hooks";
import { isProblemDetailError, PROBLEM_TYPES } from "@/lib/api/problem";
import {
  createProductSchema,
  UNIT_CODES,
  type CreateProductFormInput,
  type CreateProductInput,
  type UnitCode,
} from "@/lib/pantry/schemas";
import { cn } from "@/lib/utils";

/** Etiquetas legibles de cada unidad canónica (`UNIT_CODES`). */
export const UNIT_LABELS: Record<UnitCode, string> = {
  pza: "Pieza (pza)",
  g: "Gramos (g)",
  kg: "Kilogramos (kg)",
  ml: "Mililitros (ml)",
  l: "Litros (l)",
};

/** Props de {@link AddProductStep}. */
export interface AddProductStepProps {
  /** Producto actualmente elegido, si el usuario volvió atrás desde el paso de lote. */
  selectedProduct: ProductResponse | null;
  /** Callback al elegir un producto existente o crear uno nuevo en el catálogo. */
  onProductReady: (product: ProductResponse) => void;
  /** Volver al hub de entrada. */
  onBack: () => void;
}

type ProductMode = "catalog" | "create";

interface Banner {
  message: string;
  correlationId?: string;
}

function CreateProductForm({
  categories,
  offline,
  onCreated,
}: {
  categories: readonly CategoryResponse[];
  offline: boolean;
  onCreated: (product: ProductResponse) => void;
}) {
  const uid = useId();
  const categoryId = `${uid}-category`;
  const nameId = `${uid}-name`;
  const shelfLifeId = `${uid}-shelf-life`;
  const barcodeId = `${uid}-barcode`;
  const offlineHintId = `${uid}-offline`;

  const createProduct = useCreateProductMutation();
  const mutationId = useActionMutationId();
  const [banner, setBanner] = useState<Banner | null>(null);

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<CreateProductFormInput, unknown, CreateProductInput>({
    resolver: zodResolver(createProductSchema),
    defaultValues: {
      category_id: categories[0]?.id ?? "",
      name: "",
      base_unit_code: "pza",
      estimated_shelf_life_days: 7,
      barcode: "",
    },
  });

  const submitValid = (payload: CreateProductInput) => {
    setBanner(null);
    createProduct.mutate(
      { input: payload, idempotencyKey: mutationId.idFor(["create-product", payload]) },
      {
        onSuccess: (product) => {
          mutationId.release();
          onCreated(product);
        },
        onError: (error) => {
          mutationId.release(error);
          if (isProblemDetailError(error) && error.is(PROBLEM_TYPES.unitNotFound)) {
            setError("base_unit_code", { type: "server", message: "Unidad no válida en el catálogo." });
            return;
          }
          if (isIdempotencyInProgressError(error)) {
            setBanner({
              message: "Tu solicitud anterior aún se está procesando. Espera unos segundos e inténtalo de nuevo.",
            });
            return;
          }
          setBanner({
            message: "No pudimos crear el producto. Revisa los datos e inténtalo de nuevo.",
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
    <form onSubmit={onSubmit} noValidate aria-label="Crear producto nuevo" className="space-y-4">
      {banner ? (
        <Alert footnote={banner.correlationId ? `Código de soporte: ${banner.correlationId}` : undefined}>
          {banner.message}
        </Alert>
      ) : null}

      <div className="space-y-1.5">
        <Label htmlFor={categoryId}>Categoría</Label>
        <select
          id={categoryId}
          required
          aria-invalid={Boolean(errors.category_id)}
          aria-describedby={describedBy(errors.category_id && fieldIds(categoryId).error)}
          className={cn(inputBaseClass, "appearance-auto")}
          {...register("category_id")}
        >
          <option value="">Selecciona una categoría</option>
          {categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
        </select>
        <FieldError id={fieldIds(categoryId).error}>
          {errors.category_id ? "Elige una categoría." : null}
        </FieldError>
      </div>

      <TextField
        id={nameId}
        label="Nombre del producto"
        type="text"
        autoComplete="off"
        enterKeyHint="next"
        required
        minLength={2}
        maxLength={120}
        placeholder="p. ej. Aguacate Hass o Leche entera"
        hint="Entre 2 y 120 caracteres."
        error={errors.name?.message}
        {...register("name")}
      />

      <fieldset className="space-y-2">
        <legend className="text-[0.8125rem] font-semibold text-foreground">Unidad base</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {UNIT_CODES.map((code) => (
            <label
              key={code}
              className="flex min-h-11 cursor-pointer items-center gap-2 rounded-[4px] border border-border-sand bg-surface-lowest px-3 py-2 text-sm font-medium text-foreground has-[:checked]:border-primary-container has-[:checked]:bg-primary-container/10 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary-container"
            >
              <input
                type="radio"
                value={code}
                className="accent-primary-container"
                {...register("base_unit_code")}
              />
              <span>{UNIT_LABELS[code]}</span>
            </label>
          ))}
        </div>
        <FieldError id={`${uid}-unit-error`}>{errors.base_unit_code?.message}</FieldError>
      </fieldset>

      <TextField
        id={shelfLifeId}
        label="Vida útil estimada (días)"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        enterKeyHint="next"
        required
        placeholder="7"
        hint="Se usa para sugerirte la fecha de caducidad al registrar lotes (1 a 3650 días)."
        error={errors.estimated_shelf_life_days?.message}
        {...register("estimated_shelf_life_days", {
          setValueAs: (value) => (value === "" ? Number.NaN : Number(value)),
        })}
      />

      <TextField
        id={barcodeId}
        label="Código de barras (opcional)"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="done"
        maxLength={64}
        placeholder="p. ej. 7501000123456"
        hint="Déjalo vacío para productos frescos o a granel."
        error={errors.barcode?.message}
        {...register("barcode")}
      />

      {offline ? (
        <p id={offlineHintId} className="text-xs font-medium text-amber-status">
          Necesitas conexión para registrar un producto en el catálogo.
        </p>
      ) : null}

      <Button
        type="submit"
        fullWidth
        size="md"
        loading={createProduct.isPending}
        loadingText="Guardando producto…"
        aria-disabled={offline || undefined}
        aria-describedby={offline ? offlineHintId : undefined}
      >
        <Plus aria-hidden="true" className="size-4" />
        Crear producto y continuar
      </Button>
    </form>
  );
}

/**
 * Paso 2 de la Etapa 3a (Stitch "Registro de Producto Fresco"): permite elegir
 * un producto existente del catálogo (`GET /api/bff/products`) o dar de alta
 * uno nuevo (`POST /api/bff/products` con `Idempotency-Key`).
 *
 * @remarks
 * - Usa radios nativos para las 5 unidades (`UNIT_CODES`) siguiendo la matriz
 *   de selección de Modern Web Guidance (`forms`: 2–5 opciones → radios).
 * - La búsqueda del catálogo va en `<search>` con `type="search"` y filtro por
 *   categoría.
 * - Sin conexión bloquea la creación con `aria-disabled="true"` y pista
 *   enlazada con `aria-describedby`.
 *
 * @param props - {@link AddProductStepProps}.
 * @returns Selector de catálogo o formulario de producto nuevo.
 *
 * @see https://developer.chrome.com/docs/modern-web-guidance — guías `forms` y `custom-button-actions`.
 */
export function AddProductStep({ selectedProduct, onProductReady, onBack }: AddProductStepProps) {
  const uid = useId();
  const offline = useIsOffline();
  const [mode, setMode] = useState<ProductMode>("catalog");
  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");

  const categoriesQuery = useCategories();
  const categories = categoriesQuery.data ?? [];
  const productsQuery = useProducts(
    { q: query, category_id: categoryFilter || undefined },
    { enabled: mode === "catalog" },
  );
  const products = productsQuery.data ?? [];

  return (
    <section aria-labelledby={`${uid}-heading`} className="space-y-4">
      <div className="space-y-1">
        <p className="text-[0.6875rem] font-bold tracking-widest text-muted-foreground uppercase">
          Paso 2 de 3 · Producto
        </p>
        <h2
          id={`${uid}-heading`}
          tabIndex={-1}
          className="font-display text-2xl leading-8 font-medium tracking-tight text-primary focus:outline-none"
        >
          Elige o crea el producto
        </h2>
        <p className="text-sm text-muted-foreground">
          Busca un artículo del catálogo o registra un producto fresco nuevo.
        </p>
      </div>

      <fieldset className="space-y-2">
        <legend className="sr-only">Origen del producto</legend>
        <div className="grid grid-cols-2 gap-2">
          {(
            [
              { value: "catalog", label: "Buscar en catálogo" },
              { value: "create", label: "Nuevo producto" },
            ] as const
          ).map((option) => (
            <label
              key={option.value}
              className="flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-[4px] border border-border-sand bg-surface-lowest px-3 py-2 text-sm font-semibold text-foreground has-[:checked]:border-primary-container has-[:checked]:bg-primary-container/10 has-[:checked]:text-primary has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary-container"
            >
              <input
                type="radio"
                name={`${uid}-mode`}
                value={option.value}
                checked={mode === option.value}
                onChange={() => setMode(option.value)}
                className="accent-primary-container"
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {mode === "catalog" ? (
        <div className="space-y-4 rounded-[4px] border border-border-sand bg-surface-lowest p-4 shadow-ambient">
          <search className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor={`${uid}-search`}>Buscar por nombre o código</Label>
              <div className="relative flex items-center">
                <Search aria-hidden="true" className="pointer-events-none absolute left-3.5 size-4 text-outline" />
                <Input
                  id={`${uid}-search`}
                  type="search"
                  enterKeyHint="search"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={120}
                  placeholder="p. ej. Leche, Tomate o 750100…"
                  className="pl-10"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${uid}-cat-filter`}>Filtrar por categoría</Label>
              <select
                id={`${uid}-cat-filter`}
                value={categoryFilter}
                onChange={(event) => setCategoryFilter(event.target.value)}
                className={cn(inputBaseClass, "appearance-auto")}
              >
                <option value="">Todas las categorías</option>
                {categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </select>
            </div>
          </search>

          {productsQuery.isPending ? (
            <p role="status" className="text-sm text-muted-foreground">
              Buscando productos en el catálogo…
            </p>
          ) : productsQuery.error ? (
            <Alert>No pudimos cargar el catálogo de productos. Revisa tu conexión e inténtalo de nuevo.</Alert>
          ) : products.length === 0 ? (
            <div className="space-y-3 rounded-[4px] border border-border-sand bg-surface-low p-4">
              <p className="text-sm text-muted-foreground">
                No encontramos productos con esa búsqueda.
              </p>
              <Button variant="secondary" size="md" fullWidth onClick={() => setMode("create")}>
                <Plus aria-hidden="true" className="size-4" />
                Registrar producto nuevo
              </Button>
            </div>
          ) : (
            <ul className="divide-y divide-border-sand overflow-hidden rounded-[4px] border border-border-sand">
              {products.map((product) => {
                const isSelected = selectedProduct?.id === product.id;
                return (
                  <li key={product.id}>
                    <button
                      type="button"
                      onClick={() => onProductReady(product)}
                      className={cn(
                        "flex min-h-14 w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-low focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary-container",
                        isSelected && "bg-primary-container/10",
                      )}
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-semibold text-foreground">{product.name}</span>
                        <span className="block text-xs text-muted-foreground">
                          Unidad: {product.base_unit_code} · Vida útil sugerida: {product.estimated_shelf_life_days}{" "}
                          {product.estimated_shelf_life_days === 1 ? "día" : "días"}
                          {product.barcode ? ` · Cód. ${product.barcode}` : ""}
                        </span>
                      </span>
                      {isSelected ? (
                        <Check aria-hidden="true" className="size-4 shrink-0 text-primary-container" />
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : (
        <div className="rounded-[4px] border border-border-sand bg-surface-lowest p-4 shadow-ambient">
          {categoriesQuery.isPending ? (
            <p role="status" className="text-sm text-muted-foreground">
              Cargando categorías…
            </p>
          ) : categoriesQuery.error ? (
            <Alert>No pudimos cargar las categorías del catálogo. Inténtalo de nuevo.</Alert>
          ) : (
            <CreateProductForm categories={categories} offline={offline} onCreated={onProductReady} />
          )}
        </div>
      )}

      <div className="flex justify-start">
        <Button variant="secondary" size="md" onClick={onBack}>
          Volver al inicio de carga
        </Button>
      </div>
    </section>
  );
}
