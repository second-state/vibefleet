<script lang="ts">
  import { onMount } from "svelte";
  import type RFB from "@novnc/novnc";
  import { VNC_KEY, windows, focusPrefix, moveWindow, snapWindow, closeWindow, canvasOnly } from "../lib/canvas";
  import { nativePointerDown, stopNative } from "../lib/actions";
  import { connection } from "../lib/connection";
  import { t } from "../lib/i18n";
  import { bindVncModifiers, releaseVncMods, sendVncKeys, vncKeyboard } from "../lib/vncKeys";

  export let zoom = 1;
  let screen: HTMLDivElement;
  let client: RFB | undefined;
  let generation = 0;
  let unbindModifiers: (() => void) | undefined;
  let state: "connecting" | "auth" | "live" | "failed" = "connecting";
  let fields: string[] = [];
  $: rect = $windows.get(VNC_KEY);
  $: focused = $focusPrefix === VNC_KEY;
  let keyboard: HTMLTextAreaElement;
  let typing = false;
  let composing = false;
  $: if ($canvasOnly || !focused || state !== 'live') {
    releaseVncMods();
    keyboard?.blur();
    client?.blur();
  }
  $: if (client) client.focusOnClick = !typing;

  function toggleKeyboard() {
    if (typing) return keyboard.blur();
    focusPrefix.set(VNC_KEY);
    canvasOnly.set(false);
    keyboard.setAttribute('autocorrect', 'off');
    keyboard.focus({ preventScroll: true });
  }

  // Keep a sentinel so mobile keyboards can backspace even after we drain input.
  const sentinel = '\u200b';
  function resetInput() {
    keyboard.value = sentinel;
    keyboard.setSelectionRange(1, 1);
  }
  function flushInput() {
    if (composing || !typing || !focused || !client || state !== 'live') return;
    const value = keyboard.value;
    resetInput();
    sendVncKeys(client, value === '' ? '\x7f' : value.replace(sentinel, ''));
  }

  function stop() {
    generation++;
    releaseVncMods();
    unbindModifiers?.();
    unbindModifiers = undefined;
    vncKeyboard.set(null);
    client?.disconnect();
    client = undefined;
  }

  async function connect() {
    stop();
    const id = generation;
    state = "connecting";
    try {
      const { default: RFB } = await import("@novnc/novnc");
      if (id !== generation) return;
      const url = new URL(connection.urlValue);
      url.pathname = url.pathname.replace(/\/ws\/?$/, "/vnc");
      const rfb = new RFB(screen, url.href);
      client = rfb;
      rfb.scaleViewport = true;
      rfb.addEventListener("credentialsrequired", (event) => {
        if (client !== rfb) return;
        fields = event.detail.types;
        state = "auth";
      });
      rfb.addEventListener("connect", () => {
        if (client !== rfb) return;
        state = "live";
        unbindModifiers = bindVncModifiers(rfb);
        vncKeyboard.set({ send: text => sendVncKeys(rfb, text) });
      });
      rfb.addEventListener("disconnect", () => {
        if (client !== rfb) return;
        unbindModifiers?.();
        unbindModifiers = undefined;
        releaseVncMods();
        vncKeyboard.set(null);
        state = "failed";
      });
    } catch {
      if (id === generation) state = "failed";
    }
  }

  onMount(() => {
    void connect();
    return stop;
  });

  function authenticate(form: HTMLFormElement) {
    const data = Object.fromEntries(new FormData(form));
    form.reset();
    state = "connecting";
    client?.sendCredentials(data);
  }

  let drag: { x: number; y: number; resize: boolean } | null = null;
  function startDrag(e: PointerEvent, resize = false) {
    if (!rect || e.button !== 0) return;
    focusPrefix.set(VNC_KEY);
    drag = { x: e.clientX / zoom - (resize ? rect.w : rect.x),
      y: e.clientY / zoom - (resize ? rect.h : rect.y), resize };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent) {
    if (!drag || !rect) return;
    const x = Math.round(e.clientX / zoom - drag.x);
    const y = Math.round(e.clientY / zoom - drag.y);
    moveWindow(VNC_KEY, drag.resize ? { ...rect, w: Math.max(300, x), h: Math.max(210, y) } : { ...rect, x, y });
  }
  function endDrag() {
    if (drag) snapWindow(VNC_KEY, drag.resize ? "resize" : "move");
    drag = null;
  }
