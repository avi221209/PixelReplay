# PixelReplay — 16×16 Sprite Editor

A zero-dependency **16×16 DOM-grid sprite editor** with a matte warm-charcoal workstation layout, grouped branching Undo/Redo, undoable Clear, iterative Flood Fill, crisp 512×512 PNG export, `localStorage` persistence, and a real-time **Time-Lapse Replay** engine.

Built strictly with **Vanilla HTML5, CSS3, and ES6+ JavaScript**. The main 16×16 canvas is 256 pure `<div>` elements inside a CSS Grid (`grid-template-columns: repeat(16, 1fr)`) with zero external fonts, frameworks, or icon packs. An offscreen `<canvas>` is created temporarily only inside `exportPNG()` to download artwork.

![PixelReplay Demo](./assets/demo.gif)

---

## Features

- **Pure DOM 16×16 Grid:** 256 data-attributed cells (`data-index`, `data-row`, `data-col`) over a matte checkerboard backdrop with toggleable hairline gridlines and a dual black/white hover reticle.
- **Event Delegation & Smooth Pointer Painting:** `pointerdown`, `pointermove`, and `pointerleave` attach solely to `#pixel-grid` (0 per-cell listeners). `pointerup` and `pointercancel` attach to `window` so releasing outside the canvas cleanly ends the stroke. Uses `document.elementFromPoint()` for touch/mouse accuracy and Bresenham line interpolation (`paintLineDuringStroke`) so fast drags fill gaps. Leaving the grid bounds resets `lastPaintedIndex` (gaps inside the grid do not).
- **Tools:**
  - **Brush (`B`)** — Paints single pixels or continuous interpolated drag strokes.
  - **Eraser (`E`)** — Clears pixels back to `null` (transparent).
  - **Flood Fill (`G`)** — Iterative BFS flood fill recorded as a single undoable action.
  - **Gridlines toggle** — Shows/hides crisp 1px cell gridlines (remains usable during replay).
- **16-Color Paint Box + Custom Color Picker:** Synchronized swatch grid, foreground preview, native `<input type="color">`, and live uppercase hex readout. Default foreground color is warm amber `#F4B41B`.
- **Grouped, Branching Undo / Redo + Undoable Clear:** Continuous drags, flood fills, and **Clear** actions each push one entry to `undoStack`; making a new edit after Undo clears `redoStack`.
- **Time-Lapse Replay Engine:** Plays back `undoStack` from a blank grid with a single active timer (`scheduleReplayTimer`), immediate `1x` / `2x` / `4x` speed rescheduling mid-delay, stepped stroke ticks, `LOCKED · REPLAYING` status readout, safe **Stop** restore, and safe cancellation on **Clear**.
- **Crisp PNG Export:** Offscreen `512×512` `<canvas>` (`imageSmoothingEnabled = false`, 32×32 px per pixel) downloads `pixelreplay-artwork.png`.
- **Hardened `localStorage` Persistence:** Saves `{ gridState, undoStack, redoStack }` under `pixelreplay_state_v1` (never saves during replay). Resets both canvas and history if saved `gridState` is invalid, rejects unknown action types, invalid colors/indices, duplicate indices per action, and no-op entries (`prevColor === nextColor`).

---

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+Z` / `Cmd+Z` | Undo last stroke, fill, or clear |
| `Ctrl+Y` / `Cmd+Shift+Z` | Redo undone action |
| `B` | Switch to **Brush** |
| `E` | Switch to **Eraser** |
| `G` | Switch to **Flood Fill** |

> Art-changing shortcuts and controls are blocked while replay is active or when focus is inside an input field.

---

## Project Structure

```text
.
├── index.html   # Top menu bar, 3-part docked workbench, timeline bar, inline SVG icons
├── styles.css   # Matte warm-charcoal workstation theme, AA contrast, reduced-motion, responsive <768px
├── app.js       # Event delegation, Bresenham strokes, Undo/Redo, Clear, Flood Fill, Replay, PNG export
└── README.md    # Documentation, data schema, and replay logic
```

---

## Data Structure & Persistence

- `gridState` (`Array<string | null>` of length `256`): Flat source of truth mapping index `0–255` to a lowercase `#rrggbb` hex string or `null` (empty).
- `undoStack` (`Array<Action>`): Chronological history of committed actions (`brush`, `eraser`, `fill`, `clear`). Also serves as the single source of truth for Replay.
- `redoStack` (`Array<Action>`): Popped actions awaiting Redo; cleared (`redoStack = []`) when any new edit (including a non-empty `clear`) commits.
- `currentStrokeChanges` (`Map<number, Change>`): Active stroke buffer keyed by `cellIndex` so each cell is recorded at most once per drag.

