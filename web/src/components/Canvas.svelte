<script lang="ts">
  import { onMount, onDestroy, tick } from "svelte";
  import { stopNative } from "../lib/actions";
  import { TouchZoom, INITIAL_ZOOM } from "../lib/touchZoom";
  import CanvasRulers from "./CanvasRulers.svelte";
  import type { PlacementProbe } from "../lib/arrange";
  import {
    orderedPrefixes,
    hasWindows,
    focusPrefix,
    windows,
    zoomController,
    canvasZoom,
    canvasMoved,
    canvasOnly,
    termCtxRequest,
    ANCHOR_X,
    ANCHOR_Y,
    VNC_KEY,
    closeWindow,
    IMAGE_KEY_PREFIX,
    MD_KEY_PREFIX,
    VIDEO_KEY_PREFIX,
    AUDIO_KEY_PREFIX,
    CAST_KEY_PREFIX,
    TEXT_KEY_PREFIX,
    blobImages,
    splashDone,
    placementProbes,
    openWindow,
  } from "../lib/canvas";
  import { connection } from "../lib/connection";
  import { appearance, resolveBgUrl } from "../lib/appearance";
  import { t } from "../lib/i18n";
  import VncWindow from "./VncWindow.svelte";
  import TermWindow from "./TermWindow.svelte";
  import ImageWindow from "./ImageWindow.svelte";
  import MdWindow from "./MdWindow.svelte";
  import VideoWindow from "./VideoWindow.svelte";
  import AudioWindow from "./AudioWindow.svelte";
  import CastWindow from "./CastWindow.svelte";
  import TextWindow from "./TextWindow.svelte";

  const connState = connection.state;
  const capabilities = connection.capabilities;
  $: if (!$capabilities.vnc && $windows.has(VNC_KEY)) closeWindow(VNC_KEY);
  /** The live workspace list — connection itself is not a store, so the
   *  template must not reference `$connection` directly (auto-subscribing a
   *  class instance throws "subscribe is not a function"). */
  const connWorkspaces = connection.workspaces;

  // Video file → the canvas background becomes a muted looping <video>
  // (see the layer below); anything else stays a static image.
  const VIDEO_BG_EXT = /\.(mp4|m4v|webm|mov|mkv|ogv|avi)$/i;
  $: bgVideo = VIDEO_BG_EXT.test($appearance.canvasBg);
  $: bgUrl =
    resolveBgUrl($appearance.canvasBg) +
    (bgVideo && !/^https?:\/\//i.test($appearance.canvasBg) ? "&inline=1" : "");

  // The window-world anchor: children live at world coords, the anchor sits
  // near the viewport center so world (0,0) appears centerish at zoom 1.
  const anchorLeftCss = `calc(50vw - ${ANCHOR_X}px)`;
  const anchorTopCss = `calc(50vh - ${ANCHOR_Y}px)`;
  const originCss = `calc(-50vw + ${ANCHOR_X}px) calc(-50vh + ${ANCHOR_Y}px)`;

  export let headerHeight = 0;
  const VIEW_KEY = "vibefleet.canvasView";
  let fabric: HTMLElement;
  let touchZoom: TouchZoom;
  let center: number[] = [0, 0];
  let zoom = INITIAL_ZOOM;

  // Entrance choreography: panes stay hidden until the splash clears, then
  // the restored ones mount one by one (each [data-window] pops via CSS on
  // insert). Windows opened after the boot reveal immediately.
  let shown: string[] = [];
  let bootRevealed = false;
  /** Append without ever duplicating a key — the stagger timers can race
   *  the immediate path (clicking a pane reorders $orderedPrefixes), and a
   *  duplicate key throws each_key_duplicate, poisoning the whole render
   *  flush (every queued UI update, menu closes included). */
  function reveal(key: string) {
    if (!shown.includes(key)) shown = [...shown, key];
  }
  $: revealPanes($splashDone, $orderedPrefixes);
  function revealPanes(done: boolean, keys: string[]) {
    if (!done) {
      shown = [];
      bootRevealed = false;
      return;
    }
    if (!bootRevealed) {
      bootRevealed = true;
      keys.forEach((k, i) => setTimeout(() => reveal(k), 200 + i * 110));
      return;
    }
    keys.forEach(reveal);
  }

  // Placement debug overlay: the last search's tested boxes replay on the
  // canvas every 200ms, in world coordinates so they track the camera.
  // Color: red = blocked by an existing window, blue = free, green = chosen.
  // The label also shows how much of the box is on screen (display only).
  const DIR_ARROWS = ["↑", "↗", "→", "↘", "↓", "↙", "←", "↖"];
  // The current probe is assigned directly (not derived from probeAt):
  // a $:-derived value would miss the very first step, because probeAt is
  // set inside the store reaction that starts the replay.
  let probe: PlacementProbe | null = null;
  let probeAt = -1;
  let probeRun = 0;
  let probeTimer: ReturnType<typeof setInterval> | null = null;
  $: if ($placementProbes.length) playProbes($placementProbes);
  $: if (!$placementProbes.length) stopProbes();
  function showProbe(list: PlacementProbe[], i: number) {
    probeAt = i;
    probe = list[i] ?? null;
  }
  function stopProbes() {
    if (probeTimer) clearInterval(probeTimer);
    probeTimer = null;
    probeAt = -1;
    probe = null;
  }
  function playProbes(list: PlacementProbe[]) {
    if (probeTimer) clearInterval(probeTimer);
    const run = ++probeRun;
    showProbe(list, 0);
    let i = 0;
    probeTimer = setInterval(() => {
      if (run !== probeRun) return; // superseded by a newer search
      i++;
      if (i < list.length) {
        showProbe(list, i);
      } else {
        stopProbes();
      }
    }, 200);
  }
  onDestroy(() => {
    if (probeTimer) clearInterval(probeTimer);
    closeCanvasMenu();
  });
  function probeColor(p: PlacementProbe) {
    if (p.chosen) return "#34d399";
    if (p.blocked) return "#f87171";
    return "#38bdf8";
  }
  function probeLabel(p: PlacementProbe) {
    const status = p.chosen
      ? "PICK"
      : p.blocked
        ? "blocked"
        : `free ${Math.round(p.visible * 100)}%`;
    return `${DIR_ARROWS[p.dir]} ${probeAt + 1}/${$placementProbes.length}  ${status}`;
  }

  /** CSS for the grid backdrop tile: all styles share the 64px world grid,
   *  offset by the pan so tiles stay glued to world coordinates. */
  function gridBackdropStyle(style: "dots" | "lines" | "cross" | "none"): string {
    const s = `${64 * zoom}px ${64 * zoom}px`;
    const pos = `${-zoom * center[0]}px ${-zoom * center[1]}px`;
    if (style === "lines") {
      return (
        `background-image:linear-gradient(to right,#262a3d 1px,transparent 1px),` +
        `linear-gradient(to bottom,#262a3d 1px,transparent 1px);` +
        `background-size:${s};background-position:${pos};`
      );
    }
    if (style === "cross") {
      const tile =
        `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='64' height='64'>` +
        `<path d='M32 26v12M26 32h12' stroke='%23262a3d' stroke-width='2.5'/></svg>")`;
      return `background-image:${tile};background-size:${s};background-position:${pos};`;
    }
    return `background-image:radial-gradient(#262a3d ${zoom}px,transparent 0);background-size:${s};background-position:${pos};`;
  }

  onMount(() => {
    touchZoom = new TouchZoom(fabric);
    fabric.tabIndex = -1; // focusable: entering canvas mode focuses it
    // Restore before publishing the controller so the first layout and the
    // first gesture use the same camera. Do not animate from the origin.
    try {
      const view = JSON.parse(localStorage.getItem(VIEW_KEY) ?? "null");
      if (view && [view.x, view.y, view.zoom].every(Number.isFinite) && view.zoom > 0) {
        touchZoom.jump([view.x, view.y], view.zoom);
        center = touchZoom.center;
        zoom = touchZoom.zoom;
        canvasZoom.set(zoom);
      }
    } catch { /* Missing storage or invalid saved view. */ }
    zoomController.set(touchZoom);

    let pendingSave: ReturnType<typeof setTimeout> | undefined;
    function saveView() {
      if (pendingSave === undefined) return;
      clearTimeout(pendingSave);
      pendingSave = undefined;
      try {
        localStorage.setItem(VIEW_KEY, JSON.stringify({ x: center[0], y: center[1], zoom }));
      } catch { /* Storage may be disabled. */ }
    }
    window.addEventListener("pagehide", saveView);
    // Middle-click on empty canvas toggles canvas mode (desktop shortcut).
    // Only when the hit element is the fabric itself AND the point is not
    // inside any window — middle-click over a window (e.g. primary-selection
    // paste into a terminal) is left alone.
    const middleToggle = (e: MouseEvent) => {
      if (e.button !== 1) return;
      if (document.elementFromPoint(e.clientX, e.clientY) !== fabric) return;
      const insideWindow = [...document.querySelectorAll("[data-window]")].some((el) => {
        const r = el.getBoundingClientRect();
        return (
          e.clientX >= r.left &&
          e.clientX <= r.right &&
          e.clientY >= r.top &&
          e.clientY <= r.bottom
        );
      });
      if (insideWindow) return;
      e.preventDefault(); // no autoscroll
      canvasOnly.update((v) => !v);
    };
    fabric.addEventListener("mousedown", middleToggle);
    // Long-press (touch, canvas mode only) on a term pane → open its context
    // menu: there is no right-click on mobile, and in canvas mode the pane is
    // click-through, so the touch lands on the fabric and the canvas layer
    // resolves the window. Headers stay interactive → excluded via
    // [data-window]. Movement (pan) or a second finger (pinch) cancels.
    let lpTimer: ReturnType<typeof setTimeout> | null = null;
    let lpStart: { x: number; y: number; id: number } | null = null;
    const lpCancel = () => {
      if (lpTimer) clearTimeout(lpTimer);
      lpTimer = null;
      lpStart = null;
    };
    const lpDown = (e: PointerEvent) => {
      if (!$canvasOnly || e.pointerType !== "touch") return;
      if (lpStart) {
        lpCancel(); // second finger joins → pinch, not a press
        return;
      }
      if (e.target instanceof Element && e.target.closest("[data-window]")) return;
      lpStart = { x: e.clientX, y: e.clientY, id: e.pointerId };
      lpTimer = setTimeout(() => {
        lpTimer = null;
        const start = lpStart;
        lpStart = null;
        if (!start) return;
        // Topmost term window under the finger (document order = paint order);
        // only term windows carry data-prefix.
        const panes = document.querySelectorAll<HTMLElement>("[data-prefix]");
        for (let i = panes.length - 1; i >= 0; i--) {
          const r = panes[i].getBoundingClientRect();
          if (start.x >= r.left && start.x <= r.right && start.y >= r.top && start.y <= r.bottom) {
            termCtxRequest.set({ prefix: panes[i].dataset.prefix!, x: start.x, y: start.y });
            return;
          }
        }
      }, 500);
    };
    const lpMove = (e: PointerEvent) => {
      if (
        lpStart &&
        e.pointerId === lpStart.id &&
        (Math.abs(e.clientX - lpStart.x) > 10 || Math.abs(e.clientY - lpStart.y) > 10)
      ) {
        lpCancel(); // turned into a pan gesture
      }
    };
    fabric.addEventListener("pointerdown", lpDown);
    fabric.addEventListener("pointermove", lpMove);
    window.addEventListener("pointerup", lpCancel);
    window.addEventListener("pointercancel", lpCancel);
    const off = touchZoom.onMove(() => {
      center = touchZoom.center;
      zoom = touchZoom.zoom;
      clearTimeout(pendingSave);
      pendingSave = setTimeout(saveView, 150);
      canvasZoom.set(touchZoom.zoom);
      canvasMoved.update((n) => n + 1);
      // Blur the focused terminal so panning keeps working when the pointer
      // crosses its (hidden) textarea.
      const active = document.activeElement;
      if (active && active.classList.contains("xterm-helper-textarea")) {
        (active as HTMLElement).blur();
      }
    });
    return () => {
      off();
      window.removeEventListener("pagehide", saveView);
      saveView();
      lpCancel();
      fabric.removeEventListener("mousedown", middleToggle);
      fabric.removeEventListener("pointerdown", lpDown);
      fabric.removeEventListener("pointermove", lpMove);
      window.removeEventListener("pointerup", lpCancel);
      window.removeEventListener("pointercancel", lpCancel);
      touchZoom.destroy();
      zoomController.set(null);
    };
  });

  /** Double-click empty canvas: zoom 1x centered on the focused window. */
  function fitFocused() {
    const prefix = $focusPrefix;
    const rect = prefix ? $windows.get(prefix) : null;
    if (!rect) return;
    const wx = rect.x + rect.w / 2;
    const wy = rect.y + rect.h / 2;
    // World point that will land at the viewport center at zoom 1:
    // screen = anchor + zoom * (world - center)  →  center = world - anchor/zoom
    touchZoom.moveTo(
      [wx - ANCHOR_X / INITIAL_ZOOM, wy - ANCHOR_Y / INITIAL_ZOOM],
      INITIAL_ZOOM,
    );
  }

  // --- right-click on empty canvas: new session via a workspace picker ---
  // 新建会话 is a submenu: the first item asks for a workspace name,
  // the rest target an existing one — the
  // session is only created after the user picked. Fixed positioning is
  // safe here: the fabric is not inside the transformed world container.
  let canvasMenu: { x: number; y: number } | null = null;
  let creatingSession = false;
  function openCanvasMenu(x: number, y: number) {
    canvasMenu = {
      // Leave room for the submenu that opens to the right of the item.
      x: Math.min(x, window.innerWidth - 340),
      y: Math.min(y, window.innerHeight - 220),
    };
    document.addEventListener("mousedown", closeMenuOnOutside, true);
    document.addEventListener("keydown", closeMenuOnEsc, true);
  }
  function closeCanvasMenu() {
    canvasMenu = null;
    document.removeEventListener("mousedown", closeMenuOnOutside, true);
    document.removeEventListener("keydown", closeMenuOnEsc, true);
  }
  function closeMenuOnOutside(e: MouseEvent) {
    const t = e.target as HTMLElement;
    if (!t.closest("[data-canvas-ctx-menu]")) closeCanvasMenu();
  }
  function closeMenuOnEsc(e: KeyboardEvent) {
    if (e.key === "Escape") closeCanvasMenu();
  }
  function fabricCtx(e: MouseEvent) {
    e.preventDefault(); // no native menu on the canvas
    if (e.button !== 2) return;
    // Windows run their own context menus — TermWindow's contextmenu
    // bubbles up here, so gate on the window root.
    if (e.target instanceof Element && e.target.closest("[data-window]")) return;
    openCanvasMenu(e.clientX, e.clientY);
  }
  /** New shell pane in an existing workspace, opened on the canvas. */
  function canvasNewPane(workspaceId: string) {
    if (creatingSession || $connState !== "connected") return;
    creatingSession = true;
    closeCanvasMenu();
    connection.createPane(workspaceId, undefined, (sid) => openWindow(sid));
    setTimeout(() => (creatingSession = false), 5000);
  }
  let showWorkspaceInput = false;
  let workspaceName = "";
  let workspaceInput: HTMLInputElement;

  function canvasNewWorkspace() {
    if (creatingSession || $connState !== "connected") return;
    closeCanvasMenu();
    workspaceName = "";
    showWorkspaceInput = true;
    tick().then(() => workspaceInput?.focus());
  }

  function confirmWorkspace() {
    if (creatingSession || $connState !== "connected") return;
    const label = workspaceName.trim() || "web";
    showWorkspaceInput = false;
    creatingSession = true;
    connection.createWorkspace(label, undefined, (sid) => {
      creatingSession = false;
      openWindow(sid);
    });
    setTimeout(() => (creatingSession = false), 5000);
  }
</script>

<!-- overflow-clip (not hidden): a hidden box is still programmatically
     scrollable, and Chrome's scroll-into-view (IME caret near the viewport
     edge, pane window at the screen border) was scrolling the whole canvas.
     clip boxes cannot scroll at all, so the offset can't happen. -->
