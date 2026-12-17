// Golden tests for the Bluetooth translator, using replies recorded from the real mouse on 2026-12-05 (probe/PHASE3.md).
// Run: npm test
import assert from 'node:assert/strict';
(globalThis as { location?: unknown }).location = { port: '5173' }; // ble.ts reads location.port at load
const { translate, bleDevice } = await import('./ble.ts');
const { get, set, parse, Led, getButton, setButton, parseButton, parseProfileList, Layer, fn } = await import('./protocol.ts');

const fromHex = (s: string) => new Uint8Array((s.match(/../g) ?? []).map((h) => parseInt(h, 16)));
const ok = (name: string) => console.log('ok  ', name);

// Real replies
const BATTERY = fromHex('ff');
const DPI_TABLE = fromHex('04050108070807000002c409c409000003b80bb80b000004a00fa00f0000059411941100');
// Step 3 reads (2026-12-05)
const CHARGING = fromHex('00');
const SLEEP = fromHex('2c01');
const LOW_BATT = fromHex('4d');
const PROFILES = fromHex('01');
const BRIGHT_WHEEL = fromHex('00');
const ZONE_SPECTRUM = fromHex('03000000000000000000');
const BTN_LEFT = fromHex('01000101010101010000000000000000');
const BTN_WHEEL_UP = fromHex('0901010a0102090000e9000000000000');
const BTN_TILT_LEFT = fromHex('3400020e020100685000001400000000');
const BTN_BOTTOM = fromHex('0e000707010104040000000000000000');

