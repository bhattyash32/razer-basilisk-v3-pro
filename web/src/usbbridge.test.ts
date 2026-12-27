// Dongle-through-the-app transport, against a fake app. Run: npm test
import assert from 'node:assert/strict';
import { get, set, parse, Status } from './protocol.ts';
import { RazerError } from './device.ts';

const calls: unknown[] = [];
let reply: (body: { cls: number; id: number; size: number; args: string }) => { status: number; json: unknown };
(globalThis as { fetch: unknown }).fetch = async (_url: string, init: { body: string }) => {
  const body = JSON.parse(init.body);
  calls.push(body);
  const r = reply(body);
  return { ok: r.status === 200, status: r.status, json: async () => r.json };
};
(globalThis as { location: unknown }).location = { port: '47811' };
const { hidBridgeDevice } = await import('./usbbridge.ts');
const d = hidBridgeDevice(() => {}, 'Basilisk V3 Pro');

reply = () => ({ status: 200, json: { args: '00d9' } });
assert.equal(parse.battery(await d.send(get.battery(), 'battery')), 85);
assert.deepEqual(calls.pop(), { cls: 0x07, id: 0x80, size: 2, args: '' });
console.log('ok   read goes to the app as cls/id/size/args');

reply = () => ({ status: 200, json: { args: '' } });
await d.send(set.brightness(0x01, 40, 2), 'SET brightness');
assert.deepEqual(calls.pop(), { cls: 0x0f, id: 0x04, size: 3, args: '020128' });
console.log('ok   write args sent as hex');

for (const [status, json, want] of [
  [403, { error: 'refused: x' }, Status.NotSupported],
  [503, { error: 'mouse not responding', busy: true }, Status.Busy],
  [502, { error: 'mouse replied with status 5', status: 5 }, 5],
] as const) {
  reply = () => ({ status, json });
  await assert.rejects(d.send(get.dpi(1), 'dpi'), (e) => e instanceof RazerError && e.status === want);
}
console.log('ok   refused / asleep / mouse status → matching RazerError');

// The app moves between dongle and cable by itself; the page follows what the replies say.
assert.equal(d.name, 'Basilisk V3 Pro (HyperSpeed)');
reply = () => ({ status: 200, json: { args: '', connection: 'USB cable' } });
await d.send(get.battery(), 'battery');
assert.equal(d.cable, true);
assert.equal(d.name, 'Basilisk V3 Pro (USB cable)');
reply = () => ({ status: 200, json: { args: '', connection: 'Dongle' } });
await d.send(get.battery(), 'battery');
assert.equal(d.cable, false);
console.log('ok   label follows dongle / cable');

// Commands go one at a time, in order.
const order: number[] = [];
reply = (b) => { order.push(b.id); return { status: 200, json: { args: '' } }; };
await Promise.all([d.send(get.dpi(1), 'a'), d.send(get.battery(), 'b'), d.send(get.firmware(), 'c')]);
assert.deepEqual(order, [0x85, 0x80, 0x81]);
console.log('ok   commands serialized in order');
