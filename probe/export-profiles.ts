// Runs the web app's own export (web/src/backup.ts) against the real mouse over the dongle, through Mouse Control's
// /api/hid/exchange. READ-ONLY: any command whose id lacks bit 7 is refused here before it reaches the app.
// Usage (from web/): node --experimental-strip-types ../probe/export-profiles.ts [out.json]
import { writeFileSync } from 'node:fs';
import { exportAll } from '../web/src/backup.ts';
import { RazerError } from '../web/src/device.ts';
import type { Command } from '../web/src/protocol.ts';

const send = async (cmd: Command, label: string): Promise<Uint8Array> => {
  if (!(cmd.id & 0x80)) throw new Error(`refused non-read ${label}`);
  for (let attempt = 1; ; attempt++) {
    const r = await fetch('http://127.0.0.1:47811/api/hid/exchange', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:47811' },
      body: JSON.stringify({ cls: cmd.cls, id: cmd.id, size: cmd.size, args: Buffer.from(cmd.args).toString('hex') }),
    });
    const j = await r.json() as { args?: string; error?: string };
    if (r.ok) { const a = new Uint8Array(80); a.set(Buffer.from(j.args!, 'hex').subarray(0, 80)); return a; }
    if (attempt < 3 && /busy/.test(j.error ?? '')) { await new Promise((res) => setTimeout(res, 700)); continue; }
    throw new RazerError(`${label}: ${j.error}`);
  }
};

const b = await exportAll(send, 'Basilisk V3 Pro (HyperSpeed)', null, (t) => console.log(t), false); // dongle: colours left out (live colour echoed)
const out = process.argv[2] ?? `mouse-profiles-${b.exported.slice(0, 10)}.json`;
writeFileSync(out, JSON.stringify(b, null, 2));
console.log(`wrote ${out}`);
