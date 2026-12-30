<script lang="ts">
  import { onMount } from "svelte";
  import {
    connection,
    loadGatewayUrl,
    validateGatewayUrl,
    mixedContentWarning,
  } from "../lib/connection";
  import { drawerOpen, filesOpen, canvasOnly, settingsOpen, openVncWindow } from "../lib/canvas";
  import { appearance, resolveBgUrl, setAppearance, type Appearance } from "../lib/appearance";
  import { TERM_PRESETS } from "../lib/theme";
  import { t, lang, type Lang } from "../lib/i18n";
  import { get } from "svelte/store";
  import { surfaceStyle } from "../lib/appearance";

  const GRID_MODES: {
    val: Appearance["canvasGrid"];
    label: "gridDots" | "gridLines" | "gridCross" | "gridNone";
  }[] = [
    { val: "dots", label: "gridDots" },
    { val: "lines", label: "gridLines" },
    { val: "cross", label: "gridCross" },
    { val: "none", label: "gridNone" },
  ];
  const KEYBAR_MODES: {
    val: Appearance["keybar"];
    label: "keybarFloat" | "keybarTop" | "keybarHidden";
  }[] = [
    { val: "float", label: "keybarFloat" },
    { val: "top", label: "keybarTop" },
    { val: "hidden", label: "keybarHidden" },
  ];
  const CHROME_MODES: {
    val: Appearance["chrome"];
    label: "chromeClassic" | "chromeGlass" | "chromeCyber";
  }[] = [
    { val: "classic", label: "chromeClassic" },
    { val: "glass", label: "chromeGlass" },
    { val: "cyber", label: "chromeCyber" },
  ];
  const LANGS: { val: Lang; label: string }[] = [
    { val: "en", label: "English" },
    { val: "zh", label: "中文" },
  ];

  let url = "";
  /** Centered game-style presentation of the same panel (the ⤢ toggle).
   *  Remembered in appearance: closing the menu keeps the chosen form. */
  $: centered = $appearance.menuCentered;
  let headerEl: HTMLElement;

  const capabilities = connection.capabilities;
  const connState = connection.state;
  const connError = connection.error;

  function closePanel() {
    settingsOpen.set(false);
  }

  onMount(() => {
    url = loadGatewayUrl();
    if (url) doConnect();

    // Click anywhere outside the header closes the settings panel. The
    // centered variant portals to body, so it checks its own marker too.
    const onDocClick = (e: MouseEvent) => {
      if (!get(settingsOpen)) return;
      const t = e.target as HTMLElement;
      if (headerEl && headerEl.contains(t)) return;
      if (t.closest?.("[data-settings-panel]")) return;
      closePanel();
    };
    // Escape closes the centered menu (game-style).
    const onDocKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && centered) closePanel();
    };
    document.addEventListener("click", onDocClick, true);
    document.addEventListener("keydown", onDocKey);
    return () => {
      document.removeEventListener("click", onDocClick, true);
      document.removeEventListener("keydown", onDocKey);
    };
  });

  $: state = $connState;
  $: err = $connError;
  $: mixedWarn = mixedContentWarning(url);

  const badgeCls = {
    idle: "bg-slate-700 text-slate-300",
    connecting: "bg-yellow-800 text-yellow-200",
    connected: "bg-green-900 text-green-300",
    reconnecting: "bg-orange-900 text-orange-200",
    error: "bg-red-900 text-red-300",
  } as const;
  const badgeKey = {
    idle: "stateIdle",
    connecting: "stateConnecting",
    connected: "stateConnected",
    reconnecting: "stateReconnecting",
    error: "stateError",
  } as const;

  /** Header background follows the terminal opacity slider (see
   *  surfaceStyle in lib/appearance) — the header floats over the canvas,
   *  so lowering the slider lets windows/canvas show through it. */
  $: headerStyle = surfaceStyle($appearance.chrome, $appearance.termBgOpacity ?? 100);

  function doConnect() {
    const verr = validateGatewayUrl(url.trim());
    if (verr) {
      connection.error.set(verr);
      connection.state.set("error");
      return;
    }
    connection.connect(url.trim());
  }

  function doDisconnect() {
    connection.disconnect();
  }

  /** Enter in the URL field applies the settings immediately. */
  function fieldKeydown(e: KeyboardEvent) {
    if (e.key === "Enter") {
      e.preventDefault();
      closePanel();
      doConnect();
    }
  }
