// Export / import of every stored profile as one JSON file (Phase 4).
// Export reads only. Import writes with the same confirmed per-profile commands the editors use, writing only what
// differs from the mouse and reading each write back. Commands the current connection can't send (e.g. brightness on
// profiles 2–5 over Bluetooth) fail before anything is sent and are reported as skipped. Profiles on the mouse that
// aren't in the file are left alone; nothing is ever deleted by an import.
import {
  get, set, parse, LEDS, BUTTONS, Layer, getButton, setButton, parseButton, fnEquals, isLockout,
  createProfile, Status, DPI_MIN, DPI_MAX,
  type DpiStages, type Effect, type ButtonFn, type Led,
} from './protocol.ts';
import { RazerError } from './device.ts';
import { readEnabled, type Send } from './profiles.ts';

export const FORMAT = 'mouse-control-profiles';
export const VERSION = 1;

export interface ProfileSnapshot {
  stages: DpiStages | null;
  dpi: { x: number; y: number } | null;
  smartReel: boolean | null;
  lighting: { led: Led; name: string; effect: Effect | null; brightness: number | null }[];
  buttons: { button: number; layer: 0 | 1; fn: ButtonFn }[];
}

export interface Backup {
  format: typeof FORMAT;
  version: typeof VERSION;
  device: string;
  exported: string;
  active: number | null;
  profiles: Record<string, ProfileSnapshot>;
}

const notSupported = (e: unknown) => e instanceof RazerError && e.status === Status.NotSupported;

/** A read that the connection can't do (Bluetooth has no smart-reel read, for example) gives null instead of failing. */
async function maybe<T>(f: () => Promise<T>): Promise<T | null> {
  try { return await f(); } catch (e) { if (notSupported(e)) return null; throw e; }
}

/**
 * Everything stored per profile for profile `p` (reads only). `colours: false` leaves effects out (null): over the
 * dongle the effect read returns the live colour, not profile p's saved one (seen 2026-12-05), so it can't be trusted.
 */
export async function readProfile(send: Send, p: number, colours = true): Promise<ProfileSnapshot> {
  const stages = await maybe(async () => parse.dpiStages(await send(get.dpiStages(p), `stages p${p}`)));
  const dpi = await maybe(async () => parse.dpi(await send(get.dpi(p), `dpi p${p}`)));
  const smartReel = await maybe(async () => parse.flag(await send(get.smartReel(p), `smart-reel p${p}`)));
  const lighting: ProfileSnapshot['lighting'] = [];
  for (const { led, name } of LEDS) {
    const effect = !colours ? null : await maybe(async () => parse.effect(await send(get.effect(led, p), `effect ${name} p${p}`)));
    const brightness = await maybe(async () => parse.brightness(await send(get.brightness(led, p), `brightness ${name} p${p}`)));
    lighting.push({ led, name, effect, brightness });
  }
  const buttons: ProfileSnapshot['buttons'] = [];
  for (const layer of [Layer.Normal, Layer.Hypershift] as const) {
    for (const b of BUTTONS) {
      const f = await maybe(async () => parseButton(await send(getButton(p, b.id, layer), `map p${p} 0x${b.id.toString(16)} L${layer}`)).fn);
      if (f) buttons.push({ button: b.id, layer, fn: f });
    }
  }
  return { stages, dpi, smartReel, lighting, buttons };
}

export async function exportAll(send: Send, device: string, active: number | null, progress: (t: string) => void, colours = true): Promise<Backup> {
  const enabled = await readEnabled(send);
  const profiles: Backup['profiles'] = {};
  for (const p of enabled) {
    progress(`Reading profile ${p}…`);
    profiles[p] = await readProfile(send, p, colours);
  }
  return { format: FORMAT, version: VERSION, device, exported: new Date().toISOString(), active, profiles };
}

// ---------------------------------------------------------------- file validation

const isInt = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

