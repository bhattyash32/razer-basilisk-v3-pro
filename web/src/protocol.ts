// Razer 90-byte feature-report protocol, Basilisk V3 Pro via HyperSpeed dongle.
// Only commands whose format was confirmed on the device (probe/PHASE1.md, probe/PHASE2.md) live here.
//
// Layout: [0] status  [1] transaction id  [2..3] remaining packets  [4] protocol type
//         [5] data size  [6] command class  [7] command id  [8..87] args  [88] CRC (XOR 2..87)  [89] reserved

export const REPORT_LEN = 90;
export const TXN_ID = 0x1f;
export const VARSTORE = 0x01;

export const Status = { New: 0, Busy: 1, Success: 2, Failure: 3, Timeout: 4, NotSupported: 5 } as const;
export const STATUS_NAMES: Record<number, string> = {
  0: 'new', 1: 'busy', 2: 'success', 3: 'failure', 4: 'timeout', 5: 'not supported',
};

export interface Command {
  cls: number;
  id: number;
  size: number;
  args: number[];
}

export function crc(r: Uint8Array): number {
  let c = 0;
  for (let i = 2; i < 88; i++) c ^= r[i];
  return c;
}

export function build(cmd: Command): Uint8Array<ArrayBuffer> {
  if (cmd.args.length > 80) throw new Error('too many args');
  const r = new Uint8Array(REPORT_LEN);
  r[1] = TXN_ID;
  r[5] = cmd.size;
  r[6] = cmd.cls;
  r[7] = cmd.id;
  cmd.args.forEach((v, i) => {
    if (!Number.isInteger(v) || v < 0 || v > 255) throw new Error(`arg ${i} out of byte range: ${v}`);
    r[8 + i] = v;
  });
  r[88] = crc(r);
  return r;
}

/** The reply's args (bytes 8..87). */
export const argsOf = (res: Uint8Array) => res.subarray(8, 88);

const hi = (n: number) => (n >> 8) & 0xff;
const lo = (n: number) => n & 0xff;
const u16 = (a: Uint8Array, o: number) => (a[o] << 8) | a[o + 1];

function checkInt(name: string, v: number, min: number, max: number) {
  if (!Number.isInteger(v) || v < min || v > max) throw new Error(`${name} must be an integer ${min}–${max}, got ${v}`);
}

const readProfile = (p: number) => { checkInt('profile', p, 0, 5); return p; };
const writeProfile = (p: number) => { checkInt('profile', p, 1, 5); return p; };

// ---------------------------------------------------------------- reads (GET, id bit 7 set)

export const get = {
  firmware: (): Command => ({ cls: 0x00, id: 0x81, size: 0x02, args: [] }),
  battery: (): Command => ({ cls: 0x07, id: 0x80, size: 0x02, args: [] }),
  charging: (): Command => ({ cls: 0x07, id: 0x84, size: 0x02, args: [] }),
  // Per-profile reads take p: 0 = live (direct), 1–5 = stored profile. Default 1.
  dpi: (p: number = VARSTORE): Command => ({ cls: 0x04, id: 0x85, size: 0x07, args: [readProfile(p)] }),
  dpiStages: (p: number = VARSTORE): Command => ({ cls: 0x04, id: 0x86, size: 0x26, args: [readProfile(p)] }),
  polling: (): Command => ({ cls: 0x00, id: 0x85, size: 0x01, args: [] }),
  sleepTimer: (): Command => ({ cls: 0x07, id: 0x83, size: 0x02, args: [] }),
  lowBattery: (): Command => ({ cls: 0x07, id: 0x82, size: 0x01, args: [] }),
  scrollMode: (p: number = VARSTORE): Command => ({ cls: 0x02, id: 0x94, size: 0x02, args: [readProfile(p)] }),
  scrollAccel: (p: number = VARSTORE): Command => ({ cls: 0x02, id: 0x96, size: 0x02, args: [readProfile(p)] }),
  smartReel: (p: number = VARSTORE): Command => ({ cls: 0x02, id: 0x97, size: 0x02, args: [readProfile(p)] }),
  brightness: (led: Led, p: number = VARSTORE): Command => ({ cls: 0x0f, id: 0x84, size: 0x03, args: [readProfile(p), led] }),
  effect: (led: Led, p: number = VARSTORE): Command => ({ cls: 0x0f, id: 0x82, size: 0x0c, args: [readProfile(p), led] }),
  profileCount: (): Command => ({ cls: 0x05, id: 0x80, size: 0x01, args: [] }),
  profileList: (): Command => ({ cls: 0x05, id: 0x81, size: 0x06, args: [] }),
};

