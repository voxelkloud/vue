import type { NodeDecompress } from "@voxelkloud/core";
import { createPointCloudView } from "@voxelkloud/view";
import type {
  ColorMode,
  EdlOptions,
  LodOptions,
  PointCloudView,
  PointMaterialOptions,
  QualityLevel,
  ViewStats,
} from "@voxelkloud/view";
import {
  defineComponent,
  h,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
} from "vue";
import type { Quaternion, Vector3 } from "three";
import type { PropType, VNode } from "vue";
import { usePointClouds } from "./use-point-cloud.js";
import type { PointCloudsStatus, PointCloudStatus } from "./use-point-cloud.js";

interface CameraPose {
  readonly cloud: PointCloudsStatus;
  readonly position: Vector3;
  readonly quaternion: Quaternion;
  readonly target: Vector3 | undefined;
}

/**
 * A point cloud in a canvas.
 *
 * Deliberately thin, and deliberately the same shape as the React binding:
 * everything below it is `@voxelkloud/view`, which knows about neither
 * framework, so the two adapters cannot drift apart in capability. This owns
 * exactly what Vue should own — the canvas element, the lifecycle, and turning
 * props into idempotent setter calls.
 *
 * Written with `h()` rather than as an SFC so the package builds with plain
 * tsup: a `.vue` file would drag the SFC compiler into the build of a component
 * whose entire template is one canvas.
 */
