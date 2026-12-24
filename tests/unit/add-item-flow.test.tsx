import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StatusAnnouncerProvider } from "@/components/status-announcer";
import {
  BFF_PANTRY_ROUTES,
  type CategoryResponse,
  type FoodBatchResponse,
  type LocationResponse,
  type PantryResponse,
  type ProductResponse,
} from "@/features/pantry/api";
import { addCalendarDays } from "@/features/pantry/components/add-batch-step";
import { AddItemFlow } from "@/features/pantry/components/add-item-flow";
import { PROBLEM_TYPES, problemTypeUri } from "@/lib/api/problem";
import { useUiStore } from "@/stores/ui-store";
import { IDS, LOCATIONS, makeBatch } from "./helpers/pantry-fixtures";

const PANTRY = {
  id: IDS.pantry,
  name: "Casa QA",
  invite_code: "DESP-1234",
  created_at: "2026-01-01T00:00:00Z",
} as unknown as PantryResponse;

const CATEGORIES: CategoryResponse[] = [
  { id: "cccccccc-cccc-4ccc-8ccc-000000000001", name: "Lácteos", icon: "milk" },
  { id: "cccccccc-cccc-4ccc-8ccc-000000000002", name: "Frutas y Verduras", icon: "produce" },
];

const EXISTING_PRODUCT: ProductResponse = {
  id: IDS.milk,
  category_id: CATEGORIES[0]!.id,
  name: "Leche Entera",
  barcode: "7501000123456",
  base_unit_code: "l",
  estimated_shelf_life_days: 7,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const problem = (status: number, slug: string, detail = slug) =>
  new Response(JSON.stringify({ type: problemTypeUri(slug), title: slug, status, detail }), {
    status,
    headers: { "Content-Type": "application/problem+json" },
  });

type RouteHandler = (init?: RequestInit, url?: string) => Response | Promise<Response>;

function setupFetch(routes: Record<string, RouteHandler>) {
  const calls: { method: string; path: string; key: string | null; body: unknown }[] = [];
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = raw.split("?")[0]!;
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({
      method,
      path,
      key: new Headers(init?.headers).get("Idempotency-Key"),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    const handler = routes[`${method} ${path}`] ?? routes[path];
    if (!handler) throw new TypeError(`No handler for ${method} ${raw}`);
    return handler(init, raw);
  });
  vi.stubGlobal("fetch", mock);
  return { calls, mock };
}

function renderFlow() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <StatusAnnouncerProvider>{children}</StatusAnnouncerProvider>
    </QueryClientProvider>
  );
  render(<AddItemFlow />, { wrapper });
  return { queryClient };
}