// ---------------------------------------------------------------- writes (confirmed formats)

export const POLLING_RATES = { 1000: 0x01, 500: 0x02, 125: 0x08 } as const;
export type PollingRate = keyof typeof POLLING_RATES;

export const DPI_MIN = 100;
export const DPI_MAX = 30000;
export const SLEEP_MIN = 60;
export const SLEEP_MAX = 900;

export const Led = { Wheel: 0x01, Logo: 0x04, Underglow: 0x0a } as const;
export type Led = (typeof Led)[keyof typeof Led];
export const LEDS: { led: Led; name: string }[] = [
  { led: Led.Wheel, name: 'Scroll wheel' },
  { led: Led.Logo, name: 'Logo' },
  { led: Led.Underglow, name: 'Underglow' },
];

export const EffectId = { Static: 0x01, Spectrum: 0x03 } as const;

export interface DpiStage { x: number; y: number }
export interface DpiStages { active: number; stages: DpiStage[] }
export type Rgb = [number, number, number];
export type Effect = { kind: 'static'; color: Rgb } | { kind: 'spectrum' } | { kind: 'unknown'; id: number; raw: number[] };

export const set = {
  // Per-profile writes take p = stored profile 1–5 (default 1). Writing a non-active profile was confirmed
  // on 2026-12-05 not to affect the live settings; writing the active one also updates them.
  dpi(x: number, y: number = x, p: number = VARSTORE): Command {
    checkInt('DPI X', x, DPI_MIN, DPI_MAX);
    checkInt('DPI Y', y, DPI_MIN, DPI_MAX);
    return { cls: 0x04, id: 0x05, size: 0x07, args: [writeProfile(p), hi(x), lo(x), hi(y), lo(y), 0, 0] };
  },
  dpiStages(s: DpiStages, p: number = VARSTORE): Command {
    const n = s.stages.length;
    checkInt('stage count', n, 1, 5);
    checkInt('active stage', s.active, 1, n);
    const args = [writeProfile(p), s.active, n];
    s.stages.forEach((st, i) => {
      checkInt(`stage ${i + 1} X`, st.x, DPI_MIN, DPI_MAX);
      checkInt(`stage ${i + 1} Y`, st.y, DPI_MIN, DPI_MAX);
      args.push(i + 1, hi(st.x), lo(st.x), hi(st.y), lo(st.y), 0, 0);
    });
    return { cls: 0x04, id: 0x06, size: 0x26, args };
  },
  polling(hz: PollingRate): Command {
    const b = POLLING_RATES[hz];
    if (b === undefined) throw new Error(`unsupported polling rate ${hz}`);
    return { cls: 0x00, id: 0x05, size: 0x01, args: [b] };
  },
  sleepTimer(seconds: number): Command {
    checkInt('sleep timer', seconds, SLEEP_MIN, SLEEP_MAX);
    return { cls: 0x07, id: 0x03, size: 0x02, args: [hi(seconds), lo(seconds)] };
  },
  smartReel(on: boolean, p: number = VARSTORE): Command {
    return { cls: 0x02, id: 0x17, size: 0x02, args: [writeProfile(p), on ? 1 : 0] };
  },
  brightness(led: Led, level: number, p: number = VARSTORE): Command {
    checkInt('brightness', level, 0, 255);
    return { cls: 0x0f, id: 0x04, size: 0x03, args: [writeProfile(p), led, level] };
  },
  effect(led: Led, effect: Effect, p: number = VARSTORE): Command {
    const pb = writeProfile(p);
    if (effect.kind === 'static') {
      effect.color.forEach((c, i) => checkInt(`color[${i}]`, c, 0, 255));
      return { cls: 0x0f, id: 0x02, size: 0x09, args: [pb, led, EffectId.Static, 0, 0, 1, ...effect.color] };
    }
    if (effect.kind === 'spectrum') {
      return { cls: 0x0f, id: 0x02, size: 0x06, args: [pb, led, EffectId.Spectrum, 0, 0, 0] };
    }
    throw new Error('cannot write an unknown effect');
  },
};

