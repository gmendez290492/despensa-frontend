"use client";

import { useMachine } from "@xstate/react";
import { Barcode, Camera, CameraOff, ImagePlus, Search, Sparkles } from "lucide-react";
import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useIsOffline } from "@/components/connection-status-pill";
import { useStatusAnnouncer } from "@/components/status-announcer";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/text-field";
import {
  fetchProducts,
  type PantryResponse,
  type VisionCandidateItem,
} from "@/features/pantry/api";
import { addCalendarDays } from "@/features/pantry/components/add-batch-step";
import { BatchReviewQueue } from "@/features/pantry/components/batch-review-queue";
import { PantryErrorState, PantryGate, PantrySkeleton } from "@/features/pantry/components/pantry-states";
import { localDayKey } from "@/features/pantry/fefo";
import { useAnalyzeImageMutation, useCategories, useLocations } from "@/features/pantry/hooks";
import { compressImageFile, compressVideoFrame } from "@/features/pantry/image-compress";
import { scannerMachine } from "@/features/pantry/scanner-machine";
import { isProblemDetailError, PROBLEM_TYPES } from "@/lib/api/problem";
import { UNIT_CODES, type UnitCode, type VisionAnalyzeInput } from "@/lib/pantry/schemas";
import { useUiStore, type ScannedDraftItem } from "@/stores/ui-store";

interface DetectedBarcode {
  rawValue?: string;
}

interface BarcodeDetectorLike {
  detect: (source: ImageBitmapSource) => Promise<DetectedBarcode[]>;
}

type BarcodeDetectorConstructor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

