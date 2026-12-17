// Export / import of all profiles against the simulated mouse. Run: npm test
import assert from 'node:assert/strict';
import { createSim, simProfile1 } from './sim.ts';
import { exportAll, parseBackup, planImport, importAll } from './backup.ts';
import { RazerError } from './device.ts';
import { Status, type Command } from './protocol.ts';

const quiet = () => {};

// Export reads only, and survives a JSON round trip.
const d = createSim();
const b = await exportAll(d.send, 'sim', 1, quiet);
assert.equal(d.sent.length, 0, 'export writes nothing');
assert.deepEqual(Object.keys(b.profiles), ['1']);
assert.deepEqual(b.profiles[1].stages, { active: 4, stages: [1800, 2500, 3000, 4000, 4500].map((v) => ({ x: v, y: v })) });
assert.equal(b.profiles[1].buttons.length, 26);
const file = JSON.stringify(b);
assert.deepEqual(parseBackup(file), b);
const noCol = await exportAll(d.send, 'sim', 1, quiet, false);
assert.ok(noCol.profiles[1].lighting.every((l) => l.effect === null && l.brightness !== null), 'dongle export: no colours');
assert.equal(d.sent.length, 0);
console.log('ok   export (and without colours)');

// Same mouse: import writes nothing.
let plan = planImport(parseBackup(file), [1], true);
assert.deepEqual(plan, { overwrite: [1], create: [], skip: [], untouched: [] });
let r = await importAll(d.send, parseBackup(file), plan, quiet);
assert.ok(r.ok);
assert.equal(d.sent.length, 0, 'nothing differs, nothing written');
console.log('ok   import onto identical mouse writes nothing');

// Changed mouse: import restores exactly the changed settings, verified.
d.stored[1].stages = [400, 800, 1600, 3200, 6400];
d.stored[1].led[0x04].br = 200;
d.stored[1].btn['52:0'] = [0x01, 0x01, 0x04, 0, 0, 0, 0];
r = await importAll(d.send, parseBackup(file), plan, quiet);
assert.ok(r.ok, JSON.stringify(r.steps));
assert.deepEqual(d.stored[1], simProfile1());
assert.deepEqual(d.sent, ['SET stages p1', 'SET brightness Logo p1', 'SET map p1 0x34 L0'].map((x) => x));
console.log('ok   import restores only what changed');

// A file with profile 3: created and filled; profile 2 on the mouse but not in the file is left alone.
d.sent.length = 0;
const b3 = parseBackup(file);
b3.profiles[3] = structuredClone(b3.profiles[1]);
b3.profiles[3].stages = { active: 1, stages: [{ x: 800, y: 800 }, { x: 1600, y: 1600 }] };
d.stored[2] = simProfile1(); d.stored[2].reel = 1;
const before2 = structuredClone(d.stored[2]);
plan = planImport(b3, [1, 2], true);
assert.deepEqual(plan, { overwrite: [1], create: [3], skip: [], untouched: [2] });
r = await importAll(d.send, b3, plan, quiet);
assert.ok(r.ok, JSON.stringify(r.steps.filter((s) => !s.ok)));
assert.deepEqual(d.stored[2], before2);
assert.deepEqual(d.stored[3].stages, [800, 1600]);
assert.ok(d.sent.every((l) => !/p[02]\b/.test(l)), 'never writes live or untouched profiles');
assert.ok(d.sent.every((l) => !/0x1 L0/.test(l)), 'never writes left click');
console.log('ok   import creates missing profiles, leaves others alone');

// Bluetooth-like: no create; writes the connection can't do are skipped before sending.
assert.deepEqual(planImport(b3, [1], false).skip.map((s) => s.p), [3]);
const ble = createSim();
ble.stored[2] = simProfile1();
const bleSend = (cmd: Command, label: string) => {
  const write = !(cmd.id & 0x80), p = cmd.args[0];
  if (write && p !== 1 && !(cmd.cls === 4 && cmd.id === 6) && !(cmd.cls === 0x0f && cmd.id === 2))
    return Promise.reject(new RazerError(`${label}: not available over Bluetooth`, Status.NotSupported));
  return ble.send(cmd, label);
};
const b2 = parseBackup(file);
b2.profiles[2] = structuredClone(b2.profiles[1]);
b2.profiles[2].lighting[0].brightness = 99;
b2.profiles[2].lighting[0].effect = { kind: 'static', color: [255, 0, 0] };
r = await importAll(bleSend, b2, planImport(b2, [1, 2], false), quiet);
assert.ok(r.ok);
assert.deepEqual(r.steps.filter((s) => s.skipped).map((s) => s.label), ['profile 2: Scroll wheel brightness'].map((x) => x.replace('Scroll wheel', b2.profiles[2].lighting[0].name)));
assert.deepEqual(ble.stored[2].led[0x01].eff.slice(0, 6), [0x01, 0, 0, 0x01, 0xff, 0x00]);
console.log('ok   Bluetooth limits are skipped, not sent');

// Bad files are refused with a reason.
for (const [txt, why] of [
  ['nope', /JSON/], ['{}', /not a Mouse Control/], [JSON.stringify({ ...b, version: 9 }), /version/],
  [JSON.stringify({ ...b, profiles: { 7: b.profiles[1] } }), /1–5/],
  [JSON.stringify({ ...b, profiles: { 1: { ...b.profiles[1], stages: { active: 1, stages: [{ x: 50, y: 50 }] } } } }), /range/],
  [JSON.stringify({ ...b, profiles: { 1: { ...b.profiles[1], buttons: [{ button: 0x99, layer: 0, fn: { cat: 1, len: 1, data: [1, 0, 0, 0, 0] } }] } } }), /unknown button/],
] as [string, RegExp][]) assert.throws(() => parseBackup(txt), why);
console.log('ok   bad files refused');
