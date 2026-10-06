# Media Concept Board — Kiro Build Specification

## 0. EXECUTION RULE

Build the application described below in the current workspace. Do not merely explain it, scaffold a partial implementation, or paste example code into chat.

Before changing anything:
1. Inspect the entire workspace and existing project files.
2. Determine whether an application already exists. Preserve useful existing work instead of replacing working code blindly.
3. Inspect package.json, lockfile, tsconfig, Vite config, source tree, and any existing assets.
4. Use the actual files and installed dependencies as the source of truth.
5. If the project does not yet exist, initialize the complete project in this workspace.
6. Implement the feature set completely, then run the application and verify it in a real browser.
7. Fix every build, TypeScript, runtime, interaction, and console error found during verification.
8. Do not declare completion until the acceptance checklist at the end passes.

Do not invent tools, files, APIs, requirements, screenshots, or existing functionality.
Do not write statements such as "I don't have terminal access" or "I cannot inspect the repository". You have the project environment; inspect it directly.
Do not stop after creating files. Build and test the actual application.

---

# 1. PRODUCT

Create a polished desktop-first **Media Concept Board**: an infinite-feeling visual workspace for arranging images, videos, and text notes/labels on a freeform board.

The application must feel like a serious visual design tool, not a generic CRUD dashboard.

Core interaction model:

- The board is the main workspace.
- Users can pan the board and zoom in/out.
- Media objects are DOM elements, not a single HTML canvas.
- Every object can be selected.
- A selected object gets a visible transformation box.
- Selected objects can be dragged, resized, rotated, and snapped.
- Transformations must remain correct at every zoom level.
- Images and videos preserve their aspect ratio by default.
- Text remains editable without breaking board manipulation.
- Clicking empty board space deselects.
- Keyboard shortcuts work reliably.
- Controls must never feel detached from the object being edited.

Use native DOM media:
- <img> for images.
- <video> for videos.
- normal DOM text/textarea/contenteditable for text.

Do NOT render the entire board into an HTML canvas.

---

# 2. TECHNOLOGY

Use:

- React
- TypeScript
- Vite
- CSS/Tailwind only if it is genuinely useful for this project
- react-moveable for object manipulation
- react-zoom-pan-pinch for board viewport navigation
- lucide-react or the project's existing icon system for icons

Do not replace an existing working framework without a concrete reason.

Do not pin obsolete package versions from this prompt.
Inspect the currently available package versions and use compatible versions.
At present, react-moveable's latest npm release is 0.56.0 and react-zoom-pan-pinch is actively maintained; verify compatibility before installing/updating anything.

Avoid unnecessary dependencies.

No backend is required for the first version.
No authentication is required.
No cloud database is required.
No external paid API is required.

---

# 3. VISUAL DESIGN

Design direction:

- Minimal, premium, professional creative-tool UI.
- Dark neutral application chrome.
- Large uncluttered board area.
- Subtle grid/dot background.
- Floating controls with restrained borders and shadows.
- No giant cards.
- No excessive rounded containers.
- No gradients used merely because they look "AI generated".
- No random decorative illustrations.
- No fake statistics/dashboard panels.
- No emoji UI.
- Use consistent line icons.
- Typography should be clean and readable.
- Controls should have clear hover/focus states.
- The board must remain visually dominant.

The application should look appropriate for an interior/architectural concept-board workflow.

---

# 4. BOARD / VIEWPORT

Implement a real board viewport with:

- Pan.
- Wheel zoom.
- Trackpad zoom where supported.
- Optional pinch support where supported.
- Zoom range approximately 10%–400%.
- Smooth zooming.
- Zoom centered around the pointer when practical.
- Reset viewport control.
- Fit/center board content control if practical.
- No arbitrary 5000x5000 hard limit pretending to be an infinite canvas.

The board can be implemented as a very large logical workspace or an infinite-feeling viewport, but users must not visibly hit an artificial edge during normal use.

CRITICAL COORDINATE RULE:

The viewport transform and object transforms are separate systems.

