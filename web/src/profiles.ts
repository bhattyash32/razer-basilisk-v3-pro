// Onboard profiles: list, detect the active one, copy, delete. Confirmed on the device 2026-12-05 (probe/PHASE3.md):
//   - create 05/02 / delete 05/03 (profiles 2–5), list 05/80 + 05/81
//   - writing a non-active profile does not touch the live settings
//   - there is no "active profile" command; the live (direct, 00) layer mirrors the active profile,
//     so the active one is found by comparing DPI stage lists.
import {
  get, set, parse, LEDS, BUTTONS, Layer, getButton, setButton, parseButton, fnEquals,
  createProfile, deleteProfile, parseProfileList,
  type Command, type DpiStages,
} from './protocol.ts';

export type Send = (cmd: Command, label: string) => Promise<Uint8Array>;
export const PROFILE_SLOTS = [1, 2, 3, 4, 5];

export interface ProfileState {
  enabled: number[];
  /** Active profile, or null when it cannot be told apart (e.g. two profiles with identical DPI stages). */
  active: number | null;
  /** Profiles whose stage list matches the live one (more than one ⇒ ambiguous). */
  candidates: number[];
}

const stageKey = (s: DpiStages) => JSON.stringify(s.stages); // ignore the active-stage index (the DPI button changes it)

export async function readEnabled(send: Send): Promise<number[]> {
  const count = (await send(get.profileCount(), 'profile count'))[0];
  const list = parseProfileList(await send(get.profileList(), 'profile list')).enabled;
  return list.slice(0, count);
}

/** `getActive`: a direct active-profile read when the transport has one (Bluetooth `03 82`); else stage lists are compared. */
export async function readState(send: Send, getActive?: () => Promise<number>): Promise<ProfileState> {
  const enabled = await readEnabled(send);
  if (getActive) {
    const a = await getActive();
    return { enabled, active: enabled.includes(a) ? a : null, candidates: enabled.includes(a) ? [a] : [] };
  }
  if (enabled.length === 1) return { enabled, active: enabled[0], candidates: enabled };
  const live = stageKey(parse.dpiStages(await send(get.dpiStages(0), 'live stages')));
  const candidates: number[] = [];
  for (const p of enabled) {
    if (stageKey(parse.dpiStages(await send(get.dpiStages(p), `stages p${p}`))) === live) candidates.push(p);
  }
  return { enabled, active: candidates.length === 1 ? candidates[0] : null, candidates };
}

export interface CopyResult { ok: boolean; steps: { label: string; ok: boolean; note?: string }[] }

/**
 * Create profile `to` and copy every per-profile setting from `from` into it, verifying each by read-back.
 * Device-wide settings (polling rate, sleep timer) are not per-profile and are not touched.
 * `colours: false` (the dongle) leaves the new profile's effects at the default: over the dongle the effect read returns
 * the live colour, not profile `from`'s saved one (seen 2026-12-05), so copying it would copy the wrong colour.
 */
export async function createCopy(send: Send, from: number, to: number, progress: (t: string) => void, colours = true): Promise<CopyResult> {
  const steps: CopyResult['steps'] = [];
  const step = (label: string, ok: boolean, note?: string) => { steps.push({ label, ok, note }); progress(`${ok ? '✓' : '✗'} ${label}${note ? ` (${note})` : ''}`); };

  const before = await readEnabled(send);
  if (before.includes(to)) throw new Error(`profile ${to} already exists`);
  if (!before.includes(from)) throw new Error(`profile ${from} does not exist`);

  progress(`Creating profile ${to}…`);
  await send(createProfile(to), `SET create profile ${to}`);
  const after = await readEnabled(send);
  step(`create profile ${to}`, after.includes(to));
  if (!after.includes(to)) return { ok: false, steps };

  // DPI stages, then current DPI (writing stages can move the current DPI to the active stage).
  const st = parse.dpiStages(await send(get.dpiStages(from), `stages p${from}`));
  await send(set.dpiStages(st, to), `SET stages p${to}`);
  step('DPI stages', JSON.stringify(parse.dpiStages(await send(get.dpiStages(to), `verify stages p${to}`))) === JSON.stringify(st));

  const dpi = parse.dpi(await send(get.dpi(from), `dpi p${from}`));
  await send(set.dpi(dpi.x, dpi.y, to), `SET dpi p${to}`);
  const dpiBack = parse.dpi(await send(get.dpi(to), `verify dpi p${to}`));
  step(`DPI ${dpi.x}`, dpiBack.x === dpi.x && dpiBack.y === dpi.y);

  const reel = parse.flag(await send(get.smartReel(from), `smart-reel p${from}`));
  await send(set.smartReel(reel, to), `SET smart-reel p${to}`);
  step(`smart-reel ${reel ? 'on' : 'off'}`, parse.flag(await send(get.smartReel(to), `verify smart-reel p${to}`)) === reel);

  if (!colours) step('lighting colours', true, 'not copied over the dongle; set them in Lighting');
  for (const { led, name } of LEDS) {
    if (colours) { // brightness below is copied either way
      const eff = parse.effect(await send(get.effect(led, from), `effect ${name} p${from}`));
      if (eff.kind === 'unknown') {
        step(`${name} effect`, false, `effect 0x${eff.id.toString(16)} can't be copied yet; left at the default`);
      } else {
        await send(set.effect(led, eff, to), `SET effect ${name} p${to}`);
        const back = parse.effect(await send(get.effect(led, to), `verify effect ${name} p${to}`));
        step(`${name} effect`, JSON.stringify(back) === JSON.stringify(eff));
      }
    }
    const br = parse.brightness(await send(get.brightness(led, from), `brightness ${name} p${from}`));
    await send(set.brightness(led, br, to), `SET brightness ${name} p${to}`);
    step(`${name} brightness`, parse.brightness(await send(get.brightness(led, to), `verify brightness ${name} p${to}`)) === br);
  }

  let changed = 0, bad = 0;
  for (const layer of [Layer.Normal, Layer.Hypershift]) {
    for (const b of BUTTONS) {
      const tag = `0x${b.id.toString(16)} L${layer}`;
      const src = parseButton(await send(getButton(from, b.id, layer), `map p${from} ${tag}`)).fn;
      const cur = parseButton(await send(getButton(to, b.id, layer), `map p${to} ${tag}`)).fn;
      if (fnEquals(src, cur)) continue;
      changed++;
      await send(setButton(to, b.id, layer, src), `SET map p${to} ${tag}`);
      const back = parseButton(await send(getButton(to, b.id, layer), `verify map p${to} ${tag}`)).fn;
      if (!fnEquals(back, src)) { bad++; progress(`✗ ${b.name} (${layer ? 'Hypershift' : 'Normal'})`); }
    }
  }
  step(`buttons (${changed} differed from the defaults)`, bad === 0, bad ? `${bad} did not verify` : undefined);

  return { ok: steps.every((s) => s.ok), steps };
}

/** Delete a stored profile. Refuses profile 1 and the active profile (and refuses when the active one is unknown). */
export async function remove(send: Send, p: number): Promise<boolean> {
  const st = await readState(send);
  if (p === 1) throw new Error('profile 1 is never deleted');
  if (!st.enabled.includes(p)) throw new Error(`profile ${p} does not exist`);
  if (st.active === null) throw new Error('the active profile is unknown, so deleting is blocked');
  if (st.active === p) throw new Error(`profile ${p} is active; switch away with the bottom button first`);
  await send(deleteProfile(p), `SET delete profile ${p}`);
  return !(await readEnabled(send)).includes(p);
}
