/**
 * The map's background, loaded apart from the map itself.
 *
 * The map is created on a plain ground that needs no network at all, so the
 * pins are there at once; the real background (MapTiler, or OpenFreeMap) is
 * put under them when it arrives. A background that is slow, refused or
 * missing therefore never takes the pins away (map review, 2026-12-26: one
 * failed tile used to replace the whole map with an error page).
 *
 * Every decision is a plain function here; `WebMapTab.web.tsx` only wires
 * them to MapLibre's events.
 */
import type { StyleSpecification } from "maplibre-gl";

import type {
  MapColorScheme,
  MapStyleProviderId,
  ResolvedMapStyle,
} from "./style-provider";

/** How long one provider may take to send its style document. Generous: the
 * pins are already on screen, and a slow answer beats a failed one. */
export const BACKGROUND_STYLE_TIMEOUT_MS = 12_000;

const PLAIN_GROUND_LAYER_ID = "bumelerze-plain-ground";

/** Close to the real backgrounds' own land colour, so nothing flashes when
 * they take over. */
const PLAIN_GROUND_COLOR: Record<MapColorScheme, string> = {
  light: "#f1efe9",
  dark: "#16191d",
};

export function buildPlainMapStyle(scheme: MapColorScheme): StyleSpecification {
  return {
    version: 8,
    sources: {},
    layers: [
      {
        id: PLAIN_GROUND_LAYER_ID,
        type: "background",
        paint: { "background-color": PLAIN_GROUND_COLOR[scheme] },
      },
    ],
  };
}

export function isPlainMapStyle(style: { layers?: readonly object[] }): boolean {
  return (style.layers ?? []).some(
    (layer) => (layer as { id?: string }).id === PLAIN_GROUND_LAYER_ID,
  );
}

function isStyleDocument(value: unknown): value is StyleSpecification {
  const candidate = value as { sources?: unknown; layers?: unknown } | null;
  return (
    typeof candidate === "object" &&
    candidate !== null &&
    typeof candidate.sources === "object" &&
    Array.isArray(candidate.layers)
  );
}

type StyleFetch = (
  url: string,
  init: { signal: AbortSignal },
) => Promise<Pick<Response, "ok" | "json">>;

async function fetchStyleDocument(
  url: string,
  signal: AbortSignal,
  timeoutMs: number,
  fetchImpl: StyleFetch,
): Promise<StyleSpecification | null> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort);
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Raced, not only aborted: the limit also has to hold for a request that
  // ignores its signal.
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      abort();
      resolve(null);
    }, timeoutMs);
  });
  const answered = (async () => {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    return isStyleDocument(body) ? body : null;
  })().catch(() => null);
  try {
    return await Promise.race([answered, timedOut]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}

export interface LoadedBackground {
  provider: MapStyleProviderId;
  style: StyleSpecification;
}

/** The first of `candidates` that sends a usable style document, or `null`
 * when none does (or nobody is waiting for it any more). */
export async function loadBackgroundStyle({
  candidates,
  signal,
  timeoutMs = BACKGROUND_STYLE_TIMEOUT_MS,
  fetchImpl = (url, init) => fetch(url, init),
}: {
  candidates: readonly ResolvedMapStyle[];
  signal: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: StyleFetch;
}): Promise<LoadedBackground | null> {
  for (const candidate of candidates) {
    const style = await fetchStyleDocument(candidate.url, signal, timeoutMs, fetchImpl);
    if (signal.aborted) return null;
    if (style) return { provider: candidate.provider, style };
  }
  return null;
}

/** MapTiler's answers for a missing key, an unpaid plan, a refused site and a
 * used-up quota: every further tile would be refused too. */
const REFUSED_STATUSES: readonly number[] = [401, 402, 403, 429];

/** What one failed map file means for the background. */
export function backgroundErrorAction(input: {
  /** Whether the file belongs to the background, not to one of our layers. */
  fromBackground: boolean;
  /** Whether a background tile has been drawn already. */
  hasTile: boolean;
  provider: MapStyleProviderId;
  status: number | undefined;
}): "switch" | "note" | "ignore" {
  if (!input.fromBackground || input.hasTile) return "ignore";
  const refused = input.status !== undefined && REFUSED_STATUSES.includes(input.status);
  return refused && input.provider === "maptiler" ? "switch" : "note";
}

/** What the background is once the map has stopped loading. */
export function backgroundSettledAction(input: {
  hasTile: boolean;
  hadError: boolean;
  provider: MapStyleProviderId;
}): "ready" | "switch" | "failed" {
  if (input.hasTile || !input.hadError) return "ready";
  return input.provider === "maptiler" ? "switch" : "failed";
}