function getBarcodeDetectorCtor(): BarcodeDetectorConstructor | null {
  if (typeof window === "undefined") return null;
  const candidate = (window as unknown as { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector;
  return typeof candidate === "function" ? candidate : null;
}

function normalizeUnitCode(raw: string | null | undefined): UnitCode {
  const lower = (raw ?? "").trim().toLowerCase();
  return (UNIT_CODES as readonly string[]).includes(lower) ? (lower as UnitCode) : "pza";
}

function candidateToDraft(
  item: VisionCandidateItem,
  today: string,
  defaultLocationId: string | null,
  defaultCategoryId: string | null,
): ScannedDraftItem {
  const parsedQty = Number(item.quantity);
  const shelfLife = item.estimated_shelf_life_days > 0 ? item.estimated_shelf_life_days : 7;
  const expirationDate = item.expiration_date ?? addCalendarDays(today, shelfLife);
  return {
    tempId: crypto.randomUUID(),
    barcode: item.barcode ?? null,
    productId: item.matched_product_id ?? null,
    productName: item.matched_product_name ?? item.name,
    quantity: Number.isFinite(parsedQty) && parsedQty > 0 ? parsedQty : 1,
    unitCode: normalizeUnitCode(item.unit_code),
    expirationDate,
    categoryId: item.matched_category_id ?? defaultCategoryId,
    locationId: defaultLocationId,
    estimatedShelfLifeDays: shelfLife,
    confidence: item.confidence,
    source: "ai",
  };
}

function friendlyVisionError(error: unknown): string {
  if (isProblemDetailError(error)) {
    if (error.is(PROBLEM_TYPES.invalidVisionImage)) {
      return "La imagen no es válida o pesa demasiado. Prueba con otra foto más nítida.";
    }
    if (error.is(PROBLEM_TYPES.rateLimitExceeded)) {
      const wait = error.retry_after ? ` Espera ${error.retry_after} segundos.` : "";
      return `Alcanzaste el límite temporal de análisis por IA.${wait}`;
    }
    if (error.is(PROBLEM_TYPES.visionProviderUnavailable)) {
      return "El proveedor de visión IA no respondió a tiempo. Inténtalo de nuevo en unos segundos.";
    }
    return error.detail ?? "No pudimos analizar la foto con IA.";
  }
  return error instanceof Error ? error.message : "No pudimos analizar la foto con IA.";
}

function ScannerWorkspace({ pantry }: { pantry: PantryResponse }) {
  const uid = useId();
  const offline = useIsOffline();
  const { announce } = useStatusAnnouncer();
  const locationsQuery = useLocations(pantry.id);
  const categoriesQuery = useCategories();
  const analyzeImage = useAnalyzeImageMutation();
  const enqueueScannedItem = useUiStore((state) => state.enqueueScannedItem);

  const [state, send] = useMachine(scannerMachine);
  const [manualCode, setManualCode] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const stopTracks = () => {
    const stream = streamRef.current;
    if (stream) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  };

  useEffect(() => {
    return () => {
      const stream = streamRef.current;
      if (stream) {
        for (const track of stream.getTracks()) track.stop();
        streamRef.current = null;
      }
    };
  }, []);

  const locations = locationsQuery.data ?? [];
  const categories = categoriesQuery.data ?? [];
  const defaultLocationId = locations[0]?.id ?? null;
  const defaultCategoryId = categories[0]?.id ?? null;

  const lookupBarcode = async (rawCode: string) => {
    const code = rawCode.trim();
    if (!code) return;
    if (offline) {
      setFeedback("Necesitas conexión para buscar códigos en el catálogo.");
      return;
    }
    setFeedback(null);
    send({ type: "BARCODE_DETECTED", code });

    try {
      const matches = await fetchProducts({ q: code });
      const exact = matches.find((product) => product.barcode === code) ?? matches[0] ?? null;
      const today = localDayKey();
      if (exact) {
        enqueueScannedItem({
          tempId: crypto.randomUUID(),
          barcode: exact.barcode ?? code,
          productId: exact.id,
          productName: exact.name,
          quantity: 1,
          unitCode: normalizeUnitCode(exact.base_unit_code),
          expirationDate: addCalendarDays(today, exact.estimated_shelf_life_days || 7),
          categoryId: exact.category_id,
          locationId: defaultLocationId,
          estimatedShelfLifeDays: exact.estimated_shelf_life_days || 7,
          source: "barcode",
        });
        const msg = `${exact.name} añadido a la cola de revisión.`;
        setFeedback(msg);
        announce(msg);
      } else {
        enqueueScannedItem({
          tempId: crypto.randomUUID(),
          barcode: code,
          productId: null,
          productName: `Producto ${code}`,
          quantity: 1,
          unitCode: "pza",
          expirationDate: addCalendarDays(today, 7),
          categoryId: defaultCategoryId,
          locationId: defaultLocationId,
          estimatedShelfLifeDays: 7,
          source: "barcode",
        });
        const msg = `Código ${code} no encontrado en el catálogo. Lo añadimos como borrador para completar nombre y categoría.`;
        setFeedback(msg);
        announce(msg);
      }
      send({ type: "BARCODE_RESOLVED" });
    } catch (error) {
      const msg = isProblemDetailError(error)
        ? error.detail ?? "No pudimos consultar el código en el catálogo."
        : "No pudimos consultar el código en el catálogo.";
      send({ type: "BARCODE_FAILED", message: msg });
    }
  };

  // Escaneo continuo nativo cuando el navegador ofrece `BarcodeDetector`.
  const isScanningLive = state.matches("active") && state.context.barcodeDetectorSupported;
  useEffect(() => {
    if (!isScanningLive) return;
    const Ctor = getBarcodeDetectorCtor();
    if (!Ctor) return;
    let cancelled = false;
    let detector: BarcodeDetectorLike;
    try {
      detector = new Ctor({
        formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "qr_code"],
      });
    } catch {
      return;
    }

    const intervalId = window.setInterval(async () => {
      if (cancelled || !videoRef.current || videoRef.current.readyState < 2) return;
      try {
        const codes = await detector.detect(videoRef.current);
        const raw = codes[0]?.rawValue?.trim();
        if (raw && !cancelled) {
          void lookupBarcode(raw);
        }
      } catch {
        // Ignora errores transitorios de un fotograma individual.
      }
    }, 450);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
    // lookupBarcode usa el estado actual de ubicaciones/categorías cuando se dispara.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isScanningLive, defaultLocationId, defaultCategoryId, offline]);

  const handleStartCamera = async () => {
    setFeedback(null);
    const detectorSupported = getBarcodeDetectorCtor() !== null;
    send({ type: "START_CAMERA", barcodeDetectorSupported: detectorSupported });

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      send({
        type: "CAMERA_UNAVAILABLE",
        message: "Tu navegador no permite acceso directo a la cámara. Puedes subir una foto para IA o escribir el código.",
      });
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }
      send({ type: "CAMERA_READY" });
      announce("Cámara activada.");
    } catch (error) {
      const name = error instanceof DOMException ? error.name : "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        send({ type: "PERMISSION_DENIED" });
      } else {
        send({ type: "CAMERA_UNAVAILABLE" });
      }
    }
  };

  const handleStopCamera = () => {
    stopTracks();
    send({ type: "STOP_CAMERA" });
    announce("Cámara desactivada.");
  };

  const runVisionAnalysis = async (payload: VisionAnalyzeInput) => {
    if (offline) {
      setFeedback("Necesitas conexión para analizar fotos con IA.");
      return;
    }
    setFeedback(null);
    send({ type: "START_AI_ANALYSIS" });
    try {
      const result = await analyzeImage.mutateAsync(payload);
      const today = localDayKey();
      for (const candidate of result.items) {
        enqueueScannedItem(
          candidateToDraft(candidate, today, defaultLocationId, defaultCategoryId),
        );
      }
      send({
        type: "AI_ANALYSIS_SUCCEEDED",
        provider: result.provider,
        model: result.model,
        count: result.items.length,
      });
      const msg =
        result.items.length > 0
          ? `IA (${result.provider}) detectó ${result.items.length} ${result.items.length === 1 ? "producto" : "productos"} y los añadió a la cola.`
          : `IA (${result.provider}) no detectó productos reconocibles. Intenta acercar más la cámara.`;
      setFeedback(msg);
      announce(msg);
    } catch (error) {
      send({ type: "AI_ANALYSIS_FAILED", message: friendlyVisionError(error) });
    }
  };

  const handleCaptureCameraFrame = async () => {
    if (!videoRef.current) return;
    try {
      const payload = compressVideoFrame(videoRef.current);
      await runVisionAnalysis(payload);
    } catch (error) {
      send({ type: "AI_ANALYSIS_FAILED", message: friendlyVisionError(error) });
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const payload = await compressImageFile(file);
      await runVisionAnalysis(payload);
    } catch (error) {
      send({ type: "AI_ANALYSIS_FAILED", message: friendlyVisionError(error) });
    }
  };

  const handleManualSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleaned = manualCode.trim();
    if (!cleaned) return;
    setManualCode("");
    void lookupBarcode(cleaned);
  };

  if (locationsQuery.isPending || categoriesQuery.isPending) {
    return <PantrySkeleton label="Cargando escáner y catálogo" cards={2} />;
  }
  const loadError = locationsQuery.error ?? categoriesQuery.error;
  if (loadError) {
    return (
      <PantryErrorState
        error={loadError}
        onRetry={() => {
          void locationsQuery.refetch();
          void categoriesQuery.refetch();
        }}
      />
    );
  }

  const cameraLive = state.context.cameraActive;
  const isAnalyzing = state.matches("analyzingPhoto") || analyzeImage.isPending;
  const isResolvingBarcode = state.matches("resolvingBarcode");
  const offlineAiHintId = `${uid}-offline-ai`;

  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">
        Hogar activo: <strong className="font-semibold text-foreground">{pantry.name}</strong>
      </p>

      {state.context.errorMessage ? (
        <Alert>{state.context.errorMessage}</Alert>
      ) : null}

      {feedback ? (
        <p
          role="status"
          className="rounded-[4px] border border-primary-container/30 bg-primary-container/10 px-3.5 py-2.5 text-sm font-medium text-primary"
        >
          {feedback}
        </p>
      ) : null}

      {/* Tarjeta de cámara en vivo + captura para IA */}
      <section
        aria-labelledby={`${uid}-camera-heading`}
        className="space-y-3 rounded-[4px] border border-border-sand bg-surface-lowest p-4 shadow-ambient"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-[0.6875rem] font-bold tracking-widest text-muted-foreground uppercase">
              Cámara y visión IA
            </p>
            <h2 id={`${uid}-camera-heading`} className="font-display text-xl font-medium text-primary">
              Escanear o fotografiar compras
            </h2>
          </div>

          {cameraLive ? (
            <Button type="button" variant="secondary" size="md" onClick={handleStopCamera}>
              <CameraOff aria-hidden="true" className="size-4" />
              Detener cámara
            </Button>
          ) : (
            <Button
              type="button"
              variant="secondary"
              size="md"
              loading={state.matches("requestingPermission")}
              loadingText="Solicitando permiso…"
              onClick={() => void handleStartCamera()}
            >
              <Camera aria-hidden="true" className="size-4" />
              Activar cámara
            </Button>
          )}
        </div>

        <div className="relative overflow-hidden rounded-[4px] border border-border-sand bg-surface-low">
          <video
            ref={videoRef}
            playsInline
            muted
            aria-label="Vista previa de cámara"
            className={cameraLive ? "aspect-video w-full bg-black object-cover" : "hidden"}
          />
          {!cameraLive ? (
            <div className="flex flex-col items-center justify-center gap-2 px-4 py-8 text-center">
              <Camera aria-hidden="true" className="size-8 text-muted-foreground" />
              <p className="max-w-sm text-sm text-muted-foreground">
                Activa la cámara para leer códigos de barras en vivo o sube una foto de tus productos para que la IA
                los detecte automáticamente.
              </p>
            </div>
          ) : !state.context.barcodeDetectorSupported ? (
            <p className="border-t border-border-sand bg-surface-low px-3 py-2 text-xs text-muted-foreground">
              Este navegador no incluye detección nativa de códigos en vivo: usa{" "}
              <strong className="text-foreground">Capturar y analizar con IA</strong> o el campo de código manual.
            </p>
          ) : null}
        </div>

        <div className="flex flex-col gap-2 sm:flex-row">
          {cameraLive ? (
            <Button
              type="button"
              size="md"
              className="flex-1"
              loading={isAnalyzing}
              loadingText="Analizando con IA…"
              aria-disabled={offline || undefined}
              aria-describedby={offline ? offlineAiHintId : undefined}
              onClick={() => void handleCaptureCameraFrame()}
            >
              <Sparkles aria-hidden="true" className="size-4" />
              Capturar y analizar con IA
            </Button>
          ) : null}

          <input
            ref={fileInputRef}
            id={`${uid}-photo-input`}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            capture="environment"
            className="sr-only"
            aria-label="Seleccionar o tomar foto para análisis con IA"
            onChange={(e) => void handleFileChange(e)}
          />

          <Button
            type="button"
            variant={cameraLive ? "secondary" : "primary"}
            size="md"
            className="flex-1"
            loading={isAnalyzing}
            loadingText="Analizando con IA…"
            aria-disabled={offline || undefined}
            aria-describedby={offline ? offlineAiHintId : undefined}
            onClick={() => {
              if (offline) return;
              fileInputRef.current?.click();
            }}
          >
            <ImagePlus aria-hidden="true" className="size-4" />
            Analizar foto con IA
          </Button>
        </div>

        {offline ? (
          <p id={offlineAiHintId} className="text-xs font-medium text-amber-status">
            Necesitas conexión para analizar fotos con IA o buscar códigos en el catálogo.
          </p>
        ) : null}

        {state.context.lastProvider ? (
          <p className="text-xs text-muted-foreground">
            Último análisis IA: proveedor <strong className="text-foreground">{state.context.lastProvider}</strong> (
            {state.context.lastModel}) · {state.context.lastDetectedCount}{" "}
            {state.context.lastDetectedCount === 1 ? "producto" : "productos"}.
          </p>
        ) : null}
      </section>

      {/* Búsqueda manual de código de barras */}
      <section
        aria-labelledby={`${uid}-barcode-heading`}
        className="space-y-3 rounded-[4px] border border-border-sand bg-surface-lowest p-4 shadow-ambient"
      >
        <div className="flex items-center gap-2">
          <Barcode aria-hidden="true" className="size-4 text-primary" />
          <h2 id={`${uid}-barcode-heading`} className="font-display text-lg font-medium text-primary">
            Buscar o añadir código manual
          </h2>
        </div>

        <form onSubmit={handleManualSubmit} className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="flex-1">
            <TextField
              id={`${uid}-manual-code`}
              label="Código de barras"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              enterKeyHint="search"
              maxLength={64}
              placeholder="p. ej. 7501055300075"
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value)}
            />
          </div>
          <Button
            type="submit"
            variant="secondary"
            size="md"
            loading={isResolvingBarcode}
            loadingText="Buscando…"
            aria-disabled={offline || undefined}
          >
            <Search aria-hidden="true" className="size-4" />
            Buscar código
          </Button>
        </form>
      </section>

      {/* Cola de revisión y guardado en lote */}
      <BatchReviewQueue pantryId={pantry.id} locations={locations} categories={categories} />
    </div>
  );
}

/**
 * Vista principal de la Etapa 3b (`/agregar/escaner`): cámara con lectura de
 * códigos de barras (`BarcodeDetector` + fallback manual), análisis de foto
 * con IA multi-proveedor y cola de revisión por lote.
 *
 * @returns El espacio de escaneo dentro de {@link PantryGate}.
 */
export function ScannerView() {
  return (
    <PantryGate fallback={<PantrySkeleton label="Cargando tus hogares" cards={2} />}>
      {({ pantry }) => <ScannerWorkspace pantry={pantry} />}
    </PantryGate>
  );
}
