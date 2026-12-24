import type { NextRequest } from "next/server";
import { unwrap } from "@/lib/api/server-client";
import { handleAuthenticated } from "@/lib/bff/authenticated-route";
import { visionAnalyzeSchema } from "@/lib/pantry/schemas";

/**
 * `POST /api/bff/pantry/vision/analyze` → `200 VisionAnalyzeResponse`.
 * Valida defensa CSRF + payload base64 en el BFF y reenvía la petición
 * autenticada al endpoint multi-proveedor de visión en FastAPI.
 *
 * @param request - Petición JSON con `{ image_base64, mime_type }`.
 * @returns Candidatos detectados por el proveedor IA activo o error RFC 7807.
 */
export async function POST(request: NextRequest) {
  return handleAuthenticated(
    request,
    (client, { correlationId, body }) =>
      unwrap(client.POST("/api/v1/pantry/vision/analyze", { body }), correlationId),
    { mutation: true, body: visionAnalyzeSchema },
  );
}
