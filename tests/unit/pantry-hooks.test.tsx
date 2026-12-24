import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pantryKeys, type FoodBatchResponse, type PantryResponse } from "@/features/pantry/api";
import {
  CONSUME_MUTATION_KEY,
  useActivePantry,
  useBatches,
  useConsumeMutation,
  type ConsumeVariables,
} from "@/features/pantry/hooks";
import { isTransientError, networkProblem, PROBLEM_TYPES, ProblemDetailError, problemTypeUri } from "@/lib/api/problem";
import { useUiStore } from "@/stores/ui-store";
import { IDS, makeBatch } from "./helpers/pantry-fixtures";

type Handler = (init: RequestInit | undefined) => Response | Promise<Response>;

/** `fetch` por ruta; las rutas sin handler fallan como error de red. */
function routeFetch(routes: Record<string, Handler>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
    const handler = routes[path.split("?")[0]!];
    if (!handler) throw new TypeError(`Failed to fetch ${path}`);
    return handler(init);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
const problemResponse = (status: number, slug: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ type: problemTypeUri(slug), title: "x", status, detail: slug }), {
    status,
    headers: { "Content-Type": "application/problem+json", ...headers },
  });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

const CONSUME_PATH = `/api/bff/pantries/${IDS.pantry}/consume`;

const milk = (current = "2", extra: Partial<FoodBatchResponse> = {}) =>
  makeBatch({ id: "aaaaaaaa-aaaa-4aaa-8aaa-000000000001", current_quantity: current, ...extra });

const consumeVars = (quantity: string, extra: Partial<ConsumeVariables> = {}): ConsumeVariables => ({
  pantryId: IDS.pantry,
  input: { product_id: IDS.milk, quantity },
  clientMutationId: crypto.randomUUID(),
  ...extra,
});

const cachedQuantities = (queryClient: QueryClient) =>
  queryClient.getQueryData<FoodBatchResponse[]>(pantryKeys.batches(IDS.pantry))?.map((b) => b.current_quantity);

beforeEach(() => {
  useUiStore.setState({ activePantryId: null, connectionStatus: "online" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("isTransientError", () => {
  const p = (status: number, slug: string) => new ProblemDetailError({ type: problemTypeUri(slug), title: "x", status });
  it.each([
    [networkProblem(), true],
    [p(502, PROBLEM_TYPES.backendUnavailable), true],
    [p(503, "x"), true],
    [p(504, "x"), true],
    [p(500, "x"), true],
    [p(429, PROBLEM_TYPES.rateLimitExceeded), true],
    [p(409, PROBLEM_TYPES.idempotencyRequestInProgress), true],
    [p(401, PROBLEM_TYPES.invalidToken), true],
    [p(400, PROBLEM_TYPES.insufficientStock), false],
    [p(403, PROBLEM_TYPES.pantryAccessDenied), false],
    [p(422, PROBLEM_TYPES.idempotencyKeyReused), false],
    [p(400, PROBLEM_TYPES.invalidIdempotencyKey), false],
    [new Error("local"), true],
  ])("%o → %s", (error, expected) => {
    expect(isTransientError(error)).toBe(expected);
  });
});

describe("useConsumeMutation", () => {
  it("aplica el descuento optimista antes de la respuesta, envía Idempotency-Key y refresca al confirmar", async () => {
    const response = deferred<Response>();
    let sentKey: string | null = null;
    routeFetch({
      [CONSUME_PATH]: (init) => {
        sentKey = new Headers(init?.headers).get("Idempotency-Key");
        return response.promise;
      },
    });
    const { queryClient, wrapper } = setup();
    queryClient.setQueryData(pantryKeys.batches(IDS.pantry), [milk("2")]);
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useConsumeMutation(), { wrapper });
    const vars = consumeVars("0.5");

    act(() => result.current.mutate(vars));
    await waitFor(() => expect(cachedQuantities(queryClient)).toEqual(["1.5"]));
    expect(invalidate).not.toHaveBeenCalled();

    response.resolve(json({ product_id: IDS.milk, consumed_quantity: "0.5", batches: [] }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(sentKey).toBe(vars.clientMutationId);
    expect(result.current.data).toMatchObject({ consumed_quantity: "0.5" });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: pantryKeys.batches(IDS.pantry) });
  });

  it("conserva dataUpdatedAt en el optimista (no rejuvenece la caché)", async () => {
    routeFetch({ [CONSUME_PATH]: () => new Promise(() => undefined) });
    const { queryClient, wrapper } = setup();
    queryClient.setQueryData(pantryKeys.batches(IDS.pantry), [milk("2")], { updatedAt: 1_000 });
    const { result } = renderHook(() => useConsumeMutation(), { wrapper });

    act(() => result.current.mutate(consumeVars("0.5")));
    await waitFor(() => expect(cachedQuantities(queryClient)).toEqual(["1.5"]));
    expect(queryClient.getQueryState(pantryKeys.batches(IDS.pantry))?.dataUpdatedAt).toBe(1_000);
  });

  it("revierte el snapshot ante insufficient-stock o fallo de red si es el único consumo en vuelo", async () => {
    routeFetch({ [CONSUME_PATH]: () => problemResponse(400, PROBLEM_TYPES.insufficientStock) });
    const { queryClient, wrapper } = setup();
    queryClient.setQueryData(pantryKeys.batches(IDS.pantry), [milk("2")]);
    const { result } = renderHook(() => useConsumeMutation(), { wrapper });

    act(() => result.current.mutate(consumeVars("0.5")));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(cachedQuantities(queryClient)).toEqual(["2"]);
  });

  it("revierte el snapshot ante 503 sin encolar offline", async () => {
    routeFetch({ [CONSUME_PATH]: () => problemResponse(503, PROBLEM_TYPES.backendUnavailable) });
    const { queryClient, wrapper } = setup();
    queryClient.setQueryData(pantryKeys.batches(IDS.pantry), [milk("2")]);
    const { result } = renderHook(() => useConsumeMutation(), { wrapper });

    act(() => result.current.mutate(consumeVars("0.5")));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(cachedQuantities(queryClient)).toEqual(["2"]);
  });

  it("con dos consumos en vuelo no restaura el snapshot y el refetch lo hace el último", async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    const queue = [first, second];
    routeFetch({ [CONSUME_PATH]: () => queue.shift()!.promise });
    const { queryClient, wrapper } = setup();
    queryClient.setQueryData(pantryKeys.batches(IDS.pantry), [milk("2")]);
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const a = renderHook(() => useConsumeMutation(), { wrapper });
    const b = renderHook(() => useConsumeMutation(), { wrapper });

    act(() => a.result.current.mutate(consumeVars("0.5")));
    await waitFor(() => expect(cachedQuantities(queryClient)).toEqual(["1.5"]));
    act(() => b.result.current.mutate(consumeVars("0.5")));
    await waitFor(() => expect(cachedQuantities(queryClient)).toEqual(["1"]));
    expect(queryClient.isMutating({ mutationKey: CONSUME_MUTATION_KEY })).toBe(2);

    first.resolve(problemResponse(400, PROBLEM_TYPES.insufficientStock));
    await waitFor(() => expect(a.result.current.isError).toBe(true));
    // No se restaura (borraría el optimista de B) ni se refresca aún.
    expect(cachedQuantities(queryClient)).toEqual(["1"]);
    expect(invalidate).not.toHaveBeenCalled();

    second.resolve(json({ product_id: IDS.milk, consumed_quantity: "0.5", batches: [] }));
    await waitFor(() => expect(b.result.current.isSuccess).toBe(true));
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: pantryKeys.batches(IDS.pantry) });
  });
});

