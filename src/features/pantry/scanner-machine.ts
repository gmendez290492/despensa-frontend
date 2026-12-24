import { assign, setup } from "xstate";

/**
 * Tipos de fallo conocidos en el flujo de escaneo de códigos y cámara con IA.
 */
export type ScannerErrorKind =
  | "permission_denied"
  | "camera_unavailable"
  | "barcode_lookup_failed"
  | "vision_failed";

/**
 * Contexto tipado de {@link scannerMachine} (Capa 3: XState v5).
 * Mantiene el estado efímero de cámara, deduplicación por cooldown y metadatos
 * del último análisis IA sin almacenar respuestas crudas del backend.
 */
export interface ScannerContext {
  /** `true` si el stream de `getUserMedia` está encendido. */
  cameraActive: boolean;
  /** `true` si el navegador soporta `window.BarcodeDetector` nativo. */
  barcodeDetectorSupported: boolean;
  /** Último código de barras procesado (para evitar lecturas repetidas en ráfaga). */
  lastBarcode: string | null;
  /** Marca temporal (ms) de la última lectura aceptada. */
  lastBarcodeAt: number;
  /** Ventana mínima (ms) para volver a aceptar el mismo código de barras. */
  cooldownMs: number;
  /** Proveedor IA usado en el último análisis exitoso (p. ej. `"mock"`, `"gemini"`, `"anthropic"`). */
  lastProvider: string | null;
  /** Modelo IA reportado en el último análisis exitoso. */
  lastModel: string | null;
  /** Cantidad de candidatos detectados en el último análisis IA. */
  lastDetectedCount: number;
  /** Mensaje de error legible para el usuario. */
  errorMessage: string | null;
  /** Clasificación del error actual, si existe. */
  errorKind: ScannerErrorKind | null;
}

/** Eventos aceptados por {@link scannerMachine}. */
export type ScannerEvent =
  | { type: "START_CAMERA"; barcodeDetectorSupported: boolean }
  | { type: "CAMERA_READY" }
  | { type: "PERMISSION_DENIED"; message?: string }
  | { type: "CAMERA_UNAVAILABLE"; message?: string }
  | { type: "STOP_CAMERA" }
  | { type: "BARCODE_DETECTED"; code: string; now?: number }
  | { type: "BARCODE_RESOLVED" }
  | { type: "BARCODE_FAILED"; message: string }
  | { type: "START_AI_ANALYSIS" }
  | { type: "AI_ANALYSIS_SUCCEEDED"; provider: string; model: string; count: number }
  | { type: "AI_ANALYSIS_FAILED"; message: string }
  | { type: "DISMISS_ERROR" }
  | { type: "RESET" };

/** Cooldown por defecto (ms) para ignorar rebotes del mismo código en cámara continua. */
export const DEFAULT_BARCODE_COOLDOWN_MS = 2500;

const INITIAL_CONTEXT: ScannerContext = {
  cameraActive: false,
  barcodeDetectorSupported: false,
  lastBarcode: null,
  lastBarcodeAt: 0,
  cooldownMs: DEFAULT_BARCODE_COOLDOWN_MS,
  lastProvider: null,
  lastModel: null,
  lastDetectedCount: 0,
  errorMessage: null,
  errorKind: null,
};

/**
 * Máquina de estados XState v5 para el escáner de códigos de barras y cámara IA
 * (Etapa 3b). Orquesta permisos de cámara, lectura continua con cooldown,
 * búsqueda de código y análisis de foto con IA (tanto desde cámara viva como
 * desde archivo/captura nativa).
 *
 * @example
 * ```tsx
 * const [state, send] = useMachine(scannerMachine);
 * send({ type: "START_CAMERA", barcodeDetectorSupported: "BarcodeDetector" in window });
 * ```
 */
