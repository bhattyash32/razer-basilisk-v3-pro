import { BluetoothOnlyError, RazerDevice, RazerError, sleep } from './device.ts';
import { ButtonEditor } from './buttons.ts';
import { readState, createCopy, remove, PROFILE_SLOTS, type ProfileState } from './profiles.ts';
import { mouseSvg, type ZoneLook } from './mouse.ts';
import { createSim } from './sim.ts';
import { bleDevice, bridgeExchange, bridgeStatus } from './ble.ts';
import { hidBridgeDevice, hidBridgeStatus } from './usbbridge.ts';
import { ask } from './dialog.ts';
import { AppsView } from './apps.ts';
import { exportAll, parseBackup, planImport, importAll } from './backup.ts';
import {
  get, set, parse, LEDS, Led, DPI_MIN, DPI_MAX,
  type Command, type DpiStages, type Effect, type PollingRate, type Rgb,
} from './protocol.ts';

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const $$ = <T extends HTMLElement = HTMLElement>(sel: string) => Array.from(document.querySelectorAll(sel)) as T[];

/** What the UI needs from a mouse: the real WebHID device, or the simulator in demo mode. */
interface Dev { name: string; tested: boolean; hid?: HIDDevice; transport?: 'usb' | 'bluetooth'; cable?: boolean; send(cmd: Command, label: string): Promise<Uint8Array>; close(): Promise<void>;
  /** Transports that can read/switch the active profile directly (Bluetooth `03 82` / `03 02`). */
  activeProfile?(): Promise<number>; setActiveProfile?(n: number): Promise<void> }

const DEMO = new URLSearchParams(location.search).has('demo');
let dev: Dev | null = null;
let stages: DpiStages = { active: 1, stages: [] };
/** Stored profile that the per-profile controls read and write. */
let target = 1;
let prof: ProfileState | null = null;
let profBusy = false;

/** Over Bluetooth on profiles 2–5: buttons and brightness are view-only (not verified / not stored); DPI stages and colour work. */
function viewOnly() { return dev?.transport === 'bluetooth' && target !== 1; }
function readProfiles() { return readState(send, dev?.activeProfile ? () => dev!.activeProfile!() : undefined); }

function send(cmd: Command, label: string) {
  if (!dev) return Promise.reject(new Error('not connected'));
  return dev.send(cmd, label);
}
const appsView = new AppsView($('#apps'));
const buttons = new ButtonEditor($('#buttons'), (cmd, label) => send(cmd, label), DEMO ? 'demo.' : '');

// ------------------------------------------------------------------ log, status, banner

const logEl = $('#log');
function log(dir: '>' | '<' | '!', text: string) {
  const t = new Date().toLocaleTimeString([], { hour12: false });
  logEl.textContent += `${t} ${dir} ${text}\n`;
  if (logEl.textContent!.length > 60_000) logEl.textContent = logEl.textContent!.slice(-40_000);
  logEl.scrollTop = logEl.scrollHeight;
}

function setStatus(key: string, kind: 'ok' | 'bad' | 'busy' | '', text: string) {
  const el = document.querySelector(`[data-status="${key}"]`);
  if (!el) return;
  el.className = `status ${kind}`;
  el.textContent = text;
}

function banner(text: string | null) {
  const b = $('#banner');
  b.hidden = !text;
  b.textContent = text ?? '';
}

// ------------------------------------------------------------------ device helpers

async function q<T>(cmd: Command, label: string, parser: (a: Uint8Array) => T): Promise<T> {
  return parser(await send(cmd, label));
}

/** Try a read; on failure, show "—" instead of breaking the whole refresh. */
async function soft<T>(p: Promise<T>): Promise<T | null> {
  try { return await p; } catch (e) { console.warn(e); return null; }
}

/** Write, then read back and verify. Reports into the section's status line. */
async function writeVerified(key: string, label: string, cmd: Command, verify: () => Promise<boolean>) {
  if (!dev) return false;
  setStatus(key, 'busy', `Saving ${label}…`);
  try {
    await send(cmd, `SET ${label}`);
    if (await verify()) {
      setStatus(key, 'ok', `✓ ${label} saved`);
      return true;
    }
    setStatus(key, 'bad', `✗ ${label}: the mouse accepted it but reading it back didn't match`);
  } catch (e) {
    setStatus(key, 'bad', `✗ ${label}: ${e instanceof Error ? e.message : e}`);
  }
  return false;
}

// ------------------------------------------------------------------ navigation

const VIEWS = ['buttons', 'performance', 'lighting', 'power', 'profiles', 'apps', 'device'];
/** Swap the views for a "mouse not responding" screen while the dongle answers but the mouse doesn't. */
function setReachable(ok: boolean) {
  $('#app').dataset.reachable = String(ok);
  $('#asleep').hidden = ok;
  if (ok) showView(location.hash.slice(1));
  else $$('section.view').forEach((s) => { s.hidden = true; });
}

function showView(v: string) {
  if ($('#app').dataset.reachable === 'false') return;
  if (!VIEWS.includes(v)) v = 'buttons';
  $$('.sidenav [data-view]').forEach((b) => b.setAttribute('aria-current', String(b.dataset.view === v)));
  $$('section.view').forEach((s) => { s.hidden = s.dataset.view !== v; });
  if (v === 'apps') { appsView.enabledProfiles = prof?.enabled ?? [1]; appsView.show(); }
  if (location.hash.slice(1) !== v) history.replaceState(null, '', `${location.search}#${v}`);
}

// ------------------------------------------------------------------ sensitivity

const STAGE_COLORS = ['#f43f5e', '#f59e0b', '#22c55e', '#22d3ee', '#a855f7'];