describe("useBatches", () => {
  it("envejece días y semáforo si la caché es de un día anterior", async () => {
    const { queryClient, wrapper } = setup();
    const threeDaysAgo = Date.now() - 3 * 86_400_000;
    queryClient.setQueryData(
      pantryKeys.batches(IDS.pantry),
      [milk("2", { dias_para_vencer: 5, semaforo: "PRECAUCIÓN" })],
      { updatedAt: threeDaysAgo },
    );
    queryClient.setQueryDefaults(pantryKeys.batches(IDS.pantry), { staleTime: Infinity });

    const { result } = renderHook(() => useBatches(IDS.pantry), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data![0]).toMatchObject({ dias_para_vencer: 2, semaforo: "CRÍTICO" });
    // La caché no se muta.
    expect(queryClient.getQueryData<FoodBatchResponse[]>(pantryKeys.batches(IDS.pantry))![0]!.dias_para_vencer).toBe(5);
  });
});

describe("useActivePantry", () => {
  const pantry = (id: string, name: string) => ({ id, name }) as unknown as PantryResponse;
  const A = "aaaaaaaa-0000-4000-8000-00000000000a";
  const B = "aaaaaaaa-0000-4000-8000-00000000000b";

  it("usa el ID guardado si sigue entre los hogares del usuario", async () => {
    routeFetch({ "/api/bff/pantries": () => json([pantry(A, "Casa"), pantry(B, "Playa")]) });
    useUiStore.setState({ activePantryId: B });
    const { wrapper } = setup();
    const { result } = renderHook(() => useActivePantry(), { wrapper });
    await waitFor(() => expect(result.current.pantry?.id).toBe(B));
  });

  it("si el ID guardado no está (otro usuario, membresía revocada) cae al primero y lo persiste", async () => {
    routeFetch({ "/api/bff/pantries": () => json([pantry(A, "Casa"), pantry(B, "Playa")]) });
    useUiStore.setState({ activePantryId: "ffffffff-0000-4000-8000-000000000000" });
    const { wrapper } = setup();
    const { result } = renderHook(() => useActivePantry(), { wrapper });
    await waitFor(() => expect(result.current.pantry?.id).toBe(A));
    await waitFor(() => expect(useUiStore.getState().activePantryId).toBe(A));
  });

  it("sin hogares deja activePantryId en null", async () => {
    routeFetch({ "/api/bff/pantries": () => json([]) });
    useUiStore.setState({ activePantryId: A });
    const { wrapper } = setup();
    const { result } = renderHook(() => useActivePantry(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.pantry).toBeNull();
    await waitFor(() => expect(useUiStore.getState().activePantryId).toBeNull());
  });
});