Viewport zoom/pan must never corrupt an object's:
- x
- y
- width
- height
- rotation

Dragging an object at 25%, 50%, 100%, 200%, and 400% zoom must move it by the same logical board distance.

Do not calculate object positions from screen pixels without compensating for viewport scale.

Do not use fragile parsing of arbitrary CSS transform matrices as the primary state-management mechanism.

Keep canonical object geometry in application state:
- x
- y
- width
- height
- rotation

Render those values into CSS.
During Moveable interaction, update the canonical state using Moveable's event data rather than reverse-engineering the browser's final transform matrix.

---

# 5. OBJECT MODEL

Use a strongly typed discriminated union.

Every object has:

- id
- type
- x
- y
- width
- height
- rotation
- zIndex
- locked
- hidden

Image object:
- src
- alt
- objectFit

Video object:
- src
- poster if available
- loop
- muted
- autoplay
- currentTime if useful

Text object:
- text
- fontSize
- fontFamily
- fontWeight
- color
- backgroundColor
- textAlign
- lineHeight

Do not use loosely typed "any" for the board model.

---

# 6. SELECTION

Selection must be reliable.

Required behavior:

- Click object -> select it.
- Click empty board -> deselect.
- Clicking a selected object keeps it selected.
- Clicking controls inside an object must not accidentally deselect the object.
- Selection outline/handles are visible only when selected.
- Selected object is visually obvious but not ugly.
- Escape -> deselect.
- Delete / Backspace -> delete selected object unless the user is actively editing text or another input.
- Multiple selection is not required unless the existing project already supports it; do not fake multi-selection.

Do not automatically change z-index merely because an object was selected.
Selection and layer ordering are separate concepts.

---

# 7. MOVEABLE TRANSFORMATIONS

Use react-moveable correctly.

Required:

- Drag.
- Resize.
- Rotate.
- Snapping.
- Visible resize handles.
- Rotation handle.
- Correct behavior with rotated objects.
- Correct behavior after repeated transformations.
- Correct behavior after zooming.
- Correct behavior after selecting another object and returning to the first object.

Images/videos:
- Keep aspect ratio by default during resize.
- Provide a deliberate modifier or control for free-ratio resizing only if implemented cleanly.

Text:
- Resizable width/height.
- Font size remains independent from board geometry unless explicitly changed by the text inspector.
- Do not accidentally stretch glyphs horizontally/vertically as a substitute for changing text size.

CRITICAL:

Do not implement Moveable by:
- overwriting the object's entire CSS transform with an event transform while storing x/y/rotation separately;
- then reading matrix.m41/m42 later;
- then trying to reconstruct rotation from a matrix.

That approach causes transform drift and rotation/position bugs.

Choose one canonical transform strategy and use it consistently.

The safest architecture is:
- state owns x/y/width/height/rotation;
- Moveable events calculate the new canonical values;
- React renders the object from those values;
- no hidden transform state is allowed to diverge from application state.

---

# 8. PANNING VS OBJECT DRAGGING

This is a critical interaction requirement.

When the user drags an object:
- move the object.

When the user drags empty board space:
- pan the board.

These interactions must never fight each other.

Clicking/dragging a media object must not unexpectedly pan the viewport.
Panning the viewport must not accidentally move the selected object.

If the chosen viewport library needs target exclusions or pointer-event handling, implement them explicitly.

Verify this manually at multiple zoom levels.

---

# 9. IMAGE SUPPORT

Add Image must open a native file picker.

Accept common image formats.

After selecting an image:
- create a local object URL;
- add the image to the board;
- preserve intrinsic aspect ratio;
- choose a sensible initial size;
- place it near the current viewport center;
- select it immediately.

Support drag-and-drop from the desktop/file browser onto the board if practical.

Do not use remote Unsplash/demo URLs as required application data.

Do not depend on an internet connection for the basic board to function.

Object URLs must be cleaned up when objects are permanently removed or otherwise no longer needed.

Broken image sources must display a controlled fallback rather than crashing the board.

---

# 10. VIDEO SUPPORT

Add Video must open a native file picker.