// ---------------------------------------------------------------- reply parsers (take args = bytes 8..87)

export const parse = {
  firmware: (a: Uint8Array) => `${a[0]}.${a[1]}`,
  battery: (a: Uint8Array) => Math.round((a[1] / 255) * 100),
  charging: (a: Uint8Array) => a[1] !== 0,
  dpi: (a: Uint8Array) => ({ x: u16(a, 1), y: u16(a, 3) }),
  dpiStages(a: Uint8Array): DpiStages {
    const count = Math.min(a[2], 5);
    const stages: DpiStage[] = [];
    for (let i = 0; i < count; i++) {
      const o = 3 + i * 7;
      stages.push({ x: u16(a, o + 1), y: u16(a, o + 3) });
    }
    return { active: a[1], stages };
  },
  polling(a: Uint8Array): PollingRate | null {
    const e = Object.entries(POLLING_RATES).find(([, b]) => b === a[0]);
    return e ? (Number(e[0]) as PollingRate) : null;
  },
  sleepTimer: (a: Uint8Array) => u16(a, 0),
  lowBatteryRaw: (a: Uint8Array) => a[0],
  scrollMode: (a: Uint8Array) => (a[1] === 1 ? 'free-spin' : 'tactile'),
  flag: (a: Uint8Array) => a[1] !== 0,
  brightness: (a: Uint8Array) => a[2],
  effect(a: Uint8Array): Effect {
    if (a[2] === EffectId.Static) return { kind: 'static', color: [a[6], a[7], a[8]] };
    if (a[2] === EffectId.Spectrum) return { kind: 'spectrum' };
    return { kind: 'unknown', id: a[2], raw: Array.from(a.subarray(0, 12)) };
  },
};

// ---------------------------------------------------------------- buttons (Phase 3)
// GET 02/8C args [profile, button, layer]; SET 02/0C args [profile, button, layer, cat, len, d0..d4].
// Profile 00 = direct/live (not saved); the active stored profile (01) writes flash AND the live layer.
// Confirmed 2026-12-05 (probe/PHASE3.md).

export const PROFILE_DIRECT = 0x00;
export const Layer = { Normal: 0x00, Hypershift: 0x01 } as const;
export type Layer = (typeof Layer)[keyof typeof Layer];

export const BUTTONS: { id: number; name: string }[] = [
  { id: 0x01, name: 'Left click' },
  { id: 0x02, name: 'Right click' },
  { id: 0x03, name: 'Middle click' },
  { id: 0x04, name: 'Rear side button' },
  { id: 0x05, name: 'Front side button' },
  { id: 0x09, name: 'Scroll up' },
  { id: 0x0a, name: 'Scroll down' },
  { id: 0x34, name: 'Wheel tilt left' },
  { id: 0x35, name: 'Wheel tilt right' },
  { id: 0x6a, name: 'Top button (upper)' },
  { id: 0x60, name: 'Top button (lower)' },
  { id: 0x0f, name: 'Side clutch' },
  { id: 0x0e, name: 'Bottom button' },
];

export const FnCat = {
  Disabled: 0x00, Mouse: 0x01, Key: 0x02, Dpi: 0x06, Profile: 0x07, Consumer: 0x0a, Hypershift: 0x0c, ScrollToggle: 0x12,
} as const;

/** A button function: category, length byte, and the 5 data bytes exactly as on the wire. */
export interface ButtonFn { cat: number; len: number; data: number[] }

export const MOUSE_BUTTONS: Record<number, string> = {
  0x01: 'Left click', 0x02: 'Right click', 0x03: 'Middle click', 0x04: 'Back', 0x05: 'Forward',
  0x09: 'Scroll up', 0x0a: 'Scroll down', 0x68: 'Scroll left', 0x69: 'Scroll right',
};
export const DPI_OPS: Record<number, string> = {
  0x06: 'Next DPI stage', 0x07: 'Previous DPI stage', 0x01: 'Next DPI stage (no wrap)', 0x02: 'Previous DPI stage (no wrap)',
};
export const PROFILE_OPS: Record<number, string> = { 0x04: 'Next profile', 0x05: 'Previous profile', 0x01: 'Next profile (no wrap)', 0x02: 'Previous profile (no wrap)' };
export const CONSUMER: Record<number, string> = {
  0x00e9: 'Volume up', 0x00ea: 'Volume down', 0x00e2: 'Mute', 0x00cd: 'Play / pause',
  0x00b5: 'Next track', 0x00b6: 'Previous track', 0x00b7: 'Stop', 0x006f: 'Brightness up', 0x0070: 'Brightness down',
};
export const MOD = { LCtrl: 0x01, LShift: 0x02, LAlt: 0x04, LGui: 0x08, RCtrl: 0x10, RShift: 0x20, RAlt: 0x40, RGui: 0x80 } as const;

