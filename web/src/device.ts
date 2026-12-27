// WebHID transport for the Razer 90-byte control report.
// All transactions are serialized: the device handles one command at a time.
import { build, hex, Status, STATUS_NAMES, REPORT_LEN, type Command } from './protocol.ts';

export const RAZER_VID = 0x1532;
export const SUPPORTED: { pid: number; name: string; tested: boolean }[] = [
  { pid: 0x00ab, name: 'Basilisk V3 Pro (HyperSpeed dongle)', tested: true },
  { pid: 0x00aa, name: 'Basilisk V3 Pro (USB cable)', tested: true },
];

/** With the cable in, the mouse answers there and the dongle doesn't reach it. */
const CABLE_PID = 0x00aa;

/** The same mouse over Bluetooth. It exposes no control report there (checked 2026-12-05), so it can't be configured;
 *  it is only offered in the picker so we can say so instead of silently failing. */
export const BLUETOOTH = { vendorId: 0x068e, productId: 0x00ac };
export const isBluetooth = (d: HIDDevice) => d.vendorId === BLUETOOTH.vendorId && d.productId === BLUETOOTH.productId;

/** Thrown by RazerDevice.request when the only mouse picked is the Bluetooth connection. */
export class BluetoothOnlyError extends Error {
  constructor() { super('The mouse is connected over Bluetooth, where its settings cannot be changed.'); }
}

export type LogFn = (dir: '>' | '<' | '!', text: string) => void;

export class RazerError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) { super(message); this.status = status; }
}

function isControlInterface(d: HIDDevice): boolean {
  return d.vendorId === RAZER_VID && d.collections.some((c) =>
    c.usagePage === 0x01 && c.usage === 0x02 && (c.featureReports ?? []).some((f) => f.reportId === 0));
}

export class RazerDevice {
  private queue: Promise<unknown> = Promise.resolve();

  readonly hid: HIDDevice;
  private log: LogFn;
  private constructor(hid: HIDDevice, log: LogFn) { this.hid = hid; this.log = log; }

  get name() { return SUPPORTED.find((s) => s.pid === this.hid.productId)?.name ?? this.hid.productName; }
  get tested() { return SUPPORTED.find((s) => s.pid === this.hid.productId)?.tested ?? false; }

  get cable() { return this.hid.productId === CABLE_PID; }

  /** Ask the user to pick the mouse (needs a user gesture). */
  static async request(log: LogFn): Promise<RazerDevice | null> {
    const picked = await navigator.hid.requestDevice({
      filters: [...SUPPORTED.map((s) => ({ vendorId: RAZER_VID, productId: s.pid })), BLUETOOTH],
    });
    const all = [...picked, ...(await navigator.hid.getDevices())];
    const d = await RazerDevice.from(all, log);
    if (!d && picked.some(isBluetooth)) throw new BluetoothOnlyError();
    return d;
  }

  /** Reconnect to an already-permitted device without a prompt. */
  static async reconnect(log: LogFn): Promise<RazerDevice | null> {
    if (!('hid' in navigator)) return null;
    return RazerDevice.from(await navigator.hid.getDevices(), log);
  }

  private static async from(list: HIDDevice[], log: LogFn): Promise<RazerDevice | null> {
    const usable = list.filter(isControlInterface);
    const d = usable.find((x) => x.productId === CABLE_PID) ?? usable[0];
    if (!d) return null;
    if (!d.opened) await d.open();
    return new RazerDevice(d, log);
  }

  async close() { if (this.hid.opened) await this.hid.close(); }

  /** Send one command and return the reply args (bytes 8..87). Throws RazerError on failure. */
  send(cmd: Command, label: string): Promise<Uint8Array> {
    const run = () => this.transact(cmd, label);
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }

  private async transact(cmd: Command, label: string): Promise<Uint8Array> {
    const req = build(cmd);
    this.log('>', `${label}  ${hex(req.subarray(0, 8 + Math.max(cmd.args.length, 1)))} … crc ${req[88].toString(16).padStart(2, '0')}`);
    await this.hid.sendFeatureReport(0, req);
    for (let attempt = 1; attempt <= 10; attempt++) {
      await sleep(attempt === 1 ? 20 : 40);
      const dv = await this.hid.receiveFeatureReport(0);
      let res = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
      if (res.length === REPORT_LEN + 1) res = res.subarray(1);
      const status = res[0];
      if (status === Status.Busy || status === Status.New) continue;
      if (res[6] !== cmd.cls || res[7] !== cmd.id) {
        this.log('!', `${label}: reply is for ${res[6].toString(16)}/${res[7].toString(16)}`);
        throw new RazerError(`${label}: mismatched reply`, status);
      }
      if (status !== Status.Success) {
        this.log('!', `${label}: ${STATUS_NAMES[status] ?? status}`);
        throw new RazerError(`${label}: ${STATUS_NAMES[status] ?? 'status ' + status}`, status);
      }
      this.log('<', `${label}  ${hex(res.subarray(8, 8 + Math.max(cmd.size, 1)))}`);
      return res.slice(8, 88);
    }
    this.log('!', `${label}: device stayed busy`);
    throw new RazerError(`${label}: device stayed busy`, Status.Busy);
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
