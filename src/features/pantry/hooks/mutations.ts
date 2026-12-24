"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import {
  isProblemDetailError,
  isTransientError,
  PROBLEM_TYPES,
  type ProblemDetailError,
} from "@/lib/api/problem";
import type {
  ConsumeInput,
  CreateBatchInput,
  CreateLocationInput,
  CreatePantryInput,
  CreateProductInput,
  JoinPantryInput,
  VisionAnalyzeInput,
} from "@/lib/pantry/schemas";
import { consumeSchema } from "@/lib/pantry/schemas";
import { useUiStore } from "@/stores/ui-store";
import {
  analyzePantryImageRequest,
  consumeRequest,
  createBatchRequest,
  createLocationRequest,
  createPantryRequest,
  createProductRequest,
  joinPantryRequest,
  pantryKeys,
  productKeys,
  type ConsumeResultResponse,
  type FoodBatchResponse,
  type LocationResponse,
  type PantryResponse,
  type ProductResponse,
  type VisionAnalyzeResponse,
} from "@/features/pantry/api";
import { applyOptimisticConsume } from "@/features/pantry/fefo";
import { CONSUME_MUTATION_KEY } from "@/features/pantry/hooks/dashboard";

function useOnPantryCreated() {
  const queryClient = useQueryClient();
  const setActivePantryId = useUiStore((state) => state.setActivePantryId);
  return (pantry: PantryResponse) => {
    queryClient.setQueryData<PantryResponse[]>(pantryKeys.list(), (previous = []) =>
      previous.some((item) => item.id === pantry.id) ? previous : [...previous, pantry],
    );
    setActivePantryId(pantry.id);
    void queryClient.invalidateQueries({ queryKey: pantryKeys.list() });
  };
}

/**
 * Variables de las mutaciones online idempotentes (crear hogar, unirse, crear
 * ubicación, crear producto, crear lote). La clave viaja como variable porque
 * en TanStack v5 `mutationFn` no ve el contexto de `onMutate`.
 */
export interface IdempotentVariables<TInput> {
  /** Cuerpo ya validado con Zod. */
  input: TInput;
  /**
   * `Idempotency-Key` de la intención del usuario: obténla con
   * `useActionMutationId().idFor(...)` para que el doble toque y el reintento
   * tras 5xx/timeout reutilicen la misma clave.
   */
  idempotencyKey: string;
}

/** Variables de {@link useCreateLocationMutation}. */
export interface CreateLocationVariables extends IdempotentVariables<CreateLocationInput> {
  /** Hogar donde se crea la ubicación. */
  pantryId: string;
}

/** Variables de {@link useCreateBatchMutation}. */
export interface CreateBatchVariables extends IdempotentVariables<CreateBatchInput> {
  /** Hogar donde se registra el lote. */
  pantryId: string;
}

/**
 * `true` si FastAPI aún procesa otra petición con la misma `Idempotency-Key`
 * (`409 idempotency-request-in-progress`). Nunca se reintenta solo: la UI pide
 * esperar y reintentar con la misma clave.
 *
 * @param error - Error de la mutación.
 * @returns `true` si es ese conflicto.
 */
export function isIdempotencyInProgressError(error: unknown): boolean {
  return isProblemDetailError(error) && error.is(PROBLEM_TYPES.idempotencyRequestInProgress);
}

/**
 * Crear hogar (solo con red). Envía `Idempotency-Key`; sin reintentos
 * automáticos (`retry: false`).
 *
 * @returns `UseMutationResult<PantryResponse, ProblemDetailError, IdempotentVariables<CreatePantryInput>>`.
 */
export function useCreatePantryMutation() {
  const onCreated = useOnPantryCreated();
  return useMutation<PantryResponse, ProblemDetailError, IdempotentVariables<CreatePantryInput>>({
    mutationFn: ({ input, idempotencyKey }) => createPantryRequest(input, idempotencyKey),
    networkMode: "online",
    retry: false,
    onSuccess: onCreated,
  });
}

