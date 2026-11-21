Status: parked (no 3D project planned yet). Revisit when a real 3D project comes up.

# Native 3D engine (Three.js) - design notes

Outcome of a design-tree interview. Nothing is implemented. These notes are the starting point when the work is picked up again.

## Problem

Three.js scripts run in a Canvas component today and render as a flat card. The author wants them to take part in the app's 3D world (Project Camera, Transform, keyframes, parenting, Inspector components), not sit inside it as an isolated picture.

## Facts found in the code (as of this note)

- `ThreeComponent` (blahblah-sdk) is an island: each script owns its own `WebGLRenderer`, scene and camera. `canvasRunner.js` only resizes the renderer and appends its canvas to the container.
- That canvas is placed as a flat Layer Box through the same CSS `matrix3d` projection (`camera3d.js`, `warp3d.js`) as Video, Text and Shape layers. It is 2.5D: a flat card in perspective.
- The 3D Shapes (cube, cylinder, pyramid, sphere = Mesh Layers) are fake 3D: Canvas2D, hand-projected vertices, painter's-algorithm face sorting, hand-written Lambert shading. No depth buffer, textures or shadows (`geometry3d.js`).
- Layers stack by track order (`z-index = 100 + trackIndex`, `layerZIndexOf` in `EntityRenderer.jsx`). A layer's `z` changes its projected size, never its draw order.
- `three` is not an app dependency. Scripts get it at runtime from esm.sh (`three@0.185.1`) through `scriptBundler`.
- Export snapshots the WebGL canvas into a 2D canvas right after `onUpdate` (`snapshotCanvas` in `exportRunner.js`).
- Coordinate convention is After Effects style: X right, Y down, Z forward. Three is X right, Y up, Z toward the viewer. The map (x, y, z) -> (x, -y, -z) is a 180 degree rotation about X: no mirroring, so no winding flip. It fits one adapter group at the stage root, with no project schema change.

## Decisions (if this is built)

- Architecture: hybrid. One shared Three.js stage (single `WebGLRenderer`, scene, camera) for new native 3D components. Flat layers keep the CSS / `warp3d` pipeline.
- Camera: the Three camera is rebuilt every frame from the Project Camera (Demo Camera in the Scene View), same focal length and viewport, so a model lands where a 3D Video layer would. Follows ADR 0002.
- Authoring: both native components (`ModelRenderer` for glTF, `Light`, later mesh primitives) and scripts that receive a group inside the shared scene instead of creating their own renderer.
- Units: each 3D entity has a "Units to px" setting, default 100. Transform and camera stay in px.
- `three` becomes a bundled app dependency, so the app and user scripts share one `THREE` instance and it works offline.
- Old Three scripts that create their own renderer: not supported (single user, no compatibility cost).
- Headless / CLI / MCP rendering of native 3D: out of scope for the first version. Editor preview and in-app export only.
- Other 3D libraries (Babylon, PlayCanvas, OGL, regl, WebGPU): supported through a generic camera contract only. The app gives view matrix, projection matrix, viewport, camera position and FOV. The library renders into a transparent canvas that is composited as one layer. No engine adapter layer. Such layers do not intersect with Three content (separate depth buffers).
- Default lighting, if a Light component is added: an automatic soft ambient plus one directional light when the project has no Light entity; shadows off by default. Not discussed in depth.

## Smallest first step when revisited

Do not build the shared stage first. Give Three scripts (a) the camera contract and (b) the resolved world transforms of other entities through the existing reference system. Moving an entity (keyframes, parenting) then moves the Three object inside the script. Build the shared stage only if this proves too limiting (for example, wanting several entities as separately Inspector-editable Three objects).

## Open / not decided

- Draw order: sort by Z instead of track order for 3D-mode layers. Leaning towards "everything with 3D mode on renders inside the stage with a real depth buffer" as the end state, but only after the stage exists. Text and React layers are DOM and would need rasterizing into a texture each frame.
- Replace the fake 3D Shapes with real Three meshes (and delete the hand-written projection code) once the stage works.
- glTF animation: drive by setting the clip time every frame (clip picker, speed, loop) so scrubbing and export match.
- Picking and selection in the stage (raycast replaces the Layer Box outline), and how the 3D gizmo and Scene View connect to it.
- Naming: "Mesh Layer" in the 3D gizmo spec means the classic 3D Shape. The engine-backed object needs its own term (for example "Stage Object").
- Which non-Three library to try first, if any.

## Why it is parked

No 3D-heavy project is planned. After Effects style 2.5D already covers most needs, and the app's strength is the code + timeline + normal-editing combination. Revisit when a real 3D project appears.