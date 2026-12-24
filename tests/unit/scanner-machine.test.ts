import { describe, expect, it } from "vitest";
import { createActor } from "xstate";
import {
  DEFAULT_BARCODE_COOLDOWN_MS,
  scannerMachine,
} from "@/features/pantry/scanner-machine";

describe("scannerMachine (XState v5)", () => {
  it("transiciona idle → requestingPermission → active → resolvingBarcode → active", () => {
    const actor = createActor(scannerMachine).start();
    expect(actor.getSnapshot().value).toBe("idle");

    actor.send({ type: "START_CAMERA", barcodeDetectorSupported: true });
    expect(actor.getSnapshot().value).toBe("requestingPermission");
    expect(actor.getSnapshot().context.barcodeDetectorSupported).toBe(true);

    actor.send({ type: "CAMERA_READY" });
    expect(actor.getSnapshot().value).toBe("active");
    expect(actor.getSnapshot().context.cameraActive).toBe(true);

    actor.send({ type: "BARCODE_DETECTED", code: "7501055300075", now: 1000 });
    expect(actor.getSnapshot().value).toBe("resolvingBarcode");
    expect(actor.getSnapshot().context.lastBarcode).toBe("7501055300075");

    actor.send({ type: "BARCODE_RESOLVED" });
    expect(actor.getSnapshot().value).toBe("active");
  });

  it("ignora lecturas duplicadas del mismo código dentro del cooldown y acepta tras expirar", () => {
    const actor = createActor(scannerMachine).start();
    actor.send({ type: "BARCODE_DETECTED", code: "7501055300075", now: 5000 });
    expect(actor.getSnapshot().value).toBe("resolvingBarcode");
    actor.send({ type: "BARCODE_RESOLVED" });
    expect(actor.getSnapshot().value).toBe("idle");

    // Mismo código 500 ms después → ignorado por cooldown
    actor.send({ type: "BARCODE_DETECTED", code: "7501055300075", now: 5500 });
    expect(actor.getSnapshot().value).toBe("idle");

    // Código distinto dentro del cooldown → aceptado
    actor.send({ type: "BARCODE_DETECTED", code: "7501000123456", now: 5600 });
    expect(actor.getSnapshot().value).toBe("resolvingBarcode");
    actor.send({ type: "BARCODE_RESOLVED" });

    // Mismo código tras superar el cooldown → aceptado
    actor.send({
      type: "BARCODE_DETECTED",
      code: "7501000123456",
      now: 5600 + DEFAULT_BARCODE_COOLDOWN_MS + 1,
    });
    expect(actor.getSnapshot().value).toBe("resolvingBarcode");
  });

  it("permite analizar foto con IA desde idle (carga de archivo) y vuelve a idle al terminar", () => {
    const actor = createActor(scannerMachine).start();
    actor.send({ type: "START_AI_ANALYSIS" });
    expect(actor.getSnapshot().value).toBe("analyzingPhoto");

    actor.send({
      type: "AI_ANALYSIS_SUCCEEDED",
      provider: "mock",
      model: "mock-vision-v1",
      count: 2,
    });
    const snap = actor.getSnapshot();
    expect(snap.value).toBe("idle");
    expect(snap.context.lastProvider).toBe("mock");
    expect(snap.context.lastModel).toBe("mock-vision-v1");
    expect(snap.context.lastDetectedCount).toBe(2);
  });

  it("maneja permiso denegado y permite analizar foto por archivo como alternativa", () => {
    const actor = createActor(scannerMachine).start();
    actor.send({ type: "START_CAMERA", barcodeDetectorSupported: false });
    actor.send({ type: "PERMISSION_DENIED" });
    expect(actor.getSnapshot().value).toBe("permissionDenied");
    expect(actor.getSnapshot().context.errorKind).toBe("permission_denied");

    // Aún en permissionDenied se puede lanzar análisis por archivo
    actor.send({ type: "START_AI_ANALYSIS" });
    expect(actor.getSnapshot().value).toBe("analyzingPhoto");

    actor.send({ type: "AI_ANALYSIS_FAILED", message: "Proveedor no disponible" });
    expect(actor.getSnapshot().value).toBe("error");
    expect(actor.getSnapshot().context.errorKind).toBe("vision_failed");

    actor.send({ type: "DISMISS_ERROR" });
    expect(actor.getSnapshot().value).toBe("idle");
    expect(actor.getSnapshot().context.errorMessage).toBeNull();
  });
});
