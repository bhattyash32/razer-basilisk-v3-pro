// Golden tests: every packet the device accepted during Phase 1/2 must be reproduced byte-for-byte.
// Run: npm test
import assert from 'node:assert/strict';
import {
  build, set, get, parse, Led, hex, type Command,
  getButton, setButton, parseButton, fn, fnEquals, describeFn, Layer, HID_KEYS, MOD,
  createProfile, deleteProfile, parseProfileList,
} from './protocol.ts';

/** Expected packet given as {index: byte} for the non-zero bytes. */
function expectPacket(name: string, cmd: Command, nonZero: Record<number, number>) {
  const p = build(cmd);
  const want = new Uint8Array(90);
  for (const [i, v] of Object.entries(nonZero)) want[Number(i)] = v;
  assert.equal(hex(p), hex(want), name);
  console.log('ok  ', name);
}

// Reads (Phase 1/2)
expectPacket('get firmware', get.firmware(), { 1: 0x1f, 5: 0x02, 7: 0x81, 88: 0x83 });
expectPacket('get battery', get.battery(), { 1: 0x1f, 5: 0x02, 6: 0x07, 7: 0x80, 88: 0x85 });
expectPacket('get dpi', get.dpi(), { 1: 0x1f, 5: 0x07, 6: 0x04, 7: 0x85, 8: 0x01, 88: 0x87 });
expectPacket('get stages', get.dpiStages(), { 1: 0x1f, 5: 0x26, 6: 0x04, 7: 0x86, 8: 0x01, 88: 0xa5 });
expectPacket('get effect wheel', get.effect(Led.Wheel), { 1: 0x1f, 5: 0x0c, 6: 0x0f, 7: 0x82, 8: 0x01, 9: 0x01, 88: 0x81 });

// Writes confirmed on the device 2026-12-05
expectPacket('set dpi 3200', set.dpi(3200), { 1: 0x1f, 5: 0x07, 6: 0x04, 7: 0x05, 8: 0x01, 9: 0x0c, 10: 0x80, 11: 0x0c, 12: 0x80, 88: 0x07 });
expectPacket('set dpi 4000', set.dpi(4000), { 1: 0x1f, 5: 0x07, 6: 0x04, 7: 0x05, 8: 0x01, 9: 0x0f, 10: 0xa0, 11: 0x0f, 12: 0xa0, 88: 0x07 });

const stageBytes = (s5: [number, number]) => {
  const args = [0x01, 0x04, 0x05,
    0x01, 0x07, 0x08, 0x07, 0x08, 0, 0,
    0x02, 0x09, 0xc4, 0x09, 0xc4, 0, 0,
    0x03, 0x0b, 0xb8, 0x0b, 0xb8, 0, 0,
    0x04, 0x0f, 0xa0, 0x0f, 0xa0, 0, 0,
    0x05, s5[0], s5[1], s5[0], s5[1], 0, 0];
  const nz: Record<number, number> = { 1: 0x1f, 5: 0x26, 6: 0x04, 7: 0x06, 88: 0x25 };
  args.forEach((v, i) => { if (v) nz[8 + i] = v; });
  return nz;
};
const stages = (s5: number) => ({ active: 4, stages: [1800, 2500, 3000, 4000, s5].map((d) => ({ x: d, y: d })) });
expectPacket('set stages (5=4400)', set.dpiStages(stages(4400)), stageBytes([0x11, 0x30]));
expectPacket('set stages (orig)', set.dpiStages(stages(4500)), stageBytes([0x11, 0x94]));