<div
  bind:this={fabric}
  class="absolute inset-0 touch-none overflow-clip bg-[#16161e]"
  data-canvas-fabric
  role="presentation"
  on:dblclick={fitFocused}
  on:contextmenu={fabricCtx}
>
  <!-- Canvas background image/video (behind everything, dimmed by the
       appearance.canvasBgDim slider for contrast). A video background plays
       muted on loop; gateway paths need inline=1 — a <video src> refuses a
       Content-Disposition: attachment response (CSS background images
       don't care). -->
  {#if $appearance.canvasBg}
    {#if bgVideo}
      <!-- svelte-ignore a11y_media_has_caption -->
      <video
        class="pointer-events-none absolute inset-0 h-full w-full object-cover"
        src={bgUrl}
        autoplay muted loop playsinline
      ></video>
    {:else}
      <div
        class="pointer-events-none absolute inset-0 bg-cover bg-center"
        style:background-image={`url("${resolveBgUrl($appearance.canvasBg)}")`}
      ></div>
    {/if}
    <div
      class="pointer-events-none absolute inset-0 bg-black"
      style:opacity={Math.min(100, Math.max(0, $appearance.canvasBgDim ?? 55)) / 100}
    ></div>
  {/if}

  <!-- Canvas grid backdrop, moving with the canvas; style picked in
       appearance (dots / lines / cross / hidden). -->
  {#if ($appearance.canvasGrid ?? "dots") !== "none"}
    <div
      class="pointer-events-none absolute inset-0"
      style={gridBackdropStyle($appearance.canvasGrid ?? "dots")}
    ></div>
  {/if}

  {#if $splashDone && $appearance.showRulers}
    <CanvasRulers {center} {zoom} {headerHeight} />
  {/if}

  <!-- World container: all windows, scaled and translated by the canvas. -->
  <div
    class="absolute"
    style:left={anchorLeftCss}
    style:top={anchorTopCss}
    style:transform-origin={originCss}
    style:transform="scale({zoom}) translate3d({-center[0]}px, {-center[1]}px, 0)"
  >
    {#each shown as key (key)}
      {#if key === VNC_KEY}
        <VncWindow {zoom} />
      {:else if key.startsWith(IMAGE_KEY_PREFIX)}
        <ImageWindow path={key.slice(IMAGE_KEY_PREFIX.length)} {zoom} />
      {:else if key.startsWith("blob:")}
        <ImageWindow winKey={key} blob={$blobImages.get(key) ?? null} {zoom} />
      {:else if key.startsWith(MD_KEY_PREFIX)}
        <MdWindow path={key.slice(MD_KEY_PREFIX.length)} {zoom} />
      {:else if key.startsWith(VIDEO_KEY_PREFIX)}
        <VideoWindow path={key.slice(VIDEO_KEY_PREFIX.length)} {zoom} />
      {:else if key.startsWith(AUDIO_KEY_PREFIX)}
        <AudioWindow path={key.slice(AUDIO_KEY_PREFIX.length)} {zoom} />
      {:else if key.startsWith(CAST_KEY_PREFIX)}
        <CastWindow path={key.slice(CAST_KEY_PREFIX.length)} {zoom} />
      {:else if key.startsWith(TEXT_KEY_PREFIX)}
        <TextWindow path={key.slice(TEXT_KEY_PREFIX.length)} {zoom} />
      {:else}
        <TermWindow prefix={key} {zoom} />
      {/if}
    {/each}

    {#if probe}
      <div
        class="pointer-events-none absolute"
        style:left="{probe.x}px"
        style:top="{probe.y}px"
        style:width="{probe.w}px"
        style:height="{probe.h}px"
        style:border="{2 / zoom}px {probe.blocked ? 'dashed' : 'solid'} {probeColor(probe)}"
        style:background={probe.chosen ? "rgba(52, 211, 153, 0.12)" : "rgba(56, 189, 248, 0.06)"}
      ></div>
    {/if}
  </div>

  <!-- Probe HUD: stays on screen even when the current probe box is not. -->
  {#if probe}
    <div
      data-probe-hud
      class="pointer-events-none fixed left-1/2 top-[52px] z-40 -translate-x-1/2 whitespace-nowrap rounded-md px-2 py-1 font-mono text-xs font-semibold text-white shadow-lg"
      style:background={probeColor(probe)}
    >
      {probeLabel(probe)}
    </div>
  {/if}

  <!-- Canvas right-click menu: 新建会话 with a workspace picker submenu.
       data-chrome + data-surface="panel" tie it into the chrome themes
       (glass frost / cyber tint), same as the settings panel and drawers. -->
  {#if canvasMenu}
    <div
      data-canvas-ctx-menu
      data-chrome={$appearance.chrome}
      data-surface="panel"
      class="fixed z-[60] min-w-[170px] rounded-lg border border-slate-700 bg-[#1a1b26] py-1 text-xs shadow-xl"
      style:left="{canvasMenu.x}px"
      style:top="{canvasMenu.y}px"
    >
      <div class="group relative">
        <button
          class="flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-slate-200 hover:bg-slate-800 {$connState ===
          "connected"
            ? ""
            : "opacity-50"}"
        >
          {$t("newSession")}
          <span class="text-slate-500">▸</span>
        </button>
        <!-- Submenu: first item creates a workspace, the rest pick an
             existing one. Flush against the parent (no margin) so the
             hover chain never breaks across a gap. -->
        <div
          data-chrome={$appearance.chrome}
          data-surface="panel"
          class="absolute left-full top-0 hidden min-w-[160px] rounded-lg border border-slate-700 bg-[#1a1b26] py-1 shadow-xl group-hover:block"
        >
          <button
            class="block w-full truncate px-3 py-1.5 text-left text-slate-200 hover:bg-slate-800"
            on:click={canvasNewWorkspace}
          >
            <span class="mr-1.5 text-slate-500">＋</span>{$t("newWorkspace")}
          </button>
          {#each $connWorkspaces as w (w.id)}
            <button
              class="block w-full truncate px-3 py-1.5 text-left text-slate-200 hover:bg-slate-800"
              on:click={() => canvasNewPane(w.id)}
            >
              <span class="mr-1.5 text-slate-500">•</span>{w.label || `workspace ${w.number}`}
            </button>
          {/each}
        </div>
      </div>
    </div>
  {/if}

  {#if showWorkspaceInput}
    <div class="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4"
      role="presentation" use:stopNative={["pointerdown", "wheel", "dblclick"]}>
      <form class="w-full max-w-sm rounded-lg border border-slate-700 bg-[#1a1b26] p-4 text-slate-200 shadow-xl"
        on:submit|preventDefault={confirmWorkspace}>
        <label for="canvas-workspace-name" class="mb-2 block text-sm font-medium">{$t("newWorkspace")}</label>
        <input id="canvas-workspace-name" bind:this={workspaceInput} bind:value={workspaceName}
          class="w-full rounded border border-slate-600 bg-slate-900 px-3 py-2 text-sm outline-none focus:border-blue-500"
          placeholder={$t("newWorkspaceName")} autocomplete="off"
          on:keydown={(e) => { if (e.key === "Escape") { e.stopPropagation(); showWorkspaceInput = false; } }} />
        <div class="mt-3 flex justify-end gap-2">
          <button type="button" class="rounded px-3 py-1.5 text-sm hover:bg-slate-700"
            on:click={() => showWorkspaceInput = false}>{$t("cancel")}</button>
          <button type="submit" class="rounded bg-blue-600 px-3 py-1.5 text-sm hover:bg-blue-500"
            disabled={$connState !== "connected"}>{$t("newWorkspace")}</button>
        </div>
      </form>
    </div>
  {/if}

  {#if !$hasWindows}
    <div class="pointer-events-none absolute inset-0 flex items-center justify-center">
      <div class="rounded-xl bg-slate-900/70 px-6 py-4 text-center text-sm text-slate-400">
        <p class="mb-1 text-base text-slate-300">{$t("canvasEmpty")}</p>
        <p>
          {#if $connState === "connected"}
            {$t("canvasEmptyConnect")}
          {:else}
            {$t("canvasEmptyOffline")}
          {/if}
        </p>
        <p class="mt-2 text-xs text-slate-500">{$t("canvasHint")}</p>
      </div>
    </div>
  {/if}
</div>
