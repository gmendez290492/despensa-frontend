import { afterEach, describe, expect, it, vi } from "vitest";
import { clearUserOfflineData } from "@/lib/offline/clear-user-data";

function createFakeCaches(names: string[]) {
  return {
    keys: vi.fn(async () => names),
    delete: vi.fn(async (name: string) => name.length > 0),
  };
}

describe("clearUserOfflineData", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("borra cachés con datos de usuario y conserva precache, assets y HTML público", async () => {
    const cacheStorage = createFakeCaches([
      "serwist-precache-v2-https://despensa.test/",
      "despensa-next-static",
      "despensa-static-images",
      "despensa-public-pages",
      "apis",
      "pages",
      "pages-rsc",
      "others",
      "despensa-api-data",
    ]);

    const result = await clearUserOfflineData({ cacheStorage });

    expect(result.deletedCaches).toEqual(["apis", "pages", "pages-rsc", "others", "despensa-api-data"]);
    expect(cacheStorage.delete).toHaveBeenCalledTimes(5);
    expect(cacheStorage.delete).not.toHaveBeenCalledWith("serwist-precache-v2-https://despensa.test/");
    expect(cacheStorage.delete).not.toHaveBeenCalledWith("despensa-public-pages");
    expect(result.errors).toEqual([]);
  });

  it("nunca lanza si Cache Storage falla", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const cacheStorage = {
      keys: vi.fn(async () => {
        throw new Error("cache bloqueada");
      }),
      delete: vi.fn(async () => true),
    };

    const result = await clearUserOfflineData({ cacheStorage });

    expect(result.errors).toHaveLength(1);
    expect(result.deletedCaches).toEqual([]);
  });

  it("tolera la ausencia de Cache Storage (contexto no seguro)", async () => {
    const result = await clearUserOfflineData({ cacheStorage: null });
    expect(result.deletedCaches).toEqual([]);
    expect(result.errors).toEqual([]);
  });
});