/**
 * Unirse a un hogar con código de invitación (solo con red). Envía
 * `Idempotency-Key`; sin reintentos automáticos.
 *
 * @returns `UseMutationResult<PantryResponse, ProblemDetailError, IdempotentVariables<JoinPantryInput>>`.
 */
export function useJoinPantryMutation() {
  const onCreated = useOnPantryCreated();
  return useMutation<PantryResponse, ProblemDetailError, IdempotentVariables<JoinPantryInput>>({
    mutationFn: ({ input, idempotencyKey }) => joinPantryRequest(input, idempotencyKey),
    networkMode: "online",
    retry: false,
    onSuccess: onCreated,
  });
}

/**
 * Crear una ubicación en un hogar (solo con red). Envía `Idempotency-Key`;
 * al terminar añade la ubicación a `pantryKeys.locations(pantryId)` e
 * invalida esa clave.
 *
 * @returns `UseMutationResult<LocationResponse, ProblemDetailError, CreateLocationVariables>`.
 */
export function useCreateLocationMutation() {
  const queryClient = useQueryClient();
  return useMutation<LocationResponse, ProblemDetailError, CreateLocationVariables>({
    mutationFn: ({ pantryId, input, idempotencyKey }) => createLocationRequest(pantryId, input, idempotencyKey),
    networkMode: "online",
    retry: false,
    onSuccess: (location, { pantryId }) => {
      queryClient.setQueryData<LocationResponse[]>(pantryKeys.locations(pantryId), (previous) =>
        previous && !previous.some((item) => item.id === location.id) ? [...previous, location] : previous,
      );
      void queryClient.invalidateQueries({ queryKey: pantryKeys.locations(pantryId) });
    },
  });
}

/**
 * Crear un producto en el catálogo (solo con red). Envía `Idempotency-Key`;
 * al terminar invalida las búsquedas de productos (`productKeys.all`).
 *
 * @returns `UseMutationResult<ProductResponse, ProblemDetailError, IdempotentVariables<CreateProductInput>>`.
 */
export function useCreateProductMutation() {
  const queryClient = useQueryClient();
  return useMutation<ProductResponse, ProblemDetailError, IdempotentVariables<CreateProductInput>>({
    mutationFn: ({ input, idempotencyKey }) => createProductRequest(input, idempotencyKey),
    networkMode: "online",
    retry: false,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: productKeys.all }),
  });
}

/**
 * Registrar un lote de alimento en un hogar (solo con red, con
 * `Idempotency-Key`). Al confirmar, invalida los lotes y el dashboard del
 * hogar para que el panel y el inventario reflejen el nuevo stock y semáforo
 * en orden FEFO.
 *
 * @returns `UseMutationResult<FoodBatchResponse, ProblemDetailError, CreateBatchVariables>`.
 */
export function useCreateBatchMutation() {
  const queryClient = useQueryClient();
  return useMutation<FoodBatchResponse, ProblemDetailError, CreateBatchVariables>({
    mutationFn: ({ pantryId, input, idempotencyKey }) => createBatchRequest(pantryId, input, idempotencyKey),
    networkMode: "online",
    retry: false,
    onSuccess: (_batch, { pantryId }) => {
      void queryClient.invalidateQueries({ queryKey: pantryKeys.batches(pantryId) });
      void queryClient.invalidateQueries({ queryKey: pantryKeys.dashboard(pantryId) });
    },
  });
}

/**
 * Analizar una foto de alimentos con el adaptador de IA configurado en FastAPI
 * (solo con red, sin reintentos automáticos para evitar consumo duplicado).
 *
 * @returns `UseMutationResult<VisionAnalyzeResponse, ProblemDetailError, VisionAnalyzeInput>`.
 */
export function useAnalyzeImageMutation() {
  return useMutation<VisionAnalyzeResponse, ProblemDetailError, VisionAnalyzeInput>({
    mutationFn: (input) => analyzePantryImageRequest(input),
    networkMode: "online",
    retry: false,
  });
}

/** Variables de {@link useConsumeMutation}. */
export interface ConsumeVariables {
  pantryId: string;
  input: ConsumeInput;
  /**
   * ID de la acción del usuario (`crypto.randomUUID()`), viaja como
   * `Idempotency-Key`. Genéralo una vez por acción con
   * {@link useActionMutationId}, no por reintento.
   */
  clientMutationId: string;
}

