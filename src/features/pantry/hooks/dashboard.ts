"use client";

import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { isProblemDetailError, type ProblemDetailError } from "@/lib/api/problem";
import { useUiStore } from "@/stores/ui-store";
import {
  fetchPantries,
  fetchPantryDashboard,
  pantryKeys,
  type FoodBatchResponse,
  type LocationResponse,
  type PantryDashboardResponse,
  type PantryResponse,
} from "@/features/pantry/api";
import type { ConsumeVariables } from "@/features/pantry/hooks/mutations";

/** `mutationKey` de `useConsumeMutation` (compartida con el dashboard para evitar pisar optimistas). */
export const CONSUME_MUTATION_KEY = [...pantryKeys.all, "consume"] as const;

/** Reintenta hasta 2 veces solo en errores de red o 5xx (nunca en 4xx). */
export const retryUnlessClientError = (failureCount: number, error: ProblemDetailError) =>
  (error.status >= 500 || error.status === 0) && failureCount < 2;

/** `staleTime` del dashboard: el de los lotes, el dato más volátil del panel. */
export const DASHBOARD_STALE_TIME_MS = 30 * 1000;

/**
 * Tras un `404` del dashboard (backend sin el endpoint), tiempo durante el que
 * se usan directamente las llamadas sueltas antes de volver a probarlo.
 */
export const DASHBOARD_UNSUPPORTED_TTL_MS = 15 * 60 * 1000;

const dashboardUnsupportedAt = new WeakMap<QueryClient, number>();
const dashboardsInFlight = new WeakMap<QueryClient, Map<string, Promise<PantryDashboardResponse | null>>>();

function isDashboardUnsupported(queryClient: QueryClient): boolean {
  const at = dashboardUnsupportedAt.get(queryClient);
  return at !== undefined && Date.now() - at < DASHBOARD_UNSUPPORTED_TTL_MS;
}

/** `true` si el error es `401 Unauthorized`. */
export const isUnauthorized = (error: unknown) => isProblemDetailError(error) && error.status === 401;

/** `401`/`403` del dashboard valen para las rutas sueltas del mismo hogar: no se repiten. */
export const isPantryScopedFinal = (error: unknown) =>
  isProblemDetailError(error) && (error.status === 401 || error.status === 403);

/**
 * Si hay un dashboard en vuelo (del hogar dado o, sin `pantryId`, de
 * cualquiera), espera su respuesta y extrae una parte.
 *
 * @param queryClient - Cliente de TanStack Query.
 * @param pantryId - Hogar concreto o `undefined` para cualquiera.
 * @param pick - Selector de la parte deseada.
 * @param propagate - Predicado de errores que se propagan sin repetir el GET suelto.
 * @returns La parte, o `undefined` si no hay dashboard en vuelo, respondió
 *   `404` o falló con un error que no se propaga (la query pide su endpoint).
 */
export async function fromInFlightDashboard<T>(
  queryClient: QueryClient,
  pantryId: string | undefined,
  pick: (dashboard: PantryDashboardResponse) => T,
  propagate: (error: unknown) => boolean,
): Promise<T | undefined> {
  const inFlight = dashboardsInFlight.get(queryClient);
  const pending = pantryId === undefined ? inFlight?.values().next().value : inFlight?.get(pantryId);
  if (!pending) return undefined;
  try {
    const dashboard = await pending;
    return dashboard ? pick(dashboard) : undefined;
  } catch (error) {
    if (propagate(error)) throw error;
    return undefined;
  }
}

interface SeedSnapshot {
  dataUpdatedAt: number;
  isInvalidated: boolean;
}

function seedSnapshot(queryClient: QueryClient, queryKey: readonly unknown[]): SeedSnapshot {
  const state = queryClient.getQueryState(queryKey);
  return { dataUpdatedAt: state?.dataUpdatedAt ?? 0, isInvalidated: state?.isInvalidated ?? false };
}

function untouchedSince(queryClient: QueryClient, queryKey: readonly unknown[], before: SeedSnapshot): boolean {
  const state = queryClient.getQueryState(queryKey);
  if (!state) return true;
  if (state.fetchStatus === "fetching") return false;
  return state.dataUpdatedAt === before.dataUpdatedAt && (before.isInvalidated || !state.isInvalidated);
}

function hasConsumeActivity(queryClient: QueryClient, pantryId: string, since: number): boolean {
  return queryClient
    .getMutationCache()
    .findAll({ mutationKey: CONSUME_MUTATION_KEY })
    .some((mutation) => {
      const variables = mutation.state.variables as Partial<ConsumeVariables> | undefined;
      if (variables?.pantryId !== pantryId) return false;
      return mutation.state.status === "pending" || mutation.state.submittedAt >= since;
    });
}

