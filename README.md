# @voxelkloud/vue

Vue 3 bindings for [voxelkloud](../../README.md).

```sh
npm install @voxelkloud/vue three
```

```vue
<script setup lang="ts">
import { PointCloudViewer } from "@voxelkloud/vue";
</script>

<template>
  <PointCloudViewer
    url="https://example.com/clouds/autzen/"
    :lod="{ targetScreenError: 1.0 }"
    @stats="(s) => console.log(s.frameMs)"
  />
</template>
```

## Formats

Potree works out of the box. COPC, EPT, 3D Tiles and single files (LAZ, E57, PLY,
PCD, XYZ) are separate packages, so an app does not bundle a codec it never
uses. Register the ones you want once, before the first render:

```ts
import { formats } from "@voxelkloud/loader";
import { copcFormat } from "@voxelkloud/format-copc";

formats.register(copcFormat);
```

`lod`, `quality` and the `edl` numbers move the running viewer. `colorMode`,
`material`, `controls` and `sinkMode` rebuild it and keep the camera where it
was. `@error` reports a cloud that failed to load as well as a renderer that
failed to start. `url` takes an array to open several clouds in one scene.

The same surface as [@voxelkloud/react](../react/README.md), over the same
[@voxelkloud/view](../view/README.md). That symmetry is enforced by a test:
every prop here must exist on the React binding, because the two adapters are
the evidence that the renderer is framework-free.

`usePointCloud` takes a `MaybeRefOrGetter`, so a ref, a getter or a plain string
all work, and holds the source and hierarchy in a `shallowRef` — deep
reactivity would proxy megabytes of typed arrays and then hand the proxies to
the GPU.

## Capturing the canvas

A still picture is not redrawn, so call `view.renderFrame()` right before
`toDataURL()` or `drawImage()`, in the same task. Without it the capture can come
out black, WebGL 2 included. After changing something the view only draws, such
as a model you animate in its scene, call `view.invalidate()`.

MIT.
