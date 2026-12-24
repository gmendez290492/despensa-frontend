import { expect, test, type Page } from "@playwright/test";
import { backendIsUp, BACKEND_API_URL, QA_PASSWORD, uniqueEmail } from "./support/seed";

/**
 * Smoke test en navegador (Puerta de calidad #5: `pnpm test:smoke`).
 *
 * - Bloque 1 (sin backend; corre siempre en CI y en local): verifica que las
 *   rutas protegidas redirijan a `/login`, que las páginas públicas y `/offline`
 *   rendericen sin errores de consola/runtime ni 5xx, y que el manifest PWA
 *   responda 200.
 * - Bloque 2 (con backend local activo): recorre el flujo completo de usuario
 *   (registro → crear hogar → `/agregar` producto y lote → `/despensa` →
 *   panel `/` → consumo → cierre de sesión) verificando 0 `pageerror`, 0
 *   `console.error` y 0 respuestas 5xx.
 */

function attachRuntimeWatchers(page: Page) {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const serverErrors: string[] = [];

  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    // Ignora el 401 esperado del navegador al invalidar sesión en la transición de logout.
    if (text.includes("status of 401")) return;
    consoleErrors.push(text);
  });
  page.on("response", (response) => {
    if (response.status() >= 500) {
      serverErrors.push(`${response.status()} ${response.url()}`);
    }
  });

  return {
    assertClean() {
      expect(pageErrors, "Errores no capturados (pageerror)").toEqual([]);
      expect(consoleErrors, "Errores en console.error").toEqual([]);
      expect(serverErrors, "Respuestas HTTP 5xx").toEqual([]);
    },
  };
}

test("smoke público: rutas protegidas redirigen a /login, páginas públicas cargan limpias y manifest PWA válido", async ({
  page,
  request,
}) => {
  const watcher = attachRuntimeWatchers(page);

  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await expect(
    page.getByRole("heading", { name: /Bienvenido de vuelta a tu despensa/i }),
  ).toBeVisible();

  for (const protectedPath of ["/despensa", "/agregar", "/agregar/escaner"]) {
    await page.goto(protectedPath);
    await expect(page).toHaveURL(new RegExp(`/login\\?next=${encodeURIComponent(protectedPath)}$`));
  }

  await page.goto("/registro");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  await page.goto("/recuperar-contrasena");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  await page.goto("/offline");
  await expect(page.getByRole("heading", { name: /Sin conexión/i })).toBeVisible();

  await page.goto("/offline?motivo=limite&next=%2F");
  await expect(page.getByRole("heading", { name: /Demasiados intentos/i })).toBeVisible();

  const manifestResponse = await request.get("/manifest.webmanifest");
  expect(manifestResponse.ok()).toBe(true);
  const manifest = (await manifestResponse.json()) as { name?: string; start_url?: string };
  expect(manifest.name).toBeTruthy();

  watcher.assertClean();
});

test("smoke full-stack: registro → hogar → /agregar producto y lote → /despensa → consumo → logout", async ({
  page,
}, testInfo) => {
  test.skip(!(await backendIsUp()), `Backend no disponible en ${BACKEND_API_URL}`);
  const watcher = attachRuntimeWatchers(page);

  const email = uniqueEmail(`smoke-${testInfo.project.name}`);
  const productName = `Manzana Smoke ${Date.now().toString().slice(-5)}`;

  // 1. Registro y redirección al onboarding
  await page.goto("/registro");
  await page.getByLabel(/Nombre completo/i).fill("Smoke QA");
  await page.getByLabel(/Correo electrónico/i).fill(email);
  await page.getByLabel(/^Contraseña$/i).fill(QA_PASSWORD);
  const confirmField = page.getByLabel(/Confirmar contraseña/i);
  if ((await confirmField.count()) > 0) {
    await confirmField.fill(QA_PASSWORD);
  }
  await page.getByRole("button", { name: /Crear cuenta/i }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: /Empieza tu despensa/i })).toBeVisible();

  // 2. Crear hogar y ver panel
  await page.getByLabel(/Nombre del hogar/i).fill("Casa Smoke");
  await page.getByRole("button", { name: /Crear hogar/i }).click();
  await expect(page.getByRole("heading", { name: "Ubicaciones" })).toBeVisible();

  // 3. Etapa 3a: /agregar → producto nuevo → lote y caducidad → éxito
  await page.getByRole("link", { name: /Agregar producto/i }).click();
  await expect(page).toHaveURL(/\/agregar$/);
  await page.getByRole("button", { name: /Producto fresco o manual/i }).click();
  await page.getByLabel("Nuevo producto").click();
  await page.getByLabel("Nombre del producto").fill(productName);
  await page.getByLabel("Kilogramos (kg)").click();
  await page.getByLabel("Vida útil estimada (días)").fill("5");
  await page.getByRole("button", { name: /Crear producto y continuar/i }).click();

  await expect(page.getByRole("heading", { name: "Configurar lote y caducidad" })).toBeVisible();
  await page.getByLabel("Cantidad").fill("2");
  await page.getByRole("button", { name: "+7 días" }).click();
  await page.getByRole("button", { name: "Guardar en despensa" }).click();

  await expect(page.getByRole("heading", { name: "Producto guardado con éxito" })).toBeVisible();
  await expect(page.getByText(productName, { exact: true })).toBeVisible();

  // 3b. Etapa 3b: /agregar/escaner → análisis de foto IA (mock) → guardar en lote
  await page.goto("/agregar/escaner");
  await expect(page.getByRole("heading", { name: "Escáner y cámara con IA" })).toBeVisible();
  const tinyPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  await page
    .getByLabel(/Seleccionar o tomar foto para análisis con IA/i)
    .setInputFiles({ name: "compra-smoke.png", mimeType: "image/png", buffer: tinyPng });
  await expect(page.getByRole("heading", { name: /Cola por confirmar \([1-9]\d*\)/i })).toBeVisible();
  await page.getByRole("button", { name: /Guardar \d+ productos? en despensa/i }).click();
  await expect(page.getByText(/productos? guardados? en tu despensa/i).first()).toBeVisible();

  // 4. Ver en /despensa y consumir parte del lote
  await page.getByRole("link", { name: /Ver despensa/i }).click();
  await expect(page).toHaveURL(/\/despensa$/);
  await expect(page.getByRole("heading", { name: productName })).toBeVisible();

  await page.getByRole("button", { name: new RegExp(`Consumir ${productName}`, "i") }).click();
  const consumeDialog = page.getByRole("dialog", { name: "Registrar consumo" });
  await expect(consumeDialog).toBeVisible();
  await consumeDialog.getByLabel(/^Cantidad/i).fill("0,5");
  await consumeDialog.getByRole("button", { name: "Registrar consumo" }).click();
  await expect(consumeDialog).not.toBeVisible();
  await expect(page.getByText("1,5 kg", { exact: true })).toBeVisible();

  // 5. Cierre de sesión directo
  await page.getByRole("button", { name: /Cerrar sesión/i }).click();
  await expect(page).toHaveURL(/\/login$/);

  watcher.assertClean();
});