beforeEach(() => {
  useUiStore.setState({ activePantryId: null, connectionStatus: "online" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("addCalendarDays", () => {
  it("suma días respetando cambio de mes y año", () => {
    expect(addCalendarDays("2026-12-28", 7)).toBe("2027-01-04");
    expect(addCalendarDays("2026-03-20", 14)).toBe("2026-04-03");
  });
});

describe("AddItemFlow (Etapa 3a — alta manual de productos y lotes)", () => {
  it("flujo completo desde catálogo: Hub → elegir producto → configurar lote → confirmación", async () => {
    const savedBatch: FoodBatchResponse = makeBatch({
      product_id: EXISTING_PRODUCT.id,
      product_name: EXISTING_PRODUCT.name,
      unit_code: "l",
      initial_quantity: "2.5",
      current_quantity: "2.5",
      dias_para_vencer: 14,
      semaforo: "ÓPTIMO",
    });

    const { calls } = setupFetch({
      [`GET ${BFF_PANTRY_ROUTES.pantries}`]: () => json([PANTRY]),
      [`GET ${BFF_PANTRY_ROUTES.locations(IDS.pantry)}`]: () => json(LOCATIONS),
      [`GET ${BFF_PANTRY_ROUTES.categories}`]: () => json(CATEGORIES),
      [`GET ${BFF_PANTRY_ROUTES.products}`]: () => json([EXISTING_PRODUCT]),
      [`POST ${BFF_PANTRY_ROUTES.batches(IDS.pantry)}`]: () => json(savedBatch, 201),
    });

    renderFlow();

    // Paso 1: Hub
    const manualBtn = await screen.findByRole("button", { name: /Producto fresco o manual/i });
    fireEvent.click(manualBtn);

    // Paso 2: Catálogo
    const productOption = await screen.findByRole("button", { name: /Leche Entera/i });
    fireEvent.click(productOption);

    // Paso 3: Lote y caducidad
    expect(await screen.findByRole("heading", { name: "Configurar lote y caducidad" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Cantidad"), { target: { value: "2,5" } });
    fireEvent.click(screen.getByRole("button", { name: "+14 días" }));
    fireEvent.click(screen.getByRole("button", { name: "Guardar en despensa" }));

    // Paso 4: Éxito
    expect(await screen.findByRole("heading", { name: "Producto guardado con éxito" })).toBeInTheDocument();
    expect(screen.getByText("Leche Entera")).toBeInTheDocument();
    expect(screen.getByText("2,5 l")).toBeInTheDocument();

    const batchPost = calls.find((c) => c.method === "POST" && c.path === BFF_PANTRY_ROUTES.batches(IDS.pantry));
    expect(batchPost?.key).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    expect(batchPost?.body).toMatchObject({
      location_id: LOCATIONS[0]!.id,
      product_id: EXISTING_PRODUCT.id,
      unit_code: "l",
      quantity: "2.5",
    });

    // "Agregar otro producto" vuelve al Hub
    fireEvent.click(screen.getByRole("button", { name: "Agregar otro producto" }));
    expect(await screen.findByRole("heading", { name: "¿Cómo quieres agregar a tu despensa?" })).toBeInTheDocument();
  });

  it("flujo creando un producto nuevo con radios de unidad y avanzando al lote", async () => {
    const createdProduct: ProductResponse = {
      id: "99999999-9999-4999-8999-000000000001",
      category_id: CATEGORIES[1]!.id,
      name: "Aguacate Hass",
      barcode: null,
      base_unit_code: "kg",
      estimated_shelf_life_days: 5,
    };

    const { calls } = setupFetch({
      [`GET ${BFF_PANTRY_ROUTES.pantries}`]: () => json([PANTRY]),
      [`GET ${BFF_PANTRY_ROUTES.locations(IDS.pantry)}`]: () => json(LOCATIONS),
      [`GET ${BFF_PANTRY_ROUTES.categories}`]: () => json(CATEGORIES),
      [`GET ${BFF_PANTRY_ROUTES.products}`]: () => json([]),
      [`POST ${BFF_PANTRY_ROUTES.products}`]: () => json(createdProduct, 201),
    });

    renderFlow();

    fireEvent.click(await screen.findByRole("button", { name: /Producto fresco o manual/i }));
    fireEvent.click(screen.getByLabelText("Nuevo producto"));

    fireEvent.change(await screen.findByLabelText("Categoría"), { target: { value: CATEGORIES[1]!.id } });
    fireEvent.change(screen.getByLabelText("Nombre del producto"), { target: { value: "Aguacate Hass" } });
    fireEvent.click(screen.getByLabelText("Kilogramos (kg)"));
    fireEvent.change(screen.getByLabelText("Vida útil estimada (días)"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Crear producto y continuar" }));

    expect(await screen.findByRole("heading", { name: "Configurar lote y caducidad" })).toBeInTheDocument();
    expect(screen.getByLabelText("Unidad")).toHaveValue("kg");

    const prodPost = calls.find((c) => c.method === "POST" && c.path === BFF_PANTRY_ROUTES.products);
    expect(prodPost?.key).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    expect(prodPost?.body).toMatchObject({
      category_id: CATEGORIES[1]!.id,
      name: "Aguacate Hass",
      base_unit_code: "kg",
      estimated_shelf_life_days: 5,
      barcode: null,
    });
  });

  it("permite crear una ubicación rápida desde el paso de lote y la selecciona", async () => {
    const newLocation: LocationResponse = {
      id: "88888888-8888-4888-8888-000000000002",
      pantry_id: IDS.pantry,
      name: "Congelador",
      description: "Cajón inferior",
      created_at: "2026-01-01T00:00:00Z",
    };
    const currentLocations = [...LOCATIONS];

    setupFetch({
      [`GET ${BFF_PANTRY_ROUTES.pantries}`]: () => json([PANTRY]),
      [`GET ${BFF_PANTRY_ROUTES.locations(IDS.pantry)}`]: () => json(currentLocations),
      [`GET ${BFF_PANTRY_ROUTES.categories}`]: () => json(CATEGORIES),
      [`GET ${BFF_PANTRY_ROUTES.products}`]: () => json([EXISTING_PRODUCT]),
      [`POST ${BFF_PANTRY_ROUTES.locations(IDS.pantry)}`]: () => {
        currentLocations.push(newLocation);
        return json(newLocation, 201);
      },
    });

    renderFlow();
    fireEvent.click(await screen.findByRole("button", { name: /Producto fresco o manual/i }));
    fireEvent.click(await screen.findByRole("button", { name: /Leche Entera/i }));

    fireEvent.click(await screen.findByRole("button", { name: "+ Nueva ubicación" }));
    fireEvent.change(screen.getByLabelText("Nombre"), { target: { value: "Congelador" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar ubicación" }));

    await waitFor(() => expect(screen.getByLabelText("Ubicación en tu despensa")).toHaveValue(newLocation.id));
  });

  it("bloquea el envío sin conexión con aria-disabled y muestra 409 idempotency-request-in-progress con la misma clave", async () => {
    const { calls } = setupFetch({
      [`GET ${BFF_PANTRY_ROUTES.pantries}`]: () => json([PANTRY]),
      [`GET ${BFF_PANTRY_ROUTES.locations(IDS.pantry)}`]: () => json(LOCATIONS),
      [`GET ${BFF_PANTRY_ROUTES.categories}`]: () => json(CATEGORIES),
      [`GET ${BFF_PANTRY_ROUTES.products}`]: () => json([EXISTING_PRODUCT]),
      [`POST ${BFF_PANTRY_ROUTES.batches(IDS.pantry)}`]: () =>
        problem(409, PROBLEM_TYPES.idempotencyRequestInProgress),
    });

    renderFlow();
    fireEvent.click(await screen.findByRole("button", { name: /Producto fresco o manual/i }));
    fireEvent.click(await screen.findByRole("button", { name: /Leche Entera/i }));
    await screen.findByRole("heading", { name: "Configurar lote y caducidad" });

    // Sin conexión: aria-disabled y no envía
    act(() => useUiStore.setState({ connectionStatus: "offline" }));
    const submitBtn = screen.getByRole("button", { name: "Guardar en despensa" });
    expect(submitBtn).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(submitBtn);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);

    // Con conexión: 409 conserva la misma clave en el reintento
    act(() => useUiStore.setState({ connectionStatus: "online" }));
    fireEvent.click(submitBtn);
    expect(await screen.findByText(/aún se está procesando/)).toBeInTheDocument();
    fireEvent.click(submitBtn);
    await waitFor(() => expect(calls.filter((c) => c.method === "POST")).toHaveLength(2));
    const [first, second] = calls.filter((c) => c.method === "POST");
    expect(second!.key).toBe(first!.key);
  });
});
