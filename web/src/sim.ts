// A simulated Basilisk V3 Pro that answers like the real one did on 2026-12-05 (probe/PHASE1–3.md).
// Used by the tests and by the UI's demo mode (?demo), which never touches real hardware.
import { build, LEDS, BUTTONS, type Command } from './protocol.ts';

type Fn = number[]; // cat len d0..d4
export interface SimProfile {
  dpi: [number, number]; stages: number[]; activeStage: number; reel: number;
  led: Record<number, { eff: number[]; br: number }>; btn: Record<string, Fn>;
}

export const simDefaults = (): SimProfile => ({
  dpi: [1600, 1600], stages: [400, 800, 1600, 3200, 6400], activeStage: 3, reel: 0,
  led: Object.fromEntries(LEDS.map(({ led }) => [led, { eff: [0x03, 0x01, 0x28, 0x01, 0x00, 0xff, 0x00], br: 85 }])),
  btn: Object.fromEntries(BUTTONS.flatMap((b) => [0, 1].map((l) => [`${b.id}:${l}`, [0x01, 0x01, b.id, 0, 0, 0, 0]]))),
});

/** Profile 1 exactly as backed up from the user's mouse (probe/PHASE3.md). */
export function simProfile1(): SimProfile {
  const p = simDefaults();
  p.dpi = [4000, 4000];
  p.stages = [1800, 2500, 3000, 4000, 4500];
  p.activeStage = 4;
  p.led = Object.fromEntries(LEDS.map(({ led }) => [led, { eff: [0x03, 0, 0, 0, 0, 0, 0], br: 0 }]));
  const m: Record<string, Fn> = {
    '14:0': [0x07, 0x01, 0x04, 0, 0, 0, 0], '15:0': [0x0c, 0x01, 0x01, 0, 0, 0, 0],
    '52:0': [0x02, 0x02, 0x00, 0x50, 0, 0, 0], '53:0': [0x02, 0x02, 0x00, 0x4f, 0, 0, 0],
    '96:0': [0x06, 0x01, 0x06, 0, 0, 0, 0], '106:0': [0x12, 0x01, 0x01, 0, 0, 0, 0],
    '9:1': [0x0a, 0x02, 0x00, 0xe9, 0, 0, 0], '10:1': [0x0a, 0x02, 0x00, 0xea, 0, 0, 0],
    '52:1': [0x0e, 0x01, 0x68, 0x00, 0x14, 0, 0], '53:1': [0x0e, 0x01, 0x69, 0x00, 0x14, 0, 0],
    '96:1': [0x06, 0x01, 0x02, 0, 0, 0, 0], '106:1': [0x06, 0x01, 0x01, 0, 0, 0, 0],
    '14:1': [0x07, 0x01, 0x04, 0, 0, 0, 0], '15:1': [0x0c, 0x01, 0x01, 0, 0, 0, 0],
  };
  Object.assign(p.btn, m);
  return p;
}

export function createSim(opts: { active?: { n: number }; delayMs?: number } = {}) {
  const active = opts.active ?? { n: 1 };
  const stored: Record<number, SimProfile> = { 1: simProfile1() };
  const dev = { polling: 0x01, sleep: 300 };
  const sent: string[] = [];
  const P = (n: number) => (n === 0 ? stored[active.n] : stored[n] ?? simDefaults());
  const reply = (args: number[]) => { const a = new Uint8Array(80); a.set(args); return a; };

  const answer = (cmd: Command, label: string): Uint8Array => {
    build(cmd); // must be a valid packet
    const [c, id, a] = [cmd.cls, cmd.id, cmd.args];
    if (!(id & 0x80)) sent.push(label);
    if (c === 0 && id === 0x81) return reply([0x02, 0x01]);
    if (c === 7 && id === 0x80) return reply([0x00, 0xd9]);
    if (c === 7 && id === 0x84) return reply([0x00, 0x00]);
    if (c === 7 && id === 0x82) return reply([0x26]);
    if (c === 0 && id === 0x85) return reply([dev.polling]);
    if (c === 0 && id === 0x05) { dev.polling = a[0]; return reply(a); }
    if (c === 7 && id === 0x83) return reply([dev.sleep >> 8, dev.sleep & 255]);
    if (c === 7 && id === 0x03) { dev.sleep = (a[0] << 8) | a[1]; return reply(a); }
    if (c === 5 && id === 0x80) return reply([Object.keys(stored).length]);
    if (c === 5 && id === 0x81) return reply([5, ...Object.keys(stored).map(Number)]);
    if (c === 5 && id === 0x02) { stored[a[0]] = simDefaults(); return reply(a); }
    if (c === 5 && id === 0x03) { delete stored[a[0]]; return reply(a); }
    const p = P(a[0]);
    if (c === 4 && id === 0x85) return reply([a[0], p.dpi[0] >> 8, p.dpi[0] & 255, p.dpi[1] >> 8, p.dpi[1] & 255]);
    if (c === 4 && id === 0x05) { p.dpi = [(a[1] << 8) | a[2], (a[3] << 8) | a[4]]; return reply(a); }
    if (c === 4 && id === 0x86) return reply([a[0], p.activeStage, p.stages.length, ...p.stages.flatMap((v, i) => [i + 1, v >> 8, v & 255, v >> 8, v & 255, 0, 0])]);
    if (c === 4 && id === 0x06) { p.activeStage = a[1]; p.stages = [...Array(a[2])].map((_, i) => (a[4 + i * 7] << 8) | a[5 + i * 7]); return reply(a); }
    if (c === 2 && id === 0x94) return reply([a[0], 0]);
    if (c === 2 && id === 0x96) return reply([a[0], 0]);
    if (c === 2 && id === 0x97) return reply([a[0], p.reel]);
    if (c === 2 && id === 0x17) { p.reel = a[1]; return reply(a); }
    if (c === 0x0f && id === 0x82) return reply([a[0], a[1], ...p.led[a[1]].eff]);
    if (c === 0x0f && id === 0x02) { p.led[a[1]].eff = [...a.slice(2), 0, 0, 0, 0, 0, 0, 0].slice(0, 7); return reply(a); }
    if (c === 0x0f && id === 0x84) return reply([a[0], a[1], p.led[a[1]].br]);
    if (c === 0x0f && id === 0x04) { p.led[a[1]].br = a[2]; return reply(a); }
    if (c === 2 && id === 0x8c) return reply([a[0], a[1], 0, ...p.btn[`${a[1]}:${a[2]}`]]);
    if (c === 2 && id === 0x0c) { p.btn[`${a[1]}:${a[2]}`] = a.slice(3, 10); return reply(a); }
    throw new Error(`unexpected command ${c.toString(16)}/${id.toString(16)}`);
  };

  const send = async (cmd: Command, label: string) => {
    if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
    return answer(cmd, label);
  };
  return { send, stored, sent, active };
}