function renderStages() {
  const host = $('#stages');
  const split = ($('#xy-split') as HTMLInputElement).checked;
  host.innerHTML = '';
  stages.stages.forEach((st, i) => {
    const card = document.createElement('div');
    card.className = `stage${stages.active === i + 1 ? ' on' : ''}`;
    card.style.setProperty('--stage', STAGE_COLORS[i]);
    card.innerHTML = `
      <button class="stage-pick" title="Make stage ${i + 1} the active stage" aria-pressed="${stages.active === i + 1}">
        <span class="stage-n">Stage ${i + 1}</span>
        <span class="stage-state">${stages.active === i + 1 ? 'Active' : 'Set active'}</span>
      </button>
      <div class="stage-val">
        <input type="number" data-axis="x" min="${DPI_MIN}" max="${DPI_MAX}" step="50" value="${st.x}" aria-label="Stage ${i + 1} ${split ? 'X ' : ''}DPI">
        ${split ? `<input type="number" data-axis="y" min="${DPI_MIN}" max="${DPI_MAX}" step="50" value="${st.y}" aria-label="Stage ${i + 1} Y DPI">` : ''}
      </div>
      <input type="range" min="${DPI_MIN}" max="${DPI_MAX}" step="50" value="${st.x}" aria-label="Stage ${i + 1} DPI slider">`;
    const num = card.querySelector<HTMLInputElement>('[data-axis=x]')!;
    const range = card.querySelector<HTMLInputElement>('input[type=range]')!;
    const setX = (v: number) => { st.x = v; if (!split) st.y = v; };
    num.addEventListener('input', () => { setX(Number(num.value)); range.value = num.value; renderStageDots(); });
    range.addEventListener('input', () => { setX(Number(range.value)); num.value = range.value; renderStageDots(); });
    card.querySelector<HTMLInputElement>('[data-axis=y]')?.addEventListener('input', (e) => { st.y = Number((e.target as HTMLInputElement).value); });
    card.querySelector('.stage-pick')!.addEventListener('click', () => { stages.active = i + 1; renderStages(); });
    host.appendChild(card);
  });
  ($('#stage-add') as HTMLButtonElement).disabled = stages.stages.length >= 5;
  ($('#stage-remove') as HTMLButtonElement).disabled = stages.stages.length <= 1;
  renderStageDots();
}

function renderStageDots() {
  $('#stage-dots').innerHTML = stages.stages.map((s, i) =>
    `<span class="sdot${stages.active === i + 1 ? ' on' : ''}" style="--stage:${STAGE_COLORS[i]}" title="Stage ${i + 1}: ${s.x}"></span>`).join('');
}

function renderPolling(hz: PollingRate | null) {
  $$('#poll button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.hz) === hz)));
}

function sleepLabel(s: number) { return s % 60 === 0 ? `${s / 60} min` : `${s} s`; }

// ------------------------------------------------------------------ lighting

interface ZoneState { effect: 'static' | 'spectrum' | 'other'; color: Rgb; bright: number }
const zones = new Map<Led, { device: ZoneState | null; draft: ZoneState }>();
let zoneSel: Led = Led.Wheel;
const SWATCHES: Rgb[] = [[255, 255, 255], [255, 40, 40], [255, 140, 0], [255, 220, 0], [40, 255, 90], [0, 220, 255], [60, 90, 255], [190, 60, 255], [255, 60, 170]];

const rgbToHex = (c: Rgb) => '#' + c.map((x) => x.toString(16).padStart(2, '0')).join('');
const hexToRgb = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
const pct = (b: number) => `${Math.round((b / 255) * 100)}%`;
const sameZone = (a: ZoneState | null, b: ZoneState) =>
  !!a && a.bright === b.bright && (a.bright === 0 || // two unlit zones look the same whatever their effect
    (a.effect === b.effect && (a.effect !== 'static' || rgbToHex(a.color) === rgbToHex(b.color))));

function toLook(z: ZoneState | undefined): ZoneLook {
  return z ? { color: rgbToHex(z.color), spectrum: z.effect !== 'static', level: z.bright / 255 } : { color: '#000', spectrum: false, level: 0 };
}

function buildLighting() {
  $('#zone-tabs').innerHTML = LEDS.map(({ led, name }) => `<button data-led="${led}">${name}</button>`).join('');
  $$('#zone-tabs button').forEach((b) => b.addEventListener('click', () => { zoneSel = Number(b.dataset.led) as Led; renderLighting(); }));
  $('#swatches').innerHTML = SWATCHES.map((c) => `<button class="swatch" data-rgb="${rgbToHex(c)}" style="--c:${rgbToHex(c)}" aria-label="Color ${rgbToHex(c)}"></button>`).join('')
    + `<label class="swatch custom" title="Custom color"><input type="color" id="custom-color"><span>+</span></label>`;
  $$('#swatches [data-rgb]').forEach((b) => b.addEventListener('click', () => editDraft({ color: hexToRgb(b.dataset.rgb!), effect: 'static' })));
  ($('#custom-color') as HTMLInputElement).addEventListener('input', (e) => editDraft({ color: hexToRgb((e.target as HTMLInputElement).value), effect: 'static' }));
  $$('#effect-seg button').forEach((b) => b.addEventListener('click', () =>
    b.dataset.effect === 'off' ? editDraft({ bright: 0 }) : editDraft({ effect: b.dataset.effect as 'static' | 'spectrum' })));
  ($('#bright') as HTMLInputElement).addEventListener('input', (e) => editDraft({ bright: Number((e.target as HTMLInputElement).value) }));
  $('#zone-reset').addEventListener('click', () => {
    const z = zones.get(zoneSel);
    if (z?.device) { z.draft = { ...z.device }; renderLighting(); }
  });
  $('#zone-apply').addEventListener('click', () => applyZone(zoneSel));
  $('#lights-all-off').addEventListener('click', allLightsOff);
}

function editDraft(patch: Partial<ZoneState>) {
  const z = zones.get(zoneSel);
  if (!z) return;
  z.draft = { ...z.draft, ...patch };
  if (viewOnly()) z.draft.bright = z.device?.bright ?? z.draft.bright; // Bluetooth, profiles 2–5: colour only, brightness locked
  else if ((patch.color || patch.effect) && z.draft.bright === 0) z.draft.bright = 255; // picking a look for an unlit zone turns it on
  renderLighting();
}

function renderLighting() {
  const colourOnly = viewOnly();
  // Colour-only (brightness locked): preview the colour even if the stored brightness is 0.
  const look = (led: Led) => { const d = zones.get(led)?.draft; return toLook(d && colourOnly && d.bright === 0 ? { ...d, bright: 255 } : d); };
  $('#light-art').innerHTML = mouseSvg({ zones: { wheel: look(Led.Wheel), logo: look(Led.Logo), under: look(Led.Underglow) } });
  $$('#zone-tabs button').forEach((b) => {
    const z = zones.get(Number(b.dataset.led) as Led);
    b.setAttribute('aria-pressed', String(Number(b.dataset.led) === zoneSel));
    b.classList.toggle('dirty', !!z && !sameZone(z.device, z.draft));
  });
  const z = zones.get(zoneSel);
  const d = z?.draft;
  const off = !!d && d.bright === 0 && !colourOnly;
  $$('#effect-seg button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.effect === 'off' ? off : !off && d?.effect === b.dataset.effect));
    if (b.dataset.effect === 'off') (b as HTMLButtonElement).disabled = colourOnly;
  });
  ($('#bright') as HTMLInputElement).disabled = colourOnly;
  $('#color-block').classList.toggle('disabled', off || d?.effect !== 'static');
  $$('#swatches [data-rgb]').forEach((b) => b.setAttribute('aria-pressed', String(!!d && d.effect === 'static' && rgbToHex(d.color) === b.dataset.rgb)));
  ($('#bright') as HTMLInputElement).value = String(d?.bright ?? 0);
  $('#bright-out').textContent = !d ? '—' : d.bright === 0 ? 'Off' : pct(d.bright);
  const dirty = !!z && !sameZone(z.device, z.draft);
  // An effect this app can't write ("other") can still be turned off or dimmed.
  ($('#zone-apply') as HTMLButtonElement).disabled = !dirty || (d?.effect === 'other' && z?.device?.effect !== 'other');
  ($('#zone-reset') as HTMLButtonElement).disabled = !dirty;
}

