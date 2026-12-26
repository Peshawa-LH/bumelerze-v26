import type { Map as MapLibreMap } from "maplibre-gl";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  backgroundErrorAction,
  backgroundSettledAction,
  loadBackgroundStyle,
} from "./background-style";
import { resolveCatalogMapStyle, type MapStyleCatalogId } from "./style-catalog";
import {
  getConfiguredMapTilerKey,
  type MapColorScheme,
  type MapStyleProviderId,
} from "./style-provider";

export type MapBackgroundStatus = "loading" | "ready" | "failed";

export interface MapBackground {
  status: MapBackgroundStatus;
  /** Who drew the background now on the map; `null` on the plain ground. */
  provider: MapStyleProviderId | null;
  /** Asks for the chosen background again, MapTiler first. */
  retry: () => void;
}

interface SourceEvent {
  sourceId?: string;
  tile?: unknown;
}
interface ErrorEvent {
  sourceId?: string;
  /** MapLibre's own request error carries the HTTP `status`. */
  error?: object;
}

/**
 * Puts the chosen background under the pins of an existing web map, and keeps
 * trying sensibly: MapTiler, then OpenFreeMap, then a note with "Retry" (and
 * by itself when the connection returns). It only ever calls `setStyle`: the
 * map, its view, its pins and an open preview are never touched.
 *
 * `map.on("style.load")` is the caller's cue to put its own layers back.
 */
export function useMapBackground(
  map: MapLibreMap | null,
  styleId: MapStyleCatalogId,
  scheme: MapColorScheme,
): MapBackground {
  const [provider, setProvider] = useState<MapStyleProviderId | null>(null);
  // `skipMapTiler`: its tiles were refused, so this attempt starts at
  // OpenFreeMap. A retry or a new pick gives MapTiler a new chance.
  const [attempt, setAttempt] = useState({ skipMapTiler: false });
  const retry = useCallback(() => setAttempt({ skipMapTiler: false }), []);

  // One request per map, choice and attempt; a result counts only for the
  // request it belongs to, so a new one is "loading" from its first render.
  const request = useMemo(
    () => ({ map, styleId, scheme, skipMapTiler: attempt.skipMapTiler }),
    [map, styleId, scheme, attempt],
  );
  const [result, setResult] = useState<{
    request: object;
    status: "ready" | "failed";
  } | null>(null);
  const status = result?.request === request ? result.status : "loading";

  useEffect(() => {
    const { map, styleId, scheme, skipMapTiler } = request;
    if (!map) return;
    const controller = new AbortController();
    const setStatus = (next: "ready" | "failed") => setResult({ request, status: next });

    const key = getConfiguredMapTilerKey();
    const first = resolveCatalogMapStyle(
      styleId,
      scheme,
      key,
      skipMapTiler ? "openfreemap" : undefined,
    );
    const candidates =
      first.provider === "maptiler"
        ? [first, resolveCatalogMapStyle(styleId, scheme, key, "openfreemap")]
        : [first];

    // The background this attempt put on the map, once it has.
    let current: {
      provider: MapStyleProviderId;
      sourceIds: ReadonlySet<string>;
      hasTile: boolean;
      hadError: boolean;
    } | null = null;
    const switchProvider = () => {
      current = null;
      setAttempt({ skipMapTiler: true });
    };

    const handleSourceData = (event: SourceEvent) => {
      if (!current || current.hasTile || !event.tile || !event.sourceId) return;
      if (!current.sourceIds.has(event.sourceId)) return;
      current.hasTile = true;
      setStatus("ready");
    };
    const handleError = (event: ErrorEvent) => {
      if (!current) return;
      const action = backgroundErrorAction({
        fromBackground:
          event.sourceId !== undefined && current.sourceIds.has(event.sourceId),
        hasTile: current.hasTile,
        provider: current.provider,
        status: (event.error as { status?: number } | undefined)?.status,
      });
      if (action === "note") current.hadError = true;
      if (action === "switch") switchProvider();
    };
    const handleIdle = () => {
      if (!current) return;
      const action = backgroundSettledAction(current);
      if (action === "switch") switchProvider();
      else setStatus(action);
    };
    map.on("sourcedata", handleSourceData);
    map.on("error", handleError);
    map.on("idle", handleIdle);

    void loadBackgroundStyle({ candidates, signal: controller.signal }).then((loaded) => {
      if (controller.signal.aborted) return;
      if (!loaded) {
        setStatus("failed");
        return;
      }
      current = {
        provider: loaded.provider,
        sourceIds: new Set(Object.keys(loaded.style.sources)),
        hasTile: false,
        hadError: false,
      };
      setProvider(loaded.provider);
      // `diff: false`: always a clean replacement, so "style.load" always
      // fires and our own layers always come back.
      map.setStyle(loaded.style, { diff: false });
    });

    return () => {
      controller.abort();
      map.off("sourcedata", handleSourceData);
      map.off("error", handleError);
      map.off("idle", handleIdle);
    };
  }, [request]);

  useEffect(() => {
    if (status !== "failed") return;
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [status, retry]);

  return { status, provider, retry };
}
