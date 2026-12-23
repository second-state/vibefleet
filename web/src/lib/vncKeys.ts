import { get, writable } from 'svelte/store';
import type RFB from '@novnc/novnc';
import { clearMods, stickyMods } from './mods';

// One desktop per gateway. Publish only after RFB authentication completes.
export const vncKeyboard = writable<{ send: (text: string) => void } | null>(null);

export const pendingSuper = writable(false);
export const SUPER_L = 0xffeb;

const special = new Map<string, number>([
  ['\x1b', 0xff1b], ['\t', 0xff09], ['\x7f', 0xff08], ['\r', 0xff0d],
  ['\x1b[A', 0xff52], ['\x1b[B', 0xff54], ['\x1b[C', 0xff53], ['\x1b[D', 0xff51],
  ['\x1b[5~', 0xff55], ['\x1b[6~', 0xff56],
]);

export function sendVncKeys(rfb: RFB, text: string) {
  const key = special.get(text);
  for (const char of key ? [text] : text.replace(/\r\n?/g, '\n')) {
    const cp = char.codePointAt(0)!;
    // X11 keysyms: Latin-1 directly, other Unicode scalars prefixed by 0x01000000.
    const sym = key ?? special.get(char) ?? (cp === 10 ? 0xff0d : cp <= 255 ? cp : cp + 0x01000000);
    const mods = get(stickyMods);
    const useSuper = get(pendingSuper);
    if (useSuper) pendingSuper.set(false);
    const held = [useSuper && SUPER_L, mods.ctrl && 0xffe3, mods.alt && 0xffe9, mods.shift && 0xffe1];
    for (const k of held) if (k) rfb.sendKey(k, null, true);
    rfb.sendKey(sym, null);
    for (const k of held.reverse()) if (k) rfb.sendKey(k, null, false);
    if (mods.ctrl || mods.alt || mods.shift) clearMods();
  }
}