function setZoneFromDevice(led: Led, effect: Effect | null, bright: number | null) {
  const prev = zones.get(led)?.draft;
  const st: ZoneState = {
    effect: effect?.kind === 'static' ? 'static' : effect?.kind === 'spectrum' ? 'spectrum' : 'other',
    color: effect?.kind === 'static' ? effect.color : prev?.color ?? [0, 220, 255],
    bright: bright ?? 0,
  };
  zones.set(led, { device: st, draft: { ...st } });
}

// ------------------------------------------------------------------ refresh (read everything)

async function refresh() {
  if (!dev) return;
  const [fw, batt, chg, low] = await Promise.all([
    soft(q(get.firmware(), 'firmware', parse.firmware)),
    soft(q(get.battery(), 'battery', parse.battery)),
    soft(q(get.charging(), 'charging', parse.charging)),
    soft(q(get.lowBattery(), 'low-battery', parse.lowBatteryRaw)),
  ]);
  // The dongle stays connected even when the mouse is off, asleep, or switched to Bluetooth; then nothing answers.
  // Battery is answered by the mouse itself, so a failed battery read means the mouse isn't reachable.
  const reachable = batt !== null;
  $('#devsub').textContent = DEMO ? 'Demo · simulated mouse' : reachable ? connectedLabel() : `${dev.cable ? 'Cable' : 'Dongle'} connected · mouse not responding`;
  if (!DEMO) $('#model').textContent = dev.name; // the app may have moved between dongle and cable
  setReachable(reachable);
  $('#fw').textContent = fw ?? '—';
  $('#batt-pct').textContent = batt === null ? '—' : `${batt}%`;
  $('#batt-big').textContent = batt === null ? '—' : `${batt}%`;
  $('#batt-fill').style.width = `${batt ?? 0}%`;
  $('#batt-bar').style.width = `${batt ?? 0}%`;
  $('#battery').classList.toggle('low', batt !== null && batt <= 15);
  $('#chg').textContent = chg === null ? '' : chg ? 'Charging' : 'On battery';
  $('#lowbatt').textContent = low === null ? '—' : `raw 0x${low.toString(16)} (≈${Math.round((low / 255) * 100)}%)`;

  if (!reachable) {
    // The dongle is there but the mouse isn't answering it: if the Mouse Control app sees the mouse over Bluetooth,
    // switch to that by itself instead of stopping at "not responding".
    if (!DEMO && dev.transport !== 'bluetooth' && (await bridgeStatus())?.connected) {
      log('!', 'mouse not answering the dongle; switching to Bluetooth');
      await dev.close();
      setConnected(null);
      await connectBluetooth(true);
    }
    return; // skip the rest: every read would just time out
  }
  renderPolling(await soft(q(get.polling(), 'polling', parse.polling)));

  const sl = await soft(q(get.sleepTimer(), 'sleep timer', parse.sleepTimer));
  if (sl !== null) {
    ($('#sleep') as HTMLInputElement).value = String(sl);
    $('#sleep-out').textContent = sleepLabel(sl);
  }

  await refreshProfiles();
}

