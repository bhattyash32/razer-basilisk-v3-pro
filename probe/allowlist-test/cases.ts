// Emits every write command shape the web app can build (protocol.ts), as JSON, for the Swift allowlist test.
import { set, setButton, createProfile, deleteProfile, LEDS, BUTTONS, fn, Layer, type Command } from '../../web/src/protocol.ts';
const ok: Command[] = [], bad: Command[] = [];
for (const p of [1, 2, 3, 4, 5]) {
  ok.push(set.dpi(100, 30000, p), set.smartReel(true, p), set.smartReel(false, p));
  for (const n of [1, 3, 5]) ok.push(set.dpiStages({ active: n, stages: Array.from({ length: n }, (_, i) => ({ x: 400 * (i + 1), y: 400 * (i + 1) })) }, p));
}
for (const p of [0, 1, 2, 3, 4, 5]) {
  for (const { led } of LEDS) {
    ok.push({ cls: 0x0f, id: 0x04, size: 3, args: [p, led, 255] });
    ok.push({ cls: 0x0f, id: 0x02, size: 9, args: [p, led, 1, 0, 0, 1, 255, 40, 40] }, { cls: 0x0f, id: 0x02, size: 6, args: [p, led, 3, 0, 0, 0] });
  }
  for (const b of BUTTONS) for (const l of [Layer.Normal, Layer.Hypershift]) {
    ok.push(setButton(p, b.id, l, b.id === 1 && l === 0 ? fn.mouse(1) : fn.mouse(2)));
  }
}
ok.push({ cls: 0x04, id: 0x06, size: 0x26, args: [0, 4, 5, 1, 7, 8, 7, 8, 0, 0, 2, 9, 196, 9, 196, 0, 0, 3, 11, 184, 11, 184, 0, 0, 4, 15, 160, 15, 160, 0, 0, 5, 17, 148, 17, 148, 0, 0] });
for (const hz of [1000, 500, 125] as const) ok.push(set.polling(hz));
ok.push(set.sleepTimer(60), set.sleepTimer(900));
for (const n of [2, 3, 4, 5]) ok.push(createProfile(n), deleteProfile(n));
// Must be refused:
bad.push(
  { cls: 0x06, id: 0x0a, size: 0, args: [] }, { cls: 0x00, id: 0x03, size: 1, args: [0] }, { cls: 0x00, id: 0x04, size: 1, args: [0] },
  { cls: 0x05, id: 0x08, size: 1, args: [1] },
  { cls: 0x05, id: 0x03, size: 1, args: [1] }, { cls: 0x05, id: 0x02, size: 1, args: [6] },     // profile 1 / 6
  { cls: 0x02, id: 0x0c, size: 10, args: [1, 1, 0, 1, 1, 2, 0, 0, 0, 0] },                     // left click → right
  { cls: 0x02, id: 0x0c, size: 10, args: [1, 0x99, 0, 1, 1, 2, 0, 0, 0, 0] },                  // unknown button
  { cls: 0x04, id: 0x05, size: 7, args: [1, 0, 50, 0, 50, 0, 0] },                              // DPI 50
  { cls: 0x04, id: 0x05, size: 7, args: [0, 15, 160, 15, 160, 0, 0] },                          // live DPI (not used)
  { cls: 0x04, id: 0x06, size: 0x26, args: [1, 6, 5, 1, 1, 144, 1, 144, 0, 0] },                // active 6, short
  { cls: 0x04, id: 0x06, size: 0x26, args: [0, 1, 1, 1, 1, 144, 1, 144, 0, 0] },                // live with 1 stage
  { cls: 0x00, id: 0x05, size: 1, args: [4] }, { cls: 0x07, id: 0x03, size: 2, args: [0, 10] }, // 250 Hz?, 10 s
  { cls: 0x0f, id: 0x02, size: 9, args: [1, 1, 2, 0, 0, 1, 1, 2, 3] },                          // unknown effect
  { cls: 0x0f, id: 0x04, size: 3, args: [1, 2, 9] },                                            // unknown LED
  { cls: 0x02, id: 0x17, size: 2, args: [0, 1] }, { cls: 0x0a, id: 0x01, size: 1, args: [0] },
);
console.log(JSON.stringify({ ok, bad }));
