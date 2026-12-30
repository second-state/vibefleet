/**
 * Canvas window state: which vibetty instances are open on the canvas, their
 * positions, and which one has focus (focus drives bandwidth: only the
 * focused window asks the server to push).
 */

import { derived, get, writable, type Writable } from "svelte/store";
import { arrangeNewTerminal, type PlacementProbe } from "./arrange";
import { getAppearance } from "./appearance";
import type { TerminalSession } from "./session";

export type WindowRect = { x: number; y: number; w: number; h: number };

/** Default window size in world (canvas) pixels. */
export const DEFAULT_W = 720;
export const DEFAULT_H = 440;
export const MIN_W = 320;
export const MIN_H = 200;
/** The visual canvas grid is 64 world pixels; snapping uses the same spacing. */
export const CANVAS_GRID_SIZE = 64;
export type WindowSnapMode = "move" | "resize";

/** All open windows, by instance prefix. */
export const windows: Writable<Map<string, WindowRect>> = writable(new Map());

/** Window keys restored from the saved layout: their terminals start
 *  disconnected (mask + click to reconnect) instead of auto-attaching. */
export const restoredKeys = new Set<string>();

export const VNC_KEY = "vnc:desktop";

const LAYOUT_KEY = "vibefleet.layout";
let saveTimer: ReturnType<typeof setTimeout> | null = null;
// Dragging fires moveWindow per pointermove — debounce the localStorage
// write to a trailing tick.
windows.subscribe((m) => {
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      const data = [...m.entries()]
        .filter(([key]) => key !== VNC_KEY && !key.startsWith("blob:")) // in-memory only, nothing to restore
        .map(([key, r]) => ({ key, ...r }));
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(data));
    } catch {
      /* private mode / quota */
    }
  }, 250);
});
// Restore the previous layout: windows come back at their old spots but
// stay disconnected until clicked (restoredKeys drives that).
try {
  const saved = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "[]");
  if (Array.isArray(saved) && saved.length) {
    const m = new Map<string, WindowRect>();
    for (const s of saved) {
      if (
        typeof s?.key === "string" &&
        [s.x, s.y, s.w, s.h].every((n) => Number.isFinite(n))
      ) {
        m.set(s.key, { x: s.x, y: s.y, w: s.w, h: s.h });
        restoredKeys.add(s.key);
      }
    }
    windows.set(m);
  }
} catch {
  /* bad json / private mode */
}

/** The focused window's prefix, or null. */
export const focusPrefix: Writable<string | null> = writable(null);

/** Whether the session drawer panel is visible. Starts closed: the boot
    choreography reveals the canvas first (open it with `e` / the header). */
export const drawerOpen: Writable<boolean> = writable(false);

/** Whether the file browser panel is visible. */
export const filesOpen: Writable<boolean> = writable(false);

/** Sessions drawer keyboard-navigation state (canvas-mode `e`). */
export const drawerKbd: Writable<boolean> = writable(false);
export const drawerSel: Writable<string | null> = writable(null);
export const drawerRows: Writable<string[]> = writable([]);

/** Files drawer keyboard-navigation state (canvas-mode `f`). */
export const filesKbd: Writable<boolean> = writable(false);
export const filesSel: Writable<string | null> = writable(null);
export const filesRows: Writable<string[]> = writable([]);

/** Canvas-only mode: windows become pointer-transparent, so every click /
 *  touch reaches the canvas for panning & zooming (a "hand tool"). */
export const canvasOnly: Writable<boolean> = writable(false);

/** Flips true once the splash animation (if any) has fully cleared. The
 *  entrance choreography waits for it: header slides down first, then the
 *  restored panes pop in one by one (see Canvas.svelte / App.svelte). */
export const splashDone: Writable<boolean> = writable(false);

/** Settings menu (hamburger panel) open state — lives here so the global
 *  Ctrl+M handler (App.svelte) can toggle it; ConnectBar renders from it. */
export const settingsOpen: Writable<boolean> = writable(false);

/** Long-press on a term pane while in canvas mode → open that window's
 *  context menu (mobile has no right-click, and the pane is click-through
 *  in this mode, so the canvas layer detects the press and requests it). */
export const termCtxRequest: Writable<{ prefix: string; x: number; y: number } | null> =
  writable(null);

