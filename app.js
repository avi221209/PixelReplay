(() => {
  'use strict';

  /* -------------------------------------------------------------------------
   * Constants & Configuration
   * ---------------------------------------------------------------------- */
  const GRID_SIZE = 16;
  const CELL_COUNT = GRID_SIZE * GRID_SIZE; // 256
  const STORAGE_KEY = 'pixelreplay_state_v1';

  const REPLAY_BASE_CELL_DELAY = 75;    // ms per painted cell at 1x speed
  const REPLAY_BASE_FILL_DELAY = 18;    // ms per flood-filled cell at 1x speed
  const REPLAY_BASE_CLEAR_DELAY = 10;   // ms per cleared cell at 1x speed
  const REPLAY_BASE_STROKE_PAUSE = 160; // ms pause between strokes at 1x speed

  const ALLOWED_ACTION_TYPES = new Set(['brush', 'eraser', 'fill', 'clear']);

  const EXPORT_SIZE = 512;              // 512x512 crisp PNG (32px per cell)

  const PALETTE_COLORS = [
    '#f8fafc', '#94a3b8', '#475569', '#0f172a',
    '#ef4444', '#f97316', '#f4b41b', '#84cc16',
    '#10b981', '#14b8a6', '#22d3ee', '#3b82f6',
    '#6366f1', '#a855f7', '#ec4899', '#fb7185',
  ];

  /* -------------------------------------------------------------------------
   * Application State
   * ---------------------------------------------------------------------- */
  let gridState = new Array(CELL_COUNT).fill(null); // index -> hex string | null
  let undoStack = [];                               // chronological stroke actions
  let redoStack = [];                               // popped actions for redo

  let activeTool = 'brush';                         // 'brush' | 'eraser' | 'fill'
  let activeColor = '#f4b41b';
  let showGridlines = true;

  // Active pointer stroke tracking
  let isDrawing = false;
  let activeStrokeTool = null;
  let activePointerId = null;
  let lastPaintedIndex = null;
  let currentStrokeChanges = new Map();             // cellIndex -> { index, prevColor, nextColor }

  // Replay engine state
  let isReplaying = false;
  let replaySpeed = 1;                              // 1 | 2 | 4
  let replayTimer = null;
  let replayTimerFn = null;
  let replayTimerBaseDelay = 0;
  let replayTimerMinDelay = 4;
  let replayTimerScheduledAt = 0;
  let replayStrokeIndex = 0;
  let replayChangeIndex = 0;
  let replayTotalCells = 0;
  let replayCellsDone = 0;
  let lastAnnouncedReplayState = false;

  /* -------------------------------------------------------------------------
   * DOM References
   * ---------------------------------------------------------------------- */
  const el = {
    grid: document.getElementById('pixel-grid'),
    canvasFrame: document.getElementById('canvas-frame'),
    paletteGrid: document.getElementById('palette-grid'),
    customColorInput: document.getElementById('custom-color-input'),
    fgSwatchPreview: document.getElementById('fg-swatch-preview'),
    colorHexReadout: document.getElementById('color-hex-readout'),
    cursorCoords: document.getElementById('cursor-coords'),

    statusFilled: document.getElementById('status-filled'),
    statusStrokes: document.getElementById('status-strokes'),

    btnUndo: document.getElementById('btn-undo'),
    btnRedo: document.getElementById('btn-redo'),
    btnClear: document.getElementById('btn-clear'),
    btnExport: document.getElementById('btn-export'),
    btnGridlines: document.getElementById('btn-gridlines'),
    btnReplay: document.getElementById('btn-replay'),
    btnReplayStop: document.getElementById('btn-replay-stop'),

    replayProgress: document.getElementById('replay-progress'),
    replayProgressFill: document.getElementById('replay-progress-fill'),
    replayTicks: document.getElementById('replay-ticks'),
    replayStepText: document.getElementById('replay-step-text'),
    replayLockBadge: document.getElementById('replay-lock-badge'),
    replayStatusLive: document.getElementById('replay-status-live'),

    toolButtons: Array.from(document.querySelectorAll('.tool-btn')),
    speedButtons: Array.from(document.querySelectorAll('.speed-btn')),
  };

  /** @type {HTMLDivElement[]} */
  const cellElements = new Array(CELL_COUNT);
  /** @type {HTMLButtonElement[]} */
  const swatchButtons = [];

  /* -------------------------------------------------------------------------
   * Initialization
   * ---------------------------------------------------------------------- */
  function init() {
    buildGridDOM();
    buildPaletteDOM();
    loadState();
    renderFullBoard();
    setActiveColor(activeColor, { syncSwatch: true });
    setActiveTool('brush');
    bindEvents();
    updateReplayProgressUI(0, undoStack.length, 0);
    updateUI();
  }

  function buildGridDOM() {
    const fragment = document.createDocumentFragment();

    for (let index = 0; index < CELL_COUNT; index += 1) {
      const row = Math.floor(index / GRID_SIZE);
      const col = index % GRID_SIZE;

      const cell = document.createElement('div');
      cell.className = 'pixel-cell';
      if ((row + col) % 2 === 1) {
        cell.classList.add('is-checker-alt');
      }

      cell.dataset.index = String(index);
      cell.dataset.row = String(row);
      cell.dataset.col = String(col);
      cell.setAttribute('aria-label', `Row ${row + 1}, Column ${col + 1}`);

      cellElements[index] = cell;
      fragment.appendChild(cell);
    }

    el.grid.appendChild(fragment);
  }

  function buildPaletteDOM() {
    const fragment = document.createDocumentFragment();

    PALETTE_COLORS.forEach((hex) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'swatch-btn';
      btn.style.backgroundColor = hex;
      btn.dataset.color = hex;
      btn.title = hex.toUpperCase();
      btn.setAttribute('aria-label', `Select color ${hex.toUpperCase()}`);
      btn.setAttribute('aria-pressed', 'false');

      btn.addEventListener('click', () => {
        if (isReplaying) return;
        setActiveColor(hex, { syncSwatch: true });
        if (activeTool === 'eraser') {
          setActiveTool('brush');
        }
      });

      swatchButtons.push(btn);
      fragment.appendChild(btn);
    });

    el.paletteGrid.appendChild(fragment);
  }

  /* -------------------------------------------------------------------------
   * Persistence (localStorage)
   * ---------------------------------------------------------------------- */
  function normalizeColor(value) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim().toLowerCase();
    return /^#[0-9a-f]{6}$/.test(trimmed) ? trimmed : null;
  }

  function sanitizeColorField(value) {
    if (value === null || value === undefined || value === '') {
      return { valid: true, color: null };
    }
    const normalized = normalizeColor(value);
    if (normalized === null) {
      return { valid: false, color: null };
    }
    return { valid: true, color: normalized };
  }

  function sanitizeChanges(changes) {
    if (!Array.isArray(changes)) return [];
    const cleaned = [];
    const seenIndices = new Set();

    for (let i = 0; i < changes.length; i += 1) {
      const item = changes[i];
      if (!item || typeof item !== 'object') continue;

      const idx = item.index;
      if (!Number.isInteger(idx) || idx < 0 || idx >= CELL_COUNT) continue;
      if (seenIndices.has(idx)) continue;

      const prevParsed = sanitizeColorField(item.prevColor);
      const nextParsed = sanitizeColorField(item.nextColor);
      if (!prevParsed.valid || !nextParsed.valid) continue;

      // Reject no-op entries where prevColor === nextColor.
      if (prevParsed.color === nextParsed.color) continue;

      seenIndices.add(idx);
      cleaned.push({
        index: idx,
        prevColor: prevParsed.color,
        nextColor: nextParsed.color,
      });
    }
    return cleaned;
  }

  function sanitizeStack(stack) {
    if (!Array.isArray(stack)) return [];
    const cleaned = [];
    for (let i = 0; i < stack.length; i += 1) {
      const action = stack[i];
      if (!action || typeof action !== 'object') continue;
      if (!ALLOWED_ACTION_TYPES.has(action.type)) continue;

      const changes = sanitizeChanges(action.changes);
      if (changes.length === 0) continue;

      cleaned.push({
        type: action.type,
        timestamp: typeof action.timestamp === 'number' && Number.isFinite(action.timestamp)
          ? action.timestamp
          : Date.now(),
        changes,
      });
    }
    return cleaned;
  }

  function saveState() {
    // Never persist a half-replayed DOM frame.
    if (isReplaying) return;
    try {
      const payload = JSON.stringify({ gridState, undoStack, redoStack });
      window.localStorage.setItem(STORAGE_KEY, payload);
    } catch {
      // Ignore storage quota or private-mode security errors cleanly.
    }
  }

  function loadState() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;

      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;

      // If saved gridState is missing, wrong length, or contains invalid values,
      // reset both grid and history so canvas state and stacks never diverge.
      if (!Array.isArray(parsed.gridState) || parsed.gridState.length !== CELL_COUNT) {
        gridState = new Array(CELL_COUNT).fill(null);
        undoStack = [];
        redoStack = [];
        return;
      }

      const loadedGrid = new Array(CELL_COUNT);
      for (let i = 0; i < CELL_COUNT; i += 1) {
        const cellParsed = sanitizeColorField(parsed.gridState[i]);
        if (!cellParsed.valid) {
          gridState = new Array(CELL_COUNT).fill(null);
          undoStack = [];
          redoStack = [];
          return;
        }
        loadedGrid[i] = cellParsed.color;
      }

      gridState = loadedGrid;
      undoStack = sanitizeStack(parsed.undoStack);
      redoStack = sanitizeStack(parsed.redoStack);
    } catch {
      // Reset gracefully if saved data is malformed.
      gridState = new Array(CELL_COUNT).fill(null);
      undoStack = [];
      redoStack = [];
    }
  }

  /* -------------------------------------------------------------------------
   * Rendering Helpers
   * ---------------------------------------------------------------------- */
  function renderCell(index, color) {
    const cell = cellElements[index];
    if (!cell) return;

    if (color) {
      cell.style.backgroundColor = color;
      cell.classList.add('is-filled');
    } else {
      cell.style.backgroundColor = '';
      cell.classList.remove('is-filled');
    }
  }

  function renderFullBoard() {
    for (let index = 0; index < CELL_COUNT; index += 1) {
      renderCell(index, gridState[index]);
    }
  }

  function renderBlankBoardDOM() {
    for (let index = 0; index < CELL_COUNT; index += 1) {
      renderCell(index, null);
    }
  }

  function countFilledCells() {
    let filled = 0;
    for (let i = 0; i < CELL_COUNT; i += 1) {
      if (gridState[i] !== null) filled += 1;
    }
    return filled;
  }

  let renderedTickCount = -1;

  function renderReplayTicks(strokeCount) {
    const capped = Math.min(strokeCount, 64);
    if (capped === renderedTickCount) return;
    renderedTickCount = capped;

    el.replayTicks.textContent = '';
    if (capped <= 1) return;

    const fragment = document.createDocumentFragment();
    for (let i = 0; i < capped; i += 1) {
      const tick = document.createElement('span');
      tick.className = 'progress-tick';
      fragment.appendChild(tick);
    }
    el.replayTicks.appendChild(fragment);
  }

  function updateUI() {
    const filledCount = countFilledCells();
    const strokeCount = undoStack.length;

    el.statusFilled.textContent = `${filledCount}/${CELL_COUNT}`;
    el.statusStrokes.textContent = String(strokeCount);

    // Replay lock state
    el.canvasFrame.classList.toggle('is-replaying', isReplaying);
    el.grid.classList.toggle('is-locked', isReplaying);
    el.grid.setAttribute('aria-disabled', String(isReplaying));
    el.replayLockBadge.hidden = !isReplaying;

    if (el.replayStatusLive && isReplaying !== lastAnnouncedReplayState) {
      lastAnnouncedReplayState = isReplaying;
      el.replayStatusLive.textContent = isReplaying
        ? 'Replay running. Edits locked.'
        : 'Replay stopped. Edits unlocked.';
    }

    // History & tool button states
    el.btnUndo.disabled = isReplaying || undoStack.length === 0;
    el.btnRedo.disabled = isReplaying || redoStack.length === 0;
    el.btnExport.disabled = isReplaying;

    el.toolButtons.forEach((btn) => {
      if (btn.id === 'btn-gridlines') return;
      btn.disabled = isReplaying;
    });

    swatchButtons.forEach((btn) => {
      btn.disabled = isReplaying;
    });

    el.customColorInput.disabled = isReplaying;

    // Dedicated Play / Stop transport buttons
    el.btnReplay.disabled = isReplaying || strokeCount === 0;
    el.btnReplayStop.disabled = !isReplaying;

    renderReplayTicks(strokeCount);

    // Keep timeline summary synced when idle
    if (!isReplaying) {
      if (strokeCount === 0) {
        updateReplayProgressUI(0, 0, 0);
      } else {
        updateReplayProgressUI(strokeCount, strokeCount, 100);
      }
    }
  }

  function updateReplayProgressUI(step, total, percent) {
    const clampedPct = Math.max(0, Math.min(100, Math.round(percent)));
    el.replayStepText.textContent = `Step ${step} / ${total}`;
    el.replayProgressFill.style.width = `${clampedPct}%`;
    el.replayProgress.setAttribute('aria-valuenow', String(clampedPct));
  }

  /* -------------------------------------------------------------------------
   * Tool & Color Controls
   * ---------------------------------------------------------------------- */
  function setActiveTool(tool) {
    if (!tool) return;
    activeTool = tool;
    el.toolButtons.forEach((btn) => {
      if (!btn.dataset.tool) return;
      const isMatch = btn.dataset.tool === tool;
      btn.classList.toggle('is-active', isMatch);
      btn.setAttribute('aria-pressed', String(isMatch));
    });
  }

  function setActiveColor(hex, options = { syncSwatch: true }) {
    const normalized = normalizeColor(hex) || '#f4b41b';
    activeColor = normalized;
    el.customColorInput.value = normalized;
    el.fgSwatchPreview.style.backgroundColor = normalized;
    el.colorHexReadout.textContent = normalized.toUpperCase();

    if (options.syncSwatch) {
      swatchButtons.forEach((btn) => {
        const isMatch = btn.dataset.color.toLowerCase() === normalized;
        btn.classList.toggle('is-active', isMatch);
        btn.setAttribute('aria-pressed', String(isMatch));
      });
    }
  }

  function setReplaySpeed(speed) {
    if (speed !== 1 && speed !== 2 && speed !== 4) return;
    replaySpeed = speed;
    el.speedButtons.forEach((btn) => {
      const isMatch = Number(btn.dataset.speed) === speed;
      btn.classList.toggle('is-active', isMatch);
      btn.setAttribute('aria-pressed', String(isMatch));
    });

    // Apply speed change immediately to the currently pending replay timer.
    if (isReplaying && replayTimer !== null && replayTimerFn !== null) {
      const elapsed = Date.now() - replayTimerScheduledAt;
      const newTotalDelay = Math.max(replayTimerMinDelay, Math.round(replayTimerBaseDelay / replaySpeed));
      const remainingDelay = Math.max(0, newTotalDelay - elapsed);
      window.clearTimeout(replayTimer);
      replayTimer = window.setTimeout(replayTimerFn, remainingDelay);
      replayTimerScheduledAt = Date.now() - (newTotalDelay - remainingDelay);
    }
  }

  function toggleGridlines() {
    showGridlines = !showGridlines;
    el.grid.classList.toggle('show-gridlines', showGridlines);
    el.btnGridlines.classList.toggle('is-on', showGridlines);
    el.btnGridlines.setAttribute('aria-pressed', String(showGridlines));
  }

  /* -------------------------------------------------------------------------
   * Pointer Painting (Event Delegation on #pixel-grid)
   * ---------------------------------------------------------------------- */
  function isPointerOutsideGrid(e) {
    const rect = el.grid.getBoundingClientRect();
    return (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    );
  }

  function getCellFromPointerEvent(e) {
    // Use elementFromPoint so touch/pen drags track across cells accurately
    // even when browsers apply implicit pointer capture on pointerdown.
    const pointTarget = document.elementFromPoint(e.clientX, e.clientY);
    if (pointTarget && el.grid.contains(pointTarget)) {
      const hit = pointTarget.closest('.pixel-cell');
      if (hit) return hit;
    }

    if (e.target instanceof Element && el.grid.contains(e.target)) {
      return e.target.closest('.pixel-cell');
    }

    return null;
  }

  function updateCursorReadout(cell) {
    if (!cell) {
      el.cursorCoords.textContent = 'X: —  Y: —';
      return;
    }
    const col = String(Number(cell.dataset.col)).padStart(2, '0');
    const row = String(Number(cell.dataset.row)).padStart(2, '0');
    el.cursorCoords.textContent = `X:${col} Y:${row}`;
  }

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

  function paintLineDuringStroke(fromIndex, toIndex) {
    if (fromIndex === null || fromIndex === toIndex) {
      paintCellDuringStroke(toIndex);
      return;
    }

    let x0 = fromIndex % GRID_SIZE;
    let y0 = Math.floor(fromIndex / GRID_SIZE);
    const x1 = toIndex % GRID_SIZE;
    const y1 = Math.floor(toIndex / GRID_SIZE);

    const dx = Math.abs(x1 - x0);
    const dy = Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;

    while (true) {
      paintCellDuringStroke(y0 * GRID_SIZE + x0);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 > -dy) {
        err -= dy;
        x0 += sx;
      }
      if (e2 < dx) {
        err += dx;
        y0 += sy;
      }
    }
  }

  function commitActiveStroke() {
    if (!isDrawing) return;

    isDrawing = false;
    activePointerId = null;
    lastPaintedIndex = null;

    if (currentStrokeChanges.size > 0) {
      const action = {
        type: activeStrokeTool || activeTool,
        timestamp: Date.now(),
        changes: Array.from(currentStrokeChanges.values()),
      };

      undoStack.push(action);
      redoStack = []; // Branching rule: new edit invalidates redo future.
      saveState();
    }

    currentStrokeChanges.clear();
    activeStrokeTool = null;
    updateUI();
  }

  function handleGridPointerDown(e) {
    if (isReplaying) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    const cell = getCellFromPointerEvent(e);
    if (!cell) return;

    e.preventDefault();
    const index = Number(cell.dataset.index);
    updateCursorReadout(cell);

    if (activeTool === 'fill') {
      performFloodFill(index, activeColor);
      return;
    }

    isDrawing = true;
    activeStrokeTool = activeTool;
    activePointerId = e.pointerId;
    lastPaintedIndex = index;
    currentStrokeChanges.clear();
    paintCellDuringStroke(index);
  }

  function handleGridPointerMove(e) {
    if (isPointerOutsideGrid(e)) {
      updateCursorReadout(null);
      if (isDrawing && (activePointerId === null || e.pointerId === activePointerId)) {
        lastPaintedIndex = null;
      }
      return;
    }

    const cell = getCellFromPointerEvent(e);
    updateCursorReadout(cell);

    if (!isDrawing || isReplaying) return;
    if (activePointerId !== null && e.pointerId !== activePointerId) return;
    // Inside grid bounds over a gap between cells: do not reset lastPaintedIndex.
    if (!cell) return;

    const index = Number(cell.dataset.index);
    paintLineDuringStroke(lastPaintedIndex, index);
    lastPaintedIndex = index;
  }

  function handleGridPointerLeave(e) {
    updateCursorReadout(null);
    if (isDrawing && (activePointerId === null || e.pointerId === activePointerId) && isPointerOutsideGrid(e)) {
      lastPaintedIndex = null;
    }
  }

  function handleWindowPointerUp(e) {
    if (!isDrawing) return;
    if (activePointerId !== null && e.pointerId !== activePointerId) return;
    commitActiveStroke();
  }

  function handleWindowPointerCancel(e) {
    if (!isDrawing) return;
    if (activePointerId !== null && e.pointerId !== activePointerId) return;
    commitActiveStroke();
  }

  /* -------------------------------------------------------------------------
   * Flood Fill (Iterative BFS — Single Undoable Action)
   * ---------------------------------------------------------------------- */
  function performFloodFill(startIndex, fillColor) {
    const targetColor = gridState[startIndex];
    const replacementColor = normalizeColor(fillColor);

    if (targetColor === replacementColor) return;

    const visited = new Uint8Array(CELL_COUNT);
    const queue = [startIndex];
    const changes = [];
    visited[startIndex] = 1;

    let head = 0;
    while (head < queue.length) {
      const current = queue[head++];
      if (gridState[current] !== targetColor) continue;

      changes.push({
        index: current,
        prevColor: targetColor,
        nextColor: replacementColor,
      });

      gridState[current] = replacementColor;
      renderCell(current, replacementColor);

      const row = Math.floor(current / GRID_SIZE);
      const col = current % GRID_SIZE;

      if (row > 0) {
        const up = current - GRID_SIZE;
        if (!visited[up] && gridState[up] === targetColor) {
          visited[up] = 1;
          queue.push(up);
        }
      }
      if (row < GRID_SIZE - 1) {
        const down = current + GRID_SIZE;
        if (!visited[down] && gridState[down] === targetColor) {
          visited[down] = 1;
          queue.push(down);
        }
      }
      if (col > 0) {
        const left = current - 1;
        if (!visited[left] && gridState[left] === targetColor) {
          visited[left] = 1;
          queue.push(left);
        }
      }
      if (col < GRID_SIZE - 1) {
        const right = current + 1;
        if (!visited[right] && gridState[right] === targetColor) {
          visited[right] = 1;
          queue.push(right);
        }
      }
    }

    if (changes.length > 0) {
      undoStack.push({
        type: 'fill',
        timestamp: Date.now(),
        changes,
      });
      redoStack = [];
      saveState();
      updateUI();
    }
  }

  /* -------------------------------------------------------------------------
   * Undo / Redo Engine
   * ---------------------------------------------------------------------- */
  function undo() {
    if (isReplaying || undoStack.length === 0) return;

    const action = undoStack.pop();
    for (let i = 0; i < action.changes.length; i += 1) {
      const { index, prevColor } = action.changes[i];
      gridState[index] = prevColor;
      renderCell(index, prevColor);
    }

    redoStack.push(action);
    saveState();
    updateUI();
  }

  function redo() {
    if (isReplaying || redoStack.length === 0) return;

    const action = redoStack.pop();
    for (let i = 0; i < action.changes.length; i += 1) {
      const { index, nextColor } = action.changes[i];
      gridState[index] = nextColor;
      renderCell(index, nextColor);
    }

    undoStack.push(action);
    saveState();
    updateUI();
  }

  /* -------------------------------------------------------------------------
   * Time-Lapse Replay Engine (Reads Directly from undoStack)
   * ---------------------------------------------------------------------- */
  function scheduleReplayTimer(fn, baseDelay, minDelay) {
    if (replayTimer !== null) {
      window.clearTimeout(replayTimer);
      replayTimer = null;
    }
    replayTimerFn = fn;
    replayTimerBaseDelay = baseDelay;
    replayTimerMinDelay = minDelay;
    replayTimerScheduledAt = Date.now();

    const delay = Math.max(minDelay, Math.round(baseDelay / replaySpeed));
    replayTimer = window.setTimeout(fn, delay);
  }

  function cancelReplay() {
    if (replayTimer !== null) {
      window.clearTimeout(replayTimer);
      replayTimer = null;
    }
    replayTimerFn = null;
    replayTimerBaseDelay = 0;
    replayTimerScheduledAt = 0;
    isReplaying = false;
  }

  function startReplay() {
    if (isReplaying || undoStack.length === 0) return;

    // Ensure no dangling drag stroke remains open
    if (isDrawing) {
      commitActiveStroke();
    }

    // Defensively guarantee only one replay timer can ever exist.
    cancelReplay();

    isReplaying = true;
    replayStrokeIndex = 0;
    replayChangeIndex = 0;
    replayCellsDone = 0;
    replayTotalCells = undoStack.reduce((sum, action) => sum + action.changes.length, 0);

    // Clear ONLY the visible DOM grid; gridState and undoStack stay intact.
    renderBlankBoardDOM();
    updateUI();
    updateReplayProgressUI(0, undoStack.length, 0);

    scheduleReplayTimer(runReplayStep, 80, 10);
  }

  function runReplayStep() {
    if (!isReplaying) return;

    const totalStrokes = undoStack.length;
    if (replayStrokeIndex >= totalStrokes) {
      stopReplay();
      return;
    }

    const action = undoStack[replayStrokeIndex];
    const change = action.changes[replayChangeIndex];

    if (change) {
      renderCell(change.index, change.nextColor);
      replayCellsDone += 1;
    }

    replayChangeIndex += 1;

    const progressPct = replayTotalCells > 0
      ? (replayCellsDone / replayTotalCells) * 100
      : 100;

    if (replayChangeIndex < action.changes.length) {
      updateReplayProgressUI(replayStrokeIndex + 1, totalStrokes, progressPct);
      let baseDelay = REPLAY_BASE_CELL_DELAY;
      if (action.type === 'fill') baseDelay = REPLAY_BASE_FILL_DELAY;
      else if (action.type === 'clear') baseDelay = REPLAY_BASE_CLEAR_DELAY;
      scheduleReplayTimer(runReplayStep, baseDelay, 4);
      return;
    }

    // Completed current stroke
    replayStrokeIndex += 1;
    replayChangeIndex = 0;
    updateReplayProgressUI(replayStrokeIndex, totalStrokes, progressPct);

    if (replayStrokeIndex >= totalStrokes) {
      // Brief pause at 100% before unlocking controls cleanly
      scheduleReplayTimer(stopReplay, 180, 40);
      return;
    }

    scheduleReplayTimer(runReplayStep, REPLAY_BASE_STROKE_PAUSE, 12);
  }

  function stopReplay() {
    cancelReplay();
    renderFullBoard(); // Restore full current artwork safely
    updateUI();
  }

  /* -------------------------------------------------------------------------
   * Clear Board (Undoable) & PNG Export
   * ---------------------------------------------------------------------- */
  function clearBoard() {
    // Immediately cancel any active replay timer and unlock UI.
    cancelReplay();

    isDrawing = false;
    activePointerId = null;
    activeStrokeTool = null;
    lastPaintedIndex = null;
    currentStrokeChanges.clear();

    const changes = [];
    for (let index = 0; index < CELL_COUNT; index += 1) {
      const prevColor = gridState[index];
      if (prevColor !== null) {
        changes.push({ index, prevColor, nextColor: null });
        gridState[index] = null;
      }
    }

    // Record Clear as a single undoable action (skip if board is already empty).
    if (changes.length > 0) {
      undoStack.push({
        type: 'clear',
        timestamp: Date.now(),
        changes,
      });
      redoStack = [];
      saveState();
    }

    renderFullBoard();
    updateUI();
  }

  function exportPNG() {
    if (isReplaying) return;

    const canvas = document.createElement('canvas');
    canvas.width = EXPORT_SIZE;
    canvas.height = EXPORT_SIZE;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.imageSmoothingEnabled = false;
    const scale = EXPORT_SIZE / GRID_SIZE;

    for (let index = 0; index < CELL_COUNT; index += 1) {
      const color = gridState[index];
      if (!color) continue;

      const row = Math.floor(index / GRID_SIZE);
      const col = index % GRID_SIZE;
      ctx.fillStyle = color;
      ctx.fillRect(col * scale, row * scale, scale, scale);
    }

    const link = document.createElement('a');
    link.download = 'pixelreplay-artwork.png';
    link.href = canvas.toDataURL('image/png');
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  /* -------------------------------------------------------------------------
   * Event Listeners & Keyboard Shortcuts
   * ---------------------------------------------------------------------- */
  function handleKeyDown(e) {
    if (isReplaying) return;

    const target = e.target;
    if (
      target instanceof HTMLElement &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }

    const isMod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();

    if (isMod && !e.shiftKey && key === 'z') {
      e.preventDefault();
      undo();
      return;
    }

    if ((isMod && key === 'y') || (isMod && e.shiftKey && key === 'z')) {
      e.preventDefault();
      redo();
      return;
    }

    if (isMod || e.altKey) return;

    if (key === 'b') {
      setActiveTool('brush');
    } else if (key === 'e') {
      setActiveTool('eraser');
    } else if (key === 'g') {
      setActiveTool('fill');
    }
  }

  function bindEvents() {
    // Event delegation on parent #pixel-grid ONLY (no per-cell listeners)
    el.grid.addEventListener('pointerdown', handleGridPointerDown);
    el.grid.addEventListener('pointermove', handleGridPointerMove);
    el.grid.addEventListener('pointerleave', handleGridPointerLeave);

    // Attach end listeners on window so releasing outside the grid ends the stroke
    window.addEventListener('pointerup', handleWindowPointerUp);
    window.addEventListener('pointercancel', handleWindowPointerCancel);
    window.addEventListener('keydown', handleKeyDown);

    // Tool selector buttons (skip view toggles without data-tool)
    el.toolButtons.forEach((btn) => {
      if (!btn.dataset.tool) return;
      btn.addEventListener('click', () => {
        if (isReplaying) return;
        setActiveTool(btn.dataset.tool);
      });
    });

    // Custom color picker
    el.customColorInput.addEventListener('input', (e) => {
      if (isReplaying) return;
      setActiveColor(e.target.value, { syncSwatch: true });
      if (activeTool === 'eraser') {
        setActiveTool('brush');
      }
    });

    // View options & header actions
    el.btnGridlines.addEventListener('click', toggleGridlines);
    el.btnUndo.addEventListener('click', undo);
    el.btnRedo.addEventListener('click', redo);
    el.btnClear.addEventListener('click', clearBoard);
    el.btnExport.addEventListener('click', exportPNG);

    // Replay transport controls
    el.btnReplay.addEventListener('click', startReplay);
    el.btnReplayStop.addEventListener('click', stopReplay);

    el.speedButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        setReplaySpeed(Number(btn.dataset.speed));
      });
    });
  }

  init();
})();
