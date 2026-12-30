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
  import { appearance } from "../lib/appearance";
  import { copyTextToClipboard, showCopiedToast } from "../lib/session";

  export let path: string; // full file path (without the "audio:" key prefix)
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
    return "audio:" + path;
  }

  function reload() {
    bust = Date.now();
  }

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
  <!-- overflow-clip (not hidden): the audio controls are focusable, and a
       hidden box can be scrolled by Chrome's scroll-into-view (see the term
       pane fix) — clip boxes cannot. -->
  <div
    class="absolute flex flex-col overflow-clip rounded-lg border shadow-2xl {focused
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
      <span class="shrink-0 text-slate-500">🎵</span>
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
        class="shrink-0 rounded px-1 text-xs text-slate-500 hover:text-slate-200"
        title={$t("reloadContent")}
        use:stopNative={["pointerdown"]}
        on:mousedown={(e) => e.button === 0 && reload()}
      >
        ⟳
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

    <div class="flex min-h-0 flex-1 items-center justify-center bg-black px-3">
      <audio controls autoplay class="w-full" src={url}></audio>
    </div>
  </div>
{/if}
