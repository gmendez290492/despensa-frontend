"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo } from "react";
import type { ProblemDetailError } from "@/lib/api/problem";
import { useUiStore } from "@/stores/ui-store";
import {
  categoryKeys,
  fetchBatches,
  fetchCategories,
  fetchLocations,
  fetchProducts,
  fetchUnreadNotifications,
  pantryKeys,
  productKeys,
  type CategoryResponse,
  type FoodBatchResponse,
  type LocationResponse,
  type PantryResponse,
  type ProductResponse,
  type ProductSearchParams,
} from "@/features/pantry/api";
import { ageBatches, localDayKey } from "@/features/pantry/fefo";
import {
  fromInFlightDashboard,
  isPantryScopedFinal,
  isUnauthorized,
  loadPantries,
  retryUnlessClientError,
} from "@/features/pantry/hooks/dashboard";

/**
 * Hogares del usuario.
 *
 * Con un `activePantryId` persistido, la lista sale del dashboard de ese hogar
 * (`GET /pantries/{id}/dashboard`, que siembra ubicaciones, lotes y alertas).
 *
 * @returns `UseQueryResult<PantryResponse[], ProblemDetailError>`.
 */
export function usePantries() {
  const queryClient = useQueryClient();
  return useQuery<PantryResponse[], ProblemDetailError>({
    queryKey: pantryKeys.list(),
    queryFn: () => loadPantries(queryClient),
    staleTime: 5 * 60 * 1000,
    retry: retryUnlessClientError,
  });
}

/** Resultado de {@link useActivePantry}. */
export interface ActivePantryState {
  pantry: PantryResponse | null;
  pantries: PantryResponse[];
  isLoading: boolean;
  error: ProblemDetailError | null;
  setActivePantryId: (pantryId: string) => void;
  refetch: () => void;
}

/**
 * Hogar activo: el `activePantryId` persistido en Zustand si sigue entre los
 * hogares del usuario; si no, el primero. Nunca usa un ID que el backend no
 * haya devuelto.
 *
 * @returns {@link ActivePantryState}.
 */
export function useActivePantry(): ActivePantryState {
  const query = usePantries();
  const storedId = useUiStore((state) => state.activePantryId);
  const setActivePantryId = useUiStore((state) => state.setActivePantryId);
  const pantries = useMemo(() => query.data ?? [], [query.data]);

  const pantry = useMemo(
    () => pantries.find((candidate) => candidate.id === storedId) ?? pantries[0] ?? null,
    [pantries, storedId],
  );

  useEffect(() => {
    if (!query.data) return;
    const nextId = pantry?.id ?? null;
    if (nextId !== storedId) setActivePantryId(nextId);
  }, [pantry, query.data, setActivePantryId, storedId]);

  return {
    pantry,
    pantries,
    isLoading: query.isPending,
    error: query.error,
    setActivePantryId,
    refetch: () => void query.refetch(),
  };
}

/**
 * Ubicaciones del hogar. Si hay un dashboard de ese hogar en vuelo, espera su
 * respuesta en lugar de pedir `GET /locations`.
 *
 * @param pantryId - Hogar activo (`null` desactiva la query).
 * @returns `UseQueryResult<LocationResponse[], ProblemDetailError>`.
 */
export function useLocations(pantryId: string | null) {
  const queryClient = useQueryClient();
  return useQuery<LocationResponse[], ProblemDetailError>({
    queryKey: pantryKeys.locations(pantryId ?? "none"),
    queryFn: async () =>
      (await fromInFlightDashboard(queryClient, pantryId!, (dashboard) => dashboard.locations, isPantryScopedFinal)) ??
      fetchLocations(pantryId!),
    enabled: pantryId !== null,
    staleTime: 5 * 60 * 1000,
    retry: retryUnlessClientError,
  });
}

/**
 * Lotes FEFO del hogar. `select` envejece la caché con {@link ageBatches} si
 * la pestaña quedó abierta de un día para otro.
 *
 * @param pantryId - Hogar activo (`null` desactiva la query).
 * @returns `UseQueryResult<FoodBatchResponse[], ProblemDetailError>`.
 */
export function useBatches(pantryId: string | null) {
  const queryClient = useQueryClient();
  const today = localDayKey();
  const select = useCallback(
    (data: FoodBatchResponse[]) => {
      const fetchedAt = queryClient.getQueryState(pantryKeys.batches(pantryId ?? "none"))?.dataUpdatedAt;
      return fetchedAt ? ageBatches(data, fetchedAt, today) : data;
    },
    [queryClient, pantryId, today],
  );
  return useQuery<FoodBatchResponse[], ProblemDetailError>({
    queryKey: pantryKeys.batches(pantryId ?? "none"),
    queryFn: async () =>
      (await fromInFlightDashboard(queryClient, pantryId!, (dashboard) => dashboard.batches, isPantryScopedFinal)) ??
      fetchBatches(pantryId!),
    enabled: pantryId !== null,
    staleTime: 30 * 1000,
    retry: retryUnlessClientError,
    select,
  });
}

/**
 * Número de alertas sin leer (campana de la cabecera).
 *
 * @returns `UseQueryResult<number, ProblemDetailError>`.
 */
export function useUnreadNotificationsCount() {
  const queryClient = useQueryClient();
  return useQuery<number, ProblemDetailError>({
    queryKey: pantryKeys.unreadNotifications(),
    queryFn: async () =>
      (await fromInFlightDashboard(queryClient, undefined, (dashboard) => dashboard.unread_notifications, isUnauthorized)) ??
      (await fetchUnreadNotifications()).unread_count,
    staleTime: 60 * 1000,
    retry: retryUnlessClientError,
  });
}

/**
 * Categorías del catálogo maestro (`GET /api/bff/categories`). Catálogo casi
 * estático: `staleTime` largo (30 min).
 *
 * @returns `UseQueryResult<CategoryResponse[], ProblemDetailError>`.
 */
export function useCategories() {
  return useQuery<CategoryResponse[], ProblemDetailError>({
    queryKey: categoryKeys.all,
    queryFn: fetchCategories,
    staleTime: 30 * 60 * 1000,
    retry: retryUnlessClientError,
  });
}

/**
 * Búsqueda en el catálogo maestro de productos (`GET /api/bff/products`).
 *
 * @param params - Filtro opcional por texto/código de barras y categoría.
 * @param options - `enabled` para pausar la consulta cuando la pestaña no está activa.
 * @returns `UseQueryResult<ProductResponse[], ProblemDetailError>`.
 */
export function useProducts(params: ProductSearchParams = {}, options: { enabled?: boolean } = {}) {
  const normalized: ProductSearchParams = {
    ...(params.q?.trim() ? { q: params.q.trim() } : {}),
    ...(params.category_id ? { category_id: params.category_id } : {}),
  };
  return useQuery<ProductResponse[], ProblemDetailError>({
    queryKey: productKeys.list(normalized),
    queryFn: () => fetchProducts(normalized),
    enabled: options.enabled ?? true,
    staleTime: 60 * 1000,
    retry: retryUnlessClientError,
  });
}