/** Re-read the profile list and active profile, then everything stored per profile for `target`. */
async function refreshProfiles() {
  if (!dev) return;
  prof = await soft(readProfiles());
  if (prof && !prof.enabled.includes(target)) target = prof.active ?? prof.enabled[0] ?? 1;
  renderProfiles();
  await refreshTarget();
}

async function refreshTarget() {
  if (!dev) return;
  const p = target;
  $('#app').dataset.readonly = String(viewOnly());
  buttons.readOnly = viewOnly();
  renderProfileSwitch();
  const dpi = await soft(q(get.dpi(p), 'dpi', parse.dpi));
  ($('#dpi') as HTMLInputElement).value = dpi ? String(dpi.x) : '';
  $('#dpi-now').textContent = dpi ? (dpi.x === dpi.y ? `${dpi.x}` : `${dpi.x} × ${dpi.y}`) : '—';
  const st = await soft(q(get.dpiStages(p), 'dpi stages', parse.dpiStages));
  if (st) {
    stages = st;
    ($('#xy-split') as HTMLInputElement).checked = st.stages.some((s) => s.x !== s.y);
    renderStages();
  }

  const [mode, accel, reel] = await Promise.all([
    soft(q(get.scrollMode(p), 'scroll mode', parse.scrollMode)),
    soft(q(get.scrollAccel(p), 'scroll accel', parse.flag)),
    soft(q(get.smartReel(p), 'smart-reel', parse.flag)),
  ]);
  $('#scroll-mode').textContent = mode ?? '—';
  $('#scroll-accel').textContent = accel === null ? '—' : accel ? 'On' : 'Off';
  if (reel !== null) ($('#reel') as HTMLInputElement).checked = reel;

  for (const { led } of LEDS) {
    const eff = await soft(q(get.effect(led, p), `effect ${led}`, parse.effect));
    const br = await soft(q(get.brightness(led, p), `brightness ${led}`, parse.brightness));
    setZoneFromDevice(led, eff, br);
  }
  renderLighting();

  await buttons.load(p, prof?.active === p);
}

// ------------------------------------------------------------------ actions

async function applyDpi() {
  if (viewOnly()) { setStatus('dpi', 'bad', `Profile ${target} can't be changed over Bluetooth yet.`); return; }
  const v = Number(($('#dpi') as HTMLInputElement).value);
  let cmd: Command;
  try { cmd = set.dpi(v, v, target); } catch (e) { setStatus('dpi', 'bad', (e as Error).message); return; }
  const ok = await writeVerified('dpi', `DPI ${v}`, cmd, async () => {
    const r = await q(get.dpi(target), 'verify dpi', parse.dpi);
    return r.x === v && r.y === v;
  });
  if (ok) $('#dpi-now').textContent = String(v);
}

async function applyStages() {
  let cmd: Command;
  try { cmd = set.dpiStages(stages, target); } catch (e) { setStatus('dpi', 'bad', (e as Error).message); return; }
  const want = JSON.stringify(stages);
  const ok = await writeVerified('dpi', 'DPI stages', cmd, async () => {
    const r = await q(get.dpiStages(target), 'verify stages', parse.dpiStages);
    return JSON.stringify(r) === want;
  });
  if (ok) {
    const dpi = await soft(q(get.dpi(target), 'dpi', parse.dpi));
    if (dpi) { ($('#dpi') as HTMLInputElement).value = String(dpi.x); $('#dpi-now').textContent = String(dpi.x); }
    // Stage lists are how the active profile is detected, so re-check it.
    if (prof && prof.enabled.length > 1) { prof = await soft(readProfiles()); renderProfiles(); renderProfileSwitch(); }
  }
}

async function applyPolling(hz: PollingRate) {
  const ok = await writeVerified('poll', `polling ${hz} Hz`, set.polling(hz), async () => {
    await sleep(300); // let the wireless link settle
    return (await q(get.polling(), 'verify polling', parse.polling)) === hz;
  });
  renderPolling(await soft(q(get.polling(), 'polling', parse.polling)));
  return ok;
}

async function applySleep() {
  const s = Number(($('#sleep') as HTMLInputElement).value);
  await writeVerified('sleep', `sleep after ${sleepLabel(s)}`, set.sleepTimer(s), async () =>
    (await q(get.sleepTimer(), 'verify sleep', parse.sleepTimer)) === s);
}

async function applyReel(on: boolean) {
  const ok = await writeVerified('reel', `smart-reel ${on ? 'on' : 'off'}`, set.smartReel(on, target), async () =>
    (await q(get.smartReel(target), 'verify smart-reel', parse.flag)) === on);
  if (!ok) {
    const cur = await soft(q(get.smartReel(target), 'smart-reel', parse.flag));
    if (cur !== null) ($('#reel') as HTMLInputElement).checked = cur;
  }
}

