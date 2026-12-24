import { create } from "zustand";
import { devtools, persist } from "zustand/middleware";

/** Estado de conexión mostrado en la UI. */
export type ConnectionStatus = "online" | "offline";

/** Origen del borrador en la cola de escaneo continuo. */
export type ScannedDraftSource = "barcode" | "ai" | "manual";

/** Borrador local de un artículo escaneado o detectado por IA (aún no enviado a FastAPI). */
export interface ScannedDraftItem {
  tempId: string;
  barcode: string | null;
  productId: string | null;
  productName: string;
  quantity: number;
  unitCode: "g" | "kg" | "ml" | "l" | "pza";
  expirationDate: string;
  /** Categoría sugerida o elegida cuando el producto aún no existe en catálogo. */
  categoryId?: string | null;
  /** Ubicación elegida para guardar el lote (por defecto la primera del hogar). */
  locationId?: string | null;
  /** Vida útil estimada (en días) para crear productos nuevos. */
  estimatedShelfLifeDays?: number;
  /** Nivel de confianza reportado por el modelo IA (0–1), si aplica. */
  confidence?: number | null;
  /** Método que generó el borrador (`barcode`, `ai` o `manual`). */
  source?: ScannedDraftSource;
}

/** Estado global de UI (Capa 4). Prohibido guardar aquí respuestas crudas del backend. */
export interface UiState {
  activePantryId: string | null;
  connectionStatus: ConnectionStatus;
  continuousScanQueue: ScannedDraftItem[];
  setActivePantryId: (pantryId: string | null) => void;
  setConnectionStatus: (status: ConnectionStatus) => void;
  enqueueScannedItem: (item: ScannedDraftItem) => void;
  updateScannedItem: (tempId: string, patch: Partial<Omit<ScannedDraftItem, "tempId">>) => void;
  removeScannedItem: (tempId: string) => void;
  clearContinuousScanQueue: () => void;
}

/**
 * Store Zustand de UI con `devtools` y `persist`. Solo se persisten
 * `activePantryId` y `continuousScanQueue`; `connectionStatus` se recalcula.
 *
 * @example
 * ```tsx
 * const pantryId = useUiStore((state) => state.activePantryId);
 * ```
 */
export const useUiStore = create<UiState>()(
  devtools(
    persist(
      (set) => ({
        activePantryId: null,
        connectionStatus: "online",
        continuousScanQueue: [],

        setActivePantryId: (pantryId) =>
          set({ activePantryId: pantryId }, false, "ui/setActivePantryId"),

        setConnectionStatus: (status) =>
          set({ connectionStatus: status }, false, "ui/setConnectionStatus"),

        enqueueScannedItem: (item) =>
          set(
            (state) => ({
              continuousScanQueue: [...state.continuousScanQueue, item],
            }),
            false,
            "ui/enqueueScannedItem",
          ),

        updateScannedItem: (tempId, patch) =>
          set(
            (state) => ({
              continuousScanQueue: state.continuousScanQueue.map((entry) =>
                entry.tempId === tempId ? { ...entry, ...patch } : entry,
              ),
            }),
            false,
            "ui/updateScannedItem",
          ),

        removeScannedItem: (tempId) =>
          set(
            (state) => ({
              continuousScanQueue: state.continuousScanQueue.filter(
                (entry) => entry.tempId !== tempId,
              ),
            }),
            false,
            "ui/removeScannedItem",
          ),

        clearContinuousScanQueue: () =>
          set({ continuousScanQueue: [] }, false, "ui/clearContinuousScanQueue"),
      }),
      {
        name: "despensa-ui-storage",
        partialize: (state) => ({
          activePantryId: state.activePantryId,
          continuousScanQueue: state.continuousScanQueue,
        }),
      },
    ),
    // Redux DevTools solo en desarrollo: en producción no se expone el estado
    // de UI (activePantryId, cola de escaneo) a extensiones del navegador.
    { name: "DespensaUIStore", enabled: process.env.NODE_ENV !== "production" },
  ),
);
