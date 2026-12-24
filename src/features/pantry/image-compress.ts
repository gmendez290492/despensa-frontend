import { VISION_MIME_TYPES, type VisionAnalyzeInput, type VisionMimeType } from "@/lib/pantry/schemas";

/** Dimensión máxima (lado largo en píxeles) para comprimir fotos antes de enviarlas a IA. */
export const MAX_VISION_IMAGE_DIMENSION = 1024;

/** Calidad JPEG (0–1) usada al comprimir capturas de cámara o archivo en el navegador. */
export const VISION_JPEG_QUALITY = 0.82;

/**
 * Calcula las dimensiones escaladas manteniendo relación de aspecto dentro de
 * `maxDimension` píxeles (sin ampliar imágenes más pequeñas).
 *
 * @param width - Ancho original (> 0).
 * @param height - Alto original (> 0).
 * @param maxDimension - Lado máximo permitido.
 * @returns Ancho y alto enteros escalados.
 */
export function computeScaledDimensions(
  width: number,
  height: number,
  maxDimension: number = MAX_VISION_IMAGE_DIMENSION,
): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: 1, height: 1 };
  const longest = Math.max(width, height);
  if (longest <= maxDimension) {
    return { width: Math.round(width), height: Math.round(height) };
  }
  const scale = maxDimension / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function normalizeMimeType(raw: string | undefined): VisionMimeType {
  const lower = (raw ?? "").trim().toLowerCase();
  return (VISION_MIME_TYPES as readonly string[]).includes(lower)
    ? (lower as VisionMimeType)
    : "image/jpeg";
}

/**
 * Extrae el contenido base64 puro y el tipo MIME desde un `data:` URL generado
 * por `<canvas>` o `FileReader`.
 *
 * @param dataUrl - Cadena `data:<mime>;base64,<datos>`.
 * @returns `{ image_base64, mime_type }` listos para `POST /api/bff/pantry/vision/analyze`.
 * @throws {Error} Si la cadena no contiene datos base64 válidos.
 */
export function stripDataUrlPrefix(dataUrl: string): VisionAnalyzeInput {
  const match = /^data:([^;]+);base64,(.+)$/i.exec(dataUrl.trim());
  if (!match?.[2]) {
    throw new Error("No pudimos preparar la imagen seleccionada.");
  }
  return {
    image_base64: match[2],
    mime_type: normalizeMimeType(match[1]),
  };
}

/**
 * Captura el fotograma actual de un `<video>` activo, lo redimensiona a un
 * máximo de {@link MAX_VISION_IMAGE_DIMENSION} px y lo codifica en JPEG base64.
 *
 * @param video - Elemento `<video>` con stream activo.
 * @param maxDimension - Lado máximo en píxeles.
 * @param quality - Calidad JPEG (0–1).
 * @returns Payload listo para {@link VisionAnalyzeInput}.
 * @throws {Error} Si el vídeo aún no tiene fotograma listo o el navegador no expone `<canvas>` 2D.
 */
export function compressVideoFrame(
  video: HTMLVideoElement,
  maxDimension: number = MAX_VISION_IMAGE_DIMENSION,
  quality: number = VISION_JPEG_QUALITY,
): VisionAnalyzeInput {
  const sourceWidth = video.videoWidth;
  const sourceHeight = video.videoHeight;
  if (!sourceWidth || !sourceHeight) {
    throw new Error("La cámara aún está enfocando. Inténtalo de nuevo en un instante.");
  }
  const { width, height } = computeScaledDimensions(sourceWidth, sourceHeight, maxDimension);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Tu navegador no permite capturar fotogramas de cámara.");
  }
  ctx.drawImage(video, 0, 0, width, height);
  const dataUrl = canvas.toDataURL("image/jpeg", quality);
  return stripDataUrlPrefix(dataUrl);
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("No pudimos leer el archivo de imagen."));
      }
    };
    reader.onerror = () => reject(new Error("No pudimos leer el archivo de imagen."));
    reader.readAsDataURL(blob);
  });
}

function loadImageElement(src: string, timeoutMs = 3000): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const timer = globalThis.setTimeout(() => {
      reject(new Error("Tiempo de espera agotado al decodificar la imagen."));
    }, timeoutMs);
    img.onload = () => {
      globalThis.clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      globalThis.clearTimeout(timer);
      reject(new Error("El archivo no es una imagen legible."));
    };
    img.src = src;
  });
}

/**
 * Comprime y redimensiona un archivo de imagen (`<input type="file">`) en el
 * navegador antes de enviarlo al BFF. Si el entorno no implementa `<canvas>` 2D
 * (p. ej. entornos headless/test), conserva el base64 original validando el MIME.
 *
 * @param file - Archivo `File` o `Blob` de imagen.
 * @param maxDimension - Lado máximo en píxeles.
 * @param quality - Calidad JPEG (0–1).
 * @returns Payload `{ image_base64, mime_type }` para el endpoint de visión.
 */
export async function compressImageFile(
  file: Blob,
  maxDimension: number = MAX_VISION_IMAGE_DIMENSION,
  quality: number = VISION_JPEG_QUALITY,
): Promise<VisionAnalyzeInput> {
  const rawDataUrl = await readBlobAsDataUrl(file);
  const rawPayload = stripDataUrlPrefix(rawDataUrl);

  if (typeof document === "undefined") {
    return rawPayload;
  }

  try {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) return rawPayload;

    const img = await loadImageElement(rawDataUrl);
    if (!img.naturalWidth || !img.naturalHeight) return rawPayload;
    const { width, height } = computeScaledDimensions(
      img.naturalWidth,
      img.naturalHeight,
      maxDimension,
    );
    canvas.width = width;
    canvas.height = height;
    ctx.drawImage(img, 0, 0, width, height);
    const compressedUrl = canvas.toDataURL("image/jpeg", quality);
    if (!compressedUrl.startsWith("data:image/")) return rawPayload;
    return stripDataUrlPrefix(compressedUrl);
  } catch {
    return rawPayload;
  }
}
