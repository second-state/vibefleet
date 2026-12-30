<script lang="ts">
  import { onMount } from "svelte";
  import { windows, focusPrefix, moveWindow, snapWindow, closeWindow, canvasOnly } from "../lib/canvas";
  import { nativePointerDown, stopNative } from "../lib/actions";
  import { connection } from "../lib/connection";
  import { t } from "../lib/i18n";

  export let path: string; // full file path (without the "txt:" key prefix)
  export let zoom = 1;

  $: rect = $windows.get(key());
  $: focused = $focusPrefix === key();
  $: name = path.split("/").pop() || path;
  $: url = `${connection.apiBase}/api/file?path=${encodeURIComponent(path)}`;

  function key() {
    return "txt:" + path;
  }

  /** Focused pane: the wheel scrolls the text (the event must not reach
   *  the canvas gesture layer, which would pan instead). Unfocused panes
   *  and canvas mode leave the wheel to the canvas, as before. */
  function onWheel(e: WheelEvent) {
    if (focused && !$canvasOnly) e.stopPropagation();
  }

  let preEl: HTMLPreElement;
  let loaded = false;
  let error = "";

  /** Re-fetch the file (cache-busted) — the pane holds no live connection,
   *  so edited content only shows up on demand. The text lands via
   *  textContent, never innerHTML: fetched file content must not run. */
  async function reload() {
    error = "";
    loaded = false;
    try {
      const resp = await fetch(`${url}&t=${Date.now()}`);
      if (!resp.ok) {
        error = `HTTP ${resp.status}`;
        return;
      }
      preEl.textContent = await resp.text();
      loaded = true;
    } catch (e) {
      error = String(e);
    }
  }

  onMount(reload);

  // --- header drag ---
  let drag: { px: number; py: number; x: number; y: number } | null = null;
  function headerDown(e: PointerEvent) {
    if (e.button !== 0) return; // right-drag belongs to the canvas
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
    on:wheel={onWheel}
    role="presentation"
    data-window="1" data-window-key={key()}
  >
    <div
      class="pointer-events-auto flex h-8 shrink-0 cursor-grab select-none items-center gap-2 border-b border-slate-800 bg-[#1f2233] px-2 active:cursor-grabbing"
      role="presentation"
      use:nativePointerDown={headerDown}
      on:pointermove={headerMove}
      on:pointerup={headerUp}
      on:pointercancel={headerUp}
    >
      <span class="shrink-0 text-slate-500">📄</span>
      <span class="min-w-0 flex-1 truncate text-xs font-medium text-slate-300" title={path}>
        {name}
      </span>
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
        href={url}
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

    <div class="min-h-0 flex-1 overflow-auto bg-[#101018]">
      <pre
        bind:this={preEl}
        class="w-full select-text whitespace-pre p-3 font-mono text-xs leading-5 text-slate-200"
      ></pre>
      {#if error}
        <div class="p-3 text-xs text-red-300">
          {error}
          <button class="ml-2 underline hover:text-red-200" on:click={reload}>
            {$t("retryUpload")}
          </button>
        </div>
      {/if}
    </div>
  </div>
{/if}