const deferredBatchRefresh = new Set<string>();

/**
 * Consumo FEFO optimista (online-first con `Idempotency-Key`):
 *
 * 1. `onMutate`: aplica el descuento FEFO en la caché (`applyOptimisticConsume`)
 *    y guarda un *snapshot* para revertir si falla.
 * 2. `mutationFn`: envía `POST /api/bff/pantries/{id}/consume` con
 *    `Idempotency-Key`.
 * 3. Con varios consumos en vuelo, el *snapshot* solo se restaura si es el
 *    único y el refetch lo hace el último en terminar.
 *
 * @returns `UseMutationResult<ConsumeResultResponse, ProblemDetailError | Error, ConsumeVariables>`.
 */
export function useConsumeMutation() {
  const queryClient = useQueryClient();
  const isOnlyConsumeInFlight = () =>
    queryClient.isMutating({ mutationKey: CONSUME_MUTATION_KEY }) <= 1;

  return useMutation<
    ConsumeResultResponse,
    ProblemDetailError | Error,
    ConsumeVariables,
    { previous: FoodBatchResponse[] | undefined; updatedAt: number | undefined }
  >({
    mutationKey: CONSUME_MUTATION_KEY,
    networkMode: "online",
    retry: false,
    onMutate: async ({ pantryId, input }) => {
      const key = pantryKeys.batches(pantryId);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<FoodBatchResponse[]>(key);
      const updatedAt = queryClient.getQueryState(key)?.dataUpdatedAt;
      if (previous) {
        const payload = consumeSchema.parse(input);
        queryClient.setQueryData(key, applyOptimisticConsume(previous, payload.product_id, payload.quantity), {
          updatedAt,
        });
      }
      return { previous, updatedAt };
    },
    mutationFn: async ({ pantryId, input, clientMutationId }) => {
      const payload = consumeSchema.parse(input);
      return consumeRequest(pantryId, payload, clientMutationId);
    },
    onError: (_error, { pantryId }, context) => {
      if (context?.previous && isOnlyConsumeInFlight()) {
        queryClient.setQueryData(pantryKeys.batches(pantryId), context.previous, {
          updatedAt: context.updatedAt,
        });
      }
    },
    onSettled: (_result, _error, { pantryId }) => {
      if (isOnlyConsumeInFlight()) {
        deferredBatchRefresh.delete(pantryId);
        void queryClient.invalidateQueries({ queryKey: pantryKeys.batches(pantryId) });
      } else {
        deferredBatchRefresh.add(pantryId);
      }
    },
  });
}

/** Resultado de {@link useActionMutationId}. */
export interface ActionMutationId {
  /**
   * `clientMutationId` para el cuerpo dado: el mismo mientras no cambie el
   * cuerpo ni se libere; uno nuevo (`crypto.randomUUID()`) si cambia.
   */
  idFor: (body: unknown) => string;
  /**
   * Libera el ID tras un desenlace definitivo: éxito (sin `error`) o error
   * no transitorio según `isTransientError`. Ante errores con resultado en
   * duda se conserva para evitar duplicados al reintentar.
   */
  release: (error?: unknown) => void;
}

/**
 * `Idempotency-Key` estable por **acción del usuario** en un formulario: el
 * doble toque o el reintento manual del mismo cuerpo reutiliza la clave, y se
 * regenera al cambiar el cuerpo, tras el éxito o tras un error definitivo.
 *
 * @returns {@link ActionMutationId}.
 */
export function useActionMutationId(): ActionMutationId {
  const current = useRef<{ fingerprint: string; id: string } | null>(null);
  return useMemo(
    () => ({
      idFor: (body) => {
        const fingerprint = JSON.stringify(body);
        if (current.current?.fingerprint !== fingerprint) {
          current.current = { fingerprint, id: crypto.randomUUID() };
        }
        return current.current.id;
      },
      release: (error) => {
        if (error === undefined || !isTransientError(error)) current.current = null;
      },
    }),
    [],
  );
}