function checkSnapshot(s: unknown, where: string): ProfileSnapshot {
  const bad = (what: string): never => { throw new Error(`${where}: ${what}`); };
  if (!s || typeof s !== 'object') bad('not an object');
  const o = s as Record<string, unknown>;
  let stages: DpiStages | null = null;
  if (o.stages != null) {
    const st = o.stages as { active?: unknown; stages?: unknown };
    if (!Array.isArray(st.stages) || !isInt(st.stages.length, 1, 5)) bad('DPI stages must be a list of 1–5');
    const list = (st.stages as { x?: unknown; y?: unknown }[]).map((x) => {
      if (!isInt(x?.x, DPI_MIN, DPI_MAX) || !isInt(x?.y, DPI_MIN, DPI_MAX)) bad(`DPI stage out of range (${DPI_MIN}–${DPI_MAX})`);
      return { x: x.x as number, y: x.y as number };
    });
    if (!isInt(st.active, 1, list.length)) bad('active DPI stage out of range');
    stages = { active: st.active as number, stages: list };
  }
  let dpi: ProfileSnapshot['dpi'] = null;
  if (o.dpi != null) {
    const d = o.dpi as { x?: unknown; y?: unknown };
    if (!isInt(d.x, DPI_MIN, DPI_MAX) || !isInt(d.y, DPI_MIN, DPI_MAX)) bad('DPI out of range');
    dpi = { x: d.x as number, y: d.y as number };
  }
  if (o.smartReel != null && typeof o.smartReel !== 'boolean') bad('smartReel must be true/false');
  if (!Array.isArray(o.lighting)) bad('lighting missing');
  const lighting = (o.lighting as Record<string, unknown>[]).map((l) => {
    const def = LEDS.find((x) => x.led === l?.led) ?? bad(`unknown lighting zone ${String(l?.led)}`);
    let effect: Effect | null = null;
    const e = l.effect as { kind?: unknown; color?: unknown } | null | undefined;
    if (e != null) {
      if (e.kind === 'spectrum') effect = { kind: 'spectrum' };
      else if (e.kind === 'static' && Array.isArray(e.color) && e.color.length === 3 && e.color.every((c) => isInt(c, 0, 255)))
        effect = { kind: 'static', color: e.color as [number, number, number] };
      else if (e.kind === 'unknown') effect = null; // can't be written; skipped
      else bad(`${def.name}: effect must be static (with a colour) or spectrum`);
    }
    if (l.brightness != null && !isInt(l.brightness, 0, 255)) bad(`${def.name}: brightness must be 0–255`);
    return { led: def.led, name: def.name, effect, brightness: (l.brightness as number | null | undefined) ?? null };
  });
  if (!Array.isArray(o.buttons)) bad('buttons missing');
  const buttons = (o.buttons as Record<string, unknown>[]).map((b) => {
    if (!BUTTONS.some((x) => x.id === b?.button)) bad(`unknown button ${String(b?.button)}`);
    if (b.layer !== 0 && b.layer !== 1) bad('button layer must be 0 or 1');
    const f = b.fn as { cat?: unknown; len?: unknown; data?: unknown };
    if (!isInt(f?.cat, 0, 255) || !isInt(f?.len, 0, 5) || !Array.isArray(f.data) || f.data.length !== 5 || !f.data.every((x) => isInt(x, 0, 255)))
      bad(`button 0x${(b.button as number).toString(16)}: bad function bytes`);
    return { button: b.button as number, layer: b.layer as 0 | 1, fn: { cat: f.cat as number, len: f.len as number, data: f.data as number[] } };
  });
  return { stages, dpi, smartReel: (o.smartReel as boolean | null | undefined) ?? null, lighting, buttons };
}

/** Parses and checks a backup file. Throws with a readable reason. */
export function parseBackup(text: string): Backup {
  let j: Record<string, unknown>;
  try { j = JSON.parse(text); } catch { throw new Error('not a JSON file'); }
  if (!j || j.format !== FORMAT) throw new Error('not a Mouse Control profiles file');
  if (j.version !== VERSION) throw new Error(`file version ${String(j.version)} isn't supported (this app reads version ${VERSION})`);
  if (!j.profiles || typeof j.profiles !== 'object') throw new Error('no profiles in the file');
  const profiles: Backup['profiles'] = {};
  for (const [k, v] of Object.entries(j.profiles as Record<string, unknown>)) {
    if (!/^[1-5]$/.test(k)) throw new Error(`profile "${k}" must be 1–5`);
    profiles[k] = checkSnapshot(v, `profile ${k}`);
  }
  if (!Object.keys(profiles).length) throw new Error('no profiles in the file');
  return {
    format: FORMAT, version: VERSION, device: String(j.device ?? ''), exported: String(j.exported ?? ''),
    active: isInt(j.active, 1, 5) ? j.active : null, profiles,
  };
}

// ---------------------------------------------------------------- import

export interface ImportPlan { overwrite: number[]; create: number[]; skip: { p: number; why: string }[]; untouched: number[] }

export function planImport(b: Backup, enabled: number[], canCreate: boolean): ImportPlan {
  const plan: ImportPlan = { overwrite: [], create: [], skip: [], untouched: [] };
  for (const p of Object.keys(b.profiles).map(Number).sort()) {
    if (enabled.includes(p)) plan.overwrite.push(p);
    else if (canCreate) plan.create.push(p);
    else plan.skip.push({ p, why: 'not on the mouse, and profiles can only be created over the HyperSpeed dongle or the USB cable' });
  }
  plan.untouched = enabled.filter((p) => !(String(p) in b.profiles));
  return plan;
}