expectPacket('set polling 500', set.polling(500), { 1: 0x1f, 5: 0x01, 7: 0x05, 8: 0x02, 88: 0x06 });
expectPacket('set polling 1000', set.polling(1000), { 1: 0x1f, 5: 0x01, 7: 0x05, 8: 0x01, 88: 0x05 });
expectPacket('set sleep 360', set.sleepTimer(360), { 1: 0x1f, 5: 0x02, 6: 0x07, 7: 0x03, 8: 0x01, 9: 0x68, 88: 0x6f });
expectPacket('set sleep 300', set.sleepTimer(300), { 1: 0x1f, 5: 0x02, 6: 0x07, 7: 0x03, 8: 0x01, 9: 0x2c, 88: 0x2b });
expectPacket('set smart-reel off', set.smartReel(false), { 1: 0x1f, 5: 0x02, 6: 0x02, 7: 0x17, 8: 0x01, 88: 0x16 });
expectPacket('set smart-reel on', set.smartReel(true), { 1: 0x1f, 5: 0x02, 6: 0x02, 7: 0x17, 8: 0x01, 9: 0x01, 88: 0x17 });
expectPacket('wheel bright 255', set.brightness(Led.Wheel, 255), { 1: 0x1f, 5: 0x03, 6: 0x0f, 7: 0x04, 8: 0x01, 9: 0x01, 10: 0xff, 88: 0xf7 });
expectPacket('wheel bright 0', set.brightness(Led.Wheel, 0), { 1: 0x1f, 5: 0x03, 6: 0x0f, 7: 0x04, 8: 0x01, 9: 0x01, 88: 0x08 });
expectPacket('wheel static red', set.effect(Led.Wheel, { kind: 'static', color: [255, 0, 0] }), { 1: 0x1f, 5: 0x09, 6: 0x0f, 7: 0x02, 8: 0x01, 9: 0x01, 10: 0x01, 13: 0x01, 14: 0xff, 88: 0xfb });
expectPacket('wheel spectrum', set.effect(Led.Wheel, { kind: 'spectrum' }), { 1: 0x1f, 5: 0x06, 6: 0x0f, 7: 0x02, 8: 0x01, 9: 0x01, 10: 0x03, 88: 0x08 });
expectPacket('logo static red', set.effect(Led.Logo, { kind: 'static', color: [255, 0, 0] }), { 1: 0x1f, 5: 0x09, 6: 0x0f, 7: 0x02, 8: 0x01, 9: 0x04, 10: 0x01, 13: 0x01, 14: 0xff, 88: 0xfe });
expectPacket('logo bright 255', set.brightness(Led.Logo, 255), { 1: 0x1f, 5: 0x03, 6: 0x0f, 7: 0x04, 8: 0x01, 9: 0x04, 10: 0xff, 88: 0xf2 });
expectPacket('underglow static green', set.effect(Led.Underglow, { kind: 'static', color: [0, 255, 0] }), { 1: 0x1f, 5: 0x09, 6: 0x0f, 7: 0x02, 8: 0x01, 9: 0x0a, 10: 0x01, 13: 0x01, 15: 0xff, 88: 0xf0 });
expectPacket('underglow spectrum', set.effect(Led.Underglow, { kind: 'spectrum' }), { 1: 0x1f, 5: 0x06, 6: 0x0f, 7: 0x02, 8: 0x01, 9: 0x0a, 10: 0x03, 88: 0x03 });
expectPacket('underglow bright 0', set.brightness(Led.Underglow, 0), { 1: 0x1f, 5: 0x03, 6: 0x0f, 7: 0x04, 8: 0x01, 9: 0x0a, 88: 0x03 });

// Parsers against real replies (args = bytes 8..)
const args = (...b: number[]) => { const a = new Uint8Array(80); a.set(b); return a; };
assert.equal(parse.firmware(args(0x02, 0x01)), '2.1');
assert.equal(parse.battery(args(0x00, 0xff)), 100);
assert.deepEqual(parse.dpi(args(0x01, 0x0f, 0xa0, 0x0f, 0xa0)), { x: 4000, y: 4000 });
assert.deepEqual(parse.dpiStages(args(0x01, 0x04, 0x05, 1, 0x07, 0x08, 0x07, 0x08, 0, 0, 2, 0x09, 0xc4, 0x09, 0xc4, 0, 0, 3, 0x0b, 0xb8, 0x0b, 0xb8, 0, 0, 4, 0x0f, 0xa0, 0x0f, 0xa0, 0, 0, 5, 0x11, 0x94, 0x11, 0x94, 0, 0)),
  { active: 4, stages: [1800, 2500, 3000, 4000, 4500].map((d) => ({ x: d, y: d })) });
assert.equal(parse.polling(args(0x01)), 1000);
assert.equal(parse.sleepTimer(args(0x01, 0x2c)), 300);
assert.equal(parse.flag(args(0x01, 0x01)), true);
assert.deepEqual(parse.effect(args(0x00, 0x01, 0x01, 0, 0, 0x01, 0xff, 0, 0)), { kind: 'static', color: [255, 0, 0] });
assert.deepEqual(parse.effect(args(0x00, 0x0a, 0x03)), { kind: 'spectrum' });
console.log('ok   parsers');

