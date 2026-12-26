// UNPINNED. These bindings used to force `format: "potree-v2"` because the
// renderer decoded node payloads through that driver and nothing else would
// have worked. `PointReader` removed that constraint, so the URL now decides:
// whichever driver the application registered and the URL matches.
import type {
  NodeDecompress,
  PointCloudSourceBase,
  PointCloudTreeBase,
  PointReaderFactory,
} from "@voxelkloud/core";
import { loadPointClouds } from "@voxelkloud/loader";
import type { LoadedPointCloud } from "@voxelkloud/loader";
import { computed, shallowRef, toValue, watch } from "vue";
import type { ComputedRef, MaybeRefOrGetter, ShallowRef } from "vue";

/** What the loader is doing right now. */
export type PointCloudStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "loading"; readonly stage: "manifest" | "hierarchy" }
  | {
      readonly kind: "ready";
      readonly source: PointCloudSourceBase;
      readonly hierarchy: PointCloudTreeBase;
      /** Opens a reader for this cloud's node payloads. Pass it to `addCloud`. */
      readonly openPoints: PointReaderFactory;
    }
  | { readonly kind: "error"; readonly error: unknown };

export interface UsePointCloudOptions {
  /**
   * Walk the WHOLE hierarchy before reporting ready. Default `false`.
   *
   * The viewer asks for the pages the camera reaches, so this is for a caller
   * that wants the finished tree in hand — a node count, a full traversal. On a
   * large COPC, EPT or 3D Tiles set it is hundreds of requests before the first
   * point is drawn.
   */
  readonly expandAll?: boolean;
  /**
   * A whole-payload decompressor, needed for a BROTLI Potree cloud or a
   * zstandard EPT one because no browser exposes either codec to JS. Ignored by
   * a driver that needs none.
   *
   * ```ts
   * const { brotliDecompress } = await import("@voxelkloud/format-potree/brotli");
   * ```
   */
  readonly decompress?: NodeDecompress;
  /**
   * A GPS-time window per URL, `[start, end]` in the file's own time units.
   *
   * A cloud with a window loads as the points inside it — see
   * `LoadSourceOptions.timeWindow` — and a URL without one loads whole. Part of
   * what is loaded, so changing it loads again.
   */
  readonly timeWindows?: MaybeRefOrGetter<
    Readonly<Record<string, readonly [number, number]>> | undefined
  >;
}

/**
 * Load a point cloud's manifest and hierarchy.
 *
 * Separate from the viewer component so a caller can inspect the source before
 * rendering it — attribute list, point count, bounds, `source.warnings` — or
 * drive a non-Vue renderer with the same data.
 *
 * `url` is a `MaybeRefOrGetter`, so a ref, a getter or a plain string all work
 * and the load re-runs when a reactive one changes. Cancels cleanly: a URL
 * change, an unmount, or the surrounding effect scope being disposed aborts
 * whatever is in flight, and the stale result is discarded rather than
 * committed. The tree belongs to this composable and is disposed with its scope,
 * so do not keep it past the component.
 */
export function usePointCloud(
  url: MaybeRefOrGetter<string | undefined>,
  options: UsePointCloudOptions = {},
): ComputedRef<PointCloudStatus> {
  const all = usePointClouds(() => {
    const resolved = toValue(url);
    return resolved === undefined ? [] : [resolved];
  }, options);
  return computed(() => {
    const status = all.value;
    if (status.kind !== "ready") return status;
    const cloud = status.clouds[0];
    return cloud === undefined ? { kind: "idle" } : { kind: "ready", ...cloud };
  });
}

/** What the loader is doing for a SET of clouds. */
export type PointCloudsStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "loading"; readonly stage: "manifest" | "hierarchy" }
  | {
      readonly kind: "ready";
      /** One entry per URL, in the order given. */
      readonly clouds: readonly {
        readonly source: PointCloudSourceBase;
        readonly hierarchy: PointCloudTreeBase;
        readonly openPoints: PointReaderFactory;
      }[];
    }
  | { readonly kind: "error"; readonly error: unknown };

/**
 * Load SEVERAL clouds, and report ready only when all of them are.
 *
 * All or nothing, so that a view frames itself once on the whole set instead of
 * jumping as each neighbour lands. An EMPTY list is a scene with no clouds, and
 * is ready at once. The URLs are compared by value, so a getter may return a
 * fresh array every time without loading again.
 */
export function usePointClouds(
  urls: MaybeRefOrGetter<readonly string[]>,
  options: UsePointCloudOptions = {},
): ShallowRef<PointCloudsStatus> {
  // `shallowRef`, not `ref`: the source and the tree carry
  // large typed arrays, a transport with functions on it, and a node graph with
  // parent links. Deep reactivity would walk all of it on every assignment and
  // wrap the arrays in proxies that the renderer then hands to the GPU.
  const status = shallowRef<PointCloudsStatus>({ kind: "idle" });

  watch(
    () => {
      const windows = toValue(options.timeWindows);
      return JSON.stringify(toValue(urls).map((u) => [u, windows?.[u] ?? null]));
    },
    (_key, _previous, onCleanup) => {
      const list = toValue(urls);
      if (list.length === 0) {
        status.value = { kind: "ready", clouds: [] };
        return;
      }
      let cancelled = false;
      let loaded: readonly LoadedPointCloud[] = [];
      const controller = new AbortController();
      // Runs when the key changes and when the scope is disposed.
      onCleanup(() => {
        cancelled = true;
        controller.abort();
        for (const c of loaded) c.tree.dispose();
      });

      const { decompress, expandAll } = options;
      const timeWindows = toValue(options.timeWindows);
      status.value = { kind: "loading", stage: "manifest" };
      loadPointClouds(list, {
        signal: controller.signal,
        onOpened: () => {
          if (!cancelled) status.value = { kind: "loading", stage: "hierarchy" };
        },
        ...(expandAll !== undefined ? { expandAll } : {}),
        ...(timeWindows !== undefined ? { timeWindows } : {}),
        ...(decompress !== undefined ? { points: { decompress } } : {}),
      }).then(
        (clouds) => {
          if (cancelled) {
            for (const c of clouds) c.tree.dispose();
            return;
          }
          loaded = clouds;
          status.value = {
            kind: "ready",
            clouds: clouds.map((c) => ({
              source: c.source,
              hierarchy: c.tree,
              openPoints: c.openPoints,
            })),
          };
        },
        (error: unknown) => {
          if (!cancelled) status.value = { kind: "error", error };
        },
      );
    },
    { immediate: true },
  );

  return status;
}
