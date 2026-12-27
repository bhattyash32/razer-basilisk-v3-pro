// Button remap editor. Model (confirmed 2026-12-05):
//   Try    = write profile 00 (live only, lost on power-off)
//   Save   = write the stored profile being edited (flash; also live when it is the active one)
//   Revert = write the original mapping (baseline) back to the stored profile
import {
  BUTTONS, Layer, FnCat, PROFILE_DIRECT, EDITABLE_CATS, MOUSE_BUTTONS, DPI_OPS, CONSUMER, MOD, HID_KEYS,
  getButton, setButton, parseButton, fn, fnEquals, describeFn, isLockout, keyLabel,
  type ButtonFn, type Command,
} from './protocol.ts';
import { mouseSvg, SPOTS, VIEW, COL } from './mouse.ts';
import { ask } from './dialog.ts';

type Send = (cmd: Command, label: string) => Promise<Uint8Array>;
type Slot = { saved: ButtonFn | null; live: ButtonFn | null };
const key = (layer: Layer, button: number) => `${layer}:${button}`;
const BASELINE_KEY = 'razer.v3pro.buttonBaseline.v1';

interface Baseline { takenAt: string; profile: number; slots: Record<string, ButtonFn> }

export class ButtonEditor {
  private slots = new Map<string, Slot>();
  private baseline: Baseline | null = null;
  private profile: number | null = null;
  /** True when the profile being edited is known to be the active one (Try and live sync need this). */
  private isActive = false;
  private layer: Layer = Layer.Normal;
  private editing: string | null = null;
  private busy = false;
  /** Over Bluetooth only Save to profile 1 is verified (both layers); no Try (live-only writes). */
  bluetooth = false;
  /** View only (over Bluetooth, button writes to profiles other than 1 aren't verified yet). */
  readOnly = false;

  /** `storagePrefix` keeps demo-mode baselines apart from the real mouse's. */
  constructor(private host: HTMLElement, private send: Send, private storagePrefix = '') {
    this.renderShell();
  }

  // ---------------------------------------------------------------- loading

  /** Load the mappings of stored profile `profile`. `isActive`: it is known to be the active profile. */
  async load(profile: number, isActive: boolean) {
    this.setNote('Reading button mappings…');
    this.profile = profile;
    this.isActive = isActive;
    this.slots.clear();
    this.lastStatus.clear();
    this.render(); // show the map with placeholders while reading

    for (const layer of [Layer.Normal, Layer.Hypershift]) {
      for (const b of BUTTONS) {
        const slot: Slot = { saved: null, live: null };
        if (this.profile !== null) slot.saved = await this.readFn(this.profile, b.id, layer);
        slot.live = await this.readFn(PROFILE_DIRECT, b.id, layer);
        this.slots.set(key(layer, b.id), slot);
      }
    }
    this.loadBaseline();
    this.setNote(this.readOnly ? `Over Bluetooth, profile ${profile} can be viewed but not changed yet. Use the HyperSpeed dongle or the USB cable to change it.` : isActive ? '' : `Profile ${profile} is not the active profile, so "Try" is off. Save stores changes in profile ${profile}; they take effect when you switch to it.`);
    this.render();
  }

  private async readFn(profile: number, button: number, layer: Layer): Promise<ButtonFn | null> {
    try {
      return parseButton(await this.send(getButton(profile, button, layer), `map p${profile} 0x${button.toString(16)} L${layer}`)).fn;
    } catch { return null; }
  }

  private loadBaseline() {
    let stored: Baseline | null = null;
    try { stored = JSON.parse(localStorage.getItem(this.baselineKey()) ?? 'null'); } catch { stored = null; }
    this.baseline = null;
    // An empty snapshot (taken while reads were failing) is useless: ignore it and take a real one.
    if (stored && stored.profile === this.profile && stored.slots && Object.keys(stored.slots).length > 0) { this.baseline = stored; return; }
    if (this.profile === null) return;
    const slots: Record<string, ButtonFn> = {};
    for (const [k, s] of this.slots) if (s.saved) slots[k] = s.saved;
    // Only record the "original" when every button was read; a partial one would make Restore incomplete.
    if (Object.keys(slots).length !== this.slots.size || this.slots.size === 0) return;
    this.baseline = { takenAt: new Date().toISOString(), profile: this.profile, slots };
    try { localStorage.setItem(this.baselineKey(), JSON.stringify(this.baseline)); } catch { /* private mode etc. */ }
  }

