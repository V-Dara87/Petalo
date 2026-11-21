# Dopesheet shows 3D Transform axes

Status: implemented. Written down as a note. Triage: ready-for-agent (no issue tracker configured, so it lives in .scratch like the other specs).

## Problem Statement

When a layer is a 3D Layer, the Inspector's Transform card shows the 3D axes (Position Z, Rotation X/Y, Scale Z, Pivot Z). The Dopesheet does not. Those parameters can be keyframed from the Inspector, but their lanes and keyframes are invisible in the Dopesheet and Graph view, so the user cannot see, move, copy or edit them there.

## Solution

The Dopesheet builds its Transform parameter list from the same field groups the Inspector uses, chosen by the layer's 3D mode. A 3D Layer shows every 3D axis as its own lane. A 2D layer looks exactly as before.

## User Stories

1. As an animator, I want a Z lane for Position on a 3D Layer, so that I can see and edit depth keyframes.
2. As an animator, I want Rotation X, Rotation Y and Rotation Z lanes on a 3D Layer, so that I can animate tilts and spins.
3. As an animator, I want a Scale Z lane on a 3D Layer, so that depth scaling is visible next to X and Y.
4. As an animator, I want a Pivot Z lane on a 3D Layer, so that I can animate the point the layer rotates about.
5. As an animator, I want the Dopesheet lanes to match the Inspector fields, so that nothing I can keyframe is hidden.
6. As an animator, I want the new lanes to appear as soon as I switch a layer to 3D, so that I do not have to reselect the clip.
7. As an animator, I want a 2D layer to keep the compact list (X, Y, Rotation, Scale X/Y, Pivot X/Y, Opacity, Speed), so that the panel is not cluttered.
8. As an animator, I want 3D keyframes to be kept when I switch a layer back to 2D, so that toggling 3D never destroys work.
9. As an animator, I want those hidden keyframes to return when I switch 3D back on, so that the toggle is safe.
10. As an animator, I want the 3D lanes to work with "Keyframed Only", so that I can focus on animated axes.
11. As an animator, I want to select, drag, copy and paste keyframes on 3D lanes like any other lane, so that editing is consistent.
12. As an animator, I want the 3D axes in the Graph view, so that I can shape their curves.
13. As an animator, I want value cells on the 3D lanes, so that I can type exact values.
14. As an animator, I want clear labels (X, Y, Z, Rotation X°, Rotation Y°, Rotation Z°, Scale Z, Pivot Z), so that I know which axis I am editing.
15. As an animator, I want keyframe presets to include the 3D lanes when saved from a 3D layer, so that I can reuse 3D motion.
16. As an animator, I want a preset saved from a 3D layer to still apply to a 2D layer by matching the lanes they share, so that presets stay useful.
17. As a developer, I want one source of truth for the Transform field list, so that the Inspector and Dopesheet cannot drift apart again.

## Implementation Decisions

- The Dopesheet reads the layer's 3D mode from its Transform component and asks the shared Transform field-group provider for the matching groups (2D or 3D).
- The same choice is used everywhere the Dopesheet builds its Transform list: the visible lanes, the keyframe-preset targets and the component field schema lookup. A Transform list built any other way is a bug.
- The flat list builder is unchanged. Position axes keep bare labels (X, Y, Z); other groups are prefixed (Rotation X°, Scale Z, Pivot Z).
- The Dopesheet no longer imports the fixed 2D group constant for Transform.
- No data changes. The 3D fields were already keyframeable from the Inspector and are stored in the same keyframe tracks. Hiding them in 2D is display-only.
- The Rotation Z lane keeps the existing field name for the 2D rotation, so old keyframes carry over.

## Testing Decisions

- A good test checks external behaviour: which lanes (labels and field names) a layer gets, not how the list is built.
- Highest seam: the pure Dopesheet list builder, fed by the shared field groups. This is the only seam needed.
- Test added: the 3D groups produce exactly X, Y, Z, Rotation X°/Y°/Z°, Scale X/Y/Z, Pivot X/Y/Z, Opacity, Speed, with the right field names.
- Prior art: the existing 2D list test and the Inspector field-group test for 3D axes.

## Out of Scope

- Changing the Inspector Transform card.
- New 3D features (gizmos, camera, auto-orient lanes).
- Migrating or deleting keyframes when 3D is toggled.
- Per-axis colours or grouping of axes into collapsible vector rows in the Dopesheet.

## Further Notes

- Root cause: the Dopesheet hard-wired the 2D field groups for Transform, so Z and the other 3D axes never appeared.
- Open question for later: whether the Dopesheet should group axes (Position, Rotation, Scale) into collapsible rows, as After Effects does.