/** Prefix marking canvas windows that view a file (path follows the prefix). */
export const IMAGE_KEY_PREFIX = "img:";
export const MD_KEY_PREFIX = "md:";
export const VIDEO_KEY_PREFIX = "video:";
export const AUDIO_KEY_PREFIX = "audio:";
export const CAST_KEY_PREFIX = "cast:";
export const TEXT_KEY_PREFIX = "txt:";

/** In-memory images (e.g. terminal screenshots) shown in image windows
 *  without a gateway round-trip; keyed by their "blob:" window key. */
export const blobImages: Writable<Map<string, { name: string; url: string }>> =
  writable(new Map());

/** Debug switch for new-window placement (off by default). Turn it on from
 *  the browser console with `__vibefleet.debugPlacement = true`: each open
 *  then replays the placement search on the canvas and inserts the window
 *  only after the replay. Off, windows open immediately as usual. */
export const placementDebug: Writable<boolean> = writable(false);

/** Probe trace of the last placement search — Canvas.svelte replays it as
 *  an on-screen overlay (debug aid for the new-window placement). */
export const placementProbes: Writable<PlacementProbe[]> = writable([]);

/** Set while a placement search's probe replay is still playing: applying
 *  the chosen position is deferred until the replay ends, so the window
 *  only appears after the whole search has been shown. */
let pendingApply: (() => void) | null = null;

/** Apply a deferred placement right away (e.g. when the next open starts). */
function flushPending() {
  const apply = pendingApply;
  pendingApply = null;
  apply?.();
}

// Switching the replay off while one is playing applies the pending window
// immediately and clears the overlay.
placementDebug.subscribe((on) => {
  if (!on) {
    flushPending();
    placementProbes.set([]);
  }
});

/** Run the placement search for a new window of `size`, publish its probe
 *  trace for the overlay, and hand the chosen position to `commit` once the
 *  replay has shown every probe (200ms each). */
function placeNew(
  size: { w: number; h: number },
  commit: (pos: { x: number; y: number }) => void,
) {
  flushPending(); // the new search must see the previous window
  const debug = get(placementDebug);
  const probes: PlacementProbe[] = [];
  const pos = arrangeNewTerminal(
    [...get(windows).values()],
    ringOrigin(),
    viewportRect(),
    size,
    debug ? probes : undefined,
  );
  if (!debug || !probes.length) {
    // Normal open (or nothing to replay): place the window right away.
    commit(pos);
    return;
  }
  placementProbes.set(probes);
  let done = false;
  const apply = () => {
    if (done) return;
    done = true;
    if (pendingApply === apply) pendingApply = null;
    commit(pos);
  };
  pendingApply = apply;
  setTimeout(apply, probes.length * 200 + 50);
}

/** Open an image window from an in-memory image (client-side only, nothing
 *  is stored on the gateway machine). */
export function openImageBlob(name: string, dataUrl: string, w: number, h: number) {
  const key = `blob:${name}-${Date.now()}`;
  blobImages.update((m) => new Map(m).set(key, { name, url: dataUrl }));
  placeNew({ w, h }, (pos) => {
    const rect = { x: pos.x, y: pos.y, w, h };
    windows.set(new Map(get(windows)).set(key, rect));
    focusPrefix.set(key);
    revealWindow(rect);
  });
}

/** The file drawer's current directory — pasted images land here. */
export const filesDir: Writable<string> = writable("");

/** Set to a path to open the file drawer there (e.g. a terminal's cwd);
 *  the drawer consumes it and resets to null. */
export const filesNavigate: Writable<string | null> = writable(null);

/** Move the camera (keeping the current zoom) so `rect` is centered in the
 *  viewport: shift the camera by the gap between the rect's center and the
 *  viewport's center, both read in world coordinates. */
export function centerCameraOn(rect: WindowRect) {
  const zt = get(zoomController);
  const vp = viewportRect();
  if (!zt || !vp) return;
  zt.moveTo(
    [
      zt.center[0] + rect.x + rect.w / 2 - (vp.x0 + vp.x1) / 2,
      zt.center[1] + rect.y + rect.h / 2 - (vp.y0 + vp.y1) / 2,
    ],
    zt.zoom,
  );
}

/** Pan the camera so `rect` is centered — skipped when it is already fully
 *  visible in the viewport. */
export function revealWindow(rect: WindowRect) {
  const zt = get(zoomController);
  const vp = viewportRect();
  if (!zt || !vp) return;
  const visible =
    rect.x >= vp.x0 &&
    rect.x + rect.w <= vp.x1 &&
    rect.y >= vp.y0 &&
    rect.y + rect.h <= vp.y1;
  if (!visible) centerCameraOn(rect);
}

