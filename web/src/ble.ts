// Bluetooth transport: the mouse's settings over Bluetooth go through the Mouse Control launcher's bridge
// (launcher/ble.swift), because Chrome can't reach Razer's Bluetooth settings channel itself.
//
// The rest of the app speaks USB-style commands (protocol.ts). This file translates each USB command into the matching
// Bluetooth key, and converts the reply back into the USB reply layout, so the screens work unchanged.
// Only translations whose Bluetooth format was verified on this mouse are listed (probe/PHASE3.md); everything else
// fails with "not supported", which the screens already show as "—".
//
// Bluetooth reply data is little-endian; USB args are big-endian.

import { Status, type Command } from './protocol.ts';
import { RazerError, type LogFn } from './device.ts';

export interface BleReply { status: number; data: Uint8Array }
export type BleExchange = (key: number[], payload?: number[]) => Promise<BleReply>;

/** The bridge address: the page itself when served by the launcher, else the launcher on its fixed port (dev server). */
export const BRIDGE = location.port === '47811' ? '' : 'http://127.0.0.1:47811';

const toHex = (b: number[]) => b.map((x) => x.toString(16).padStart(2, '0')).join('');
const fromHex = (s: string) => new Uint8Array((s.match(/../g) ?? []).map((h) => parseInt(h, 16)));