async function applyZone(led: Led) {
  const z = zones.get(led);
  if (!z) return;
  const d = z.draft;
  const p = target;
  const name = LEDS.find((l) => l.led === led)!.name;
  // Over Bluetooth on profiles 2–5 only the effect is stored (a brightness write there is acknowledged but ignored).
  const colourOnly = viewOnly();
  // Turning a zone off only needs brightness 0; the effect stays, so turning it back on restores it.
  const effectChanged = (d.bright > 0 || colourOnly) && d.effect !== 'other' &&
    (z.device?.effect !== d.effect || (d.effect === 'static' && rgbToHex(z.device.color) !== rgbToHex(d.color)));
  let okEffect = true;
  if (effectChanged) {
    const effect: Effect = d.effect === 'static' ? { kind: 'static', color: d.color } : { kind: 'spectrum' };
    okEffect = await writeVerified('led', `${name} effect`, set.effect(led, effect, p), async () =>
      JSON.stringify(await q(get.effect(led, p), 'verify effect', parse.effect)) === JSON.stringify(effect));
  }
  if (colourOnly) {
    if (okEffect && effectChanged) setStatus('led', 'ok', `✓ ${name} colour saved to profile ${p}`);
    setZoneFromDevice(led, await soft(q(get.effect(led, p), 'effect', parse.effect)), await soft(q(get.brightness(led, p), 'brightness', parse.brightness)));
    if (!okEffect) zones.get(led)!.draft = { ...d };
    renderLighting();
    return;
  }
  const okBright = okEffect && await writeVerified('led', `${name} brightness`, set.brightness(led, d.bright, p), async () =>
    (await q(get.brightness(led, p), 'verify brightness', parse.brightness)) === d.bright);
  if (okBright) setStatus('led', 'ok', d.bright === 0 ? `✓ ${name} turned off` : `✓ ${name} saved`);
  setZoneFromDevice(led, await soft(q(get.effect(led, p), 'effect', parse.effect)), await soft(q(get.brightness(led, p), 'brightness', parse.brightness)));
  if (!okBright) zones.get(led)!.draft = { ...d };
  renderLighting();
}

async function allLightsOff() {
  if (viewOnly()) { setStatus('led', 'bad', `Profile ${target} can't be changed over Bluetooth yet.`); return; }
  const p = target;
  const lit = LEDS.filter(({ led }) => (zones.get(led)?.device?.bright ?? 0) > 0);
  if (!lit.length) { setStatus('led', 'ok', 'All lighting is already off'); return; }
  let failed = 0;
  for (const { led, name } of lit) {
    const ok = await writeVerified('led', `${name} off`, set.brightness(led, 0, p), async () =>
      (await q(get.brightness(led, p), 'verify brightness', parse.brightness)) === 0);
    if (!ok) failed++;
    setZoneFromDevice(led, await soft(q(get.effect(led, p), 'effect', parse.effect)), await soft(q(get.brightness(led, p), 'brightness', parse.brightness)));
  }
  if (!failed) setStatus('led', 'ok', `✓ All lighting turned off (profile ${p})`);
  renderLighting();
}

// ------------------------------------------------------------------ profiles

const PROFILE_COLORS: Record<number, string> = { 1: '#e5e7eb', 2: '#f43f5e', 3: '#22c55e', 4: '#3b82f6', 5: '#22d3ee' };

function renderProfileSwitch() {
  $('#prof-name').textContent = `Profile ${target}`;
  $('#prof-dot').style.background = PROFILE_COLORS[target];
  $('#prof-active').hidden = prof?.active !== target;
  const menu = $('#prof-menu');
  const enabled = prof?.enabled ?? [target];
  menu.innerHTML = `<div class="menu-title">Edit profile</div>` + enabled.map((p) => `
    <button role="menuitemradio" aria-checked="${p === target}" data-p="${p}">
      <span class="prof-dot" style="background:${PROFILE_COLORS[p]}"></span>Profile ${p}
      ${prof?.active === p ? '<span class="badge active">Active</span>' : ''}
    </button>`).join('') + `<hr><button role="menuitem" data-manage>Manage profiles…</button>`;
  menu.querySelectorAll<HTMLButtonElement>('[data-p]').forEach((b) => b.addEventListener('click', () => { closeMenu(); selectTarget(Number(b.dataset.p)); }));
  menu.querySelector('[data-manage]')!.addEventListener('click', () => { closeMenu(); showView('profiles'); });
}

function closeMenu() { $('#prof-menu').hidden = true; $('#prof-btn').setAttribute('aria-expanded', 'false'); }

function renderProfiles() {
  const host = $('#profiles');
  host.innerHTML = '';
  const enabled = prof?.enabled ?? [];
  for (const p of PROFILE_SLOTS) {
    const exists = enabled.includes(p);
    const isActive = prof?.active === p;
    const maybe = !isActive && prof?.active === null && prof.candidates.includes(p);
    const card = document.createElement('div');
    card.className = `prof-card${p === target && exists ? ' editing' : ''}${exists ? '' : ' empty'}`;
    card.style.setProperty('--pc', PROFILE_COLORS[p]);
    const delTitle = isActive ? 'Switch away from this profile first' : prof?.active === null ? 'Active profile unknown' : '';
    card.innerHTML = exists ? `
      <div class="prof-card-top"><span class="prof-dot big"></span>
        ${isActive ? '<span class="badge active">Active</span>' : maybe ? '<span class="badge">Maybe active</span>' : ''}</div>
      <div class="prof-card-name">Profile ${p}</div>
      <div class="muted small">${p === target ? 'Editing now' : '&nbsp;'}</div>
      <div class="prof-card-actions">
        ${p !== target ? '<button class="ghost small-btn" data-act="edit">Edit</button>' : ''}
        ${dev?.setActiveProfile && !isActive ? '<button class="ghost small-btn" data-act="activate">Make active</button>' : ''}
        ${p !== 1 ? `<button class="ghost small-btn danger" data-act="delete" ${isActive || prof?.active === null ? 'disabled' : ''} title="${delTitle}">Delete</button>` : ''}
      </div>` : `
      <div class="prof-card-top"><span class="prof-dot big"></span></div>
      <div class="prof-card-name">Profile ${p}</div>
      <div class="muted small">Empty slot</div>
      <div class="prof-card-actions"><button class="ghost small-btn" data-act="create">+ Copy profile ${target} here</button></div>`;
    card.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((b) => {
      b.disabled ||= profBusy;
      b.addEventListener('click', () => {
        if (b.dataset.act === 'edit') selectTarget(p);
        if (b.dataset.act === 'activate') activateProfile(p);
        if (b.dataset.act === 'create') createProfileFrom(target, p);
        if (b.dataset.act === 'delete') deleteProfileUi(p);
      });
    });
    host.appendChild(card);
  }
  let note = '';
  if (prof && prof.active === null) {
    note = prof.candidates.length > 1
      ? `Can't tell which profile is active: profiles ${prof.candidates.join(' and ')} have the same DPI stages. Give each profile different stages to fix this.`
      : `Can't tell which profile is active (no profile matches the mouse's current DPI stages).`;
  }
  $('#prof-note').textContent = note;
}