Accept common browser-supported video formats.

Each video must use native <video>.

Required controls:
- play/pause
- mute/unmute
- loop on/off
- visible progress/scrubber
- current time / duration where practical

Controls should be contextual to the selected/hovered video, not permanently covering the whole board.

Video playback must not interfere with object selection or board panning.

When a video is selected:
- its transform handles remain usable;
- clicking its playback controls must not start dragging the object.

Autoplay is not required.
Default new videos to muted unless there is a strong reason otherwise.

Do not use remote sample video URLs.

---

# 11. TEXT OBJECTS

Add Text creates a text object and selects it.

Text behavior:

- Double-click selected text -> enter edit mode.
- Editing must use a real textarea/contenteditable.
- Text cursor must work normally.
- Enter/newline behavior must be normal.
- Escape exits editing without destroying the existing text.
- Blur commits edits.
- Empty text is allowed but should have a subtle editing placeholder.
- Text selection must be possible.
- Delete/Backspace keyboard shortcuts must NOT delete the whole object while typing/editing.

Inspector controls should include at least:
- font size
- font weight
- text color
- background color
- alignment

Do not make text editing dependent on a canvas text API.

---

# 12. TOOLBAR

Create a compact floating top toolbar.

Required actions:
- Add Image
- Add Video
- Add Text
- Undo
- Redo
- Reset/Clear board
- Reset viewport / fit content

If an action is unavailable, disable it instead of silently doing nothing.

Do not label "Reset" as "Clear" if the behavior is actually different.

Reset board must have an intentional behavior:
- either restore the initial empty state,
- or restore the saved initial demo state.

Choose one and make it consistent.

Do not silently delete user work without a clear action.

---

# 13. CONTEXTUAL INSPECTOR

When an object is selected, show a compact contextual inspector.

At minimum:
- object type
- delete
- duplicate
- bring to front
- send to back
- lock/unlock
- hide/show

Type-specific controls:
- image: fit mode if implemented
- video: loop/mute/play controls
- text: font size, weight, colors, alignment

Do not create controls that are visually present but non-functional.

Every visible button must perform a real action.

---

# 14. LAYERS

Implement deterministic z-ordering.

Required actions:
- Bring to front.
- Send to back.
- Move forward if easy.
- Move backward if easy.

Do not use array order accidentally as the only layer model if zIndex is already stored.

Do not change layer order just because an object is selected.

---

# 15. UNDO / REDO

Implement basic undo/redo for board mutations.

At minimum cover:
- add
- delete
- move
- resize
- rotate
- text edit
- property changes
- layer changes

Do not record hundreds of history entries per pointer-move event.
Coalesce a single drag/resize/rotate interaction into one undoable operation.

Keyboard:
- Ctrl+Z undo
- Ctrl+Y redo
- Ctrl+Shift+Z redo

Do not intercept these shortcuts while the user is typing in a text input unless appropriate.

---

# 16. PERSISTENCE

Persist board state locally.

Use localStorage or IndexedDB; choose the simplest robust option.

Persist:
- objects
- viewport state if useful

Do NOT attempt to serialize File objects directly.

If local object URLs are used, understand that object URLs do not survive a browser reload. If persistence of uploaded media across reloads is required, use IndexedDB/blob storage rather than pretending localStorage can store the media.

At minimum, the app must not crash if persisted media references become unavailable.

---

# 17. RESPONSIVE BEHAVIOR

Desktop is the primary target.

The board must still behave sensibly on smaller screens.

Do not allow the toolbar or inspector to become inaccessible because of viewport size.

Do not hard-code dimensions that only work on one monitor resolution.

---

# 18. ERROR HANDLING

Never let one malformed media item crash the entire board.

Handle:
- invalid file
- unsupported file
- failed image load
- failed video load
- video play rejection
- corrupted persisted state
- missing media
- empty board

Use controlled UI states.

No uncaught React errors in normal use.

No console errors in the finished application.

---

# 19. ARCHITECTURE

Keep responsibilities separated.

Suggested structure:

src/
  components/
    Board/
    Media/
    Inspector/
    Toolbar/
  hooks/
  state/
  types/
  utils/
  App.tsx
  main.tsx

Do not create unnecessary abstractions just to make the code look "architected".

The state layer should be the single source of truth for board objects.

Avoid:
- duplicated object geometry state
- hidden DOM-only state
- global mutable variables
- giant monolithic App.tsx
- any type
- magic numbers scattered throughout components

---

# 20. INITIAL STATE

Do not require internet-hosted demo media.

Start with an empty board plus a clear, polished empty-state hint such as:

"Drop images, videos, or text here to build your concept board."

The empty state must disappear naturally once content is added.

If the existing repository already contains local sample media, it may be used for a starter composition after inspecting it.

---

# 21. VISUAL QUALITY REQUIREMENTS

The finished application must not look like a default Tailwind starter.

Pay attention to:

- spacing
- hierarchy
- icon sizing
- hover states
- focus states
- selection visuals
- transform handle styling
- board background
- toolbar positioning
- inspector positioning
- media corner radius
- text readability
- dark/light contrast

Do not overdecorate.

The content itself should dominate the interface.

---

# 22. IMPLEMENTATION ANTI-PATTERNS — STRICTLY FORBIDDEN

Do NOT:

- fabricate unavailable files;
- fabricate APIs;
- claim functionality that was not implemented;
- leave TODO placeholders for core features;
- use fake buttons;
- use alert() for normal UI;
- use remote demo media as required content;
- use emoji as UI icons;
- use a canvas for all media rendering;
- hard-code a 5000x5000 "infinite" board;
- parse CSS matrices as the primary state model;
- mix viewport transforms with object transforms;
- make selection automatically reorder layers;
- delete objects when the user is merely editing text;
- let board panning compete with object dragging;
- silently swallow errors;
- leave TypeScript errors;
- leave unused broken code;
- stop after npm install;
- stop after a successful TypeScript compile without testing the UI;
- report success without actually verifying interactions.

---

# 23. REQUIRED VERIFICATION

After implementation:

1. Run the project's dependency install/update only when needed.
2. Run the production build.
3. Start the dev server.
4. Open the real application in a browser.
5. Verify there are no console errors.
6. Verify the page renders correctly.
7. Test:
   - add image
   - add video
   - add text
   - select/deselect
   - drag
   - resize
   - rotate
   - snapping
   - zoom
   - pan
   - drag at different zoom levels
   - text editing
   - video controls
   - delete
   - duplicate
   - layer ordering
   - lock
   - undo
   - redo
   - reset viewport
   - reset board
8. Specifically test an object after:
   - moving it;
   - rotating it;
   - resizing it;
   - zooming the board;
   - selecting another object;
   - selecting the original object again.
9. Confirm its geometry is still correct.
10. Confirm no interaction causes accidental viewport movement or object movement.
11. Fix all discovered issues before finishing.

Use the browser/dev-server verification tools available in the environment. Do not rely only on static code inspection.

---

# 24. DEFINITION OF DONE

The task is complete only when ALL of the following are true:

- The application builds successfully.
- TypeScript passes.
- The dev server runs.
- The actual browser UI loads.
- No normal-use console errors remain.
- Images work.
- Videos work.
- Text works.
- Selection works.
- Drag works.
- Resize works.
- Rotation works.
- Snapping works.
- Pan works.
- Zoom works.
- Pan and object drag do not conflict.
- Transformations remain correct at different zoom levels.
- Layer controls work.
- Delete works.
- Undo/redo work.
- Text keyboard behavior is correct.
- Media controls do not break selection/dragging.
- Empty state works.
- Reset behavior is deterministic.
- No required feature is represented by a non-functional placeholder.
- No remote demo media is required.
- No fake "infinite canvas" limitation is exposed.
- No stale scaffold or contradictory implementation remains.

When finished, report only:
1. files changed/created;
2. build result;
3. browser verification result;
4. any remaining limitation that is genuinely unavoidable.

Do not claim "production-ready" unless the above checks actually passed.