async function post(path: string, body: unknown): Promise<Response> {
  return fetch(`${BRIDGE}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

export interface BridgeStatus { bluetooth: string; connected: boolean; name: string | null }

/** null when the launcher isn't running (or this page wasn't opened through it). */
export async function bridgeStatus(): Promise<BridgeStatus | null> {
  try {
    const r = await post('/api/ble/status', {});
    return r.ok ? ((await r.json()) as BridgeStatus) : null;
  } catch { return null; }
}

export const bridgeExchange: BleExchange = async (key, payload = []) => {
  let r: Response;
  try { r = await post('/api/ble/exchange', { key: toHex(key), payload: toHex(payload) }); }
  catch { throw new RazerError('Mouse Control app is not running'); }
  const j = await r.json() as { status?: number; data?: string; error?: string };
  if (!r.ok) throw new RazerError(j.error ?? `bridge error ${r.status}`);
  return { status: j.status ?? 0, data: fromHex(j.data ?? '') };
};

// ---------------------------------------------------------------- translations

interface Translation { key: number[]; payload?: number[]; reply: (d: Uint8Array) => number[] }

const be16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
const le16 = (d: Uint8Array, o: number) => d[o] | (d[o + 1] << 8);

/** Bluetooth DPI table `[active, count, n × (id, xLo, xHi, yLo, yHi, 0, 0)]` → USB stage args. */
function stagesToUsb(p: number, d: Uint8Array): number[] {
  const count = Math.min(d[1], 5);
  const out = [p, d[0], count];
  for (let i = 0; i < count; i++) {
    const o = 2 + i * 7;
    out.push(d[o], ...be16(le16(d, o + 1)), ...be16(le16(d, o + 3)), 0, 0);
  }
  return out;
}

/** The active stage's X/Y from the Bluetooth DPI table → USB get-DPI args `[p, xHi, xLo, yHi, yLo]`. */
function dpiToUsb(p: number, d: Uint8Array): number[] {
  const count = Math.min(d[1], 5);
  for (let i = 0; i < count; i++) {
    const o = 2 + i * 7;
    if (d[o] === d[0]) return [p, ...be16(le16(d, o + 1)), ...be16(le16(d, o + 3))];
  }
  throw new RazerError('active DPI stage not found in reply');
}

/** Stored profile ids from the Bluetooth profile list (1–5, sorted, no repeats). */
const profileIds = (d: Uint8Array) => [...new Set(Array.from(d).filter((x) => x >= 1 && x <= 5))].sort((a, b) => a - b);

/** Bluetooth target n is stored profile n (verified 2026-12-05). Reads go to any of them; writes stay on profile 1. */
const isStored = (p: number) => Number.isInteger(p) && p >= 1 && p <= 5;

/** USB command → Bluetooth request, or null when there's no verified equivalent yet. */
export function translate(cmd: Command): Translation | null {
  const k = `${cmd.cls.toString(16)}/${cmd.id.toString(16)}`;
  switch (k) {
    case '7/80': // battery → [0, raw]   (verified: key 05 81 00 01, reply 1 byte)
      return { key: [0x05, 0x81, 0x00, 0x01], reply: (d) => [0, d[0]] };
    case '4/86': { // DPI stages of stored profile p (verified: target n = profile n, 0B 84 01 00 / 0B 84 02 00)
      const p = cmd.args[0];
      if (!isStored(p)) return null;
      return { key: [0x0b, 0x84, p, 0x00], reply: (d) => stagesToUsb(p, d) };
    }
    case '4/85': { // current DPI, derived from the same table
      const p = cmd.args[0];
      if (!isStored(p)) return null;
      return { key: [0x0b, 0x84, p, 0x00], reply: (d) => dpiToUsb(p, d) };
    }
    // ---- verified reads, step 3 (2026-12-05) ----
    case '7/84': // charging → [0, flag]   (reply 1 byte, 00 = on battery)
      return { key: [0x05, 0x85, 0x00, 0x01], reply: (d) => [0, d[0]] };
    case '7/83': // sleep timer, seconds   (reply u16 LE, 2c 01 = 300)
      return { key: [0x05, 0x84, 0x00, 0x00], reply: (d) => be16(le16(d, 0)) };
    case '7/82': // low-battery threshold, raw byte (meaning not known on either transport)
      return { key: [0x05, 0x82, 0x00, 0x00], reply: (d) => [d[0]] };
    case '5/80': // profile count  (Bluetooth: list of stored profile ids, e.g. [01])
      return { key: [0x03, 0x80, 0x00, 0x00], reply: (d) => [profileIds(d).length] };
    case '5/81': // profile list → [total, ids…]
      return { key: [0x03, 0x80, 0x00, 0x00], reply: (d) => [profileIds(d).length, ...profileIds(d)] };
    case 'f/84': { // brightness  args [p, led] → [p, led, level]; Bluetooth target 01 = profile 1 (target 00 errors)
      const [p, led] = cmd.args;
      if (!isStored(p)) return null;
      return { key: [0x10, 0x85, p, led], reply: (d) => [p, led, d[0]] };
    }
    case 'f/82': { // effect  args [p, led]; Bluetooth zone state `[effect, …]`, static = `01 00 00 01 r g b`
      const [p, led] = cmd.args;
      if (!isStored(p)) return null;
      return { key: [0x10, 0x83, p, led], reply: (d) => [p, led, ...Array.from(d.subarray(0, 10))] };
    }
    case '2/8c': { // button mapping  args [p, button, layer]
      // Bluetooth reply `[button, flag, n0, h0, n1, h1, …]`: the normal and Hypershift function blocks interleaved.
      // Matches the USB dump byte for byte (probe/PHASE3.md). Target 00 = live, 1–5 = stored profiles.
      const [p, button, layer] = cmd.args;
      if (p !== 0 && !isStored(p)) return null;
      return {
        key: [0x08, 0x84, p, button],
        reply: (d) => {
          if (d[0] !== button) throw new RazerError(`button reply is for 0x${d[0].toString(16)}`);
          const lane: number[] = [];
          for (let i = 0; i < 7; i++) lane.push(d[2 + i * 2 + (layer ? 1 : 0)] ?? 0);
          return [p, button, d[1], ...lane];
        },
      };
    }
    // ---- verified writes, step 4 (2026-12-05); the launcher allows exactly these shapes ----
    case '4/6': { // DPI stages, stored profile p, five stages (verified 0B 04 01 00 and 0B 04 02 00 + 38 bytes)
      const [p, active, n] = cmd.args;
      if (!isStored(p) || n !== 5) return null;
      const payload = [active, n];
      for (let i = 0; i < n; i++) {
        const o = 3 + i * 7;
        const x = (cmd.args[o + 1] << 8) | cmd.args[o + 2], y = (cmd.args[o + 3] << 8) | cmd.args[o + 4];
        payload.push(i + 1, x & 0xff, x >> 8, y & 0xff, y >> 8, 0, 0);
      }
      while (payload.length < 38) payload.push(0);
      return { key: [0x0b, 0x04, p, 0x00], payload, reply: () => cmd.args };
    }
    case '7/3': { // sleep timer, seconds (USB big-endian → Bluetooth little-endian)
      const [hiB, loB] = cmd.args;
      return { key: [0x05, 0x04, 0x00, 0x00], payload: [loB, hiB], reply: () => cmd.args };
    }
    case 'f/4': { // brightness, profile 1, one zone (a write to inactive profile 2 is ACKed but not stored)
      const [p, led, level] = cmd.args;
      if (p !== 1 || ![0x01, 0x04, 0x0a].includes(led)) return null;
      return { key: [0x10, 0x05, 0x01, led], payload: [level], reply: () => cmd.args };
    }
    case 'f/2': { // lighting effect, saved profile p (persists; applies live while p is active). Verified on 1 and 2.
      // USB args [p, led, effect, …] → Bluetooth payload = args without the [p, led] prefix, padded to 10 bytes.
      // Only static (01 00 00 01 r g b) and spectrum (03 00 00 00) were verified.
      const [p, led, ...rest] = cmd.args;
      if (!isStored(p) || ![0x01, 0x04, 0x0a].includes(led)) return null;
      const payload = [...rest];
      while (payload.length < 10) payload.push(0);
      const isStatic = payload[0] === 0x01 && payload[1] === 0 && payload[2] === 0 && payload[3] === 1;
      const isSpectrum = payload[0] === 0x03 && payload.slice(1).every((b) => b === 0);
      if (!isStatic && !isSpectrum) return null;
      return { key: [0x10, 0x03, p, led], payload, reply: () => cmd.args };
    }
    case '2/c': { // button mapping, profile 1: payload [01, button, layer, cat, len, d0..d4] (layer 00 normal, 01 Hypershift)
      const [p, button, layer, ...fnBytes] = cmd.args;
      if (p !== 1 || (layer !== 0 && layer !== 1)) return null;
      return { key: [0x08, 0x04, 0x01, button], payload: [0x01, button, layer, ...fnBytes.slice(0, 7)], reply: () => cmd.args };
    }
    default:
      return null;
  }
}

/** Active profile `03 82 00 00` → 1 byte; switch `03 02 00 00` + 1 byte (both verified 2026-12-05). */
export const ACTIVE_KEY = [0x03, 0x82, 0x00, 0x00];
export const SELECT_KEY = [0x03, 0x02, 0x00, 0x00];

/** A device for the app's `send()` that talks Bluetooth through the bridge. Only verified reads and writes translate. */
export function bleDevice(exchange: BleExchange, log: LogFn, name: string) {
  async function call(key: number[], payload: number[] | undefined, label: string): Promise<Uint8Array> {
    log('>', `${label}  BT key ${toHex(key)}${payload?.length ? ' + ' + payload.length + ' bytes' : ''}`);
    if (payload?.length) log('>', `${label}  payload ${toHex(payload)}`);
    // Right after a saved write the mouse can skip answering for a moment (seen 2026-12-05). Reads are safe to repeat.
    let r!: BleReply;
    for (let attempt = 1; ; attempt++) {
      try { r = await exchange(key, payload); break; }
      catch (e) {
        const isRead = (key[1] & 0x80) !== 0;
        if (!isRead || attempt >= 3 || !/no reply/.test(String(e))) throw e;
        log('!', `${label}: no reply, retrying`);
        await new Promise((res) => setTimeout(res, 700));
      }
    }
    if (r.status !== 0x02) {
      log('!', `${label}: Bluetooth status ${r.status}`);
      throw new RazerError(`${label}: Bluetooth status ${r.status}`, Status.Failure);
    }
    log('<', `${label}  ${toHex(Array.from(r.data))}`);
    return r.data;
  }
  return {
    name: `${name} (Bluetooth)`,
    tested: true,
    transport: 'bluetooth' as const,
    async send(cmd: Command, label: string): Promise<Uint8Array> {
      const t = translate(cmd);
      if (!t) {
        log('!', `${label}: not available over Bluetooth`);
        throw new RazerError(`${label}: not available over Bluetooth`, Status.NotSupported);
      }
      const data = await call(t.key, t.payload, label);
      const args = new Uint8Array(80);
      args.set(t.reply(data).slice(0, 80));
      return args;
    },
    /** The profile the mouse is using now (1–5). */
    async activeProfile(): Promise<number> {
      const d = await call(ACTIVE_KEY, undefined, 'active profile');
      if (!isStored(d[0])) throw new RazerError(`active profile reply ${d[0]} is out of range`);
      return d[0];
    },
    /** Make stored profile n the active one (the mouse rejects a profile that doesn't exist). */
    async setActiveProfile(n: number): Promise<void> {
      if (!isStored(n)) throw new RazerError(`profile ${n} is out of range`);
      await call(SELECT_KEY, [n], `SET active profile ${n}`);
    },
    async close() { /* the launcher keeps the Bluetooth link */ },
  };
}
