<script lang="ts">
  import {
    windows,
    focusPrefix,
    moveWindow,
    snapWindow,
    closeWindow,
    canvasOnly,
  } from "../lib/canvas";
  import { nativePointerDown, stopNative } from "../lib/actions";
  import { connection } from "../lib/connection";
  import { t } from "../lib/i18n";
  import { appearance, setAppearance } from "../lib/appearance";
  import { copyTextToClipboard, showCopiedToast } from "../lib/session";
  import { onDestroy } from "svelte";

  export let path: string; // full file path (without the "video:" key prefix)
  export let zoom = 1;

  $: rect = $windows.get(key());
  $: focused = $focusPrefix === key();
  $: name = path.split("/").pop() || path;
  // inline=1: the gateway skips Content-Disposition: attachment, which would
  // otherwise make the browser download instead of playing. bust re-fetches
  // from the gateway on ⟳.
  let bust = 0;
  $: url = `${connection.apiBase}/api/file?path=${encodeURIComponent(path)}&inline=1${bust ? `&t=${bust}` : ""}`;

  function key() {
    return "video:" + path;
  }

  function reload() {
    bust = Date.now();
  }

  // --- ☰ menu (set as canvas bg, reload) ---
  let bgMenu: { x: number; y: number } | null = null;
  /** Render the menu at body level: fixed positioning inside the transformed
   *  world container would be scaled/offset away from the cursor. */
  function portalToBody(node: HTMLElement) {
    document.body.appendChild(node);
  }
  function toggleBgMenu(e: MouseEvent) {
    if (e.button !== 0) return;
    if (bgMenu) {
      closeBgMenu();
      return;
    }
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    bgMenu = {
      x: Math.max(8, Math.min(r.right - 150, window.innerWidth - 170)),
      y: r.bottom + 6,
    };
    // Defer the outside-close listeners: the opening click is still
    // propagating and would close the menu right away otherwise.
    setTimeout(() => {
      document.addEventListener("mousedown", closeBgMenuOnOutside, true);
      document.addEventListener("keydown", closeBgMenuOnEsc, true);
    }, 0);
  }
  function closeBgMenuOnOutside(e: MouseEvent) {
    const t = e.target as HTMLElement;
    // The hamburger button carries data-bg-menu too, so its toggle press
    // isn't eaten by this handler.
    if (!t.closest("[data-bg-menu]")) closeBgMenu();
  }
  function closeBgMenuOnEsc(e: KeyboardEvent) {
    if (e.key === "Escape") closeBgMenu();
  }
  function closeBgMenu() {
    bgMenu = null;
    document.removeEventListener("mousedown", closeBgMenuOnOutside, true);
    document.removeEventListener("keydown", closeBgMenuOnEsc, true);
  }
  onDestroy(closeBgMenu);

  // --- header drag ---
  let drag: { px: number; py: number; x: number; y: number } | null = null;
  function headerDown(e: PointerEvent) {
    if (e.button !== 0) return;
    if (!rect) return;
    focusPrefix.set(key());
    drag = { px: e.clientX, py: e.clientY, x: rect.x, y: rect.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function headerMove(e: PointerEvent) {
    if (!drag || !rect) return;
    moveWindow(key(), {
      ...rect,
      x: Math.round(drag.x + (e.clientX - drag.px) / zoom),
      y: Math.round(drag.y + (e.clientY - drag.py) / zoom),
    });
  }
  function headerUp() {
    drag = null;
    snapWindow(key(), "move");
  }
</script>

{#if rect}
  <div
    class="absolute flex flex-col overflow-hidden rounded-lg border shadow-2xl {focused
      ? 'border-slate-500'
      : 'border-slate-800 opacity-90'}"
    class:pointer-events-none={$canvasOnly}
    style:left="{rect.x}px"
    style:top="{rect.y}px"
    style:width="{rect.w}px"
    style:height="{rect.h}px"
    use:nativePointerDown={() => focusPrefix.set(key())}
    use:stopNative={["dblclick"]}
    role="presentation"
    data-focused-window={focused ? "1" : undefined}
    data-chrome={$appearance.chrome}
    data-window="1" data-window-key={key()}
  >
    <div
      class="win-head pointer-events-auto flex h-8 shrink-0 cursor-grab select-none items-center gap-2 border-b border-slate-800 bg-[#1f2233] px-2 active:cursor-grabbing"
      role="presentation"
      use:nativePointerDown={headerDown}
      on:pointermove={headerMove}
      on:pointerup={headerUp}
      on:pointercancel={headerUp}
    >
      <span class="shrink-0 text-slate-500">🎬</span>
      <span class="min-w-0 flex-1 truncate text-xs font-medium text-slate-300" title={path}>
        {name}
      </span>
      <button
        class="shrink-0 rounded px-1 text-[10px] text-slate-500 hover:bg-slate-700 hover:text-slate-200"
        title={$t("copyPath")}
        use:stopNative={["pointerdown"]}
        on:mousedown={(e) =>
          e.button === 0 &&
          copyTextToClipboard(path)
            .then(() => showCopiedToast(true, ""))
            .catch((er) => showCopiedToast(false, String(er)))}
      >
        ⧉
      </button>
      <button
        data-bg-menu
        class="shrink-0 rounded px-1 text-xs text-slate-500 hover:text-slate-200"
        title={$t("moreActions")}
        use:stopNative={["pointerdown"]}
        on:mousedown={toggleBgMenu}
      >
        ☰
      </button>
      <a
        class="shrink-0 rounded px-1 text-xs text-slate-500 hover:text-slate-200"
        title={$t("download")}
        href={connection.apiBase + "/api/file?path=" + encodeURIComponent(path)}
        download={name}
        use:stopNative={["pointerdown"]}
      >
        ⇩
      </a>
      <button
        class="shrink-0 rounded px-1.5 text-sm text-slate-500 hover:text-red-400"
        title={$t("closeWin")}
        use:stopNative={["pointerdown", "dblclick"]}
        on:mousedown={(e) => e.button === 0 && closeWindow(key())}
      >
        ×
      </button>
    </div>

    <!-- No black backing: the video paints itself, and letterbox / pre-load
         gaps show the canvas instead — transparent WebM overlays (VP9
         BlockAdditional alpha) see the canvas through the pane too. -->
    <div class="min-h-0 flex-1">
      <!-- svelte-ignore a11y_media_has_caption -->
      <video controls autoplay class="h-full w-full" src={url}></video>
    </div>
  </div>
{/if}

{#if bgMenu}
  <div
    data-bg-menu
    use:portalToBody
    class="fixed z-[60] min-w-[160px] overflow-hidden rounded-md border border-slate-700 bg-[#1f2233] py-1 shadow-2xl"
    style:left="{bgMenu.x}px"
    style:top="{bgMenu.y}px"
  >
    <button
      class="block w-full px-3 py-1.5 text-left text-xs text-slate-200 hover:bg-slate-700"
      on:mousedown|preventDefault={() => {
        closeBgMenu();
        setAppearance({ canvasBg: path });
      }}
    >
      {$t("setCanvasBg")}
    </button>
    <button
      class="block w-full px-3 py-1.5 text-left text-xs text-slate-200 hover:bg-slate-700"
      on:mousedown|preventDefault={() => {
        closeBgMenu();
        setAppearance({ splash: path });
      }}
    >
      {$t("setSplash")}
    </button>
    <button
      class="block w-full px-3 py-1.5 text-left text-xs text-slate-200 hover:bg-slate-700"
      on:mousedown|preventDefault={() => {
        closeBgMenu();
        reload();
      }}
    >
      {$t("reloadContent")}
    </button>
  </div>
{/if}
