/**
 * Hooks del dominio `pantry` (Capa 2: TanStack Query v5 online-first).
 * Reexporta queries, dashboard agregado y mutaciones desde `hooks/`.
 */

export {
  CONSUME_MUTATION_KEY,
  DASHBOARD_STALE_TIME_MS,
  DASHBOARD_UNSUPPORTED_TTL_MS,
  usePantryDashboard,
} from "@/features/pantry/hooks/dashboard";

export {
  useActivePantry,
  useBatches,
  useCategories,
  useLocations,
  usePantries,
  useProducts,
  useUnreadNotificationsCount,
  type ActivePantryState,
} from "@/features/pantry/hooks/queries";

export {
  isIdempotencyInProgressError,
  useActionMutationId,
  useAnalyzeImageMutation,
  useConsumeMutation,
  useCreateBatchMutation,
  useCreateLocationMutation,
  useCreatePantryMutation,
  useCreateProductMutation,
  useJoinPantryMutation,
  type ActionMutationId,
  type ConsumeVariables,
  type CreateBatchVariables,
  type CreateLocationVariables,
  type IdempotentVariables,
} from "@/features/pantry/hooks/mutations";