export function openVncWindow() {
  // Keep the keyboard toggle and title bar reachable on a phone.
  const vp = viewportRect();
  const w = vp ? Math.max(300, Math.min(960, Math.floor(vp.x1 - vp.x0 - 24))) : 960;
  openFileWindow(VNC_KEY, w, Math.round(w * 9 / 16) + 34);
}

function openFileWindow(prefix: string, w: number, h: number) {
  const existing = get(windows).get(prefix);
  if (existing) {
    flushPending();
    focusPrefix.set(prefix);
    revealWindow(existing);
    return;
  }
  placeNew({ w, h }, (pos) => {
    const rect = { x: pos.x, y: pos.y, w, h };
    windows.set(new Map(get(windows)).set(prefix, rect));
    focusPrefix.set(prefix);
    revealWindow(rect);
  });
}

/** Open an image viewer window for a file path. */
export function openImageWindow(path: string) {
  openFileWindow(IMAGE_KEY_PREFIX + path, 640, 480);
}

/** Open a video player window for a file path. */
export function openVideoWindow(path: string) {
  openFileWindow(VIDEO_KEY_PREFIX + path, 720, 480);
}

/** Open an audio player window for a file path. */
export function openAudioWindow(path: string) {
  openFileWindow(AUDIO_KEY_PREFIX + path, 420, 160);
}

/** Open an asciinema recording player window for a .cast file. */
export function openCastWindow(path: string) {
  openFileWindow(CAST_KEY_PREFIX + path, 720, 480);
}

/** Open a plain-text viewer window for a text/code file. */
export function openTextWindow(path: string) {
  openFileWindow(TEXT_KEY_PREFIX + path, 720, 560);
}

/** Open a markdown viewer window for a file path. */
export function openMdWindow(path: string) {
  openFileWindow(MD_KEY_PREFIX + path, 720, 560);
}

/** The canvas TouchZoom controller (set by Canvas on mount). */
export const zoomController: Writable<{
  moveTo(pos: number[], zoom: number): Promise<void>;
  jump(pos: number[], zoom: number): void;
  center: number[];
  zoom: number;
} | null> = writable(null);

/** Window-world anchor used by the Canvas transform (see Canvas.svelte). */
export const ANCHOR_X = 380;
export const ANCHOR_Y = 260;

/** Current canvas zoom factor (mirrored from TouchZoom). */
export const canvasZoom: Writable<number> = writable(1);

/** Bumped on every canvas pan/zoom frame — lets screen-space overlays
 *  (e.g. the keybar) re-anchor to the transformed windows. */
export const canvasMoved: Writable<number> = writable(0);

/** Live sessions for open windows (component lifecycle manages entries). */
export const sessions = new Map<string, TerminalSession>();

export function registerSession(prefix: string, session: TerminalSession) {
  sessions.set(prefix, session);
}

export function unregisterSession(prefix: string) {
  sessions.delete(prefix);
}

export function getSession(prefix: string): TerminalSession | undefined {
  return sessions.get(prefix);
}

/** The pane at the viewport center (containing the point, else nearest by
 *  center) — the natural reference for actions that need "the pane on
 *  screen": arrow-key focus when nothing is focused yet. */
export function centerAnchorPane(): { prefix: string; rect: WindowRect } | null {
  const vp = viewportRect();
  if (!vp) return null;
  const cx = (vp.x0 + vp.x1) / 2;
  const cy = (vp.y0 + vp.y1) / 2;
  let best: { prefix: string; rect: WindowRect } | null = null;
  let bestD = Infinity;
  for (const [prefix, r] of get(windows)) {
    if (cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h) {
      return { prefix, rect: r };
    }
    const d = (r.x + r.w / 2 - cx) ** 2 + (r.y + r.h / 2 - cy) ** 2;
    if (d < bestD) {
      bestD = d;
      best = { prefix, rect: r };
    }
  }
  return best;
}

/** Origin for a new window's slot search: the FOCUSED pane when there is
 *  one, else the screen center — the pane under it if any, otherwise that
 *  world point itself with zero size. */