// Validation rejects out-of-range values
assert.throws(() => set.dpi(50));
assert.throws(() => set.dpi(30001));
assert.throws(() => set.sleepTimer(30));
assert.throws(() => set.brightness(Led.Wheel, 256));
assert.throws(() => set.dpiStages({ active: 6, stages: stages(4500).stages }));
assert.throws(() => set.polling(250 as never));
console.log('ok   validation');
// Buttons (Phase 3, confirmed 2026-12-05)
expectPacket('get p0 tilt-left', getButton(0, 0x34, Layer.Normal), { 1: 0x1f, 5: 0x0a, 6: 0x02, 7: 0x8c, 9: 0x34, 88: 0xb0 });
expectPacket('get p1 tilt-left', getButton(1, 0x34, Layer.Normal), { 1: 0x1f, 5: 0x0a, 6: 0x02, 7: 0x8c, 8: 0x01, 9: 0x34, 88: 0xb1 });
expectPacket('set p0 tilt-left a', setButton(0, 0x34, Layer.Normal, fn.key(0, 0x04)), { 1: 0x1f, 5: 0x0a, 6: 0x02, 7: 0x0c, 9: 0x34, 11: 0x02, 12: 0x02, 14: 0x04, 88: 0x34 });
expectPacket('set p0 tilt-left Left', setButton(0, 0x34, Layer.Normal, fn.key(0, HID_KEYS.ArrowLeft)), { 1: 0x1f, 5: 0x0a, 6: 0x02, 7: 0x0c, 9: 0x34, 11: 0x02, 12: 0x02, 14: 0x50, 88: 0x60 });
expectPacket('set p1 tilt-left a', setButton(1, 0x34, Layer.Normal, fn.key(0, HID_KEYS.KeyA)), { 1: 0x1f, 5: 0x0a, 6: 0x02, 7: 0x0c, 8: 0x01, 9: 0x34, 11: 0x02, 12: 0x02, 14: 0x04, 88: 0x35 });
expectPacket('set p1 tilt-left Left', setButton(1, 0x34, Layer.Normal, fn.key(0, 0x50)), { 1: 0x1f, 5: 0x0a, 6: 0x02, 7: 0x0c, 8: 0x01, 9: 0x34, 11: 0x02, 12: 0x02, 14: 0x50, 88: 0x61 });

// Builders reproduce the functions read from the device (probe/PHASE3.md backup)
const fromArgs = (...b: number[]) => parseButton(args(...b)).fn;
assert.ok(fnEquals(fromArgs(0x01, 0x01, 0x00, 0x01, 0x01, 0x01), fn.mouse(0x01)));
assert.ok(fnEquals(fromArgs(0x01, 0x09, 0x01, 0x0a, 0x02, 0x00, 0xe9), fn.consumer(0xe9)));
assert.ok(fnEquals(fromArgs(0x01, 0x0f, 0x01, 0x0c, 0x01, 0x01), fn.hypershift()));
assert.ok(fnEquals(fromArgs(0x01, 0x60, 0x01, 0x06, 0x01, 0x06), fn.dpi(0x06)));
assert.ok(fnEquals(fromArgs(0x01, 0x6a, 0x01, 0x12, 0x01, 0x01), fn.scrollToggle()));
assert.ok(fnEquals(fromArgs(0x01, 0x34, 0x00, 0x02, 0x02, 0x00, 0x50), fn.key(0, HID_KEYS.ArrowLeft)));
assert.equal(describeFn(fromArgs(0x01, 0x34, 0x00, 0x0e, 0x01, 0x68, 0x00, 0x14)), 'Turbo Scroll left every 20 ms');
assert.equal(describeFn(fn.key(MOD.LGui | MOD.LShift, HID_KEYS.KeyZ)), 'Shift + Cmd + Z');
assert.equal(parseButton(args(0x01, 0x09, 0x01, 0x0a)).field2, 1);
console.log('ok   button parsers/builders');

// Left-click lockout guard
assert.throws(() => setButton(1, 0x01, Layer.Normal, fn.key(0, 0x04)), /left click/);
assert.throws(() => setButton(0, 0x01, Layer.Normal, fn.disabled()), /left click/);
assert.doesNotThrow(() => setButton(1, 0x01, Layer.Normal, fn.mouse(0x01)));
assert.doesNotThrow(() => setButton(1, 0x01, Layer.Hypershift, fn.mouse(0x02)));
assert.throws(() => setButton(1, 0x7f, Layer.Normal, fn.disabled()), /unknown button/);
assert.throws(() => setButton(6, 0x34, Layer.Normal, fn.disabled()));
console.log('ok   button guards');

expectPacket('create profile 2', createProfile(2), { 1: 0x1f, 5: 0x01, 6: 0x05, 7: 0x02, 8: 0x02, 88: 0x04 });
expectPacket('delete profile 2', deleteProfile(2), { 1: 0x1f, 5: 0x01, 6: 0x05, 7: 0x03, 8: 0x02, 88: 0x05 });
assert.throws(() => createProfile(1));
assert.throws(() => deleteProfile(1));
assert.throws(() => deleteProfile(6));
assert.deepEqual(parseProfileList(args(0x05, 0x01)), { total: 5, enabled: [1] });
assert.deepEqual(parseProfileList(args(0x05, 0x01, 0x02)), { total: 5, enabled: [1, 2] });
console.log('ok   profiles');

// Inactive-profile write confirmed 2026-12-05: profile 2 stages = profile 1's (crc 26).
expectPacket('set stages profile 2', set.dpiStages(stages(4500), 2), { ...stageBytes([0x11, 0x94]), 8: 0x02, 88: 0x26 });
assert.equal(hex(build(get.dpiStages(0))).slice(0, 26), '00 1f 00 00 00 26 04 86 00');
assert.throws(() => set.dpi(800, 800, 0), /profile/);
assert.throws(() => set.smartReel(true, 6), /profile/);
console.log('ok   per-profile packets');

console.log('\nall protocol tests passed');
