import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StatusAnnouncerProvider } from "@/components/status-announcer";
import {
  BFF_PANTRY_ROUTES,
  type CategoryResponse,
  type FoodBatchResponse,
  type PantryResponse,
  type ProductResponse,
  type VisionAnalyzeResponse,
} from "@/features/pantry/api";
import { ScannerView } from "@/features/pantry/components/scanner-view";
import { computeScaledDimensions, stripDataUrlPrefix } from "@/features/pantry/image-compress";
import { useUiStore } from "@/stores/ui-store";
import { IDS, LOCATIONS, makeBatch } from "./helpers/pantry-fixtures";

const PANTRY = {
  id: IDS.pantry,
  name: "Casa Escáner",
  invite_code: "DESP-SCAN",
  created_at: "2026-01-01T00:00:00Z",
} as unknown as PantryResponse;

const CATEGORIES: CategoryResponse[] = [
  { id: "cccccccc-cccc-4ccc-8ccc-000000000001", name: "Lácteos y Huevos", icon: "dairy" },
  { id: "cccccccc-cccc-4ccc-8ccc-000000000002", name: "Frutas y Verduras", icon: "produce" },
];

const EXISTING_PRODUCT: ProductResponse = {
  id: IDS.milk,
  category_id: CATEGORIES[0]!.id,
  name: "Leche Entera 1L",
  barcode: "7501055300075",
  base_unit_code: "l",
  estimated_shelf_life_days: 7,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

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

function renderScanner() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <StatusAnnouncerProvider>{children}</StatusAnnouncerProvider>
    </QueryClientProvider>
  );
  return render(<ScannerView />, { wrapper });
}

