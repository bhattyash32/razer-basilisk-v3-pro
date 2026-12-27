// USB (dongle or cable) through the Mouse Control app, for when the page has no WebHID (the app's own window uses Apple's web view,
// which doesn't have it; so do Safari and Firefox). The app sends the same 90-byte commands (launcher/hid.swift), with
// its own allowlist of the verified formats. Replies come back as the args bytes, like RazerDevice.send.
import { build, hex, Status, type Command } from './protocol.ts';
import { RazerError, type LogFn } from './device.ts';
import { BRIDGE } from './ble.ts';

export interface HidBridgeStatus { access: string; found: boolean; firmware?: string; battery?: number | null; connection?: string; error?: string }

/** null when the Mouse Control app isn't running. `request` shows macOS's Input Monitoring prompt if not yet allowed. */
export async function hidBridgeStatus(request = false): Promise<HidBridgeStatus | null> {
  try {
    const r = await fetch(`${BRIDGE}/api/hid/status`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request ? { request: true } : {}),
    });
    return r.ok ? ((await r.json()) as HidBridgeStatus) : null;
  } catch { return null; }
}

export function hidBridgeDevice(log: LogFn, name: string, connection = 'Dongle') {
  let queue: Promise<unknown> = Promise.resolve();

  async function transact(cmd: Command, label: string): Promise<Uint8Array> {
    const req = build(cmd);
    log('>', `${label}  ${hex(req.subarray(0, 8 + Math.max(cmd.args.length, 1)))} … crc ${req[88].toString(16).padStart(2, '0')}  (via app)`);
    let r: Response;
    try {
      r = await fetch(`${BRIDGE}/api/hid/exchange`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cls: cmd.cls, id: cmd.id, size: cmd.size, args: hex(new Uint8Array(cmd.args)).replace(/ /g, '') }),
      });
    } catch { throw new RazerError('Mouse Control app is not running'); }
    const j = await r.json() as { args?: string; connection?: string; error?: string; status?: number; busy?: boolean };
    if (!r.ok) {
      log('!', `${label}: ${j.error ?? r.status}`);
      const status = j.status ?? (j.busy ? Status.Busy : r.status === 403 ? Status.NotSupported : Status.Failure);
      throw new RazerError(`${label}: ${j.error ?? `app error ${r.status}`}`, status);
    }
    if (j.connection) connection = j.connection; // the cable was plugged in or out
    const args = new Uint8Array(80);
    args.set((j.args!.match(/../g) ?? []).map((h) => parseInt(h, 16)).slice(0, 80));
    log('<', `${label}  ${hex(args.subarray(0, Math.max(cmd.size, 1)))}`);
    return args;
  }

  return {
    get name() { return `${name} (${connection === 'USB cable' ? connection : 'HyperSpeed'})`; },
    get cable() { return connection === 'USB cable'; },
    tested: true,
    transport: 'usb' as const,
    /** One command at a time, in order (the mouse handles one transaction at a time). */
    send(cmd: Command, label: string): Promise<Uint8Array> {
      const run = () => transact(cmd, label);
      const p = queue.then(run, run);
      queue = p.catch(() => undefined);
      return p;
    },
    async close() { /* the app keeps the USB device */ },
  };
}