const pad5 = (d: number[]) => [...d, 0, 0, 0, 0, 0].slice(0, 5);
export const fn = {
  disabled: (): ButtonFn => ({ cat: FnCat.Disabled, len: 0, data: pad5([]) }),
  mouse: (b: number): ButtonFn => ({ cat: FnCat.Mouse, len: 1, data: pad5([b]) }),
  key: (mod: number, usage: number): ButtonFn => ({ cat: FnCat.Key, len: 2, data: pad5([mod, usage]) }),
  consumer: (usage: number): ButtonFn => ({ cat: FnCat.Consumer, len: 2, data: pad5([hi(usage), lo(usage)]) }),
  dpi: (op: number): ButtonFn => ({ cat: FnCat.Dpi, len: 1, data: pad5([op]) }),
  hypershift: (): ButtonFn => ({ cat: FnCat.Hypershift, len: 1, data: pad5([0x01]) }),
  scrollToggle: (): ButtonFn => ({ cat: FnCat.ScrollToggle, len: 1, data: pad5([0x01]) }),
};

export const fnEquals = (a: ButtonFn, b: ButtonFn) =>
  a.cat === b.cat && a.len === b.len && a.data.every((v, i) => v === b.data[i]);

/** True if this exact (button, layer, function) would leave the mouse without a primary click. */
export function isLockout(button: number, layer: Layer, f: ButtonFn): boolean {
  return button === 0x01 && layer === Layer.Normal && !fnEquals(f, fn.mouse(0x01));
}

export const getButton = (profile: number, button: number, layer: Layer): Command =>
  ({ cls: 0x02, id: 0x8c, size: 0x0a, args: [profile, button, layer] });

export function setButton(profile: number, button: number, layer: Layer, f: ButtonFn): Command {
  checkInt('profile', profile, 0, 5);
  if (!BUTTONS.some((b) => b.id === button)) throw new Error(`unknown button 0x${button.toString(16)}`);
  if (isLockout(button, layer, f)) throw new Error('refusing to remap left click on the normal layer');
  checkInt('category', f.cat, 0, 255);
  checkInt('length', f.len, 0, 5);
  if (f.data.length !== 5) throw new Error('function data must be 5 bytes');
  return { cls: 0x02, id: 0x0c, size: 0x0a, args: [profile, button, layer, f.cat, f.len, ...f.data] };
}

/** Parse a button GET reply (args). `field2` is a per-button flag of unknown meaning (not the layer). */
export function parseButton(a: Uint8Array): { button: number; field2: number; fn: ButtonFn } {
  return { button: a[1], field2: a[2], fn: { cat: a[3], len: a[4], data: Array.from(a.subarray(5, 10)) } };
}

export function describeFn(f: ButtonFn): string {
  const [a, b, c] = f.data;
  switch (f.cat) {
    case FnCat.Disabled: return 'Disabled';
    case FnCat.Mouse: return MOUSE_BUTTONS[a] ?? `Mouse button 0x${a.toString(16)}`;
    case FnCat.Key: return keyLabel(a, b);
    case FnCat.Consumer: return CONSUMER[(a << 8) | b] ?? `Media key 0x${((a << 8) | b).toString(16)}`;
    case FnCat.Dpi: return DPI_OPS[a] ?? `DPI action 0x${a.toString(16)}`;
    case FnCat.Profile: return a === 0x03 ? `Profile ${b}` : PROFILE_OPS[a] ?? `Profile action 0x${a.toString(16)}`;
    case FnCat.Hypershift: return 'Hypershift (hold)';
    case FnCat.ScrollToggle: return 'Toggle scroll mode';
    case 0x0b: return `Double-click (${MOUSE_BUTTONS[a] ?? a})`;
    case 0x0e: return `Turbo ${MOUSE_BUTTONS[a] ?? a} every ${(b << 8) | c} ms`;
    case 0x0d: return `Turbo ${keyLabel(a, b)}`;
    case 0x03: case 0x04: case 0x05: case 0x0f: return `Macro #${(a << 8) | b}`;
    case 0x09: return `System power 0x${a.toString(16)}`;
    default: return `Unknown (0x${f.cat.toString(16)})`;
  }
}