export const PointCloudViewer = defineComponent({
  name: "PointCloudViewer",
  props: {
    /**
     * Directory URL or `metadata.json` URL. Both are accepted.
     *
     * An ARRAY opens several clouds into one view, sharing the first one's
     * scene origin and one camera, and the view frames the union.
     */
    url: {
      type: [String, Array] as PropType<string | readonly string[]>,
      required: true,
    },
    /** LOD policy. `targetScreenError` is the primary quality control. */
    lod: { type: Object as PropType<LodOptions>, default: undefined },
    /**
     * Colour mode. Defaults to the cloud's own RGB when it has any, and to an
     * elevation ramp when it does not — LAS point format 1 carries intensity
     * and classification and no colour, which is most 3DEP lidar.
     *
     * Live, like `material`: changing either rebuilds the renderer and keeps
     * the camera where it was.
     */
    colorMode: { type: Object as PropType<ColorMode>, default: undefined },
    material: {
      type: Object as PropType<PointMaterialOptions>,
      default: undefined,
    },
    /**
     * Eye-dome lighting. Omitted means off. Whether the pass EXISTS is fixed
     * when the view is built, so toggling it rebuilds the renderer; changing
     * the numbers inside it does not.
     */
    edl: { type: Object as PropType<EdlOptions>, default: undefined },
    /** Needed for BROTLI clouds; no browser exposes a brotli decoder to JS. */
    decompress: {
      type: Function as PropType<NodeDecompress>,
      default: undefined,
    },
    /**
     * Show only the points captured in a GPS-time window, per cloud URL:
     * `{ [url]: [start, end] }`, in the file's own time units. Changing it
     * loads the cloud again.
     */
    timeWindows: {
      type: Object as PropType<Readonly<Record<string, readonly [number, number]>>>,
      default: undefined,
    },
    /**
     * Automatic quality. `"auto"` by default when no `lod` is given. Live:
     * changing it moves the viewer without rebuilding it.
     */
    quality: {
      type: [String, Number, Boolean] as PropType<
        "auto" | QualityLevel["name"] | number | false
      >,
      default: undefined,
    },
    /** `"arena"` (default) batches nodes into slabs; `"per-node"` is the fallback. */
    sinkMode: {
      type: String as PropType<"arena" | "per-node">,
      default: undefined,
    },
    /** Attach `three/addons` OrbitControls. Default `true`. */
    controls: { type: Boolean, default: true },
  },
  emits: {
    /**
     * Once per animation frame, with the LIVE stats object, whether or not that
     * frame had anything new to draw.
     */
    stats: (_stats: ViewStats) => true,
    /**
     * Once the view exists, for imperative escape hatches. A still picture is
     * not redrawn: after changing something the view only draws, such as a model
     * you animate in its scene, call `view.invalidate()`.
     */
    ready: (_view: PointCloudView) => true,
    /** When a cloud fails to load, or the renderer fails to start. */
    error: (_error: unknown) => true,
    /** Whenever the quality rung changes, including the first time it is set. */
    quality: (_level: QualityLevel, _index: number, _auto: boolean) => true,
  },
  setup(props, { emit, slots, expose }) {
    const canvasRef = ref<HTMLCanvasElement | null>(null);
    const viewRef = shallowRef<PointCloudView | undefined>(undefined);
    const failure = shallowRef<unknown>(undefined);
    const cloud = usePointClouds(
      () => (typeof props.url === "string" ? [props.url] : props.url),
      {
        timeWindows: () => props.timeWindows,
        ...(props.decompress === undefined ? {} : { decompress: props.decompress }),
      },
    );
    // Where the camera was when a rebuild took the view down. Only for the SAME
    // clouds: a new one is framed from scratch.
    let lastPose: CameraPose | undefined;

    let teardown: (() => void) | undefined;

    const build = async () => {
      teardown?.();
      teardown = undefined;
      failure.value = undefined;
      const canvas = canvasRef.value;
      const status = cloud.value;
      if (canvas === null || status.kind !== "ready") return;

      let cancelled = false;
      let raf = 0;
      let view: PointCloudView | undefined;
      let tickControls: (() => void) | undefined;
      let disposeExtras: (() => void) | undefined;
      let target: { clone(): Vector3 } | undefined;
      // While `init` is running the view has no GPU objects to release yet, so
      // disposing it then would leak the ones it is about to create.
      let initialising = false;
      teardown = () => {
        cancelled = true;
        cancelAnimationFrame(raf);
        if (viewRef.value !== undefined) {
          const { camera } = viewRef.value;
          lastPose = {
            cloud: status,
            position: camera.position.clone(),
            quaternion: camera.quaternion.clone(),
            target: target?.clone(),
          };
        }
        disposeExtras?.();
        if (!initialising) view?.dispose();
        viewRef.value = undefined;
      };

      try {
        // ALL of them must have colour: the material is the VIEW's, so a mixed
        // set in RGB would paint black the ones that have none.
        const hasColor = status.clouds.every((c) =>
          c.source.attributes.some((a) => a.role === "color"),
        );
        view = createPointCloudView({
          canvas,
          ...(props.lod !== undefined ? { lod: props.lod } : {}),
          ...(props.decompress !== undefined
            ? { decompress: props.decompress }
            : {}),
          ...(props.sinkMode !== undefined ? { sinkMode: props.sinkMode } : {}),
          ...(props.quality !== undefined ? { quality: props.quality } : {}),
          ...(props.edl !== undefined ? { edl: props.edl } : {}),
          onQualityChange: (level, index, auto) => {
            emit("quality", level, index, auto);
          },
          material: {
            ...(hasColor ? {} : { colorMode: { kind: "elevation" as const } }),
            ...(props.colorMode !== undefined
              ? { colorMode: props.colorMode }
              : {}),
            ...props.material,
          },
        });
        initialising = true;
        try {
          await view.init();
        } finally {
          initialising = false;
          if (cancelled) view.dispose();
        }
        if (cancelled) return;
        viewRef.value = view;
        for (const c of status.clouds) view.addCloud(c.source, c.hierarchy, c.openPoints);
        view.frameClouds();
        const pose = lastPose?.cloud === status ? lastPose : undefined;
        if (pose !== undefined) {
          view.camera.position.copy(pose.position);
          view.camera.quaternion.copy(pose.quaternion);
        }

        const resize = () => {
          const r = canvas.getBoundingClientRect();
          view?.setSize(
            Math.max(r.width, 1),
            Math.max(r.height, 1),
            Math.min(globalThis.devicePixelRatio ?? 1, 2),
          );
        };
        resize();
        const observer = new ResizeObserver(resize);
        observer.observe(canvas);
        disposeExtras = () => observer.disconnect();

        if (props.controls) {
          // Lazily imported so the core module graph never pulls examples/jsm.
          const { OrbitControls } = await import(
            "three/addons/controls/OrbitControls.js"
          );
          if (cancelled) return;
          const c = new OrbitControls(view.camera, canvas);
          c.enableDamping = true;
          c.dampingFactor = 0.08;
          c.zoomToCursor = true;
          c.target.copy(pose?.target ?? view.targetForClouds());
          c.update();
          target = c.target;
          const prev = disposeExtras;
          disposeExtras = () => {
            prev?.();
            c.dispose();
          };
          tickControls = () => c.update();
        }

        emit("ready", view);

        const tick = () => {
          raf = requestAnimationFrame(tick);
          tickControls?.();
          // Draws only when the picture would change.
          view?.renderIfNeeded();
          if (view !== undefined) emit("stats", view.stats);
        };
        raf = requestAnimationFrame(tick);
      } catch (error) {
        if (cancelled) return;
        failure.value = error;
        emit("error", error);
      }
    };

    // Only the props that change the SHAPE of the pipeline rebuild it. The
    // quality knobs below are setters, so dragging a slider must not tear down
    // a GPU device and re-upload every resident node.
    //
    // Getters, and not the refs themselves: a shallow ref in the list makes Vue
    // run the callback whenever any source re-evaluates, changed or not, and a
    // fresh but equal `colorMode` would rebuild the renderer.
    watch(
      [
        () => cloud.value,
        () => canvasRef.value,
        () => props.controls,
        () => props.sinkMode,
        () => props.edl === undefined,
        () => JSON.stringify([props.colorMode, props.material]),
      ],
      () => void build(),
      { immediate: true, flush: "post" },
    );

    watch(
      () => cloud.value,
      (status) => {
        if (status.kind === "error") emit("error", status.error);
      },
      { immediate: true },
    );

    // The deprecated alias is watched too, so a caller still passing
    // `targetPixelSpacing` keeps a LIVE knob. Resolution order matches
    // `resolveLodOptions`.
    watch(
      () => props.lod?.targetScreenError ?? props.lod?.targetPixelSpacing,
      (v) => {
        if (v !== undefined) viewRef.value?.setTargetScreenError(v);
      },
    );
    watch(
      () => props.lod?.pointBudget,
      (v) => {
        if (v !== undefined) viewRef.value?.setPointBudget(v);
      },
    );
    watch(
      () => [props.edl?.strength, props.edl?.radius, props.edl?.opacity],
      () => {
        if (props.edl !== undefined) viewRef.value?.setEdl(props.edl);
      },
    );

    // `false` is honoured at construction and ignored here: a running ladder is
    // not something the view can be told to forget.
    watch(
      () => props.quality,
      (v) => {
        if (v !== undefined && v !== false) viewRef.value?.setQuality(v);
      },
    );

    onBeforeUnmount(() => teardown?.());

    // An imperative escape hatch that matches the React binding's `onReady`,
    // for the things a declarative surface should not try to own: camera
    // animation, picking, measurement.
    expose({ view: viewRef });

    return (): VNode => {
      const status: PointCloudStatus =
        failure.value !== undefined
          ? { kind: "error", error: failure.value }
          : single(cloud.value);
      return h("div", { style: { position: "relative" } }, [
        h("canvas", {
          ref: canvasRef,
          style: { width: "100%", height: "100%", display: "block" },
        }),
        status.kind !== "ready" ? slots["overlay"]?.({ status }) : undefined,
      ]);
    };
  },
});

/** The overlay's view of a set: the first cloud, which anchors the scene. */
function single(status: PointCloudsStatus): PointCloudStatus {
  if (status.kind !== "ready") return status;
  const cloud = status.clouds[0];
  return cloud === undefined ? { kind: "idle" } : { kind: "ready", ...cloud };
}
