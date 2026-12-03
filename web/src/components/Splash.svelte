<script lang="ts">
  import { onMount } from "svelte";
  import { appearance, getAppearance, resolveBgUrl } from "../lib/appearance";
  import { splashDone } from "../lib/canvas";
  import { t } from "../lib/i18n";

  // Splash plays once per page load while a value is set: a video plays to
  // its end, a static image holds IMAGE_HOLD_MS; a click/tap anywhere skips.
  // It covers the app, which keeps connecting underneath, then fades out.
  // Setting the value takes effect on the next reload.
  const VIDEO_SPLASH_EXT = /\.(mp4|m4v|webm|mov|mkv|ogv|avi)$/i;
  const IMAGE_HOLD_MS = 2500;
  const FADE_MS = 550;

  let phase: "play" | "fade" | "done" = "done";
  let holdTimer: ReturnType<typeof setTimeout> | null = null;

  $: splash = $appearance.splash;
  $: isVideo = VIDEO_SPLASH_EXT.test(splash);
  // Gateway paths need inline=1: a video src refuses a
  // Content-Disposition: attachment response (images don't care).
  $: url = splash
    ? resolveBgUrl(splash) +
      (isVideo && !/^https?:\/\//i.test(splash) ? "&inline=1" : "")
    : "";
  $: visible = !!splash && phase !== "done";

  function dismiss() {
    if (phase !== "play") return;
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    phase = "fade";
    setTimeout(() => {
      phase = "done";
      // Entrance choreography (header slide-in, staggered pane pop-in)
      // starts once the splash has fully cleared.
      splashDone.set(true);
    }, FADE_MS);
  }

  onMount(() => {
    // Gate on the persisted value, not the live store: the splash is a
    // load-time thing, editing the setting mid-session shouldn't flash one.
    const initial = getAppearance().splash;
    if (!initial) {
      splashDone.set(true); // no splash: the choreography starts right away
      return;
    }
    phase = "play";
    if (!VIDEO_SPLASH_EXT.test(initial)) {
      holdTimer = setTimeout(dismiss, IMAGE_HOLD_MS);
    }
  });
</script>

{#if visible}
  <div
    class="fixed inset-0 z-[200] flex items-center justify-center overflow-hidden bg-[#0b0b12] transition-opacity duration-500 {phase ===
    'fade'
      ? 'pointer-events-none opacity-0'
      : 'opacity-100'}"
    role="button"
    tabindex="0"
    title={$t("tapToSkip")}
    on:mousedown={dismiss}
    on:keydown={(e) => (e.key === "Enter" || e.key === " ") && dismiss()}
  >
    {#if isVideo}
      <!-- svelte-ignore a11y_media_has_caption -->
      <video
        class="h-full w-full object-cover"
        src={url}
        autoplay muted playsinline
        on:ended={dismiss}
        on:error={dismiss}
      ></video>
    {:else}
      <img class="h-full w-full object-cover" src={url} alt="" on:error={dismiss} />
    {/if}
    <span
      class="pointer-events-none absolute bottom-3 right-4 text-[11px] text-slate-500"
    >
      {$t("tapToSkip")}
    </span>
  </div>
{/if}
