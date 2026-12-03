"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";

export type GridCell = { row: number; col: number };
export type SelectMode = "add" | "remove";

type Drag = { pointerId: number; start: GridCell; end: GridCell; mode: SelectMode };
type Hold = { pointerId: number; x: number; y: number; timer: ReturnType<typeof setTimeout> };

/** How long a finger rests on a cell before dragging paints instead of scrolling. */
const HOLD_MS = 300;
/** Moving further than this during the hold means the finger is scrolling. */
const HOLD_SLOP_PX = 8;

/**
 * Click-and-drag rectangle selection over a grid of cells. Used by the date
 * picker, the weekday picker and the availability grid.
 *
 * How it works:
 * - Each cell renders `data-row` / `data-col` (via `getCellProps`).
 * - Mouse and pen: dragging starts straight away.
 * - Touch: a swipe scrolls the page and a tap toggles one cell (via the
 *   button's click). Resting the finger on a cell for HOLD_MS starts a drag;
 *   from then on, touchmove is cancelled so the page stays still.
 * - Once a drag starts we "capture" the pointer, so we keep getting move events
 *   even when the pointer leaves the starting cell. Then we look up which cell
 *   is under the pointer with `document.elementFromPoint`.
 * - The first cell decides the mode: if it was selected, the drag removes;
 *   otherwise it adds. Releasing commits the whole rectangle in one go.
 */
export function useDragSelect({
  isSelected,
  isDisabled = () => false,
  onCommit,
}: {
  isSelected: (cell: GridCell) => boolean;
  isDisabled?: (cell: GridCell) => boolean;
  onCommit: (cells: GridCell[], mode: SelectMode) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const activeDrag = useRef<Drag | null>(null);
  const hold = useRef<Hold | null>(null);
  const pointerType = useRef("");
  const [drag, setDrag] = useState<Drag | null>(null);

  // React listens to touchmove passively, so it can't stop scrolling. Use a
  // native listener: it has to be in place before the touch starts (iOS).
  const ref = useCallback((el: HTMLDivElement | null) => {
    containerRef.current = el;
    if (!el) return;
    const keepStill = (e: TouchEvent) => {
      if (activeDrag.current && e.cancelable) e.preventDefault();
    };
    el.addEventListener("touchmove", keepStill, { passive: false });
    return () => el.removeEventListener("touchmove", keepStill);
  }, []);

  useEffect(() => () => clearTimeout(hold.current?.timer), []);

  function cellAt(x: number, y: number): GridCell | null {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-row][data-col]");
    if (!el || !containerRef.current?.contains(el)) return null;
    return { row: Number(el.dataset.row), col: Number(el.dataset.col) };
  }

  function startDrag(container: HTMLElement, pointerId: number, cell: GridCell) {
    try {
      container.setPointerCapture(pointerId);
    } catch {
      return; // the pointer has already gone
    }
    const selection: Drag = {
      pointerId,
      start: cell,
      end: cell,
      mode: isSelected(cell) ? "remove" : "add",
    };
    activeDrag.current = selection;
    setDrag(selection);
  }

  function cancelHold() {
    clearTimeout(hold.current?.timer);
    hold.current = null;
  }

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button !== 0 || activeDrag.current) return;
    pointerType.current = e.pointerType;
    const cell = cellAt(e.clientX, e.clientY);
    if (!cell || isDisabled(cell)) return;
    const container = e.currentTarget;
    const { pointerId } = e;

    if (e.pointerType !== "touch") {
      startDrag(container, pointerId, cell);
      return;
    }
    cancelHold();
    hold.current = {
      pointerId,
      x: e.clientX,
      y: e.clientY,
      timer: setTimeout(() => {
        hold.current = null;
        startDrag(container, pointerId, cell);
        if (activeDrag.current) navigator.vibrate?.(10);
      }, HOLD_MS),
    };
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const pending = hold.current;
    if (pending?.pointerId === e.pointerId) {
      if (Math.hypot(e.clientX - pending.x, e.clientY - pending.y) > HOLD_SLOP_PX) cancelHold();
      return;
    }
    const drag = activeDrag.current;
    if (drag?.pointerId !== e.pointerId) return;
    const cell = cellAt(e.clientX, e.clientY);
    if (cell && (cell.row !== drag.end.row || cell.col !== drag.end.col)) {
      const selection = { ...drag, end: cell };
      activeDrag.current = selection;
      setDrag(selection);
    }
  }

  function onPointerUp(e: PointerEvent<HTMLDivElement>) {
    // Lifted before the hold finished: a tap, which the cell's click handles.
    if (hold.current?.pointerId === e.pointerId) {
      cancelHold();
      return;
    }
    const drag = activeDrag.current;
    if (drag?.pointerId !== e.pointerId) return;
    activeDrag.current = null;
    pointerType.current = "";
    setDrag(null);
    const cells = cellsBetween(drag.start, drag.end).filter((c) => !isDisabled(c));
    onCommit(cells, drag.mode);
  }

  function cancelDrag(e: PointerEvent<HTMLDivElement>) {
    // A touch starts out captured by the cell it landed on. Moving the capture
    // to the container makes that cell's lostpointercapture bubble up here,
    // which must not end the drag that just started.
    if (e.type === "lostpointercapture" && e.target !== e.currentTarget) return;
    if (hold.current?.pointerId === e.pointerId) cancelHold();
    if (activeDrag.current?.pointerId !== e.pointerId) return;
    activeDrag.current = null;
    pointerType.current = "";
    setDrag(null);
  }

  /** What a cell should look like right now, including the live drag preview. */
  function isCellSelected(cell: GridCell) {
    if (drag && isInside(cell, drag.start, drag.end) && !isDisabled(cell)) {
      return drag.mode === "add";
    }
    return isSelected(cell);
  }

  /** Props to spread on each cell (a <button>). */
  function getCellProps(cell: GridCell) {
    return {
      "data-row": cell.row,
      "data-col": cell.col,
      // Keyboard and assistive technology clicks have detail 0.
      onClick: (e: MouseEvent) => {
        if ((e.detail === 0 || pointerType.current === "touch") && !isDisabled(cell)) {
          onCommit([cell], isSelected(cell) ? "remove" : "add");
        }
      },
    };
  }

  return {
    containerProps: {
      ref,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: cancelDrag,
      onLostPointerCapture: cancelDrag,
      // A long press would otherwise open the browser's menu on some phones.
      onContextMenu: (e: MouseEvent) => {
        if (hold.current || activeDrag.current) e.preventDefault();
      },
      style: { touchAction: "manipulation", WebkitTouchCallout: "none" } as const,
    },
    getCellProps,
    isCellSelected,
  };
}

function isInside(cell: GridCell, a: GridCell, b: GridCell) {
  return (
    cell.row >= Math.min(a.row, b.row) &&
    cell.row <= Math.max(a.row, b.row) &&
    cell.col >= Math.min(a.col, b.col) &&
    cell.col <= Math.max(a.col, b.col)
  );
}

function cellsBetween(a: GridCell, b: GridCell) {
  const cells: GridCell[] = [];
  for (let row = Math.min(a.row, b.row); row <= Math.max(a.row, b.row); row++) {
    for (let col = Math.min(a.col, b.col); col <= Math.max(a.col, b.col); col++) {
      cells.push({ row, col });
    }
  }
  return cells;
}
