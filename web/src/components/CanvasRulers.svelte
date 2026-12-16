<script lang="ts">
  import { ANCHOR_X, ANCHOR_Y } from "../lib/canvas";

  export let center: number[];
  export let zoom: number;
  export let headerHeight: number;
  let width = 0;
  let height = 0;
  let viewportWidth = window.innerWidth;
  let viewportHeight = window.innerHeight;
  const thickness = 18;

  // The world scales around screen (0,0), not around the first pane.
  $: originX = (viewportWidth / 2 - ANCHOR_X - center[0]) * zoom;
  $: originY = (viewportHeight / 2 - ANCHOR_Y - center[1]) * zoom;
  $: interval = zoom < 0.4 ? 500 : zoom < 0.8 ? 200 : zoom < 1.6 ? 100 : 50;

  function ticks(start: number, end: number, origin: number, scale: number, major: number) {
    const step = major / 5;
    const first = Math.ceil((start - origin) / (step * scale));
    const last = Math.floor((end - origin) / (step * scale));
    return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => {
      const value = (first + i) * step;
      return { value, px: Math.round(origin + value * scale) + 0.5, labeled: value % major === 0 };
    });
  }
  $: horizontal = ticks(thickness, width, originX, zoom, interval);
  $: vertical = ticks(headerHeight + thickness, height, originY, zoom, interval);
</script>

<svelte:window bind:innerWidth={viewportWidth} bind:innerHeight={viewportHeight} />

<div data-canvas-rulers aria-hidden="true" class="pointer-events-none absolute inset-0 z-10" bind:clientWidth={width} bind:clientHeight={height}>
  <svg width="100%" height="100%" class="font-mono text-[10px]" fill="#b6c3d6">
    <g transform="translate(0 {headerHeight})">
      <rect width="100%" height={thickness} fill="#0c1220da" />
      {#each horizontal as tick}
        <g transform="translate({tick.px} 0)" class:origin={tick.value === 0}>
          <path d={tick.labeled ? 'M0 5V18' : 'M0 14V18'} stroke="currentColor" />
          {#if tick.labeled}<text x="4" y="12">{tick.value}</text>{/if}
        </g>
      {/each}
      <text x="9" y="12" text-anchor="middle" fill="#7dd3fc">+</text>
    </g>
    <rect y={headerHeight + thickness} width={thickness} height="100%" fill="#0c1220da" />
    {#each vertical as tick}
      <g transform="translate(0 {tick.px}) rotate(-90)" class:origin={tick.value === 0}>
        <path d={tick.labeled ? 'M0 5V18' : 'M0 14V18'} stroke="currentColor" />
        {#if tick.labeled}<text x="-4" y="12" text-anchor="end">{tick.value}</text>{/if}
      </g>
    {/each}
  </svg>
</div>

<style>
  svg { color: #64748b; }
  .origin { color: #7dd3fc; fill: currentColor; }
</style>
