// @voxelkloud/vue — Vue 3 bindings over @voxelkloud/view.
//
// Deliberately thin, and deliberately the same surface as @voxelkloud/react.
// Everything below these two exports knows about neither framework, so the two
// adapters cannot drift apart in capability, and a vanilla host reuses the same
// viewer rather than a third implementation of it.

export { PointCloudViewer } from "./PointCloudViewer.js";

export { usePointCloud, usePointClouds } from "./use-point-cloud.js";
export type {
  PointCloudStatus,
  PointCloudsStatus,
  UsePointCloudOptions,
} from "./use-point-cloud.js";

declare const __VERSION__: string;
/** This package's version, written in by the build. */
export const VOXELKLOUD_VUE_VERSION: string =
  typeof __VERSION__ === "undefined" ? "0.0.0-dev" : __VERSION__;
