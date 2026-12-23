import { get, writable } from 'svelte/store';
import type RFB from '@novnc/novnc';

// One desktop per gateway. Publish only after RFB authentication completes.
export const vncKeyboard = writable<{ send: (text: string) => void } | null>(null);

const keysyms = { ctrl: 0xffe3, alt: 0xffe9, shift: 0xffe1, super: 0xffeb };
type Modifier = keyof typeof keysyms;
const released = { ctrl: false, alt: false, shift: false, super: false };
export const vncMods = writable(released);

// Send actual down/up transitions so pointer events between them also see the modifiers.
export function bindVncModifiers(rfb: RFB) {
  let previous = released;
  return vncMods.subscribe((next) => {
    for (const key of Object.keys(keysyms) as Modifier[]) {
      if (previous[key] !== next[key]) rfb.sendKey(keysyms[key], null, next[key]);
    }
    previous = next;
  });
}

export function toggleVncMod(key: Modifier) {
  if (get(vncKeyboard)) vncMods.update((m) => ({ ...m, [key]: !m[key] }));
}

export function releaseVncMods() {
  vncMods.set(released);
}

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
    rfb.sendKey(sym, null);
  }
}
