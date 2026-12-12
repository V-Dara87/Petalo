import { Fragment, useRef, useLayoutEffect } from 'react';
import { getCompiledReactComponent, detectScriptKind, extractScriptProps } from '../../engine/scriptRunner';
import { resolveScriptProps } from '../../engine/referenceTypes';
import { resolveTextRendererText, cssFontFamily, DEFAULT_TEXT_FONT_SIZE, DEFAULT_TEXT_FONT_COLOR, DEFAULT_TEXT_FONT_FAMILY, DEFAULT_TEXT_FONT_WEIGHT } from '../../engine/textRenderer';
import { isScriptComponent } from '../../engine/ecs';
import { findScriptDef } from '../../engine/scriptLookup';
import { is3DShape, drawShape3D } from '../../engine/geometry3d';
import { get3DLayerKind } from '../../engine/gizmo3d';
import { EntityErrorBoundary } from '../entity/EntityErrorBoundary';
import { ScriptGizmoOverlay } from './ScriptGizmoOverlay';
import { Gizmo3D } from './Gizmo3D';
import './overlay-layer.css';
 

function Shape3DCanvas({ shapeComp, proj }) {
  const canvasRef = useRef(null);
  const width = shapeComp.width || 140;
  const height = shapeComp.height || 140;
  const depth = shapeComp.depth || width || 140;
  const maxDim = Math.max(width, height, depth);
  const cvsSize = Math.ceil(maxDim * 2.2);

  useLayoutEffect(() => {
    const cvs = canvasRef.current;
    if (!cvs) return;
    const ctx = cvs.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, cvs.width, cvs.height);
    ctx.save();
    ctx.translate(cvs.width / 2, cvs.height / 2);
    drawShape3D(ctx, shapeComp, { focalLength: proj?.focalLength });
    ctx.restore();
  });

  return (
    <canvas
      ref={canvasRef}
      className="rendered-shape-3d-canvas"
      width={cvsSize}
      height={cvsSize}
      style={{
        width: `${cvsSize}px`,
        height: `${cvsSize}px`,
        marginLeft: `${(width - cvsSize) / 2}px`,
        marginTop: `${(height - cvsSize) / 2}px`,
        pointerEvents: 'none',
      }}
    />
  );
}

/**
 * A 3D primitive living on a 3D layer. Unlike <Shape3DCanvas> this canvas is
 * positioned at the frame origin and is NOT inside the layer's `matrix3d` div:
 * the mesh is projected through the scene camera by geometry3d.js itself, so
 * letting CSS project it again would foreshorten it twice (which is what the
 * old markup did — once per renderer, in opposite directions).
 */
function Shape3DScreenCanvas({ shapeComp, proj, width, height, opacity = 1 }) {
  const canvasRef = useRef(null);

  useLayoutEffect(() => {
    const cvs = canvasRef.current;
    if (!cvs) return;
    const ctx = cvs.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cvs.width, cvs.height);
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, opacity));
    drawShape3D(ctx, shapeComp, {
      matrix: proj?.camMatrix,
      viewMatrix: proj?.viewMatrix,
      focalLength: proj?.focalLength,
      viewport: { width, height },
      near: proj?.nearPlane,
      far: proj?.farPlane,
    });
    ctx.restore();
  });

  return (
    <canvas
      ref={canvasRef}
      className="rendered-shape-3d-screen-canvas"
      width={width}
      height={height}
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        width: `${width}px`,
        height: `${height}px`,
        pointerEvents: 'none',
        // Same depth band as its layer div, later in DOM order so it paints on
        // top of that div's (empty) box.
        zIndex: proj?.zIndex ?? 0,
      }}
    />
  );
}

/**
 * Foreground overlay layer — every non-video, non-audio active entity:
 * Script (react/canvas-kind), Text, and Shape components, plus each
 * selected entity's rotate/scale gizmo. Pulled out of EntityRenderer.jsx's
 * JSX return, where this was the `activeOverlayItems.map(...)` block.
 *
 * Trickiest of the preview-layer extractions (per the roadmap) because the
 * gizmo overlay is a SIBLING of the rendered content div, not a child of
 * it — see the comment on `.preview-selection-gizmo` below for why that
 * matters for the transform math. Kept together in one component rather
 * than split further so that relationship stays obvious at a glance.
 */