  /** Profile 1 keeps the original key so its existing baseline is reused. */
  private baselineKey() { return this.storagePrefix + (this.profile === 1 ? BASELINE_KEY : `${BASELINE_KEY}.p${this.profile}`); }

  // ---------------------------------------------------------------- writes (each verified by read-back)

  private async writeVerified(profile: number, button: number, layer: Layer, f: ButtonFn, label: string): Promise<boolean> {
    await this.send(setButton(profile, button, layer, f), `SET ${label}`);
    const back = await this.readFn(profile, button, layer);
    return !!back && fnEquals(back, f);
  }

  private async run(k: string, label: string, work: () => Promise<boolean>) {
    if (this.busy) return;
    this.busy = true;
    this.render();
    this.status(k, 'busy', `${label}…`);
    try {
      const ok = await work();
      await this.refreshSlot(k);
      this.status(k, ok ? 'ok' : 'bad', ok ? `✓ ${label}: verified` : `✗ ${label}: read-back did not match`);
    } catch (e) {
      this.status(k, 'bad', `✗ ${label}: ${e instanceof Error ? e.message : e}`);
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private async refreshSlot(k: string) {
    const [layer, button] = k.split(':').map(Number) as [Layer, number];
    const s = this.slots.get(k)!;
    if (this.profile !== null) s.saved = await this.readFn(this.profile, button, layer);
    s.live = await this.readFn(PROFILE_DIRECT, button, layer);
  }

  private tryFn(k: string, f: ButtonFn) {
    const [layer, button] = k.split(':').map(Number) as [Layer, number];
    return this.run(k, `Try ${describeFn(f)}`, () => this.writeVerified(PROFILE_DIRECT, button, layer, f, `try ${k}`));
  }

  private saveFn(k: string, f: ButtonFn) {
    const [layer, button] = k.split(':').map(Number) as [Layer, number];
    const p = this.profile;
    if (p === null) return;
    return this.run(k, `Save ${describeFn(f)}`, async () => {
      const ok = await this.writeVerified(p, button, layer, f, `save ${k}`);
      // Saving the active profile also updates the live layer; make sure it did. Never touch live for other profiles.
      if (this.isActive && !this.bluetooth) {
        const live = await this.readFn(PROFILE_DIRECT, button, layer);
        if (ok && live && !fnEquals(live, f)) await this.writeVerified(PROFILE_DIRECT, button, layer, f, `sync live ${k}`);
      }
      return ok;
    });
  }

  private discardTrial(k: string) {
    const s = this.slots.get(k)!;
    if (!s.saved) return;
    const saved = s.saved;
    const [layer, button] = k.split(':').map(Number) as [Layer, number];
    return this.run(k, 'Discard trial', () => this.writeVerified(PROFILE_DIRECT, button, layer, saved, `discard ${k}`));
  }

  private revert(k: string) {
    const orig = this.baseline?.slots[k];
    if (!orig) return;
    return this.saveFn(k, orig);
  }

  private async revertAll() {
    if (!this.baseline || this.profile === null || this.busy) return;
    const changed = [...this.slots.entries()].filter(([k, s]) => {
      const o = this.baseline!.slots[k];
      return o && ((s.saved && !fnEquals(s.saved, o)) || (s.live && !fnEquals(s.live, o)));
    });
    if (!changed.length) { this.setNote('Nothing to revert: every button matches the original mapping.'); return; }
    const names = changed.map(([k]) => {
      const [layer, id] = k.split(':').map(Number);
      return `${BUTTONS.find((b) => b.id === id)?.name ?? `Button 0x${id.toString(16)}`}${layer ? ' (Hypershift)' : ''}`;
    });
    if (!(await ask({
      title: `Restore ${changed.length} button${changed.length === 1 ? '' : 's'}?`,
      body: `These go back to the mapping saved on ${new Date(this.baseline.takenAt).toLocaleString()}:`,
      items: names,
      confirm: 'Restore',
    }))) return;
    for (const [k] of changed) await this.saveFn(k, this.baseline.slots[k]);
  }

  private downloadBackup() {
    const data = {
      device: 'Razer Basilisk V3 Pro',
      exportedAt: new Date().toISOString(),
      profile: this.profile,
      original: this.baseline,
      current: Object.fromEntries([...this.slots].map(([k, s]) => [k, s.saved])),
    };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    a.download = `button-mappings-${data.exportedAt.replace(/[:.]/g, '-')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---------------------------------------------------------------- rendering

  private renderShell() {
    this.host.innerHTML = `
      <div class="btn-view">
        <div class="map-col">
          <div class="map-head">
            <div class="seg" data-el="layers">
              <button data-layer="${Layer.Normal}">Standard</button>
              <button data-layer="${Layer.Hypershift}">Hypershift</button>
            </div>
            <span class="muted small" data-el="layerhint"></span>
          </div>
          <div class="map" data-el="map"></div>
        </div>
        <aside class="panel" data-el="panel"></aside>
      </div>
      <div class="view-foot">
        <p class="status" data-el="note"></p>
        <span class="spacer"></span>
        <button class="ghost small-btn" data-el="download">Download backup</button>
        <button class="ghost small-btn" data-el="revertall">Restore all to original</button>
      </div>`;
    this.host.querySelectorAll<HTMLButtonElement>('[data-layer]').forEach((b) =>
      b.addEventListener('click', () => { this.layer = Number(b.dataset.layer) as Layer; this.render(); }));
    this.el('download').addEventListener('click', () => this.downloadBackup());
    this.el('revertall').addEventListener('click', () => this.revertAll());
  }

  private el(name: string) { return this.host.querySelector<HTMLElement>(`[data-el="${name}"]`)!; }
  private setNote(t: string) { const n = this.el('note'); n.textContent = t; n.className = 'status'; }
  private status(k: string, kind: string, text: string) {
    const el = this.host.querySelector(`[data-status-slot="${k}"]`);
    if (el) { el.className = `status ${kind}`; el.textContent = text; }
    this.lastStatus.set(k, [kind, text]);
  }
  private lastStatus = new Map<string, [string, string]>();

  private select(id: number) { this.editing = this.editing === String(id) ? this.editing : String(id); this.render(); }

  render() {
    this.host.querySelectorAll<HTMLButtonElement>('[data-layer]').forEach((b) =>
      b.setAttribute('aria-pressed', String(Number(b.dataset.layer) === this.layer)));
    this.el('layerhint').textContent = this.layer === Layer.Hypershift
      ? 'Functions used while the Hypershift button is held'
      : '';
    (this.el('revertall') as HTMLButtonElement).disabled = this.busy || this.readOnly || !this.baseline || this.profile === null;

    const selected = this.editing === null ? null : Number(this.editing);
    const map = this.el('map');
    map.innerHTML = mouseSvg({ spots: { selected } });
    for (const sp of SPOTS) {
      const b = BUTTONS.find((x) => x.id === sp.id)!;
      const k = key(this.layer, sp.id);
      const s = this.slots.get(k);
      const orig = this.baseline?.slots[k];
      const trial = this.isActive && s?.saved && s.live && !fnEquals(s.saved, s.live);
      const modified = orig && s?.saved && !fnEquals(orig, s.saved);
      const c = document.createElement('button');
      c.className = `callout ${sp.side}${selected === sp.id ? ' sel' : ''}`;
      c.style.top = `${(sp.ly / VIEW.h) * 100}%`;
      if (sp.side === 'l') c.style.right = `${((VIEW.w - COL.l) / VIEW.w) * 100}%`;
      else c.style.left = `${(COL.r / VIEW.w) * 100}%`;
      c.innerHTML = `<span class="c-name">${b.name}${trial ? ' <i class="dot try" title="Trying"></i>' : modified ? ' <i class="dot mod" title="Changed from original"></i>' : ''}</span>
        <span class="c-fn">${escapeHtml(s?.saved ? describeFn(s.saved) : s ? '—' : '…')}</span>`;
      c.dataset.callout = String(sp.id);
      c.addEventListener('click', () => this.select(sp.id));
      c.addEventListener('mouseenter', () => hot(sp.id, true));
      c.addEventListener('mouseleave', () => hot(sp.id, false));
      c.addEventListener('focus', () => hot(sp.id, true));
      c.addEventListener('blur', () => hot(sp.id, false));
      map.appendChild(c);
    }
    // Hovering a callout lights up its button on the drawing, and vice versa.
    function hot(id: number, on: boolean) {
      map.querySelectorAll(`[data-part="${id}"], [data-lead="${id}"], [data-callout="${id}"]`).forEach((el) => el.classList.toggle('hot', on));
    }
    map.querySelectorAll<SVGElement>('[data-part]').forEach((part) => {
      const id = Number(part.dataset.part);
      part.addEventListener('click', () => this.select(id));
      part.addEventListener('mouseenter', () => hot(id, true));
      part.addEventListener('mouseleave', () => hot(id, false));
    });

    const panel = this.el('panel');
    panel.innerHTML = '';
    if (selected === null) {
      panel.innerHTML = `<div class="panel-empty"><div class="panel-empty-icon">⌖</div>
        <p>Select a button on the mouse to change what it does.</p></div>`;
      return;
    }
    const k = key(this.layer, selected);
    const s = this.slots.get(k);
    panel.appendChild(this.editorFor(k, selected, s));
  }

  private editorFor(k: string, button: number, s: Slot | undefined): HTMLElement {
    const ed = document.createElement('div');
    ed.className = 'btneditor';
    const b = BUTTONS.find((x) => x.id === button)!;
    const orig = this.baseline?.slots[k];
    const trial = this.isActive && s?.saved && s.live && !fnEquals(s.saved, s.live);
    const modified = orig && s?.saved && !fnEquals(orig, s.saved);
    const locked = this.layer === Layer.Normal && button === 0x01;
    const current = s?.live && trial ? s.live : s?.saved ?? fn.disabled();
    const editable = EDITABLE_CATS.includes(current.cat);
    const state = { cat: editable ? current.cat : FnCat.Key, f: editable ? current : fn.key(0, 0) };
    const cats: [number, string][] = [
      [FnCat.Mouse, 'Mouse'], [FnCat.Key, 'Keyboard'], [FnCat.Consumer, 'Media'], [FnCat.Dpi, 'DPI'],
      [FnCat.ScrollToggle, 'Scroll mode'], [FnCat.Hypershift, 'Hypershift'], [FnCat.Disabled, 'Disabled'],
    ];
    ed.innerHTML = `
      <div class="panel-head">
        <div class="eyebrow">${this.layer === Layer.Hypershift ? 'Hypershift' : 'Standard'} · profile ${this.profile}</div>
        <h3>${b.name}</h3>
        <div class="current">${escapeHtml(s?.saved ? describeFn(s.saved) : '—')}
          ${trial ? `<span class="badge try">trying: ${escapeHtml(describeFn(s!.live!))}</span>` : ''}
          ${modified ? `<span class="badge mod">changed</span>` : ''}</div>
      </div>
      ${locked ? `<p class="muted">Left click is locked so the mouse can't lose its primary click.</p>` : `
      ${editable ? '' : `<p class="muted small">The current function can't be edited here yet; choosing a new one replaces it. "Restore original" brings it back.</p>`}
      <div class="chips" role="radiogroup" aria-label="Function type">
        ${cats.map(([c, n]) => `<button class="chip" role="radio" data-cat="${c}">${n}</button>`).join('')}
      </div>
      <div data-k="detail" class="detail"></div>
      <div class="preview" data-k="preview"></div>
      <div class="panel-actions">
        <button class="ghost" data-k="try" ${this.isActive ? '' : 'title="Only for the active profile"'}>Try</button>
        <button data-k="save">Save</button>
      </div>`}
      <div class="panel-secondary">
        ${trial ? `<button class="link" data-act="discard">Discard trial</button>` : ''}
        ${modified ? `<button class="link" data-act="revert">Restore original</button>` : ''}
      </div>
      <p class="status" data-status-slot="${k}"></p>
      <p class="muted small hint">${this.readOnly ? `Over Bluetooth, profile ${this.profile} can be viewed but not changed yet. Use the HyperSpeed dongle or the USB cable to change it.` : this.bluetooth ? (this.isActive ? 'Over Bluetooth, Save changes the button right away.' : `Save stores it in profile ${this.profile} for when you switch to it.`) + ' Try needs the HyperSpeed dongle or the USB cable.' : this.isActive ? 'Try changes the mouse until it is turned off. Save stores it in the profile.' : `Profile ${this.profile} isn't active, so Try is off. Save stores the change for when you switch to it.`}</p>`;
    const last = this.lastStatus.get(k);
    if (last) { const st = ed.querySelector('[data-status-slot]')!; st.className = `status ${last[0]}`; st.textContent = last[1]; }
    ed.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((btn) => {
      btn.disabled = this.busy || (this.readOnly && btn.dataset.act === 'revert');
      btn.addEventListener('click', () => {
        if (btn.dataset.act === 'discard') this.discardTrial(k);
        if (btn.dataset.act === 'revert') this.revert(k);
      });
    });
    if (locked || !s) return ed;

    const detail = ed.querySelector<HTMLElement>('[data-k=detail]')!;
    const preview = ed.querySelector<HTMLElement>('[data-k=preview]')!;
    const tryBtn = ed.querySelector<HTMLButtonElement>('[data-k=try]')!;
    const saveBtn = ed.querySelector<HTMLButtonElement>('[data-k=save]')!;
    const chips = [...ed.querySelectorAll<HTMLButtonElement>('[data-cat]')];

    const update = () => {
      chips.forEach((c) => c.setAttribute('aria-checked', String(Number(c.dataset.cat) === state.cat)));
      const lock = isLockout(button, this.layer, state.f);
      const incomplete = state.f.cat === FnCat.Key && state.f.data[0] === 0 && state.f.data[1] === 0;
      const same = !!s.saved && fnEquals(state.f, s.saved) && !trial;
      preview.innerHTML = lock ? 'Not allowed: left click must stay left click'
        : incomplete ? '<span class="muted">Press a key to assign it</span>'
        : `<span class="muted">New function</span> <strong>${escapeHtml(describeFn(state.f))}</strong>`;
      tryBtn.disabled = this.busy || lock || incomplete || !this.isActive || this.bluetooth;
      saveBtn.disabled = this.busy || this.readOnly || lock || incomplete || same;
    };

    const options = (m: Record<number, string>, cur: number) =>
      Object.entries(m).map(([v, n]) => `<option value="${v}" ${Number(v) === cur ? 'selected' : ''}>${n}</option>`).join('');

    const renderDetail = () => {
      const c = state.cat;
      if (c === FnCat.Mouse) {
        if (state.f.cat !== c) state.f = fn.mouse(0x01);
        detail.innerHTML = `<label class="field"><span>Button</span><select data-d="v">${options(MOUSE_BUTTONS, state.f.data[0])}</select></label>`;
        detail.querySelector<HTMLSelectElement>('[data-d=v]')!.addEventListener('change', (e) => { state.f = fn.mouse(Number((e.target as HTMLSelectElement).value)); update(); });
      } else if (c === FnCat.Consumer) {
        if (state.f.cat !== c) state.f = fn.consumer(0xe9);
        const cur = (state.f.data[0] << 8) | state.f.data[1];
        detail.innerHTML = `<label class="field"><span>Media key</span><select data-d="v">${options(CONSUMER, cur)}</select></label>`;
        detail.querySelector<HTMLSelectElement>('[data-d=v]')!.addEventListener('change', (e) => { state.f = fn.consumer(Number((e.target as HTMLSelectElement).value)); update(); });
      } else if (c === FnCat.Dpi) {
        if (state.f.cat !== c) state.f = fn.dpi(0x06);
        detail.innerHTML = `<label class="field"><span>Action</span><select data-d="v">${options(DPI_OPS, state.f.data[0])}</select></label>`;
        detail.querySelector<HTMLSelectElement>('[data-d=v]')!.addEventListener('change', (e) => { state.f = fn.dpi(Number((e.target as HTMLSelectElement).value)); update(); });
      } else if (c === FnCat.Key) {
        if (state.f.cat !== c) state.f = fn.key(0, 0);
        detail.innerHTML = `
          <label class="field"><span>Key</span>
            <input data-d="cap" class="keycap" readonly placeholder="Click here, then press a key" value="${escapeHtml(state.f.data[1] || state.f.data[0] ? keyLabel(state.f.data[0], state.f.data[1]) : '')}">
          </label>
          <div class="mods">
            ${[['Ctrl', MOD.LCtrl], ['Option', MOD.LAlt], ['Shift', MOD.LShift], ['Cmd', MOD.LGui]].map(([n, bit]) =>
              `<label class="mod"><input type="checkbox" data-mod="${bit}" ${state.f.data[0] & (bit as number) ? 'checked' : ''}><span>${n}</span></label>`).join('')}
          </div>`;
        const cap = detail.querySelector<HTMLInputElement>('[data-d=cap]')!;
        const syncMods = () => detail.querySelectorAll<HTMLInputElement>('[data-mod]').forEach((cb) => { cb.checked = !!(state.f.data[0] & Number(cb.dataset.mod)); });
        cap.addEventListener('keydown', (e) => {
          e.preventDefault();
          const modBits: Record<string, number> = {
            ControlLeft: MOD.LCtrl, ShiftLeft: MOD.LShift, AltLeft: MOD.LAlt, MetaLeft: MOD.LGui,
            ControlRight: MOD.RCtrl, ShiftRight: MOD.RShift, AltRight: MOD.RAlt, MetaRight: MOD.RGui,
          };
          let mod = (e.ctrlKey ? MOD.LCtrl : 0) | (e.shiftKey ? MOD.LShift : 0) | (e.altKey ? MOD.LAlt : 0) | (e.metaKey ? MOD.LGui : 0);
          let usage = HID_KEYS[e.code] ?? 0;
          if (e.code in modBits) { mod |= modBits[e.code]; usage = 0; }
          if (!usage && !(e.code in modBits)) { cap.value = `Unsupported key (${e.code})`; return; }
          state.f = fn.key(mod, usage);
          cap.value = keyLabel(mod, usage);
          syncMods();
          update();
        });
        detail.querySelectorAll<HTMLInputElement>('[data-mod]').forEach((cb) => cb.addEventListener('change', () => {
          const bit = Number(cb.dataset.mod);
          const mod = cb.checked ? state.f.data[0] | bit : state.f.data[0] & ~bit;
          state.f = fn.key(mod, state.f.data[1]);
          cap.value = keyLabel(mod, state.f.data[1]);
          update();
        }));
      } else {
        state.f = c === FnCat.ScrollToggle ? fn.scrollToggle() : c === FnCat.Hypershift ? fn.hypershift() : fn.disabled();
        detail.innerHTML = '';
      }
      update();
    };

    chips.forEach((c) => c.addEventListener('click', () => { state.cat = Number(c.dataset.cat); renderDetail(); }));
    tryBtn.addEventListener('click', () => this.tryFn(k, state.f));
    saveBtn.addEventListener('click', () => this.saveFn(k, state.f));
    renderDetail();
    return ed;
  }
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}
