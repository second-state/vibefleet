<script lang="ts">
  import { onMount } from "svelte";
  import { appearance, getAppearance, resolveBgUrl } from "../lib/appearance";
  import { splashDone } from "../lib/canvas";
  import { t } from "../lib/i18n";

  // Splash plays once per page load while a value is set. A video splash
  // waits on a rounded "Enter" button: clicking it is the user gesture that
  // makes audible playback legal (browsers block sound on a bare page
  // load), then the video plays through. Tapping anywhere else skips; a
  // static image just holds IMAGE_HOLD_MS. The splash covers the app, which
  // keeps connecting underneath, then fades out. Changing the setting takes
  // effect on the next reload.
  const VIDEO_SPLASH_EXT = /\.(mp4|m4v|webm|mov|mkv|ogv|avi)$/i;
  const IMAGE_HOLD_MS = 2500;
  const FADE_MS = 550;

  let phase: "ready" | "play" | "fade" | "done" = "done";
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let soundOn = false;
  let videoEl: HTMLVideoElement | null = null;
  /** True when the frame area under the Enter button is bright: the button
   *  then goes dark so it stays readable (light pill on dark scenes). */
  let brightUnderButton = false;

  /** Sample the video's center (where the button sits) from the paused
   *  first frame. Cross-origin videos taint the canvas — the thrown
   *  SecurityError leaves the default styling in place. */
  function sampleButtonArea() {
    if (!videoEl || !videoEl.videoWidth) return;
    try {
      const c = document.createElement("canvas");
      c.width = 24;
      c.height = 24;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      const vw = videoEl.videoWidth;
      const vh = videoEl.videoHeight;
      const sw = vw / 4;
      const sh = vh / 4; // central quarter ≈ what the button covers
      ctx.drawImage(videoEl, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, 24, 24);
      const d = ctx.getImageData(0, 0, 24, 24).data;
      let luma = 0;
      for (let i = 0; i < d.length; i += 4) {
        luma += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      }
      luma /= d.length / 4;
      brightUnderButton = luma > 140;
    } catch {
      /* tainted canvas (cross-origin): keep the default pill */
    }
  }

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
    if (phase === "fade" || phase === "done") return;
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

  /** The Enter click: a user gesture, so unmuted playback is allowed. */
  function enter() {
    if (phase !== "ready" || !videoEl) return;
    phase = "play";
    videoEl.muted = false;
    soundOn = true;
    videoEl.play().catch(() => {
      // Gesture unlock failed for some reason — start muted instead of
      // showing a stuck first frame.
      videoEl!.muted = true;
      soundOn = false;
      videoEl!.play().catch(() => {});
    });
  }

  onMount(() => {
    // Gate on the persisted value, not the live store: the splash is a
    // load-time thing, editing the setting mid-session shouldn't flash one.
    const initial = getAppearance().splash;
    if (!initial) {
      splashDone.set(true); // no splash: the choreography starts right away
      return;
    }
    if (VIDEO_SPLASH_EXT.test(initial)) {
      phase = "ready"; // wait on the Enter button
    } else {
      phase = "play";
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
        bind:this={videoEl}
        muted={!soundOn} playsinline preload="auto"
        disablepictureinpicture
        on:loadeddata={sampleButtonArea}
        on:ended={dismiss}
        on:error={dismiss}
      ></video>
      {#if phase === "ready"}
        <!-- stopPropagation: entering must not also dismiss the splash -->
        <button
          class="splash-enter absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border px-14 py-4 text-base font-medium tracking-[0.3em] backdrop-blur-md transition-colors {brightUnderButton
            ? 'border-white/10 bg-black/45 text-white hover:bg-black/60'
            : 'border-white/50 bg-white/80 text-slate-900 hover:bg-white/95'}"
          on:mousedown|stopPropagation
          on:click|stopPropagation={enter}
        >
          {$t("splashEnter")}
        </button>
      {/if}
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