// Keys
assert.deepEqual(translate(get.battery())!.key, [0x05, 0x81, 0x00, 0x01]); ok('battery key');
assert.deepEqual(translate(get.dpiStages(1))!.key, [0x0b, 0x84, 0x01, 0x00]); ok('stages key (profile 1)');
assert.deepEqual(translate(get.dpiStages(2))!.key, [0x0b, 0x84, 0x02, 0x00]); ok('stages for profile 2 read from target 2');
assert.equal(translate(get.dpiStages(0)), null); ok('stages for live (0) not translated (0B 84 00 00 is empty)');
{ // profile 2 stage write = the bytes verified on the mouse (stage 5 = 4300, stage 4 active)
  const t = translate(set.dpiStages({ active: 4, stages: [1800, 2500, 3000, 4000, 4300].map((x) => ({ x, y: x })) }, 2))!;
  assert.deepEqual(t.key, [0x0b, 0x04, 0x02, 0x00]);
  assert.equal(Buffer.from(t.payload!).toString('hex'), '040501080708070000' + '02c409c4090000' + '03b80bb80b0000' + '04a00fa00f0000' + '05cc10cc100000' + '00');
  ok('stage write for profile 2 = verified bytes (0B 04 02 00)');
}
assert.equal(translate(get.polling()), null); ok('polling has no Bluetooth equivalent');
assert.equal(translate(set.dpi(3200)), null); ok('set current DPI has no Bluetooth write');
assert.equal(translate(set.brightness(Led.Wheel, 0, 2)), null); ok('brightness write for profile 2 not translated');
{ // profile 2 colour writes = the bytes verified on the mouse (probe/ble-profile2-colour.swift)
  const red = translate(set.effect(Led.Wheel, { kind: 'static', color: [0xff, 0, 0] }, 2))!;
  assert.deepEqual(red.key, [0x10, 0x03, 0x02, 0x01]);
  assert.deepEqual(red.payload, [0x01, 0x00, 0x00, 0x01, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00]);
  const spec = translate(set.effect(Led.Wheel, { kind: 'spectrum' }, 2))!;
  assert.deepEqual(spec.key, [0x10, 0x03, 0x02, 0x01]);
  assert.deepEqual(spec.payload, [0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  ok('effect write for profile 2 = verified bytes (10 03 02 01)');
}

// Writes: must produce exactly the bytes verified on the mouse (probe/PHASE3.md)
const w = (c: Parameters<typeof translate>[0]) => { const t = translate(c)!; return { key: hex(t.key), payload: hex(t.payload ?? []) }; };
const hex = (b: number[]) => b.map((x) => x.toString(16).padStart(2, '0')).join(' ');
assert.deepEqual(w(set.sleepTimer(360)), { key: '05 04 00 00', payload: '68 01' }); ok('sleep 360 → 68 01 (as tested)');
assert.deepEqual(w(set.sleepTimer(300)), { key: '05 04 00 00', payload: '2c 01' }); ok('sleep 300 → 2c 01 (as tested)');
assert.deepEqual(w(set.brightness(Led.Wheel, 0x40)), { key: '10 05 01 01', payload: '40' }); ok('wheel brightness 40 (as tested)');
assert.deepEqual(w(set.brightness(Led.Underglow, 0)), { key: '10 05 01 0a', payload: '00' }); ok('underglow brightness key');
assert.deepEqual(w(setButton(1, 0x35, Layer.Normal, fn.key(0, 0x04))),
  { key: '08 04 01 35', payload: '01 35 00 02 02 00 04 00 00 00' }); ok('tilt right → A (as tested)');
assert.deepEqual(w(setButton(1, 0x35, Layer.Normal, fn.key(0, 0x4f))),
  { key: '08 04 01 35', payload: '01 35 00 02 02 00 4f 00 00 00' }); ok('tilt right → Right Arrow (as tested)');
assert.equal(translate(setButton(0, 0x35, Layer.Normal, fn.key(0, 4))), null); ok('button write to live (00) not translated');
assert.deepEqual(w(setButton(1, 0x35, Layer.Hypershift, fn.key(0, 0x04))),
  { key: '08 04 01 35', payload: '01 35 01 02 02 00 04 00 00 00' }); ok('Hypershift tilt right → A (as tested)');
assert.deepEqual(w(setButton(1, 0x35, Layer.Hypershift, { cat: 0x0e, len: 1, data: [0x69, 0, 0x14, 0, 0] })),
  { key: '08 04 01 35', payload: '01 35 01 0e 01 69 00 14 00 00' }); ok('Hypershift tilt right → turbo (restore, as tested)');
const stages = (s5: number) => ({ active: 4, stages: [1800, 2500, 3000, 4000, s5].map((v) => ({ x: v, y: v })) });
assert.deepEqual(w(set.dpiStages(stages(4400))), { key: '0b 04 01 00',
  payload: '04 05 01 08 07 08 07 00 00 02 c4 09 c4 09 00 00 03 b8 0b b8 0b 00 00 04 a0 0f a0 0f 00 00 05 30 11 30 11 00 00 00' });
ok('DPI stages, stage 5 = 4400 (as tested)');
assert.equal(translate(set.dpiStages({ active: 1, stages: [{ x: 800, y: 800 }] })), null); ok('stage count other than 5 not translated');
assert.deepEqual(w(set.effect(Led.Wheel, { kind: 'static', color: [255, 0, 0] })),
  { key: '10 03 01 01', payload: '01 00 00 01 ff 00 00 00 00 00' }); ok('wheel static red → saved key (as tested)');
assert.deepEqual(w(set.effect(Led.Wheel, { kind: 'spectrum' })),
  { key: '10 03 01 01', payload: '03 00 00 00 00 00 00 00 00 00' }); ok('wheel spectrum → saved key (as tested)');
assert.deepEqual(w(set.effect(Led.Logo, { kind: 'static', color: [0, 220, 255] })),
  { key: '10 03 01 04', payload: '01 00 00 01 00 dc ff 00 00 00' }); ok('logo static colour');
assert.deepEqual(parse.effect(await bleDevice(async () => ({ status: 2, data: fromHex('01000001ff0000000000') }), () => {}, 'BSK')
  .send(get.effect(Led.Wheel, 1), 'e')), { kind: 'static', color: [255, 0, 0] }); ok('static red read back → static red');
assert.deepEqual(translate(get.brightness(Led.Underglow, 1))!.key, [0x10, 0x85, 0x01, 0x0a]); ok('brightness key');
assert.deepEqual(translate(get.brightness(Led.Wheel, 2))!.key, [0x10, 0x85, 0x02, 0x01]); ok('brightness for profile 2 read from target 2');
assert.deepEqual(translate(get.effect(Led.Logo, 3))!.key, [0x10, 0x83, 0x03, 0x04]); ok('effect for profile 3 read from target 3');
assert.deepEqual(translate(getButton(0, 0x34, Layer.Normal))!.key, [0x08, 0x84, 0x00, 0x34]); ok('button key (live)');
assert.deepEqual(translate(getButton(2, 0x34, Layer.Normal))!.key, [0x08, 0x84, 0x02, 0x34]); ok('button for profile 2 read from target 2');
assert.equal(translate(setButton(2, 0x34, Layer.Normal, fn.key(0, 4))), null); ok('button write for profile 2 not translated');
assert.equal(translate(get.firmware()), null); ok('firmware has no Bluetooth read');

// Replies → USB layout → existing parsers
const sent: { key: number[]; payload?: number[] }[] = [];
const replies = new Map<string, Uint8Array>([
  ['05810001', BATTERY], ['0b840100', DPI_TABLE], ['05850001', CHARGING], ['05840000', SLEEP], ['05820000', LOW_BATT],
  ['03800000', PROFILES], ['10850101', BRIGHT_WHEEL], ['10830101', ZONE_SPECTRUM],
  ['08840101', BTN_LEFT], ['08840109', BTN_WHEEL_UP], ['08840134', BTN_TILT_LEFT], ['0884010e', BTN_BOTTOM],
]);
const dev = bleDevice(async (key, payload) => {
  sent.push({ key, payload });
  const k = key.map((x) => x.toString(16).padStart(2, '0')).join('');
  return { status: 2, data: replies.get(k) ?? new Uint8Array() };
}, () => {}, 'BSK V3 PRO');

assert.equal(parse.battery(await dev.send(get.battery(), 'battery')), 100); ok('battery ff → 100%');
assert.deepEqual(parse.dpiStages(await dev.send(get.dpiStages(1), 'stages')), {
  active: 4,
  stages: [{ x: 1800, y: 1800 }, { x: 2500, y: 2500 }, { x: 3000, y: 3000 }, { x: 4000, y: 4000 }, { x: 4500, y: 4500 }],
}); ok('DPI table → stages 1800/2500/3000/4000/4500, active 4');
assert.deepEqual(parse.dpi(await dev.send(get.dpi(1), 'dpi')), { x: 4000, y: 4000 }); ok('current DPI = active stage 4000');

await assert.rejects(dev.send(get.polling(), 'polling'), /not available over Bluetooth/); ok('unsupported → rejected');
await assert.rejects(dev.send(set.dpi(3200), 'set dpi'), /not available over Bluetooth/); ok('untranslated write → rejected');
assert.equal(sent.length, 3); ok('only the 3 translated reads reached the bridge');

assert.equal(parse.charging(await dev.send(get.charging(), 'charging')), false); ok('charging 00 → on battery');
assert.equal(parse.sleepTimer(await dev.send(get.sleepTimer(), 'sleep')), 300); ok('sleep 2c01 → 300 s');
assert.equal(parse.lowBatteryRaw(await dev.send(get.lowBattery(), 'low')), 0x4d); ok('low-battery raw 4d');
assert.equal((await dev.send(get.profileCount(), 'count'))[0], 1); ok('profile count 1');
assert.deepEqual(parseProfileList(await dev.send(get.profileList(), 'list')).enabled, [1]); ok('profile list [1]');
assert.equal(parse.brightness(await dev.send(get.brightness(Led.Wheel, 1), 'bright')), 0); ok('wheel brightness 0');
assert.deepEqual(parse.effect(await dev.send(get.effect(Led.Wheel, 1), 'effect')), { kind: 'spectrum' }); ok('zone 03 → spectrum');
const btn = async (b: number, l: number) => parseButton(await dev.send(getButton(1, b, l as 0 | 1), 'btn'));
assert.deepEqual(await btn(0x01, 0), { button: 1, field2: 0, fn: { cat: 1, len: 1, data: [1, 0, 0, 0, 0] } }); ok('left click → mouse left');
assert.deepEqual((await btn(0x09, 0)).fn, { cat: 1, len: 1, data: [9, 0, 0, 0, 0] }); ok('wheel up normal → wheel up');
assert.deepEqual(await btn(0x09, 1), { button: 9, field2: 1, fn: { cat: 0x0a, len: 2, data: [0, 0xe9, 0, 0, 0] } }); ok('wheel up hypershift → Volume Up');
assert.deepEqual((await btn(0x34, 0)).fn, { cat: 2, len: 2, data: [0, 0x50, 0, 0, 0] }); ok('tilt left normal → Left Arrow (as USB)');
assert.deepEqual((await btn(0x34, 1)).fn, { cat: 0x0e, len: 1, data: [0x68, 0, 0x14, 0, 0] }); ok('tilt left hypershift → turbo 20 ms (as USB)');
assert.deepEqual((await btn(0x0e, 0)).fn, { cat: 7, len: 1, data: [4, 0, 0, 0, 0] }); ok('bottom → next profile');
const mismatched = bleDevice(async () => ({ status: 2, data: BTN_LEFT }), () => {}, 'BSK');
await assert.rejects(mismatched.send(getButton(1, 0x02, 0), 'btn'), /reply is for 0x1/); ok('button reply for another slot → rejected');

const writes: { key: number[]; payload?: number[] }[] = [];
const wdev = bleDevice(async (key, payload) => { writes.push({ key, payload }); return { status: 2, data: new Uint8Array() }; }, () => {}, 'BSK');
await wdev.send(set.sleepTimer(360), 'sleep');
assert.deepEqual(writes, [{ key: [0x05, 0x04, 0x00, 0x00], payload: [0x68, 0x01] }]); ok('write reaches the bridge with its payload');

// A read that gets no reply (mouse busy after a saved write) is retried; a write is not.
let calls = 0;
const flaky = bleDevice(async (key) => {
  calls++;
  if (calls === 1) throw new Error('no reply from the mouse');
  return { status: 2, data: key[1] & 0x80 ? fromHex('ff') : new Uint8Array() };
}, () => {}, 'BSK');
assert.equal(parse.battery(await flaky.send(get.battery(), 'battery')), 100); ok('silent read retried');
calls = 0;
await assert.rejects(flaky.send(set.sleepTimer(300), 'sleep'), /no reply/); ok('silent write not retried');

const failing = bleDevice(async () => ({ status: 3, data: new Uint8Array() }), () => {}, 'BSK');
await assert.rejects(failing.send(get.battery(), 'battery'), /Bluetooth status 3/); ok('error status → rejected');

// Active profile (03 82 00 00 → 1 byte) and switch (03 02 00 00 + id), as verified with the probe.
const pcalls: { key: number[]; payload?: number[] }[] = [];
const pdev = bleDevice(async (key, payload) => { pcalls.push({ key, payload }); return { status: 2, data: key[1] & 0x80 ? fromHex('02') : new Uint8Array() }; }, () => {}, 'BSK');
assert.equal(await pdev.activeProfile(), 2); ok('active profile read 03 82 → 2');
await pdev.setActiveProfile(1);
assert.deepEqual(pcalls[1], { key: [0x03, 0x02, 0x00, 0x00], payload: [0x01] }); ok('switch sends 03 02 00 00 + 01');
await assert.rejects(pdev.setActiveProfile(6), /out of range/); ok('switch to 6 refused locally');
await assert.rejects(failing.setActiveProfile(3), /Bluetooth status 3/); ok('rejected switch (no such profile) → error');

console.log('\nall Bluetooth tests passed');
