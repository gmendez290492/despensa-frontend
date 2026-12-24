import { isPreservedCacheName } from "@/lib/offline/sw-routes";

/** Dependencias inyectables de {@link clearUserOfflineData}. */
export interface ClearUserOfflineDataOptions {
  /** Por defecto `globalThis.caches`; `null` desactiva la limpieza de Cache Storage. */
  cacheStorage?: Pick<CacheStorage, "keys" | "delete"> | null;
}

/** Resumen de lo borrado por {@link clearUserOfflineData}. */
export interface ClearUserOfflineDataResult {
  /** Cachés de Cache Storage eliminadas. */
  deletedCaches: string[];
  errors: unknown[];
}

function resolveCacheStorage(
  cacheStorage: ClearUserOfflineDataOptions["cacheStorage"],
): Pick<CacheStorage, "keys" | "delete"> | null {
  if (cacheStorage !== undefined) return cacheStorage;
  return typeof globalThis.caches === "undefined" ? null : globalThis.caches;
}

/**
 * Borra al cerrar sesión cualquier caché de Cache Storage que pudiera contener
 * datos ligados al usuario, conservando el precache del app shell, los assets
 * estáticos y el HTML público anónimo (ver `isPreservedCacheName`).
 *
 * Nunca lanza: los fallos se registran y se devuelven en `errors` para no
 * bloquear el logout.
 *
 * @param options - {@link ClearUserOfflineDataOptions}.
 * @returns {@link ClearUserOfflineDataResult}.
 */
export async function clearUserOfflineData(
  options: ClearUserOfflineDataOptions = {},
): Promise<ClearUserOfflineDataResult> {
  const result: ClearUserOfflineDataResult = {
    deletedCaches: [],
    errors: [],
  };

  const cacheStorage = resolveCacheStorage(options.cacheStorage);
  if (cacheStorage) {
    try {
      const names = await cacheStorage.keys();
      const toDelete = names.filter((name) => !isPreservedCacheName(name));
      const outcomes = await Promise.allSettled(toDelete.map((name) => cacheStorage.delete(name)));
      outcomes.forEach((outcome, index) => {
        const name = toDelete[index]!;
        if (outcome.status === "fulfilled") result.deletedCaches.push(name);
        else result.errors.push(outcome.reason);
      });
    } catch (error) {
      console.error("[offline] No se pudo limpiar Cache Storage al cerrar sesión", error);
      result.errors.push(error);
    }
  }

  return result;
}