async function selectTarget(p: number) {
  if (profBusy) return;
  target = p;
  renderProfiles();
  await refreshTarget();
}

/** Switch the mouse to stored profile p (Bluetooth `03 02 00 00` + p, verified 2026-12-05), then re-read. */
async function activateProfile(p: number) {
  if (!dev?.setActiveProfile || profBusy) return;
  profBusy = true;
  renderProfiles();
  setStatus('prof', 'busy', `Switching to profile ${p}…`);
  try {
    await dev.setActiveProfile(p);
    prof = await soft(readProfiles());
    setStatus('prof', prof?.active === p ? 'ok' : 'bad', prof?.active === p ? `✓ Profile ${p} is active.` : `The mouse didn't confirm the switch to profile ${p}.`);
  } catch (e) {
    setStatus('prof', 'bad', `Couldn't switch: ${(e as Error).message}`);
  } finally {
    profBusy = false;
    renderProfiles();
    await refreshTarget();
  }
}

async function createProfileFrom(from: number, to: number) {
  if (!dev || profBusy) return;
  if (!(await ask({
    title: `Create profile ${to}?`,
    body: `It starts as a copy of profile ${from}: DPI stages, brightness and button mappings` +
      (DEMO || dev.transport === 'bluetooth' ? ', and lighting colours.' : '. Lighting colours can\u2019t be read from a saved profile over USB, so they start at the default; set them in Lighting afterwards.') +
      ' You can change it afterwards.',
    confirm: `Create profile ${to}`,
  }))) return;
  profBusy = true;
  renderProfiles();
  try {
    const r = await createCopy(send, from, to, (t) => setStatus('prof', 'busy', t), DEMO || dev.transport === 'bluetooth');
    const failed = r.steps.filter((s) => !s.ok);
    setStatus('prof', r.ok ? 'ok' : 'bad', r.ok
      ? `✓ Profile ${to} created as a copy of profile ${from}. Give it different DPI stages so the app can tell it apart when it's active.`
      : `Profile ${to} created, but ${failed.length} step(s) didn't verify: ${failed.map((s) => s.label + (s.note ? ` (${s.note})` : '')).join('; ')}`);
    target = to;
  } catch (e) {
    setStatus('prof', 'bad', `✗ ${(e as Error).message}`);
  } finally {
    profBusy = false;
    await refreshProfiles();
  }
}

async function deleteProfileUi(p: number) {
  if (!dev || profBusy) return;
  if (!(await ask({
    title: `Delete profile ${p}?`,
    body: 'Its DPI stages, lighting and button mappings are erased from the mouse. This can\u2019t be undone.',
    confirm: `Delete profile ${p}`,
    danger: true,
  }))) return;
  profBusy = true;
  renderProfiles();
  setStatus('prof', 'busy', `Deleting profile ${p}…`);
  try {
    const ok = await remove(send, p);
    setStatus('prof', ok ? 'ok' : 'bad', ok ? `✓ Profile ${p} deleted` : `✗ Profile ${p} is still listed after delete`);
  } catch (e) {
    setStatus('prof', 'bad', `✗ ${(e as Error).message}`);
  } finally {
    profBusy = false;
    await refreshProfiles();
  }
}