async function loadPantryDashboard(
  queryClient: QueryClient,
  pantryId: string,
): Promise<PantryDashboardResponse | null> {
  if (isDashboardUnsupported(queryClient)) return null;
  const keys = {
    batches: pantryKeys.batches(pantryId),
    locations: pantryKeys.locations(pantryId),
    unread: pantryKeys.unreadNotifications(),
    list: pantryKeys.list(),
  };
  const startedAt = Date.now();
  const before = {
    batches: seedSnapshot(queryClient, keys.batches),
    locations: seedSnapshot(queryClient, keys.locations),
    unread: seedSnapshot(queryClient, keys.unread),
    list: seedSnapshot(queryClient, keys.list),
  };
  const consumeBusyAtStart = hasConsumeActivity(queryClient, pantryId, Number.POSITIVE_INFINITY);

  const run = async (): Promise<PantryDashboardResponse | null> => {
    let response: PantryDashboardResponse;
    try {
      response = await fetchPantryDashboard(pantryId);
    } catch (error) {
      if (isProblemDetailError(error) && error.status === 404) {
        dashboardUnsupportedAt.set(queryClient, Date.now());
        return null;
      }
      throw error;
    }
    const updatedAt = Date.now();
    if (
      !consumeBusyAtStart &&
      !hasConsumeActivity(queryClient, pantryId, startedAt) &&
      untouchedSince(queryClient, keys.batches, before.batches)
    ) {
      queryClient.setQueryData<FoodBatchResponse[]>(keys.batches, response.batches, { updatedAt });
    }
    if (untouchedSince(queryClient, keys.locations, before.locations)) {
      queryClient.setQueryData<LocationResponse[]>(keys.locations, response.locations, { updatedAt });
    }
    if (untouchedSince(queryClient, keys.unread, before.unread)) {
      queryClient.setQueryData<number>(keys.unread, response.unread_notifications, { updatedAt });
    }
    if (untouchedSince(queryClient, keys.list, before.list)) {
      queryClient.setQueryData<PantryResponse[]>(keys.list, response.pantries, { updatedAt });
    }
    return response;
  };

  let inFlight = dashboardsInFlight.get(queryClient);
  if (!inFlight) {
    inFlight = new Map();
    dashboardsInFlight.set(queryClient, inFlight);
  }
  const promise = run();
  inFlight.set(pantryId, promise);
  try {
    return await promise;
  } finally {
    if (inFlight.get(pantryId) === promise) inFlight.delete(pantryId);
  }
}

function pantryDashboardQueryOptions(queryClient: QueryClient, pantryId: string) {
  return {
    queryKey: pantryKeys.dashboard(pantryId),
    queryFn: () => loadPantryDashboard(queryClient, pantryId),
    staleTime: (query: { state: { data: PantryDashboardResponse | null | undefined } }) =>
      query.state.data === null ? DASHBOARD_UNSUPPORTED_TTL_MS : DASHBOARD_STALE_TIME_MS,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: retryUnlessClientError,
  };
}

/**
 * Lista de hogares: vía el dashboard del hogar guardado si lo hay; si no,
 * `GET /pantries`.
 *
 * @param queryClient - Cliente de TanStack Query.
 * @returns Hogares del usuario.
 */
export async function loadPantries(queryClient: QueryClient): Promise<PantryResponse[]> {
  const storedId = useUiStore.getState().activePantryId;
  if (storedId && !isDashboardUnsupported(queryClient)) {
    try {
      const dashboard = await queryClient.fetchQuery<PantryDashboardResponse | null, ProblemDetailError>({
        ...pantryDashboardQueryOptions(queryClient, storedId),
        staleTime: 0,
        retry: false,
      });
      if (dashboard) return dashboard.pantries;
    } catch (error) {
      if (isUnauthorized(error)) throw error;
    }
  }
  return fetchPantries();
}

/**
 * Carga agregada del panel (`GET /api/bff/pantries/{id}/dashboard`): hogares,
 * ubicaciones, lotes FEFO y alertas sin leer en **una** petición.
 *
 * No leas los datos de aquí: la respuesta siembra las claves de `usePantries`,
 * `useLocations`, `useBatches` y `useUnreadNotificationsCount`, que siguen
 * siendo la fuente de la UI. Llámalo en el componente **antes** que esas
 * queries.
 *
 * @param pantryId - Hogar activo (`null` desactiva la query).
 * @returns `UseQueryResult<PantryDashboardResponse | null, ProblemDetailError>`.
 */
export function usePantryDashboard(pantryId: string | null) {
  const queryClient = useQueryClient();
  return useQuery<PantryDashboardResponse | null, ProblemDetailError>({
    ...pantryDashboardQueryOptions(queryClient, pantryId ?? "none"),
    enabled: pantryId !== null,
  });
}