export interface Step { label: string; ok: boolean; skipped?: boolean; note?: string }

/**
 * Writes snapshot `s` into stored profile `p`, verifying each write by read-back. Only settings that differ are written,
 * unless `fresh` (a just-created profile: everything but buttons is written). Left click on the normal layer is never
 * changed. Settings the connection can't write are reported as skipped.
 */
export async function applyProfile(send: Send, p: number, s: ProfileSnapshot, fresh: boolean, progress: (t: string) => void): Promise<Step[]> {
  const steps: Step[] = [];
  const step = (x: Step) => { steps.push(x); progress(`${x.skipped ? '–' : x.ok ? '✓' : '✗'} profile ${p}: ${x.label}${x.note ? ` (${x.note})` : ''}`); };
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

  /** Read current; write if different; read back. */
  async function one<T>(label: string, want: T | null, read: () => Promise<T>, write: () => Promise<unknown>) {
    if (want == null) return;
    try {
      if (!fresh && same(await read(), want)) return;
      await write();
      const back = await read();
      step({ label, ok: same(back, want) });
    } catch (e) {
      if (notSupported(e)) step({ label, ok: true, skipped: true, note: 'not available on this connection' });
      else step({ label, ok: false, note: (e as Error).message });
    }
  }

  await one('DPI stages', s.stages, async () => parse.dpiStages(await send(get.dpiStages(p), `stages p${p}`)),
    () => send(set.dpiStages(s.stages!, p), `SET stages p${p}`));
  // After the stages: writing stages can move the current DPI to the active stage.
  await one(`DPI ${s.dpi?.x}`, s.dpi, async () => parse.dpi(await send(get.dpi(p), `dpi p${p}`)),
    () => send(set.dpi(s.dpi!.x, s.dpi!.y, p), `SET dpi p${p}`));
  await one(`smart-reel ${s.smartReel ? 'on' : 'off'}`, s.smartReel, async () => parse.flag(await send(get.smartReel(p), `smart-reel p${p}`)),
    () => send(set.smartReel(s.smartReel!, p), `SET smart-reel p${p}`));
  for (const l of s.lighting) {
    await one(`${l.name} effect`, l.effect, async () => parse.effect(await send(get.effect(l.led, p), `effect ${l.name} p${p}`)),
      () => send(set.effect(l.led, l.effect!, p), `SET effect ${l.name} p${p}`));
    await one(`${l.name} brightness`, l.brightness, async () => parse.brightness(await send(get.brightness(l.led, p), `brightness ${l.name} p${p}`)),
      () => send(set.brightness(l.led, l.brightness!, p), `SET brightness ${l.name} p${p}`));
  }

  let changed = 0, bad = 0, skipped = 0;
  for (const b of s.buttons) {
    if (isLockout(b.button, b.layer, b.fn) || (b.button === 0x01 && b.layer === Layer.Normal)) continue;
    const tag = `0x${b.button.toString(16)} L${b.layer}`;
    try {
      const cur = parseButton(await send(getButton(p, b.button, b.layer), `map p${p} ${tag}`)).fn;
      if (fnEquals(cur, b.fn)) continue;
      changed++;
      await send(setButton(p, b.button, b.layer, b.fn), `SET map p${p} ${tag}`);
      if (!fnEquals(parseButton(await send(getButton(p, b.button, b.layer), `verify map p${p} ${tag}`)).fn, b.fn)) bad++;
    } catch (e) {
      if (notSupported(e)) skipped++; else bad++;
    }
  }
  if (changed) {
    step(skipped === changed
      ? { label: `buttons (${changed} differ)`, ok: true, skipped: true, note: 'not available on this connection' }
      : { label: `buttons (${changed} changed)`, ok: bad === 0, note: bad ? `${bad} did not verify` : skipped ? `${skipped} skipped` : undefined });
  }
  return steps;
}

export interface ImportResult { ok: boolean; steps: Step[] }

export async function importAll(send: Send, b: Backup, plan: ImportPlan, progress: (t: string) => void): Promise<ImportResult> {
  const steps: Step[] = [];
  for (const p of [...plan.overwrite, ...plan.create].sort()) {
    const fresh = plan.create.includes(p);
    if (fresh) {
      progress(`Creating profile ${p}…`);
      await send(createProfile(p), `SET create profile ${p}`);
      const ok = (await readEnabled(send)).includes(p);
      steps.push({ label: `create profile ${p}`, ok });
      if (!ok) continue;
    }
    progress(`Writing profile ${p}…`);
    steps.push(...(await applyProfile(send, p, b.profiles[p], fresh, progress)).map((s) => ({ ...s, label: `profile ${p}: ${s.label}` })));
  }
  return { ok: steps.every((s) => s.ok), steps };
}