/** Categories the editor can build. Anything else is shown read-only and can only be restored. */
export const EDITABLE_CATS: number[] = [FnCat.Disabled, FnCat.Mouse, FnCat.Key, FnCat.Consumer, FnCat.Dpi, FnCat.Hypershift, FnCat.ScrollToggle];

// HID keyboard usages (page 0x07) by KeyboardEvent.code.
export const HID_KEYS: Record<string, number> = (() => {
  const m: Record<string, number> = {};
  for (let i = 0; i < 26; i++) m[`Key${String.fromCharCode(65 + i)}`] = 0x04 + i;
  for (let i = 1; i <= 9; i++) m[`Digit${i}`] = 0x1e + i - 1;
  m.Digit0 = 0x27;
  Object.assign(m, {
    Enter: 0x28, Escape: 0x29, Backspace: 0x2a, Tab: 0x2b, Space: 0x2c, Minus: 0x2d, Equal: 0x2e,
    BracketLeft: 0x2f, BracketRight: 0x30, Backslash: 0x31, Semicolon: 0x33, Quote: 0x34, Backquote: 0x35,
    Comma: 0x36, Period: 0x37, Slash: 0x38, CapsLock: 0x39, PrintScreen: 0x46, ScrollLock: 0x47, Pause: 0x48,
    Insert: 0x49, Home: 0x4a, PageUp: 0x4b, Delete: 0x4c, End: 0x4d, PageDown: 0x4e,
    ArrowRight: 0x4f, ArrowLeft: 0x50, ArrowDown: 0x51, ArrowUp: 0x52,
  });
  for (let i = 1; i <= 12; i++) m[`F${i}`] = 0x3a + i - 1;
  for (let i = 13; i <= 24; i++) m[`F${i}`] = 0x68 + i - 13;
  return m;
})();
const KEY_NAMES: Record<number, string> = (() => {
  const n: Record<number, string> = {};
  for (const [code, u] of Object.entries(HID_KEYS)) {
    n[u] = code.replace(/^Key/, '').replace(/^Digit/, '').replace(/^Arrow(\w+)/, '$1 Arrow');
  }
  return n;
})();
export function keyLabel(mod: number, usage: number): string {
  const mods = [
    mod & (MOD.LCtrl | MOD.RCtrl) ? 'Ctrl' : '', mod & (MOD.LAlt | MOD.RAlt) ? 'Option' : '',
    mod & (MOD.LShift | MOD.RShift) ? 'Shift' : '', mod & (MOD.LGui | MOD.RGui) ? 'Cmd' : '',
  ].filter(Boolean);
  const key = usage ? KEY_NAMES[usage] ?? `key 0x${usage.toString(16)}` : '';
  return [...mods, key].filter(Boolean).join(' + ') || 'Key (none)';
}

export const hex = (u8: Uint8Array) => Array.from(u8, (x) => x.toString(16).padStart(2, '0')).join(' ');

// ---------------------------------------------------------------- onboard profiles (Phase 3)
// Confirmed 2026-12-05 (probe/PHASE3.md): create 05/02 and delete 05/03, 1 byte = profile number.
// Profile 2 was created (list [1,2], factory defaults), deleted (list [1]); profile 1 untouched.
// Profile 1 is never created or deleted from here, and there is no command to read the active profile.

export function createProfile(n: number): Command {
  checkInt('profile', n, 2, 5);
  return { cls: 0x05, id: 0x02, size: 0x01, args: [n] };
}
export function deleteProfile(n: number): Command {
  checkInt('profile', n, 2, 5);
  return { cls: 0x05, id: 0x03, size: 0x01, args: [n] };
}
/** 05/81 reply args: [total, enabled profile numbers..., 0...]. */
export function parseProfileList(a: Uint8Array): { total: number; enabled: number[] } {
  const enabled: number[] = [];
  for (let i = 1; i <= 5 && a[i] >= 1 && a[i] <= 5; i++) enabled.push(a[i]);
  return { total: a[0], enabled };
}
