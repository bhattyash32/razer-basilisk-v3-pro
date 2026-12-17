// "Apps" view: per-app profile rules. The switching itself runs in the Mouse Control app (launcher/apps.swift),
// because a web page can't see which app is in front; this view only edits the rules through its local API.

import { BRIDGE } from './ble.ts';

interface App { bundleId: string; name: string }
interface Rule extends App { profile: number }
export interface AppsState {
  enabled: boolean;
  defaultProfile: number | null;
  rules: Rule[];
  front: App | null;
  recent: App[];
  lastApplied: number | null;
  message: string;
  connections: string[];
}

async function call(path: string, body: unknown = {}): Promise<AppsState> {
  const r = await fetch(`${BRIDGE}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? `error ${r.status}`);
  return j as AppsState;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const PROFILES = [1, 2, 3, 4, 5];
/** JSON with object keys sorted, so two replies with the same content compare equal (Swift's key order varies). */
const stable = (v: unknown): string => JSON.stringify(v, (_, x) =>
  x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x);

export class AppsView {
  private st: AppsState | null = null;
  private timer = 0;
  /** Profiles that exist on the mouse (set by the page after reading them). */
  enabledProfiles: number[] = [1];

  constructor(private host: HTMLElement) {}

  /** Start polling while the view is visible (the front app changes as you use the Mac). */
  async show() {
    await this.load();
    clearInterval(this.timer);
    this.timer = window.setInterval(() => { if (!this.host.closest('section')?.hidden) this.load(true); }, 2000);
  }

  private async load(quiet = false) {
    let next: AppsState;
    try { next = await call('/api/apps/state'); }
    catch {
      this.st = null;
      if (!quiet) this.renderUnavailable();
      return;
    }
    // Background polls redraw only when something changed, and never while a control here has focus.
    const same = stable(next) === stable(this.st);
    const busy = this.host.contains(document.activeElement) && document.activeElement !== document.body;
    this.st = next;
    if (quiet && (same || busy)) return;
    this.render();
  }

  private async save(patch: Partial<Pick<AppsState, 'enabled' | 'defaultProfile'>> & { rules?: Rule[] }) {
    try { this.st = await call('/api/apps/set', patch); this.render(); }
    catch (e) { this.setStatus('bad', `Couldn't save: ${(e as Error).message}`); }
  }

  private setStatus(kind: string, text: string) {
    const s = this.host.querySelector<HTMLElement>('[data-k=status]');
    if (s) { s.className = `status ${kind}`; s.textContent = text; }
  }

  private renderUnavailable() {
    this.host.innerHTML = `<div class="card"><h3>Needs the Mouse Control app</h3>
      <p class="muted small">Switching profiles by app runs in the Mouse Control app, because a web page can't see which app is in front.
      Open this page from Mouse Control (its menu-bar icon → Open Mouse Control).</p></div>`;
  }

  private profileSelect(cur: number | null, k: string, allowNone = false) {
    const opts = (allowNone ? [`<option value="" ${cur === null ? 'selected' : ''}>Don't change</option>`] : [])
      .concat(PROFILES.map((p) => {
        const missing = !this.enabledProfiles.includes(p);
        return `<option value="${p}" ${cur === p ? 'selected' : ''}>Profile ${p}${missing ? ' (not created)' : ''}</option>`;
      }));
    return `<select data-k="${k}">${opts.join('')}</select>`;
  }

  private render() {
    const s = this.st;
    if (!s) return this.renderUnavailable();
    const ruleIds = new Set(s.rules.map((r) => r.bundleId));
    const addable = [...(s.front ? [s.front] : []), ...s.recent].filter((a, i, all) =>
      !ruleIds.has(a.bundleId) && all.findIndex((b) => b.bundleId === a.bundleId) === i);
    const missingUsed = [...s.rules.map((r) => r.profile), ...(s.defaultProfile ? [s.defaultProfile] : [])]
      .filter((p) => !this.enabledProfiles.includes(p));

    this.host.innerHTML = `
      <div class="card">
        <div class="card-row">
          <label class="toggle"><input type="checkbox" data-k="enabled" ${s.enabled ? 'checked' : ''}><span></span>
            <div>Switch profile by app<div class="muted small">When an app comes to the front, the mouse switches to its profile.</div></div></label>
        </div>
        <dl class="kv small">
          <dt>In front now</dt><dd>${s.front ? esc(s.front.name) : '—'}</dd>
          <dt>Last switch</dt><dd>${esc(s.message || '—')}</dd>
          <dt>Connection</dt><dd>${s.connections.length ? esc(s.connections.join(', ')) : 'Mouse not reachable from the Mouse Control app'}</dd>
        </dl>
      </div>
      <div class="card">
        <h3>Apps</h3>
        ${s.rules.length ? `<ul class="app-rules">${s.rules.map((r, i) => `
          <li><span class="app-name">${esc(r.name)}<span class="muted small">${esc(r.bundleId)}</span></span>
            ${this.profileSelect(r.profile, `rule-${i}`)}
            <button class="ghost small-btn" data-remove="${i}" aria-label="Remove ${esc(r.name)}">Remove</button></li>`).join('')}</ul>`
          : '<p class="muted small">No apps yet. Bring an app to the front once, then add it here.</p>'}
        <div class="row">
          <select data-k="add" ${addable.length ? '' : 'disabled'}>
            ${addable.length ? addable.map((a) => `<option value="${esc(a.bundleId)}">${esc(a.name)}</option>`).join('') : '<option>No recent apps</option>'}
          </select>
          ${this.profileSelect(1, 'add-profile')}
          <button class="small-btn" data-k="add-btn" ${addable.length ? '' : 'disabled'}>Add</button>
        </div>
        <p class="muted small">Recent apps are the ones you've switched to since Mouse Control started.</p>
      </div>
      <div class="card">
        <h3>Every other app</h3>
        <div class="row">${this.profileSelect(s.defaultProfile, 'default', true)}</div>
      </div>
      ${missingUsed.length ? `<p class="status warn">Profile ${[...new Set(missingUsed)].join(', ')} doesn't exist on the mouse yet, so switching to it will fail. Create it on the Profiles page first.</p>` : ''}
      <p class="status" data-k="status"></p>`;

    const q = <T extends HTMLElement>(k: string) => this.host.querySelector<T>(`[data-k="${k}"]`)!;
    q<HTMLInputElement>('enabled').addEventListener('change', (e) => this.save({ enabled: (e.target as HTMLInputElement).checked }));
    q<HTMLSelectElement>('default').addEventListener('change', (e) => {
      const v = (e.target as HTMLSelectElement).value;
      this.save({ defaultProfile: v ? Number(v) : null });
    });
    s.rules.forEach((_, i) => q<HTMLSelectElement>(`rule-${i}`).addEventListener('change', (e) => {
      const rules = s.rules.map((x, j) => (j === i ? { ...x, profile: Number((e.target as HTMLSelectElement).value) } : x));
      this.save({ rules });
    }));
    this.host.querySelectorAll<HTMLButtonElement>('[data-remove]').forEach((b) => b.addEventListener('click', () =>
      this.save({ rules: s.rules.filter((_, j) => j !== Number(b.dataset.remove)) })));
    q<HTMLButtonElement>('add-btn').addEventListener('click', () => {
      const id = q<HTMLSelectElement>('add').value;
      const app = addable.find((a) => a.bundleId === id);
      if (!app) return;
      this.save({ rules: [...s.rules, { ...app, profile: Number(q<HTMLSelectElement>('add-profile').value) }] });
    });
  }
}