/** Reads every stored profile and downloads them as one JSON file. Reads only. */
async function exportProfiles() {
  if (!dev || profBusy) return;
  profBusy = true;
  renderProfiles();
  try {
    // Over USB the effect read returns the live colour instead of the profile's saved one, so colours are left out.
    const colours = DEMO || dev.transport === 'bluetooth';
    const b = await exportAll(send, dev.name, prof?.active ?? null, (t) => setStatus('prof', 'busy', t), colours);
    const url = URL.createObjectURL(new Blob([JSON.stringify(b, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `mouse-profiles-${b.exported.slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    const n = Object.keys(b.profiles).length;
    setStatus('prof', 'ok', `✓ Exported ${n} profile${n === 1 ? '' : 's'} to ${a.download}` +
      (colours ? '' : '. Lighting colours aren\u2019t included over USB (connect over Bluetooth to back them up).'));
  } catch (e) {
    setStatus('prof', 'bad', `✗ Export failed: ${(e as Error).message}`);
  } finally {
    profBusy = false;
    renderProfiles();
  }
}

async function importProfiles(file: File) {
  if (!dev || profBusy) return;
  let b;
  try { b = parseBackup(await file.text()); }
  catch (e) { setStatus('prof', 'bad', `✗ Can't use ${file.name}: ${(e as Error).message}`); return; }
  const ble = dev.transport === 'bluetooth';
  const plan = planImport(b, prof?.enabled ?? [1], !ble);
  const items = [
    ...plan.overwrite.map((p) => `Profile ${p}: update (only settings that differ are written)`),
    ...plan.create.map((p) => `Profile ${p}: create`),
    ...plan.skip.map((s) => `Profile ${s.p}: skipped, ${s.why}`),
    ...plan.untouched.map((p) => `Profile ${p}: not in the file, left as it is`),
  ];
  if (!plan.overwrite.length && !plan.create.length) {
    await ask({ title: 'Nothing to import', items, confirm: 'OK', cancel: 'Close' });
    return;
  }
  const when = b.exported ? new Date(b.exported).toLocaleString() : 'an unknown date';
  if (!(await ask({
    title: `Import profiles from ${file.name}?`,
    body: `Exported ${when}${b.device ? ` from ${b.device}` : ''}.` + (ble
      ? ' Over Bluetooth, brightness and buttons on profiles 2–5 can\u2019t be written, so those are skipped.' : ''),
    items,
    confirm: 'Import',
  }))) return;
  profBusy = true;
  renderProfiles();
  try {
    const r = await importAll(send, b, plan, (t) => setStatus('prof', 'busy', t));
    const failed = r.steps.filter((s) => !s.ok), skipped = r.steps.filter((s) => s.skipped), written = r.steps.filter((s) => s.ok && !s.skipped);
    setStatus('prof', r.ok ? 'ok' : 'bad', r.ok
      ? `✓ Import done: ${written.length ? `${written.length} setting${written.length === 1 ? '' : 's'} written` : 'everything already matched'}` +
        (skipped.length ? `; skipped: ${skipped.map((s) => s.label).join(', ')}` : '')
      : `Import finished, but ${failed.length} step(s) didn't verify: ${failed.map((s) => s.label + (s.note ? ` (${s.note})` : '')).join('; ')}`);
  } catch (e) {
    setStatus('prof', 'bad', `✗ Import stopped: ${(e as Error).message}`);
  } finally {
    profBusy = false;
    await refreshProfiles();
  }
}

// ------------------------------------------------------------------ connection

function setConnected(d: Dev | null) {
  dev = d;
  $('#app').dataset.connected = String(!!d);
  $('#app').dataset.transport = d?.transport ?? 'usb';
  buttons.bluetooth = d?.transport === 'bluetooth';
  $('#welcome').hidden = !!d;
  $('#asleep').hidden = true;
  $('#app').dataset.reachable = 'true';
  ($('#refresh') as HTMLButtonElement).disabled = !d;
  ($('#prof-btn') as HTMLButtonElement).disabled = !d;
  $('#connect').textContent = d ? (DEMO ? 'Exit demo' : 'Disconnect') : 'Connect';
  $('#devname').textContent = d ? 'Basilisk V3 Pro' : 'Mouse Control';
  $('#devsub').textContent = d ? (DEMO ? 'Demo · simulated mouse' : connectedLabel()) : 'Not connected';
  $('#model').textContent = d ? d.name : '—';
  if (d && !d.tested) banner(`${d.name} has not been tested with this app. Reads should work, but treat writes with care.`);
  else banner(null);
  if (d) showView(location.hash.slice(1));
  else $$('section.view').forEach((s) => { s.hidden = true; });
}

function connectedLabel() { return dev?.transport === 'bluetooth' ? 'Connected · Bluetooth' : dev?.cable ? 'Connected · USB cable' : 'Connected · wireless'; }

/** Connect over Bluetooth through the Mouse Control app's bridge. Returns false (with a banner) when that isn't possible. */
async function connectBluetooth(quiet = false): Promise<boolean> {
  let st = await bridgeStatus();
  // The bridge attaches to the mouse on first use; give it a moment.
  if (st && !st.connected && (st.bluetooth === 'on' || st.bluetooth === 'starting')) { await sleep(1500); st = (await bridgeStatus()) ?? st; }
  if (quiet && !st?.connected) return false;
  if (!st) {
    banner('Your mouse is on Bluetooth. Bluetooth settings go through the Mouse Control app: open it (it opens this page), ' +
      'then click Connect again. Or connect the mouse with its USB cable, or plug in the HyperSpeed dongle and set the switch under the mouse to HyperSpeed.');
    return false;
  }
  if (st.bluetooth !== 'on') {
    banner(st.bluetooth === 'not allowed'
      ? 'Mouse Control isn\u2019t allowed to use Bluetooth. Turn it on in System Settings \u2192 Privacy & Security \u2192 Bluetooth, then try again.'
      : `Bluetooth is ${st.bluetooth}. Turn it on, then try again.`);
    return false;
  }
  if (!st.connected) {
    banner('The Mouse Control app can\u2019t see the mouse over Bluetooth. Check it\u2019s paired and connected in System Settings \u2192 Bluetooth.');
    return false;
  }
  setConnected(bleDevice(bridgeExchange, log, 'Basilisk V3 Pro'));
  banner('Connected over Bluetooth. You can change DPI stages, sleep, lighting and button mappings; a few settings need the HyperSpeed dongle or the USB cable.');
  await refresh();
  return true;
}

/**
 * No WebHID here (the Mouse Control app's own window, Safari, Firefox): use USB (cable or dongle) through the app if the mouse
 * answers there, else Bluetooth through the app. `prompt` lets macOS ask for Input Monitoring (only after a click).
 */
async function connectViaApp(prompt: boolean): Promise<boolean> {
  const st = await hidBridgeStatus(prompt);
  if (!st) return connectBluetooth(!prompt); // app not running: the Bluetooth path explains what to do
  if (st.found && st.battery != null) {
    setConnected(hidBridgeDevice(log, 'Basilisk V3 Pro', st.connection));
    await refresh();
    return true;
  }
  if (await connectBluetooth(true)) return true;
  if (st.found) { // dongle there but the mouse isn't answering it (asleep / off): show that, with its retry
    setConnected(hidBridgeDevice(log, 'Basilisk V3 Pro', st.connection));
    await refresh();
    return true;
  }
  banner(st.access !== 'granted'
    ? 'To use the HyperSpeed dongle or the USB cable, Mouse Control needs Input Monitoring: System Settings \u2192 Privacy & Security \u2192 ' +
      'Input Monitoring \u2192 turn on Mouse Control, then quit and reopen it. Over Bluetooth it works without that.'
    : 'No mouse found. Connect the mouse with its USB cable, plug in the HyperSpeed dongle and set the switch under the mouse to HyperSpeed, or connect it over Bluetooth.');
  return false;
}

async function connect() {
  if (DEMO) { location.href = location.pathname; return; }
  if (dev) {
    await dev.close();
    setConnected(null);
    return;
  }
  if (!('hid' in navigator)) { await connectViaApp(true); return; }
  try {
    const d = await RazerDevice.request(log);
    if (!d) {
      // Nothing usable picked: if the Mouse Control app sees the mouse over Bluetooth, use that instead.
      if (!(await connectBluetooth(true))) banner('No supported Razer mouse control interface was selected.');
      return;
    }
    setConnected(d);
    await refresh();
  } catch (e) {
    if ((e as DOMException).name === 'NotFoundError') return; // chooser cancelled
    if (e instanceof BluetoothOnlyError) { await connectBluetooth(); return; }
    banner(`Could not connect: ${e instanceof RazerError ? e.message : (e as Error).message}`);
  }
}

function demoDevice(): Dev {
  const sim = createSim({ delayMs: 4 });
  return {
    name: 'Basilisk V3 Pro (demo)', tested: true,
    async send(cmd, label) { const r = await sim.send(cmd, label); log('<', `${label} (demo)`); return r; },
    async close() { /* nothing to close */ },
  };
}

function wire() {
  $('#connect').addEventListener('click', connect);
  $('#welcome-connect').addEventListener('click', connect);
  $('#asleep-bt').addEventListener('click', async () => {
    if (dev) { await dev.close(); setConnected(null); }
    await connectBluetooth();
  });
  $('#asleep-retry').addEventListener('click', async (e) => {
    const b = e.currentTarget as HTMLButtonElement;
    b.disabled = true; b.textContent = 'Checking…';
    try { await refresh(); } finally { b.disabled = false; b.textContent = 'Try again'; }
  });
  $('#refresh').addEventListener('click', () => refresh());
  $$('.sidenav [data-view]').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view!)));
  window.addEventListener('hashchange', () => { if (dev) showView(location.hash.slice(1)); });

  $('#prof-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    const m = $('#prof-menu');
    m.hidden = !m.hidden || !dev;
    $('#prof-btn').setAttribute('aria-expanded', String(!m.hidden));
  });
  document.addEventListener('click', (e) => { if (!$('#profile-switch').contains(e.target as Node)) closeMenu(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
  $('#prof-export').addEventListener('click', exportProfiles);
  $('#prof-import').addEventListener('click', () => { if (dev && !profBusy) ($('#prof-file') as HTMLInputElement).click(); });
  $('#prof-file').addEventListener('change', (e) => {
    const inp = e.target as HTMLInputElement;
    const f = inp.files?.[0];
    inp.value = '';
    if (f) importProfiles(f);
  });
  $('#prof-detect').addEventListener('click', async () => {
    if (profBusy) return;
    setStatus('prof', '', '');
    await refreshProfiles();
  });

  $('[data-apply=dpi]').addEventListener('click', applyDpi);
  $('[data-apply=stages]').addEventListener('click', applyStages);
  ($('#xy-split') as HTMLInputElement).addEventListener('change', (e) => {
    if (!(e.target as HTMLInputElement).checked) stages.stages.forEach((s) => { s.y = s.x; });
    renderStages();
  });
  $('#stage-add').addEventListener('click', () => {
    if (stages.stages.length >= 5) return;
    const last = stages.stages[stages.stages.length - 1] ?? { x: 800, y: 800 };
    stages.stages.push({ x: Math.min(last.x + 400, DPI_MAX), y: Math.min(last.y + 400, DPI_MAX) });
    renderStages();
  });
  $('#stage-remove').addEventListener('click', () => {
    if (stages.stages.length <= 1) return;
    stages.stages.pop();
    stages.active = Math.min(stages.active, stages.stages.length);
    renderStages();
  });
  $$('#poll button').forEach((b) => b.addEventListener('click', () => applyPolling(Number(b.dataset.hz) as PollingRate)));
  const sleepIn = $('#sleep') as HTMLInputElement;
  sleepIn.addEventListener('input', () => { $('#sleep-out').textContent = sleepLabel(Number(sleepIn.value)); });
  $('[data-apply=sleep]').addEventListener('click', applySleep);
  ($('#reel') as HTMLInputElement).addEventListener('change', (e) => applyReel((e.target as HTMLInputElement).checked));
  buildLighting();
  $('#welcome-art').innerHTML = mouseSvg();
  $('#asleep-art').innerHTML = mouseSvg();

  if ('hid' in navigator) {
    navigator.hid.addEventListener('disconnect', (e) => {
      if (dev && e.device === dev.hid) { setConnected(null); banner('Mouse disconnected.'); }
    });
  }
}

async function init() {
  wire();
  setConnected(null);
  if (DEMO) {
    setConnected(demoDevice());
    await refresh();
    return;
  }
  if (!('hid' in navigator)) { await connectViaApp(false); return; }
  try {
    const d = await RazerDevice.reconnect(log);
    if (d) { setConnected(d); await refresh(); return; }
  } catch (e) { console.warn('auto-reconnect failed', e); }
  // No dongle remembered: connect over Bluetooth straight away if the Mouse Control app sees the mouse.
  await connectBluetooth(true);
}

init();