export function OverlayLayer({
  items,
  selectedEntityId,
  onSelectEntity,
  onUpdateEntity,
  entities,
  scripts,
  mediaAssets,
  currentTime,
  fps,
  safeResWidth,
  safeResHeight,
  layerZIndexOf,
  canvasContainerRefs,
  handleMoveGizmoPointerDown,
  handleRotateGizmoPointerDown,
  handleScaleGizmoPointerDown,
  autoKeyEnabled = false,
  gizmoTool = 'move',
  onGizmo3DPointerDown,
  active3DHandle = null,
  onBodyDrag3DPointerDown,
}) {
  return items.map((item) => {
    const { entity, transform, localTransform } = item;
    const isSelected = entity.id === selectedEntityId;
    const textComp = entity.components.find((c) => c.type === 'TextRenderer');
    const displayText = textComp
      ? resolveTextRendererText(textComp, entity, entities, currentTime)
      : '';
    const shapeComp = entity.components.find((c) => c.type === 'ShapeRenderer');
    // Rendered box size at scale 1 -- shared by the scale-gizmo drag
    // math (handleScaleGizmoPointerDown) and, for the selected
    // entity, the selection-gizmo overlay below, so both agree on
    // what "the clip's own size" means. Same lookup both places
    // previously duplicated separately.
    //
    // A canvas-kind script has no authored width/height, but its container is
    // sized to the full project frame (see .canvas-render-container below). It
    // used to fall through to the 180x180 fallback, so its gizmo was a small
    // box in the middle of a frame-sized clip, the scale handles computed
    // against the wrong base, and a non-zero pivot landed in the wrong place.
    // Such a clip now uses the project resolution, like video clips do.
    const authoredWidth = (entity.components.find((c) => c.width))?.width;
    const authoredHeight = (entity.components.find((c) => c.height))?.height;
    const isCanvasClip = (entity.components || []).some((c) => {
      if (!isScriptComponent(c) || c.enabled === false) return false;
      const def = findScriptDef(scripts, c);
      return !!def?.code && detectScriptKind(def.code) === 'canvas';
    });
    const baseWidth = authoredWidth || (isCanvasClip ? safeResWidth : 180);
    const baseHeight = authoredHeight || (isCanvasClip ? safeResHeight : 180);
    // The gizmo box IS the whole frame: its handles/outline are drawn inside it
    // (see .is-full-frame in preview/gizmo.css) so they are not cut off at the
    // frame edge.
    const isFullFrameGizmo = isCanvasClip && !authoredWidth && !authoredHeight;
 
    // Script-driven visuals — every ScriptComponent renders by its
    // detected kind: 'react' components mount as inline React
    // elements; 'canvas' scripts get a container <div> driven
    // imperatively by hooks/useCanvasScriptDriver.js. Motion scripts
    // affect only the Transform (already applied by
    // computeActiveEntitiesAtTime) and render nothing here.
    const scriptComps = (entity.components || []).filter(
      (c) => isScriptComponent(c) && c.enabled !== false
    );
    // Name the boundary after the script(s) it wraps, so a render crash is
    // reported in the Console against the script that caused it.
    const boundaryScriptName = scriptComps
      .map((c) => scripts.find((s) => s.id === c.scriptId)?.name || c.scriptName)
      .filter(Boolean)
      .join(', ');
    const ReactComponentNodes = [];
    for (const comp of scriptComps) {
      const scriptDef = findScriptDef(scripts, comp);
      if (!scriptDef || !scriptDef.code) continue;
      if (detectScriptKind(scriptDef.code) !== 'react') continue;
      const CompiledComponent = getCompiledReactComponent(scriptDef.code);
      if (!CompiledComponent) continue;
      const localTime = currentTime - entity.startTime;
      // Resolve entity/asset reference props before rendering
      const schema = extractScriptProps(scriptDef.code);
      const resolvedProps = resolveScriptProps(comp.props || {}, schema, entities, mediaAssets);
      ReactComponentNodes.push(
        <CompiledComponent
          key={comp.scriptId}
          {...resolvedProps}
          frame={Math.round(localTime * fps)}
          time={localTime}
          duration={entity.duration}
        />
      );
    }
 
    const transitionFactor = item.transitionState
      ? (item.transitionState.type === 'in' ? item.transitionState.progress : (1 - item.transitionState.progress))
      : 1;

    const is3D = Boolean(item.is3D && item.projectedTransform);
    const proj = item.projectedTransform;
    // A mesh's geometry extends in Z beyond the layer's flat box, so the box
    // crossing the near plane does not mean the shape is gone — its faces are
    // clipped individually.
    const meshOn3DLayer = Boolean(shapeComp && is3DShape(shapeComp.shapeType) && is3D);
    // Which 3D gizmo this layer gets, if any: 'mesh' or 'flat' (Text, Script,
    // 2D Shape), null for anything not eligible (it keeps the 2D gizmo).
    const gizmoKind3D = is3D && proj ? get3DLayerKind(entity, item.is3D) : null;
    if (is3D && proj && !proj.inFrontOfCamera && !meshOn3DLayer) return null;
    // A mesh layer past the near plane still draws (its faces are clipped
    // individually), but its transformed div does not: the matrix would be
    // meaningless there and would leave an invisible hit area over the frame.
    const showLayerDiv = !is3D || !proj || proj.inFrontOfCamera;

    const renderX = is3D ? (proj.screenX - safeResWidth / 2) : transform.x;
    const renderY = is3D ? (proj.screenY - safeResHeight / 2) : transform.y;
    const renderScaleX = is3D ? proj.scaleX : transform.scaleX;
    const renderScaleY = is3D ? proj.scaleY : transform.scaleY;
    const renderRotX = is3D ? proj.rotationX : 0;
    const renderRotY = is3D ? proj.rotationY : 0;
    const renderRotZ = is3D ? proj.rotationZ : (transform.rotation || 0);

    const cssTransform = is3D
      ? (proj.cssTransform || `translate(calc(-50% + ${renderX}px), calc(-50% + ${renderY}px)) rotateX(${renderRotX}deg) rotateY(${renderRotY}deg) rotateZ(${renderRotZ}deg) scale(${renderScaleX}, ${renderScaleY})`)
      : `translate(calc(-50% + ${transform.x}px), calc(-50% + ${transform.y}px)) rotate(${transform.rotation}deg) scale(${transform.scaleX}, ${transform.scaleY})`;

    const computedZIndex = is3D ? proj.zIndex : ((isSelected ? 1000 : 0) + 100 + layerZIndexOf(item));

    return (
      <Fragment key={entity.id}>
      {showLayerDiv && (
      <div
        className={`preview-render-layer ${onUpdateEntity ? 'gizmo-draggable' : ''} ${isSelected && onUpdateEntity ? 'selected' : ''}`}
        style={{
          transform: cssTransform,
          // A 3D primitive on a 3D layer paints itself into a screen-space
          // canvas (see <Shape3DScreenCanvas>), leaving this div empty — which
          // would also leave it with nothing to click. Giving it the shape's own
          // box makes the projected card the hit area, matching where the mesh
          // sits, and the drag handlers keep working.
          ...(meshOn3DLayer
            ? { width: `${shapeComp.width || 140}px`, height: `${shapeComp.height || 140}px` }
            : null),
          // Shift rotation/scale origin to the pivot point. Same
          // formula as the video layer: pivotX/Y normalized × baseSize
          // gives the pixel offset from element center. Default 0,0 →
          // no offset → identical behavior to before.
          //
          // A 3D layer keeps a plain centre origin: its pivot is already
          // inside the projected matrix (camera3d buildLayerMatrix, in box
          // pixels). Shifting transform-origin by the pivot as well applied
          // it twice and made the matrix itself pivot-free.
          transformOrigin: is3D
            ? '50% 50%'
            : `calc(50% + ${(transform.pivotX ?? 0) * baseWidth}px) calc(50% + ${(transform.pivotY ?? 0) * baseHeight}px)`,
          opacity: (transform.opacity ?? 1) * transitionFactor,
          zIndex: computedZIndex,
          willChange: 'transform, opacity',
        }}
        onClick={(e) => {
          e.stopPropagation();
          onSelectEntity(entity.id);
        }}
        onPointerDown={(e) => {
          // Only the currently-selected entity is draggable directly;
          // a first click just selects (matches onClick above) and a
          // second press-drag on an already-selected clip moves it —
          // avoids fighting with the plain-click-to-select gesture.
          if (isSelected && onUpdateEntity) {
            // Every 3D Layer (Mesh or Flat) moves on the plane of its own z;
            // only a layer with 3D mode off keeps the 2D screen-space move.
            if (gizmoKind3D && onBodyDrag3DPointerDown) {
              onBodyDrag3DPointerDown(e, entity, item);
            } else {
              handleMoveGizmoPointerDown(e, entity, transform, localTransform);
            }
          }
        }}
      >
        <EntityErrorBoundary
          entityName={entity.name}
          scriptName={boundaryScriptName || undefined}
          resetKey={scriptComps.map((c) => c.scriptId).join(',')}
        >
          {/* React-kind component renderer */}
          {ReactComponentNodes}
 
          {/* Canvas-kind mount targets. The actual drawing happens
              imperatively inside engine/canvasRunner.js via
              onMount/onUpdate against these <div>s (driven by
              hooks/useCanvasScriptDriver.js); React only owns
              the container elements and their positions. One
              container per canvas-kind script, keyed by
              entity::scriptId so multiple canvas scripts on one
              entity stay independent. */}
          {scriptComps.map((comp) => {
            const scriptDef = findScriptDef(scripts, comp);
            if (!scriptDef?.code || detectScriptKind(scriptDef.code) !== 'canvas') return null;
            const mountKey = `${entity.id}::${comp.scriptId}`;
            return (
              <div
                key={mountKey}
                className="canvas-render-container"
                // BUG FIX: this container previously had no explicit
                // size, so it shrank to its content's natural size.
                // A canvas-kind script's <canvas style="width:100%;
                // height:100%"> has nothing to resolve "100%"
                // against without an explicitly-sized parent, so
                // the browser falls back to the element's raw
                // pixel attributes with no scaling applied — the
                // canvas rendered smaller than the full frame even
                // when canvasWidth/canvasHeight correctly equaled
                // the project resolution and Transform.scale was 1.
                // Sizing this div to the project's real resolution
                // (the same numbers passed to the script as
                // canvasWidth/canvasHeight — see canvasRunner.js)
                // makes the canvas's 100%/100% resolve against the
                // true frame size, so Scale=1, Position=(0,0) now
                // means "fills the frame" as expected.
                style={{
                  width: `${safeResWidth}px`,
                  height: `${safeResHeight}px`,
                }}
                ref={(el) => {
                  if (el) {
                    canvasContainerRefs.current[mountKey] = el;
                  } else {
                    delete canvasContainerRefs.current[mountKey];
                  }
                }}
              />
            );
          })}

          {/* Canvas Script Gizmo Overlay for interactive parameter/object editing */}
          {isSelected && scriptComps.length > 0 && onUpdateEntity && (
            <ScriptGizmoOverlay
              entity={entity}
              scripts={scripts}
              isSelected={isSelected}
              currentTime={currentTime}
              fps={fps}
              autoKeyEnabled={autoKeyEnabled}
              safeResWidth={safeResWidth}
              safeResHeight={safeResHeight}
              onUpdateEntity={onUpdateEntity}
            />
          )}
 
          {/* Image Component */}
          {entity.components
            .filter((c) => c.type === 'ImageRenderer')
            .map((c) => (
              <img
                key="image"
                src={c.src || entity.src}
                alt=""
                draggable={false}
                crossOrigin="anonymous"
                style={{ display: 'block', width: `${c.width}px`, height: `${c.height}px`, maxWidth: 'none' }}
              />
            ))}

          {/* Shape Component */}
          {shapeComp && (
            is3DShape(shapeComp.shapeType) ? (
              // Pass transform=null so drawShape3D only reads shapeComp.rotationX/Y/Z.
              // The parent div already handles position/rotateZ via CSS transform; 3D
              // camera projection handles rotateX/Y/Z via CSS too. Passing transform
              // here would double-apply those rotations.
              //
              // On a 3D layer the mesh is NOT drawn here: the div's `matrix3d`
              // would apply perspective a second time on top of the mesh's own.
              // It is rendered in screen space by <Shape3DScreenCanvas> below.
              is3D && proj ? null : <Shape3DCanvas shapeComp={shapeComp} proj={proj} />
            ) : (
              <div
                className="rendered-shape-node"
                style={{
                  width: `${shapeComp.width || 180}px`,
                  height: `${shapeComp.height || 180}px`,
                  backgroundColor: shapeComp.color || '#ffffff',
                  borderColor: shapeComp.strokeColor || '#38bdf8',
                  borderWidth: `${shapeComp.strokeWidth || 0}px`,
                  borderStyle: shapeComp.strokeWidth ? 'solid' : 'none',
                  // Roundness — `?? 0` (not `||`) so an explicit 0 is
                  // respected instead of silently falling back to a
                  // default radius. Previously `shapeComp.borderRadius
                  // ? ... : '12px'` meant a shape could never actually
                  // render with sharp corners: 0 is falsy in JS, so it
                  // always fell through to the 12px default regardless
                  // of what the Inspector's Roundness field was set to.
                  borderRadius:
                    shapeComp.shapeType === 'circle'
                      ? '50%'
                      : `${shapeComp.borderRadius ?? 0}px`,
                }}
              />
            )
          )}
 
          {/* Text Component */}
          {textComp && (
            <div
              className="rendered-text-node"
              style={{
                fontSize: `${textComp.fontSize || DEFAULT_TEXT_FONT_SIZE}px`,
                color: textComp.fontColor || DEFAULT_TEXT_FONT_COLOR,
                fontFamily: cssFontFamily(textComp.fontFamily || DEFAULT_TEXT_FONT_FAMILY),
                fontWeight: textComp.fontWeight || DEFAULT_TEXT_FONT_WEIGHT,
                textShadow: textComp.shadowColor
                  ? `0 0 ${textComp.shadowBlur || 14}px ${textComp.shadowColor}`
                  : '0 3px 12px rgba(0,0,0,0.9)',
              }}
            >
              {displayText}
            </div>
          )}
        </EntityErrorBoundary>
      </div>
      )}
 
      {/* 3D primitive on a 3D layer: drawn through the scene camera in screen
          space, as a sibling of the transformed div so the layer's CSS
          `matrix3d` cannot apply perspective on top of the mesh's own. */}
      {meshOn3DLayer && proj && (
        <Shape3DScreenCanvas
          shapeComp={shapeComp}
          proj={proj}
          width={safeResWidth}
          height={safeResHeight}
          // Same fade the layer's own div applies (layer opacity × transition),
          // since this canvas is a sibling and inherits neither.
          opacity={(transform.opacity ?? 1) * transitionFactor}
        />
      )}

      {/* 3D Transform Gizmo (Move / Rotate / Scale) for a selected 3D Layer. A Flat
          Layer (Text, Script, 2D Shape) has no thickness: no Z-scale handle, and
          its outline is the projected Layer Box instead of the 2D rectangle. */}
      {isSelected && onUpdateEntity && gizmoKind3D && proj && (
        <Gizmo3D
          key={`${entity.id}-gizmo-3d`}
          projectedTransform={proj}
          activeTool={gizmoTool}
          activeHandle={active3DHandle}
          width={safeResWidth}
          height={safeResHeight}
          flat={gizmoKind3D === 'flat'}
          showLayerBox={gizmoKind3D === 'flat'}
          zIndex={Math.max(1000 + 100 + layerZIndexOf(item), (proj.zIndex ?? 0) + 50)}
          onHandlePointerDown={(handle, e) => {
            onGizmo3DPointerDown?.(e, entity, item, handle, gizmoTool);
          }}
        />
      )}

      {/* Selection outline + rotate/scale gizmo handles — a SIBLING
          of .preview-render-layer above, not a child of it. The
          content div carries `scale(transform.scaleX,
          transform.scaleY)` (the entity's own Scale), and this
          overlay deliberately does NOT inherit that: it's
          positioned with the same translate+rotate but sized
          explicitly to the entity's actual on-screen box
          (baseWidth/baseHeight * scaleX/scaleY, in project px), so
          border thickness and handle size only ever need to
          counter-scale against view zoom (--view-scale) — dividing
          by the entity's own scale is no longer needed anywhere,
          because this element was never scaled by it in the first
          place. Kept in the same z-index band as the content div
          (right after it, translate(-50%,-50%) centered the same
          way) so it still visually tracks the clip 1:1. */}
      {isSelected && onUpdateEntity && showLayerDiv && !gizmoKind3D && (
        <div
          key={`${entity.id}-gizmo`}
          className={`preview-selection-gizmo${isFullFrameGizmo ? ' is-full-frame' : ''}`}
          style={{
            transform: `translate(calc(-50% + ${transform.x}px), calc(-50% + ${transform.y}px)) rotate(${transform.rotation}deg)`,
            // Same pivot origin as the content layer above so the
            // gizmo outline and the content element rotate around
            // the same world-space point.
            transformOrigin: `calc(50% + ${(transform.pivotX ?? 0) * baseWidth}px) calc(50% + ${(transform.pivotY ?? 0) * baseHeight}px)`,
            width: `${baseWidth * (transform.scaleX || 1)}px`,
            height: `${baseHeight * (transform.scaleY || 1)}px`,
            zIndex: 1000 + 100 + layerZIndexOf(item),
          }}
        >
          {/* Rotate handle — small circle above the clip, drag to
              rotate around the clip's pivot point. */}
          <div className="gizmo-rotate-stem" />
          <div
            className="gizmo-rotate-handle"
            title="Drag to rotate (hold Shift to snap to 15°)"
            onPointerDown={(e) => handleRotateGizmoPointerDown(e, entity, transform, localTransform, baseWidth, baseHeight)}
          />
 
          {/* Scale handles — one small square at each of the clip's
              4 corners, drag any of them to resize from that
              corner. Hold Shift to lock the aspect ratio the clip
              had at drag start. Each corner tells
              handleScaleGizmoPointerDown which direction is
              "outward" for it, so dragging the top-left corner
              up-left grows the clip the same way dragging the
              bottom-right corner down-right always did. */}
          <div
            className="gizmo-scale-handle gizmo-scale-handle-tl"
            title="Drag to scale (hold Shift to keep aspect ratio)"
            onPointerDown={(e) => handleScaleGizmoPointerDown(e, entity, transform, localTransform, 'tl', { baseWidth, baseHeight })}
          />
          <div
            className="gizmo-scale-handle gizmo-scale-handle-tr"
            title="Drag to scale (hold Shift to keep aspect ratio)"
            onPointerDown={(e) => handleScaleGizmoPointerDown(e, entity, transform, localTransform, 'tr', { baseWidth, baseHeight })}
          />
          <div
            className="gizmo-scale-handle gizmo-scale-handle-bl"
            title="Drag to scale (hold Shift to keep aspect ratio)"
            onPointerDown={(e) => handleScaleGizmoPointerDown(e, entity, transform, localTransform, 'bl', { baseWidth, baseHeight })}
          />
          <div
            className="gizmo-scale-handle gizmo-scale-handle-br"
            title="Drag to scale (hold Shift to keep aspect ratio)"
            onPointerDown={(e) => handleScaleGizmoPointerDown(e, entity, transform, localTransform, 'br', { baseWidth, baseHeight })}
          />
        </div>
      )}
      </Fragment>
    );
  });
}