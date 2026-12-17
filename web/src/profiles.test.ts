// Profile logic against a simulated mouse that behaves as observed on 2026-12-05 (probe/PHASE3.md).
// Run: npm test
import assert from 'node:assert/strict';
import { createSim, simProfile1 } from './sim.ts';
import { readState, createCopy, remove } from './profiles.ts';

const active = { n: 1 };
const d = createSim({ active });
const p1 = simProfile1();
assert.deepEqual(await readState(d.send), { enabled: [1], active: 1, candidates: [1] });

// Copy profile 1 into 2: every per-profile setting matches afterwards; profile 1 untouched; nothing written to profile 0.
const r = await createCopy(d.send, 1, 2, () => {});
assert.ok(r.ok, JSON.stringify(r.steps.filter((s) => !s.ok)));
assert.deepEqual(d.stored[2], p1);
assert.deepEqual(d.stored[1], p1);
assert.ok(d.sent.every((l) => !/p0\b/.test(l)), 'never writes the live layer');
assert.equal(d.sent.filter((l) => l.startsWith('SET map')).length, 14, 'only differing buttons are written');
console.log('ok   copy profile 1 → 2');

// Identical stages ⇒ active is ambiguous ⇒ delete is blocked.
let st = await readState(d.send);
assert.deepEqual(st, { enabled: [1, 2], active: null, candidates: [1, 2] });
await assert.rejects(remove(d.send, 2), /unknown/);

// Different stages ⇒ detectable.
d.stored[2].stages = [400, 800, 1600, 3200, 6400];
st = await readState(d.send);
assert.equal(st.active, 1);
active.n = 2; // bottom button pressed
assert.equal((await readState(d.send)).active, 2);
await assert.rejects(remove(d.send, 2), /active/);
await assert.rejects(remove(d.send, 1), /never/);
active.n = 1;
assert.equal(await remove(d.send, 2), true);
assert.deepEqual((await readState(d.send)).enabled, [1]);
await assert.rejects(createCopy(d.send, 1, 1, () => {}), /exists/);
console.log('ok   detect active + delete guards');

// Over the dongle: colours are not copied (the read returns the live colour), everything else is.
const d2 = createSim();
d2.stored[1].led[0x01].eff = [0x01, 0, 0, 0x01, 0xff, 0x28, 0x28];
const r2 = await createCopy(d2.send, 1, 2, () => {}, false);
assert.ok(r2.ok);
assert.ok(d2.sent.every((l) => !/SET effect/.test(l)), 'no effect writes');
assert.notDeepEqual(d2.stored[2].led[0x01].eff, d2.stored[1].led[0x01].eff);
assert.deepEqual(d2.stored[2].stages, d2.stored[1].stages);
assert.deepEqual(d2.stored[2].btn, d2.stored[1].btn);
console.log('ok   copy over the dongle leaves colours at the default');