</script>

{#if rect}
  <div data-window="1" data-window-key={VNC_KEY} data-focused-window={focused ? '1' : undefined} role="presentation"
    class="absolute flex flex-col overflow-hidden rounded-lg border bg-black shadow-2xl {focused ? 'border-slate-500' : 'border-slate-800'}"
    class:pointer-events-none={$canvasOnly}
    style:left="{rect.x}px" style:top="{rect.y}px" style:width="{rect.w}px" style:height="{rect.h}px"
    use:nativePointerDown={() => focusPrefix.set(VNC_KEY)}
    use:stopNative={["dblclick", "wheel", "contextmenu", "touchstart", "touchmove"]}
    on:pointermove={move} on:pointerup={endDrag} on:lostpointercapture={endDrag}>
    <div role="presentation" class="pointer-events-auto flex h-8 shrink-0 cursor-grab select-none items-center gap-2 bg-[#1f2233] px-2 text-xs text-slate-300"
      use:nativePointerDown={startDrag}>
      <span class="flex-1">VNC</span>
      {#if state === 'live'}
        <button class="h-8 px-3 text-xl" class:text-blue-400={typing} title={$t('vncKeyboard')}
          use:stopNative={["pointerdown"]} on:mousedown|preventDefault
          on:pointerup={toggleKeyboard} on:click={(e) => { if (!e.detail) toggleKeyboard(); }}>⌨</button>
      {/if}
      <textarea bind:this={keyboard} aria-label={$t('vncKeyboard')}
        class="pointer-events-none absolute h-px w-px opacity-0" style:font-size="16px" tabindex="-1"
        autocapitalize="off" spellcheck="false" autocomplete="off"
        on:focus={() => { typing = true; resetInput(); }}
        on:blur={() => { typing = false; composing = false; resetInput(); }}
        on:compositionstart={() => composing = true}
        on:compositionend={() => { composing = false; queueMicrotask(flushInput); }}
        on:input={(e) => { if (!(e instanceof InputEvent && e.isComposing)) flushInput(); }}
        use:stopNative={['paste']}></textarea>
      <button title={$t("reconnect")} use:stopNative={["pointerdown"]} on:mousedown={connect}>⟳</button>
      <button class="flex h-8 w-11 shrink-0 touch-manipulation items-center justify-center text-xl hover:text-red-400"
        title={$t("closeWin")} aria-label={$t("closeWin")} use:stopNative={["pointerdown"]}
        on:pointerup={(e) => { if (e.button === 0) closeWindow(VNC_KEY); }}
        on:click={() => closeWindow(VNC_KEY)}>×</button>
    </div>
    <div class="relative min-h-0 flex-1 overflow-hidden">
      <!-- noVNC converts screen pixels to framebuffer coordinates. Cancel the
           world's CSS scale and let noVNC scale its own canvas instead. -->
      <div class="vnc-screen" bind:this={screen} style:transform-origin="0 0" style:transform="scale({1 / zoom})"
        style:width="{100 * zoom}%" style:height="{100 * zoom}%"></div>
      {#if state !== "live"}
        <div class="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950 p-3 text-sm text-slate-200">
          {#if state === "auth"}
            <form class="flex flex-col gap-2" on:submit|preventDefault={(e) => authenticate(e.currentTarget)}>
              {#each fields as field}
                <input class="rounded bg-slate-800 p-2" name={field} type={field === "password" ? "password" : "text"}
                  placeholder={$t(field === "password" ? "vncPassword" : field === "username" ? "vncUser" : "vncTarget")} />
              {/each}
              <button class="rounded bg-blue-600 p-1">{$t("connect")}</button>
            </form>
          {:else if state === "failed"}
            <span>{$t("vncFailed")}</span>
            <button class="underline" on:click={connect}>{$t("reconnect")}</button>
          {:else}
            {$t("stateConnecting")}
          {/if}
        </div>
      {/if}
    </div>
    <div role="presentation" class="pointer-events-auto absolute bottom-0 right-0 h-4 w-4 cursor-nwse-resize border-b-4 border-r-4 border-slate-400"
      use:nativePointerDown={(e) => startDrag(e, true)}></div>
  </div>
{/if}

<style>
  /* Override only noVNC's hidden cursor, not server-provided cursor images. */
  .vnc-screen :global(canvas[style*="cursor: none"]) {
    cursor: default !important;
  }
</style>
