// @vitest-environment node
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCookieJarState, nextHeadersMock } from "./helpers/next-headers-mock";

const jar = vi.hoisted(() => {
  const state = {
    values: new Map<string, string>(),
    sets: [] as { name: string; value: string; options: Record<string, unknown> }[],
    requestHeaders: new Headers(),
    reset(initial: Record<string, string> = {}) {
      state.values = new Map(Object.entries(initial));
      state.sets = [];
      state.requestHeaders = new Headers();
    },
  };
  return state;
});
vi.mock("next/headers", () => nextHeadersMock(jar as ReturnType<typeof createCookieJarState>));

const visionRoute = await import("@/app/api/bff/pantry/vision/analyze/route");

const APP = "http://localhost:3000";
const ACCESS = "despensa_access_token";
const REFRESH = "despensa_refresh_token";
const ERR = "https://despensa.api/errors/";

const VALID_BODY = {
  image_base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  mime_type: "image/png",
};

const VISION_RESPONSE = {
  provider: "mock",
  model: "mock-vision-v1",
  items: [
    {
      name: "Leche Entera",
      category_guess: "Lácteos y Huevos",
      matched_category_id: "11111111-1111-4111-8111-111111111111",
      matched_product_id: null,
      matched_product_name: null,
      quantity: "1",
      unit_code: "l",
      barcode: "7501055300075",
      expiration_date: null,
      estimated_shelf_life_days: 7,
      confidence: 0.92,
    },
  ],
};

function req(init: { headers?: Record<string, string>; body?: unknown } = {}) {
  const headers = new Headers({
    origin: APP,
    "content-type": "application/json",
    ...(init.headers ?? {}),
  });
  return new NextRequest(`${APP}/api/bff/pantry/vision/analyze`, {
    method: "POST",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

describe("BFF POST /api/bff/pantry/vision/analyze", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    jar.reset({ [ACCESS]: "at-valid", [REFRESH]: "rt-valid" });
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("bloquea origen cruzado con 403 forbidden-origin sin llamar a FastAPI", async () => {
    const res = await visionRoute.POST(
      req({ headers: { origin: "https://evil.example" }, body: VALID_BODY }),
    );
    expect(res.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rechaza payloads inválidos con 400 invalid-request antes de llamar a FastAPI", async () => {
    const res = await visionRoute.POST(
      req({ body: { image_base64: "short", mime_type: "image/gif" } }),
    );
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reenvía Bearer + body validado y devuelve 200 VisionAnalyzeResponse", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(VISION_RESPONSE), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const res = await visionRoute.POST(req({ body: VALID_BODY }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const data = (await res.json()) as typeof VISION_RESPONSE;
    expect(data.provider).toBe("mock");
    expect(data.items).toHaveLength(1);

    const [upstream] = fetchMock.mock.calls[0] as [Request];
    expect(new URL(upstream.url).pathname).toBe("/api/v1/pantry/vision/analyze");
    expect(upstream.headers.get("authorization")).toBe("Bearer at-valid");
  });

  it("propaga 429 rate-limit-exceeded con Retry-After y 502 vision-provider-unavailable", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          type: `${ERR}rate-limit-exceeded`,
          title: "Too Many Requests",
          status: 429,
          detail: "Demasiadas peticiones de análisis.",
        }),
        {
          status: 429,
          headers: {
            "Content-Type": "application/problem+json",
            "Retry-After": "45",
          },
        },
      ),
    );

    const res429 = await visionRoute.POST(req({ body: VALID_BODY }));
    expect(res429.status).toBe(429);
    expect(res429.headers.get("retry-after")).toBe("45");

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          type: `${ERR}vision-provider-unavailable`,
          title: "Bad Gateway",
          status: 502,
          detail: "Error de red con el proveedor IA.",
        }),
        {
          status: 502,
          headers: { "Content-Type": "application/problem+json" },
        },
      ),
    );

    const res502 = await visionRoute.POST(req({ body: VALID_BODY }));
    expect(res502.status).toBe(502);
    const problemBody = (await res502.json()) as { type: string };
    expect(problemBody.type).toContain("vision-provider-unavailable");
  });
});
