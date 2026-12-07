/**
 * Position for a new canvas window that does not intersect existing ones.
 *
 * The slots around the origin pane are scanned ring by ring. Ring 1 holds
 * the eight slots directly next to the origin — up, upper-right, right,
 * lower-right, down, lower-left, left, upper-left, in that order — ring 2
 * the same eight one window further out, and so on. In a ring the direction
 * order decides; a slot blocked by an existing window is simply skipped for
 * that ring, the scan never slides along one direction. The first free slot
 * in ring-then-direction order is taken, whether or not it is on screen —
 * the camera pans to the new window afterwards.
 */

const PAD = 16;
/** Rings are scanned up to this far before giving up. */
const RING_LIMIT = 40;

export type PlacementRect = { x: number; y: number; w: number; h: number };
type Viewport = { x0: number; y0: number; x1: number; y1: number };

/** Scan order, clockwise from up. */
const DIRECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0, -1], // up
  [1, -1], // upper-right
  [1, 0], // right
  [1, 1], // lower-right
  [0, 1], // down
  [-1, 1], // lower-left
  [-1, 0], // left
  [-1, -1], // upper-left
];

/** One box the search tested, in World coordinates — replayed on the canvas
 *  as a debug overlay (see placementProbes in canvas.ts). */
export type PlacementProbe = {
  /** Index into DIRECTIONS. */
  dir: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** The box touched an existing window at this position. */
  blocked: boolean;
  /** Share of the box inside the viewport (1 when there is no viewport). */
  visible: number;
  chosen: boolean;
};

/** Choose a position for a new window of `size` that does not intersect
 *  `existing` (the origin pane included). `origin` is the pane (or, with
 *  zero size, the point) the rings expand from. `viewport` only annotates
 *  the probe trace with how much of each slot is on screen — the choice
 *  never depends on it. When `probes` is passed, every tested box is
 *  appended to it in scan order. */
export function arrangeNewTerminal(
  existing: PlacementRect[],
  origin: PlacementRect,
  viewport: Viewport | undefined,
  size: { w: number; h: number },
  probes?: PlacementProbe[],
): { x: number; y: number } {
  const { w, h } = size;
  if (existing.length === 0) {
    // Nothing to dodge: center the window on the origin point.
    return { x: Math.round(origin.x - w / 2), y: Math.round(origin.y - h / 2) };
  }

  // One ring step is one new-window-sized cell plus the gap.
  const stepW = w + PAD;
  const stepH = h + PAD;
  const rightX = (r: number) => origin.x + origin.w + PAD + (r - 1) * stepW;
  const leftX = (r: number) => origin.x - PAD - w - (r - 1) * stepW;
  const upY = (r: number) => origin.y - PAD - h - (r - 1) * stepH;
  const downY = (r: number) => origin.y + origin.h + PAD + (r - 1) * stepH;

  /** Slot for direction `dir` on ring `r`. */
  const slot = (dir: number, r: number): [number, number] => {
    const rx = rightX(r);
    const lx = leftX(r);
    const uy = upY(r);
    const dy = downY(r);
    switch (dir) {
      case 0: return [origin.x, uy]; // up
      case 1: return [rx, uy]; // upper-right
      case 2: return [rx, origin.y]; // right
      case 3: return [rx, dy]; // lower-right
      case 4: return [origin.x, dy]; // down
      case 5: return [lx, dy]; // lower-left
      case 6: return [lx, origin.y]; // left
      default: return [lx, uy]; // upper-left
    }
  };

  /** True when the slot at (x, y) touches pane b (padding included). The
   *  tiny epsilon keeps exactly-PAD gaps from flipping on float rounding. */
  const EPS = 1e-6;
  const touches = (x: number, y: number, b: PlacementRect) =>
    x - PAD < b.x + b.w - EPS &&
    x + w + PAD > b.x + EPS &&
    y - PAD < b.y + b.h - EPS &&
    y + h + PAD > b.y + EPS;
  /** Collision is checked against EVERY pane, including ones currently off
   *  screen: opening a window may pan the camera, which would reveal an
   *  overlap that was invisible at placement time. */
  const free = (x: number, y: number) => !existing.some((b) => touches(x, y, b));

  /** Share of the slot at (x, y) that lies inside the viewport. */
  const visibleShare = (x: number, y: number) => {
    if (!viewport) return 1;
    const iw = Math.min(x + w, viewport.x1) - Math.max(x, viewport.x0);
    const ih = Math.min(y + h, viewport.y1) - Math.max(y, viewport.y0);
    return (Math.max(0, iw) * Math.max(0, ih)) / (w * h);
  };

  for (let r = 1; r <= RING_LIMIT; r++) {
    for (let dir = 0; dir < DIRECTIONS.length; dir++) {
      const [sx, sy] = slot(dir, r);
      // Round away from the origin so whole-pixel positions never eat into
      // the padding.
      const x =
        dir === 1 || dir === 2 || dir === 3 ? Math.ceil(sx)
        : dir === 5 || dir === 6 || dir === 7 ? Math.floor(sx)
        : Math.round(sx);
      const y =
        dir === 3 || dir === 4 || dir === 5 ? Math.ceil(sy)
        : dir === 0 || dir === 1 || dir === 7 ? Math.floor(sy)
        : Math.round(sy);
      const entry: PlacementProbe = {
        dir,
        x,
        y,
        w,
        h,
        blocked: !free(x, y),
        // Visibility is only reported for the debug overlay — it does not
        // influence the choice.
        visible: visibleShare(x, y),
        chosen: false,
      };
      probes?.push(entry);
      if (entry.blocked) continue;
      probes?.push({ ...entry, chosen: true });
      return { x, y };
    }
  }
  return { x: origin.x, y: origin.y };
}