beforeEach(() => {
  useUiStore.setState({
    activePantryId: IDS.pantry,
    connectionStatus: "online",
    continuousScanQueue: [],
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("image-compress helpers", () => {
  it("escala dimensiones respetando relación de aspecto sin agrandar imágenes pequeñas", () => {
    expect(computeScaledDimensions(2048, 1024, 1024)).toEqual({ width: 1024, height: 512 });
    expect(computeScaledDimensions(640, 480, 1024)).toEqual({ width: 640, height: 480 });
  });

  it("extrae base64 y mime_type de un data URL", () => {
    expect(stripDataUrlPrefix("data:image/png;base64,AAAA1234567890123456")).toEqual({
      image_base64: "AAAA1234567890123456",
      mime_type: "image/png",
    });
  });
});

describe("ScannerView + BatchReviewQueue (Etapa 3b)", () => {
  it("busca código manual (conocido y desconocido) y los encola para revisión", async () => {
    setupFetch({
      [`GET ${BFF_PANTRY_ROUTES.pantries}`]: () => json([PANTRY]),
      [`GET ${BFF_PANTRY_ROUTES.locations(IDS.pantry)}`]: () => json(LOCATIONS),
      [`GET ${BFF_PANTRY_ROUTES.categories}`]: () => json(CATEGORIES),
      [`GET ${BFF_PANTRY_ROUTES.products}`]: (_init, url) => {
        if (url?.includes("7501055300075")) return json([EXISTING_PRODUCT]);
        return json([]);
      },
    });

    renderScanner();
    const input = await screen.findByLabelText("Código de barras");

    fireEvent.change(input, { target: { value: "7501055300075" } });
    fireEvent.click(screen.getByRole("button", { name: /Buscar código/i }));

    await waitFor(() => {
      expect(screen.getByDisplayValue("Leche Entera 1L")).toBeInTheDocument();
    });
    expect(screen.getByText("En catálogo")).toBeInTheDocument();

    // Código desconocido crea borrador editable
    fireEvent.change(input, { target: { value: "999999999" } });
    fireEvent.click(screen.getByRole("button", { name: /Buscar código/i }));

    await waitFor(() => {
      expect(screen.getByDisplayValue("Producto 999999999")).toBeInTheDocument();
    });
    expect(screen.getByText("Producto nuevo")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Cola por confirmar \(2\)/i })).toBeInTheDocument();
  });

  it("analiza una foto con IA y guarda en lote creando productos nuevos + lotes con Idempotency-Key", async () => {
    const newProductId = "dddddddd-dddd-4ddd-8ddd-000000000099";
    const visionResponse: VisionAnalyzeResponse = {
      provider: "mock",
      model: "mock-vision-v1",
      items: [
        {
          name: "Leche Entera",
          category_guess: "Lácteos y Huevos",
          matched_category_id: CATEGORIES[0]!.id,
          matched_product_id: EXISTING_PRODUCT.id,
          matched_product_name: EXISTING_PRODUCT.name,
          quantity: "1",
          unit_code: "l",
          barcode: EXISTING_PRODUCT.barcode,
          expiration_date: "2027-01-10",
          estimated_shelf_life_days: 7,
          confidence: 0.94,
        },
        {
          name: "Plátanos frescos",
          category_guess: "Frutas y Verduras",
          matched_category_id: CATEGORIES[1]!.id,
          matched_product_id: null,
          matched_product_name: null,
          quantity: "1.5",
          unit_code: "kg",
          barcode: null,
          expiration_date: "2027-01-05",
          estimated_shelf_life_days: 5,
          confidence: 0.86,
        },
      ],
    };

    const createdProduct: ProductResponse = {
      id: newProductId,
      category_id: CATEGORIES[1]!.id,
      name: "Plátanos frescos",
      barcode: null,
      base_unit_code: "kg",
      estimated_shelf_life_days: 5,
    };

    const savedBatch: FoodBatchResponse = makeBatch({
      product_id: EXISTING_PRODUCT.id,
      product_name: EXISTING_PRODUCT.name,
    });

    const { calls } = setupFetch({
      [`GET ${BFF_PANTRY_ROUTES.pantries}`]: () => json([PANTRY]),
      [`GET ${BFF_PANTRY_ROUTES.locations(IDS.pantry)}`]: () => json(LOCATIONS),
      [`GET ${BFF_PANTRY_ROUTES.categories}`]: () => json(CATEGORIES),
      [`POST ${BFF_PANTRY_ROUTES.visionAnalyze}`]: () => json(visionResponse),
      [`POST ${BFF_PANTRY_ROUTES.products}`]: () => json(createdProduct, 201),
      [`POST ${BFF_PANTRY_ROUTES.batches(IDS.pantry)}`]: () => json(savedBatch, 201),
    });

    renderScanner();
    const fileInput = (await screen.findByLabelText(
      /Seleccionar o tomar foto para análisis con IA/i,
    )) as HTMLInputElement;

    const fakeImage = new File(["fake-png-bytes-1234567890"], "compra.png", {
      type: "image/png",
    });
    fireEvent.change(fileInput, { target: { files: [fakeImage] } });

    await waitFor(() => {
      expect(screen.getByDisplayValue("Leche Entera 1L")).toBeInTheDocument();
      expect(screen.getByDisplayValue("Plátanos frescos")).toBeInTheDocument();
    });

    expect(screen.getByText(/IA · 94%/i)).toBeInTheDocument();
    expect(screen.getByText(/IA · 86%/i)).toBeInTheDocument();

    // Producto nuevo permite ver y editar/añadir el código de barras antes de guardar
    const barcodeInput = screen.getByLabelText("Código de barras (opcional)");
    fireEvent.change(barcodeInput, { target: { value: "7509998887776" } });

    fireEvent.click(screen.getByRole("button", { name: /Guardar 2 productos en despensa/i }));

    await waitFor(() => {
      expect(screen.getAllByText(/2 productos guardados en tu despensa/i).length).toBeGreaterThan(0);
    });

    const productCalls = calls.filter((c) => c.method === "POST" && c.path === BFF_PANTRY_ROUTES.products);
    const batchCalls = calls.filter(
      (c) => c.method === "POST" && c.path === BFF_PANTRY_ROUTES.batches(IDS.pantry),
    );
    expect(productCalls).toHaveLength(1);
    expect(productCalls[0]?.key).toMatch(/^scan-prod-/);
    expect((productCalls[0]?.body as { barcode?: string | null })?.barcode).toBe("7509998887776");
    expect(batchCalls).toHaveLength(2);
    expect(batchCalls.every((c) => c.key?.startsWith("scan-batch-"))).toBe(true);
    expect(useUiStore.getState().continuousScanQueue).toHaveLength(0);
  });

  it("bloquea con aria-disabled el análisis IA y el guardado masivo sin conexión", async () => {
    useUiStore.setState({
      activePantryId: IDS.pantry,
      connectionStatus: "offline",
      continuousScanQueue: [
        {
          tempId: "offline-draft-1",
          barcode: null,
          productId: EXISTING_PRODUCT.id,
          productName: EXISTING_PRODUCT.name,
          quantity: 1,
          unitCode: "l",
          expirationDate: "2027-01-10",
          source: "ai",
        },
      ],
    });

    setupFetch({
      [`GET ${BFF_PANTRY_ROUTES.pantries}`]: () => json([PANTRY]),
      [`GET ${BFF_PANTRY_ROUTES.locations(IDS.pantry)}`]: () => json(LOCATIONS),
      [`GET ${BFF_PANTRY_ROUTES.categories}`]: () => json(CATEGORIES),
    });

    renderScanner();
    const aiBtn = await screen.findByRole("button", { name: /Analizar foto con IA/i });
    const saveBtn = screen.getByRole("button", { name: /Guardar 1 producto en despensa/i });
    expect(aiBtn).toHaveAttribute("aria-disabled", "true");
    expect(saveBtn).toHaveAttribute("aria-disabled", "true");
  });
});