</script>

  {#snippet panelBody()}
      <div class="flex flex-col gap-2">
        <label class="flex flex-col gap-1 text-xs text-slate-400">
          {$t("gatewayUrl")}
          <input
            class="rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100 outline-none focus:border-blue-500"
            style="font-size: 16px"
            bind:value={url}
            placeholder="ws://192.168.1.10:8480/ws"
            spellcheck="false"
            on:keydown={fieldKeydown}
          />
        </label>
        <p class="text-xs text-slate-500">
          {$t("gatewayHint")}
        </p>
        {#if mixedWarn}
          <p class="text-xs text-yellow-400">{$t("mixedContent")}</p>
        {/if}
        {#if err}
          <p class="text-xs text-red-400">{err}</p>
        {/if}
        <div class="flex gap-2">
          <button
            class="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-500"
            on:click={() => {
              closePanel();
              doConnect();
            }}
          >
            {$t("connect")}
          </button>
          <button
            class="rounded-md bg-slate-800 px-3 py-1.5 text-sm text-slate-300 hover:bg-slate-700"
            on:click={doDisconnect}
          >
            {$t("disconnect")}
          </button>
        </div>

        <!-- appearance: label on one line, control on the next -->
        <div class="mt-2 border-t border-slate-700 pt-2">
          <div class="mb-1.5 text-xs font-semibold text-slate-400">{$t("appearance")}</div>
          <label class="mb-1.5 block text-xs text-slate-400">
            <div class="mb-1">{$t("terminalTheme")}</div>
            <select
              class="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-sm text-slate-100 outline-none focus:border-blue-500"
              value={$appearance.theme}
              on:change={(e) => appearance.set({ ...$appearance, theme: e.currentTarget.value })}
            >
              {#each Object.entries(TERM_PRESETS) as [key, p] (key)}
                <option value={key}>{p.label}</option>
              {/each}
            </select>
          </label>
          <label class="mb-1.5 block text-xs text-slate-400">
            <div class="mb-1">{$t("terminalFont")}</div>
            <select
              class="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-sm text-slate-100 outline-none focus:border-blue-500"
              bind:value={$appearance.terminalFont}
            >
              <option value="system">{$t("fontSystem")}</option>
              <option value="builtin">{$t("fontBuiltin")}</option>
            </select>
          </label>
          <label class="mb-1.5 block text-xs text-slate-400">
            <div class="mb-1">{$t("canvasBgLabel")}</div>
            <input
              class="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100 outline-none focus:border-blue-500"
              placeholder={$t("bgPlaceholder")}
              bind:value={$appearance.canvasBg}
              spellcheck="false"
            />
          </label>
          <!-- dim slider for the canvas background image (0 = original) -->
          <div class="mb-1.5 text-xs text-slate-400">
            <div class="mb-1">{$t("canvasBgDim")}</div>
            <div class="flex items-center gap-2">
              <input
                type="range"
                min="0"
                max="100"
                step="1"
                class="min-w-0 flex-1 accent-blue-500"
                bind:value={$appearance.canvasBgDim}
              />
              <input
                type="number"
                min="0"
                max="100"
                class="w-14 shrink-0 rounded-md border border-slate-700 bg-slate-900 px-1.5 py-1 text-right text-xs text-slate-100 outline-none focus:border-blue-500"
                bind:value={$appearance.canvasBgDim}
              />
              <span class="shrink-0">%</span>
            </div>
          </div>
          <!-- canvas grid backdrop style -->
          <div class="mb-1.5 text-xs text-slate-400">
            <div class="mb-1">{$t("canvasGrid")}</div>
            <div class="flex overflow-hidden rounded-md border border-slate-700">
              {#each GRID_MODES as m (m.val)}
                <button
                  class="flex-1 py-1 text-xs {$appearance.canvasGrid === m.val
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-900 text-slate-300 hover:bg-slate-800'}"
                  on:click={() => appearance.set({ ...$appearance, canvasGrid: m.val })}
                >
                  {$t(m.label)}
                </button>
              {/each}
            </div>
          </div>
          <label class="mb-1.5 flex cursor-pointer items-center gap-2 text-xs text-slate-400">
            <input
              type="checkbox"
              class="h-4 w-4 accent-blue-600"
              bind:checked={$appearance.snapToGrid}
            />
            {$t("snapToGrid")}
          </label>
          <!-- splash animation: video/image played once on page load -->
          <label class="mb-1.5 block text-xs text-slate-400">
            <div class="mb-1">{$t("splashLabel")}</div>
            <input
              class="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100 outline-none focus:border-blue-500"
              placeholder={$t("bgPlaceholder")}
              bind:value={$appearance.splash}
              spellcheck="false"
            />
          </label>
          <label class="block text-xs text-slate-400">
            <div class="mb-1">{$t("terminalBgLabel")}</div>
            <input
              class="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100 outline-none focus:border-blue-500"
              placeholder={$t("bgPlaceholder")}
              bind:value={$appearance.termBg}
              spellcheck="false"
            />
          </label>
          <!-- opacity now applies to the terminal background itself: the
               image overlay when termBg is set, else the background color
               (lets the canvas background show through) -->
          <div class="mt-1.5 text-xs text-slate-400">
            <div class="mb-1">{$t("bgOpacity")}</div>
            <div class="flex items-center gap-2">
              <input
                type="range"
                min="0"
                max="100"
                step="1"
                class="min-w-0 flex-1 accent-blue-500"
                bind:value={$appearance.termBgOpacity}
              />
              <input
                type="number"
                min="0"
                max="100"
                class="w-14 shrink-0 rounded-md border border-slate-700 bg-slate-900 px-1.5 py-1 text-right text-xs text-slate-100 outline-none focus:border-blue-500"
                bind:value={$appearance.termBgOpacity}
              />
              <span class="shrink-0">%</span>
            </div>
          </div>
          <div class="mt-1.5 mb-1.5 text-xs text-slate-400">
            <div class="mb-1">{$t("keybarLabel")}</div>
            <div class="flex overflow-hidden rounded-md border border-slate-700">
              {#each KEYBAR_MODES as m (m.val)}
                <button
                  class="flex-1 py-1 text-xs {$appearance.keybar === m.val
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-900 text-slate-300 hover:bg-slate-800'}"
                  on:click={() => appearance.set({ ...$appearance, keybar: m.val })}
                >
                  {$t(m.label)}
                </button>
              {/each}
            </div>
          </div>
          <div class="text-xs text-slate-400">
            <div class="mb-1">{$t("chromeLabel")}</div>
            <div class="flex overflow-hidden rounded-md border border-slate-700">
              {#each CHROME_MODES as m (m.val)}
                <button
                  class="flex-1 py-1 text-xs {$appearance.chrome === m.val
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-900 text-slate-300 hover:bg-slate-800'}"
                  on:click={() => appearance.set({ ...$appearance, chrome: m.val })}
                >
                  {$t(m.label)}
                </button>
              {/each}
            </div>
          </div>
          <div class="text-xs text-slate-400">
            <div class="mb-1">{$t("language")}</div>
            <div class="flex overflow-hidden rounded-md border border-slate-700">
              {#each LANGS as l (l.val)}
                <button
                  class="flex-1 py-1 text-xs {$lang === l.val
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-900 text-slate-300 hover:bg-slate-800'}"
                  on:click={() => lang.set(l.val)}
                >
                  {l.label}
                </button>
              {/each}
            </div>
          </div>
          <p class="text-[10px] text-slate-600">
            {$t("appearanceNote")}
          </p>
        </div>
      </div>
  {/snippet}

<header
  class="relative z-30 flex items-center gap-2 border-b border-slate-800 px-3 py-2"
  bind:this={headerEl}
  style={headerStyle}
>
  <!-- Hamburger menu: toggles the settings panel. Shows (m) in canvas mode
       — the keyboard shortcut for it — same convention as 文件(f)/会话(e). -->
  <button
    class="flex h-8 shrink-0 items-center justify-center gap-0.5 rounded-md px-2 text-slate-300 hover:bg-slate-800 {$settingsOpen
      ? 'bg-slate-800'
      : ''}"
    title={$t("menu")}
    on:click={() => ($settingsOpen ? closePanel() : ($settingsOpen = true))}
  >
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
    >
      <path d="M3 6h18M3 12h18M3 18h18" />
    </svg>
    {#if $canvasOnly}<span class="text-xs">(M)</span>{/if}
  </button>

  <button
    class="ml-1 rounded-md px-2 py-0.5 text-xs font-medium {badgeCls[state]}"
    on:click={() => ($settingsOpen ? closePanel() : ($settingsOpen = true))}
    title="{$t("badgeTitle", { state: $t(badgeKey[state]) })} · {url}"
  >
    {$t(badgeKey[state])}
  </button>

  <div class="ml-auto flex items-center gap-1 sm:gap-2">
    <button
      class="flex h-[22px] w-8 items-center justify-center rounded-md text-slate-200 {$appearance.showRulers
        ? 'bg-blue-600 ring-1 ring-blue-300 hover:bg-blue-500'
        : 'bg-slate-800 hover:bg-slate-700'}"
      title={$t("showRulers")}
      aria-label={$t("showRulers")}
      aria-pressed={$appearance.showRulers}
      on:click={() => setAppearance({ showRulers: !$appearance.showRulers })}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
        <g transform="rotate(-45 12 12)">
          <rect x="1" y="7.5" width="22" height="9" rx="1.5" />
          <path d="M5 8v3 M8.5 8v5 M12 8v3 M15.5 8v5 M19 8v3" />
        </g>
      </svg>
    </button>
    <button
      class="flex items-center justify-center rounded-md {$canvasOnly
        ? 'bg-blue-600'
        : 'bg-slate-800'} h-[22px] w-8 text-slate-200 hover:bg-slate-700"
      class:ring-1={$canvasOnly}
      class:ring-blue-300={$canvasOnly}
      title={$t("canvasMode")}
      on:click={() => canvasOnly.update((v) => !v)}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 1.5 14.6 9.4 22.5 12 14.6 14.6 12 22.5 9.4 14.6 1.5 12 9.4 9.4 Z" />
      </svg>
    </button>
    {#if $capabilities.vnc}
      <button
        class="rounded-md bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-700"
        on:click={() => {
          drawerOpen.set(false);
          filesOpen.set(false);
          canvasOnly.set(false);
          closePanel();
          openVncWindow();
        }}
      >VNC</button>
    {/if}
    {#if $capabilities.files}
    <button
      class="rounded-md {$filesOpen
        ? 'bg-blue-600'
        : 'bg-slate-800'} px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-700"
      on:click={() => {
        filesOpen.update((v) => !v);
        drawerOpen.set(false);
        closePanel();
      }}
    >
      {$canvasOnly ? $t("files") + "(F)" : $t("files")}
    </button>
    {/if}
    {#if $capabilities.terminal}
    <button
      class="rounded-md {$drawerOpen
        ? 'bg-blue-600'
        : 'bg-slate-800'} px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-700"
      on:click={() => {
        drawerOpen.update((v) => !v);
        filesOpen.set(false);
        closePanel();
      }}
    >
      {$canvasOnly ? $t("sessions") + "(E)" : $t("sessions")}
    </button>
    {/if}
  </div>


  {#if $settingsOpen && !centered}
    <div
      class="absolute left-2 top-full mt-1 w-[calc(100vw-1rem)] max-w-md rounded-lg border border-slate-700 bg-[#1a1b26] p-3 shadow-xl"
      data-settings-panel
      data-chrome={$appearance.chrome}
      data-surface="panel"
    >
      <button
        class="absolute right-2 top-2 z-10 flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-slate-200"
        title={$t("centerMenu")}
        on:click={() => setAppearance({ menuCentered: true })}
      >
        <svg
          width="14" height="14" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" stroke-width="2" stroke-linecap="round"
        >
          <path d="M15 3h6v6M21 3l-9 9M9 21H3v-6M3 21l9-9" />
        </svg>
      </button>
      {@render panelBody()}
    </div>
  {/if}
</header>

<!-- Centered game-style menu, rendered as a SIBLING of <header>: the glass
     header's backdrop-filter makes it the containing block for fixed
     descendants, which would pin a fixed panel to the 40px bar. Outside
     it, fixed resolves against the viewport and Svelte manages the nodes
     in place (no portal, no ghost DOM). -->
{#if $settingsOpen && centered}
  <div
    class="fixed inset-0 z-[60] bg-black/50"
    role="presentation"
    on:mousedown={closePanel}
  ></div>
  <div
    class="fixed left-1/2 top-1/2 z-[70] max-h-[82vh] w-[min(92vw,30rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-slate-700 bg-[#1a1b26] p-4 shadow-xl"
    data-settings-panel
    data-chrome={$appearance.chrome}
    data-surface="panel"
  >
    <button
      class="absolute right-2 top-2 z-10 flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-slate-200"
      title={$t("dockMenu")}
      on:click={() => setAppearance({ menuCentered: false })}
    >
      <svg
        width="14" height="14" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" stroke-width="2" stroke-linecap="round"
      >
        <path d="M9 3H5a2 2 0 0 0-2 2v4M15 3h4a2 2 0 0 1 2 2v4M9 21H5a2 2 0 0 1-2-2v-4M15 21h4a2 2 0 0 0 2-2v-4" />
      </svg>
    </button>
    {@render panelBody()}
  </div>
{/if}