Every action in `undoStack` / `redoStack` uses this exact schema:

```js
{
  type: 'brush' | 'eraser' | 'fill' | 'clear',
  timestamp: 1734757365123,
  changes: [
    { index: 18, prevColor: null, nextColor: '#f4b41b' },
    // ...one unique entry per changed cell; no-ops (prevColor === nextColor) are skipped
  ]
}
```

### Stroke Deduplication & Fast-Drag Handling

1. During a drag, `paintLineDuringStroke(fromIndex, toIndex)` ([app.js](./app.js#L522-L552)) fills any skipped cells between pointer events using Bresenham's line algorithm.
2. Each visited cell goes through `paintCellDuringStroke(index)` ([app.js](./app.js#L499-L520)), which guards `Map` writes with `!currentStrokeChanges.has(index)` and skips `prevColor === nextColor` so re-entering a cell never overwrites its original `prevColor`.
3. Moving outside `el.grid.getBoundingClientRect()` (mouse `pointerleave` or touch `pointermove` out of bounds — [app.js](./app.js#L463-L471), [app.js](./app.js#L602-L629)) resets `lastPaintedIndex = null` so re-entering does not draw an unwanted line across the canvas. Gaps inside grid bounds do not reset it.
4. On `window` `pointerup` / `pointercancel`, `commitActiveStroke()` ([app.js](./app.js#L554-L576)) pushes a single action if `currentStrokeChanges.size > 0`, clears `redoStack = []`, and persists to `localStorage`.

### Undoable Clear

`clearBoard()` ([app.js](./app.js#L857-L889)) cancels any active replay first, collects all non-null cells as `{ index, prevColor, nextColor: null }`, pushes `{ type: 'clear', timestamp: Date.now(), changes }` to `undoStack`, clears `redoStack`, and saves. Clicking **Clear** on an already blank board is a no-op and pushes nothing. Because `clear` is a normal action in `undoStack`, **Undo**, **Redo**, **Replay**, step/stroke counters, timeline ticks, and `sanitizeStack()` all handle it uniformly.

### Persistence Safety

- `saveState()` ([app.js](./app.js#L238-L247)) returns early when `isReplaying` is `true`, so a half-replayed frame is never persisted.
- `loadState()` ([app.js](./app.js#L249-L287)) resets `gridState`, `undoStack`, and `redoStack` together if JSON parsing fails or if `gridState` is missing, not length 256, or contains an invalid cell value.
- `sanitizeStack()` ([app.js](./app.js#L216-L236)) and `sanitizeChanges()` ([app.js](./app.js#L186-L214)) restrict `type` to `brush | eraser | fill | clear`, reject invalid indices/colors, drop duplicate indices within an action, and reject no-op entries (`prevColor === nextColor`).

---

## Replay Engine Logic

Replay reads **directly from `undoStack`** (no separate log), so undone strokes in `redoStack` are automatically excluded:

1. `startReplay()` ([app.js](./app.js#L777-L800)) defensively calls `cancelReplay()`, clears **only** the visible DOM (`renderBlankBoardDOM()`), sets `isReplaying = true` (locking edits, Undo/Redo, tools, palette, color picker, export, and shortcuts), and schedules the first step.
2. `scheduleReplayTimer(fn, baseDelay, minDelay)` ([app.js](./app.js#L752-L764)) always clears any prior `replayTimer` before setting a new one, guaranteeing **at most one timer** runs at any time.
3. `runReplayStep()` ([app.js](./app.js#L802-L846)) renders each `{ index, nextColor }` in chronological order with type-specific base delays (`75ms` brush/eraser, `18ms` fill, `10ms` clear, `160ms` inter-stroke pause at `1x`).
4. `setReplaySpeed(speed)` ([app.js](./app.js#L433-L451)) updates `replaySpeed` (`1`, `2`, or `4`) and, if a replay timer is currently pending, calculates elapsed time and immediately reschedules that timer with the remaining delay at the new speed.
5. `stopReplay()` ([app.js](./app.js#L848-L852)) cancels the timer, restores the authoritative `gridState` via `renderFullBoard()`, and unlocks controls. **Clear** calls `cancelReplay()` first, then records the undoable `clear` action (if non-empty) and renders the blank board.

---

## Running Locally

Open `index.html` directly in any modern browser (uses standard deferred script loading so it works over both `file://` and local HTTP servers with zero build steps).