function ringOrigin(): { x: number; y: number; w: number; h: number } {
  const focus = get(focusPrefix);
  const rect = focus ? get(windows).get(focus) : undefined;
  if (rect) return { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
  const vp = viewportRect();
  if (!vp) return { x: 0, y: 0, w: 0, h: 0 };
  const cx = (vp.x0 + vp.x1) / 2;
  const cy = (vp.y0 + vp.y1) / 2;
  for (const r of get(windows).values()) {
    if (cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h) {
      return { x: r.x, y: r.y, w: r.w, h: r.h };
    }
  }
  return { x: Math.round(cx), y: Math.round(cy), w: 0, h: 0 };
}

/** The visible world rect of the viewport under the current camera. The
 *  world container sits at (50vw − ANCHOR_X, 50vh − ANCHOR_Y) and scales
 *  around the fabric's top-left corner (see Canvas.svelte), so
 *  screen = zoom × (world − center + offset) with that same offset: the
 *  visible rect starts at center − offset and spans viewport / zoom. */
function viewportRect() {
  const zt = get(zoomController);
  if (!zt) return undefined;
  const z = zt.zoom || 1;
  const x0 = zt.center[0] - (window.innerWidth / 2 - ANCHOR_X);
  const y0 = zt.center[1] - (window.innerHeight / 2 - ANCHOR_Y);
  return {
    x0,
    y0,
    x1: x0 + window.innerWidth / z,
    y1: y0 + window.innerHeight / z,
  };
}

/** Open a window for an instance (no-op if already open) and focus it. */
export function openWindow(prefix: string) {
  const existing = get(windows).get(prefix);
  if (existing) {
    flushPending();
    focusPrefix.set(prefix);
    revealWindow(existing);
    return;
  }
  placeNew({ w: DEFAULT_W, h: DEFAULT_H }, (pos) => {
    const rect = { x: pos.x, y: pos.y, w: DEFAULT_W, h: DEFAULT_H };
    windows.set(new Map(get(windows)).set(prefix, rect));
    focusPrefix.set(prefix);
    revealWindow(rect);
  });
}

/** Close a window (the owning component tears down its session). */
export function closeWindow(prefix: string) {
  const map = get(windows);
  if (!map.has(prefix)) return;
  const next = new Map(map);
  next.delete(prefix);
  windows.set(next);
  if (prefix.startsWith("blob:")) {
    blobImages.update((m) => {
      const n = new Map(m);
      n.delete(prefix);
      return n;
    });
  }
  if (get(focusPrefix) === prefix) {
    focusPrefix.set(next.keys().next().value ?? null);
  }
}

export function moveWindow(prefix: string, rect: WindowRect) {
  const map = get(windows);
  if (!map.has(prefix)) return;
  // Keep pointer movement fluid. Snapping is applied once on release so the
  // final correction can animate instead of jumping on every pointermove.
  windows.set(new Map(map).set(prefix, rect));
}

export function snapWindow(prefix: string, mode: WindowSnapMode) {
  if (!getAppearance().snapToGrid) return;
  const rect = get(windows).get(prefix);
  if (!rect) return;
  const snapped = mode === "resize"
    ? {
        ...rect,
        w: Math.max(MIN_W, Math.round((rect.x + rect.w) / CANVAS_GRID_SIZE) * CANVAS_GRID_SIZE - rect.x),
        h: Math.max(MIN_H, Math.round((rect.y + rect.h) / CANVAS_GRID_SIZE) * CANVAS_GRID_SIZE - rect.y),
      }
    : {
        ...rect,
        x: Math.round(rect.x / CANVAS_GRID_SIZE) * CANVAS_GRID_SIZE,
        y: Math.round(rect.y / CANVAS_GRID_SIZE) * CANVAS_GRID_SIZE,
      };
  if (snapped.x === rect.x && snapped.y === rect.y && snapped.w === rect.w && snapped.h === rect.h) return;

  const element = typeof document === "undefined"
    ? null
    : [...document.querySelectorAll<HTMLElement>("[data-window-key]")]
        .find((el) => el.dataset.windowKey === prefix);
  element?.classList.add("canvas-snap-transition");
  windows.set(new Map(get(windows)).set(prefix, snapped));
  if (element) window.setTimeout(() => element.classList.remove("canvas-snap-transition"), 180);
}

/** Move the focused window to the front of the z-order (svelte each order). */
export const orderedPrefixes = derived(
  [windows, focusPrefix],
  ([map, focus]) => {
    const keys = [...map.keys()];
    if (focus && keys.includes(focus)) {
      keys.splice(keys.indexOf(focus), 1);
      keys.push(focus); // render last = on top
    }
    return keys;
  },
);

/** True when no windows are open — the canvas shows a hint instead. */
export const hasWindows = derived(windows, (map) => map.size > 0);
