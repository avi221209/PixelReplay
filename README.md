# PixelReplay — 16×16 Pixel Art Studio

A tactile, zero-dependency **16×16 DOM-grid pixel art editor** with grouped Undo/Redo history, iterative Flood Fill, crisp 512×512 PNG export, `localStorage` persistence, and a real-time **Time-Lapse Replay** engine.

Built strictly with **Vanilla HTML5, CSS3, and ES6+ JavaScript**. The main 16×16 canvas uses 256 pure `<div>` elements inside a CSS Grid (`grid-template-columns: repeat(16, 1fr)`) with zero external libraries or icon packs. An offscreen `<canvas>` is created temporarily only inside `exportPNG()` to download artwork.

![PixelReplay Demo](./assets/demo.gif)

---

## Features

- **Pure DOM 16×16 Grid:** 256 data-attributed cells (`data-index`, `data-row`, `data-col`) with subtle empty-cell checkerboard backdrop, toggleable hairline gridlines, and hover outlines.
- **Event Delegation & Smooth Pointer Painting:** `pointerdown` and `pointermove` are attached solely to the parent `#pixel-grid` container (no 256 per-cell listeners). `pointerup` and `pointercancel` listen on `window` so releasing outside the canvas cleanly ends the stroke. Uses `document.elementFromPoint()` for accurate touch and mouse drag tracking.
- **Tools:**
  - **Brush (`B`)** — Paints single cells or continuous drag strokes.
  - **Eraser (`E`)** — Clears cells back to `null` (transparent).
  - **Paint Bucket / Flood Fill (`G`)** — Iterative BFS flood fill recorded as a single undoable action.
- **Curated 16-Color Palette + Custom Picker:** Synchronized swatch selector, native `<input type="color">`, and live uppercase hex readout.
- **Grouped, Branching Undo / Redo:** Each continuous drag stroke or flood fill is pushed as one action; making a new edit clears `redoStack`.
- **Time-Lapse Replay Engine:** Replays recorded strokes from scratch with dynamic `1x`, `2x`, and `4x` speed switching, animated progress bar (`Step X / Y`), and a live `REPLAYING — EDITS LOCKED` lock badge.
- **Crisp PNG Export:** Renders a transparent `512×512` offscreen `<canvas>` (`imageSmoothingEnabled = false`, 32×32 px per cell) and downloads `pixelreplay-artwork.png`.
- **Auto-Save Persistence:** Persists `{ gridState, undoStack, redoStack }` to `localStorage` under `pixelreplay_state_v1` after every stroke, undo, redo, or clear.

---

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+Z` / `Cmd+Z` | Undo last stroke or flood fill |
| `Ctrl+Y` / `Cmd+Shift+Z` | Redo undone action |
| `B` | Switch to **Brush** |
| `E` | Switch to **Eraser** |
| `G` | Switch to **Bucket Fill** |

> All keyboard shortcuts are ignored while replay playback is active or when focus is inside an input field.

---

## Project Structure

```text
.
├── index.html   # Semantic header, tool rail, 16×16 grid container, replay bar
├── styles.css   # Dark studio theme, CSS Grid layout, responsive rules
├── app.js       # Event delegation, Undo/Redo, Flood Fill, Replay, PNG export
└── README.md    # Documentation and code-referenced answers
```

---

## How the Undo/Redo Stack & Replay Engine Work

### State & Data Structures

- `gridState` (`Array<string | null>` of length `256`): Flat source of truth mapping cell index `0–255` to a normalized `#rrggbb` hex string or `null` (empty).
- `undoStack` (`Array<Action>`): Chronological list of committed strokes and flood fills.
- `redoStack` (`Array<Action>`): Undone actions waiting for redo; cleared (`redoStack = []`) whenever a new edit is committed (branching history rule).
- `currentStrokeChanges` (`Map<number, CellChange>`): Active stroke buffer keyed by `cellIndex` so each touched cell is stored at most once per drag.

Each committed action in `undoStack` follows this schema:

```js
{
  type: 'brush' | 'eraser' | 'fill',
  timestamp: 1734757365123,
  changes: [
    { index: 18, prevColor: null, nextColor: '#22d3ee' },
    // ...one entry per unique changed cell
  ]
}
```

### Replay Flow

1. Clicking **Play Replay** clears **only** the visible DOM cells (`renderBlankBoardDOM()`) while keeping `gridState` and `undoStack` untouched.
2. `isReplaying` becomes `true`, locking pointer edits, tool switches, Undo, Redo, and PNG Export.
3. A chained `setTimeout` loop (`runReplayStep`) steps through every cell change in `undoStack[0..length-1]`, recalculating the delay from the live `replaySpeed` variable on every scheduled frame.
4. When playback ends—or when the user clicks **Stop Replay**—`stopReplay()` clears the timer and calls `renderFullBoard()` to guarantee the canvas matches `gridState`.

---

## Required README Questions (Code-Referenced Answers)

### Question 01
> *"When I drag across 5 cells in one go, what exact data are you pushing to `undoStack`? And if my mouse moves over the same cell twice during that drag, how do you make sure you don't overwrite its original color?"*