export const scannerMachine = setup({
  types: {
    context: {} as ScannerContext,
    events: {} as ScannerEvent,
  },
  guards: {
    isNotDuplicateBarcode: ({ context, event }) => {
      if (event.type !== "BARCODE_DETECTED") return false;
      const code = event.code.trim();
      if (!code) return false;
      const now = event.now ?? Date.now();
      if (context.lastBarcode === code && now - context.lastBarcodeAt < context.cooldownMs) {
        return false;
      }
      return true;
    },
    isCameraActive: ({ context }) => context.cameraActive,
  },
  actions: {
    recordBarcode: assign(({ event }) => {
      if (event.type !== "BARCODE_DETECTED") return {};
      return {
        lastBarcode: event.code.trim(),
        lastBarcodeAt: event.now ?? Date.now(),
        errorMessage: null,
        errorKind: null,
      };
    }),
    clearError: assign({
      errorMessage: () => null,
      errorKind: () => null,
    }),
    stopCameraContext: assign({
      cameraActive: () => false,
    }),
  },
}).createMachine({
  id: "pantryScanner",
  initial: "idle",
  context: INITIAL_CONTEXT,
  states: {
    idle: {
      on: {
        START_CAMERA: {
          target: "requestingPermission",
          actions: assign(({ event }) => ({
            barcodeDetectorSupported: event.barcodeDetectorSupported,
            errorMessage: null,
            errorKind: null,
          })),
        },
        BARCODE_DETECTED: {
          guard: "isNotDuplicateBarcode",
          target: "resolvingBarcode",
          actions: "recordBarcode",
        },
        START_AI_ANALYSIS: {
          target: "analyzingPhoto",
          actions: "clearError",
        },
        RESET: {
          actions: assign(() => INITIAL_CONTEXT),
        },
      },
    },
    requestingPermission: {
      on: {
        CAMERA_READY: {
          target: "active",
          actions: assign({
            cameraActive: () => true,
            errorMessage: () => null,
            errorKind: () => null,
          }),
        },
        PERMISSION_DENIED: {
          target: "permissionDenied",
          actions: assign(({ event }) => ({
            cameraActive: false,
            errorKind: "permission_denied" as const,
            errorMessage:
              event.message ??
              "No tenemos permiso para usar la cámara. Puedes subir una foto o escribir el código manualmente.",
          })),
        },
        CAMERA_UNAVAILABLE: {
          target: "error",
          actions: assign(({ event }) => ({
            cameraActive: false,
            errorKind: "camera_unavailable" as const,
            errorMessage:
              event.message ??
              "No encontramos una cámara disponible en este dispositivo. Usa la captura por archivo o el código manual.",
          })),
        },
        STOP_CAMERA: {
          target: "idle",
          actions: "stopCameraContext",
        },
      },
    },
    active: {
      on: {
        STOP_CAMERA: {
          target: "idle",
          actions: "stopCameraContext",
        },
        BARCODE_DETECTED: {
          guard: "isNotDuplicateBarcode",
          target: "resolvingBarcode",
          actions: "recordBarcode",
        },
        START_AI_ANALYSIS: {
          target: "analyzingPhoto",
          actions: "clearError",
        },
        RESET: {
          target: "idle",
          actions: assign(() => INITIAL_CONTEXT),
        },
      },
    },
    resolvingBarcode: {
      on: {
        BARCODE_RESOLVED: [
          { guard: "isCameraActive", target: "active" },
          { target: "idle" },
        ],
        BARCODE_FAILED: {
          target: "error",
          actions: assign(({ event }) => ({
            errorKind: "barcode_lookup_failed" as const,
            errorMessage: event.message,
          })),
        },
        STOP_CAMERA: {
          actions: "stopCameraContext",
        },
      },
    },
    analyzingPhoto: {
      on: {
        AI_ANALYSIS_SUCCEEDED: [
          {
            guard: "isCameraActive",
            target: "active",
            actions: assign(({ event }) => ({
              lastProvider: event.provider,
              lastModel: event.model,
              lastDetectedCount: event.count,
              errorMessage: null,
              errorKind: null,
            })),
          },
          {
            target: "idle",
            actions: assign(({ event }) => ({
              lastProvider: event.provider,
              lastModel: event.model,
              lastDetectedCount: event.count,
              errorMessage: null,
              errorKind: null,
            })),
          },
        ],
        AI_ANALYSIS_FAILED: {
          target: "error",
          actions: assign(({ event }) => ({
            errorKind: "vision_failed" as const,
            errorMessage: event.message,
          })),
        },
        STOP_CAMERA: {
          actions: "stopCameraContext",
        },
      },
    },
    permissionDenied: {
      on: {
        START_CAMERA: {
          target: "requestingPermission",
          actions: assign(({ event }) => ({
            barcodeDetectorSupported: event.barcodeDetectorSupported,
            errorMessage: null,
            errorKind: null,
          })),
        },
        BARCODE_DETECTED: {
          guard: "isNotDuplicateBarcode",
          target: "resolvingBarcode",
          actions: "recordBarcode",
        },
        START_AI_ANALYSIS: {
          target: "analyzingPhoto",
          actions: "clearError",
        },
        DISMISS_ERROR: {
          target: "idle",
          actions: "clearError",
        },
        RESET: {
          target: "idle",
          actions: assign(() => INITIAL_CONTEXT),
        },
      },
    },
    error: {
      on: {
        DISMISS_ERROR: [
          { guard: "isCameraActive", target: "active", actions: "clearError" },
          { target: "idle", actions: "clearError" },
        ],
        START_CAMERA: {
          target: "requestingPermission",
          actions: assign(({ event }) => ({
            barcodeDetectorSupported: event.barcodeDetectorSupported,
            errorMessage: null,
            errorKind: null,
          })),
        },
        BARCODE_DETECTED: {
          guard: "isNotDuplicateBarcode",
          target: "resolvingBarcode",
          actions: "recordBarcode",
        },
        START_AI_ANALYSIS: {
          target: "analyzingPhoto",
          actions: "clearError",
        },
        STOP_CAMERA: {
          target: "idle",
          actions: ["stopCameraContext", "clearError"],
        },
        RESET: {
          target: "idle",
          actions: assign(() => INITIAL_CONTEXT),
        },
      },
    },
  },
});