When you drag across 5 distinct empty cells with the Brush set to `#22d3ee`, **one single action object** is pushed to `undoStack` on `window` `pointerup` inside `commitActiveStroke()` ([app.js](./app.js#L469-L491)):

```js
// Exact shape pushed to undoStack for a 5-cell brush drag:
{
  type: 'brush', // activeStrokeTool || activeTool ('brush' | 'eraser')
  timestamp: 1734757365123,
  changes: [
    { index: 18, prevColor: null, nextColor: '#22d3ee' },
    { index: 19, prevColor: null, nextColor: '#22d3ee' },
    { index: 20, prevColor: null, nextColor: '#22d3ee' },
    { index: 21, prevColor: null, nextColor: '#22d3ee' },
    { index: 22, prevColor: null, nextColor: '#22d3ee' },
  ]
}
```

To prevent overwriting a cell's original color when the pointer re-enters the same cell during the same drag, `paintCellDuringStroke(index)` ([app.js](./app.js#L414-L435)) guards writes into the `currentStrokeChanges` `Map` with `!currentStrokeChanges.has(index)`:

```js
function paintCellDuringStroke(index) {
  const nextColor = activeStrokeTool === 'eraser' ? null : activeColor;

  // Preserve the cell's ORIGINAL color from before the drag started.
  // Dragging over the same cell index multiple times will never overwrite prevColor.
  if (!currentStrokeChanges.has(index)) {
    const prevColor = gridState[index];
    if (prevColor !== nextColor) {
      currentStrokeChanges.set(index, {
        index,
        prevColor,
        nextColor,
      });
    }
  }

  if (gridState[index] !== nextColor) {
    gridState[index] = nextColor;
    renderCell(index, nextColor);
    el.statusFilled.textContent = `${countFilledCells()}/${CELL_COUNT}`;
  }
}
```

Because `Map.prototype.has(index)` is already `true` on the second visit, the original `{ index, prevColor, nextColor }` entry is untouched. Also, if the cell was already the exact same color (`prevColor === nextColor`), nothing is recorded—avoiding empty no-op undo steps. On `pointerup` / `pointercancel`, `commitActiveStroke()` converts the `Map` values with `Array.from(currentStrokeChanges.values())`, pushes that single action to `undoStack`, resets `redoStack = []`, persists to `localStorage`, and clears `currentStrokeChanges`.

---

### Question 02
> *"For the replay feature, are you reading from `undoStack` or a separate log? Show me what happens in your code if I change the speed or hit Clear Board while a replay is running."*

PixelReplay reads **directly from `undoStack`** in chronological order (`0` → `undoStack.length - 1`). There is no separate replay log—every committed action in `undoStack` already contains the exact `{ type, timestamp, changes }` needed for both Undo/Redo and Time-Lapse Replay.

#### Changing Speed (`1x` / `2x` / `4x`) Mid-Replay

Speed buttons are deliberately **not** disabled during playback. Clicking one immediately updates the live `replaySpeed` variable via `setReplaySpeed(speed)` ([app.js](./app.js#L369-L376)):

```js
function setReplaySpeed(speed) {
  replaySpeed = speed;
  el.speedButtons.forEach((btn) => {
    const isMatch = Number(btn.dataset.speed) === speed;
    btn.classList.toggle('is-active', isMatch);
    btn.setAttribute('aria-pressed', String(isMatch));
  });
}
```

Inside `runReplayStep()` ([app.js](./app.js#L682-L729)), every next frame computes its `setTimeout` delay dynamically from the current `replaySpeed`, so speed changes take effect on the very next scheduled frame with no restart required:

```js
if (replayChangeIndex < action.changes.length) {
  updateReplayProgressUI(replayStrokeIndex + 1, totalStrokes, progressPct);
  const baseDelay = action.type === 'fill' ? REPLAY_BASE_FILL_DELAY : REPLAY_BASE_CELL_DELAY;
  const delay = Math.max(4, Math.round(baseDelay / replaySpeed));
  replayTimer = window.setTimeout(runReplayStep, delay);
  return;
}
// ...
const pauseDelay = Math.max(12, Math.round(REPLAY_BASE_STROKE_PAUSE / replaySpeed));
replayTimer = window.setTimeout(runReplayStep, pauseDelay);
```

#### Hitting **Clear Board** Mid-Replay

`clearBoard()` ([app.js](./app.js#L740-L758)) calls `cancelReplay()` ([app.js](./app.js#L651-L657)) as its very first step so no pending timeout can paint stale pixels onto the newly cleared board:

```js
function cancelReplay() {
  if (replayTimer !== null) {
    window.clearTimeout(replayTimer);
    replayTimer = null;
  }
  isReplaying = false;
}

function clearBoard() {
  // Immediately cancel any active replay timer and unlock UI.
  cancelReplay();

  isDrawing = false;
  activePointerId = null;
  activeStrokeTool = null;
  currentStrokeChanges.clear();

  gridState = new Array(CELL_COUNT).fill(null);
  undoStack = [];
  redoStack = [];

  saveState();
  renderFullBoard();
  updateReplayProgressUI(0, 0, 0);
  updateUI();
}
```

This cancels the active `replayTimer`, sets `isReplaying = false`, wipes `gridState`, `undoStack`, and `redoStack`, saves the blank state to `localStorage`, clears the DOM grid, resets the progress bar to `Step 0 / 0` (`0%`), and calls `updateUI()` to unlock all tools and remove the `REPLAYING — EDITS LOCKED` badge.

---

## Running Locally

Open `index.html` directly in any modern browser (uses standard defer script loading so it runs cleanly over both `file://` and local HTTP servers with zero build steps).
