#!/usr/bin/env python3
"""Dongle LIVE-layer (profile 00) write test, through the Mouse Control app (/api/hid/exchange). Approved bytes only.

Live = the settings in use right now; not saved (the mouse reloads its active stored profile on power-up).
  gate reads: live + profile 1 stages = 1800/2500/3000/4000/4500 (stage 4 active); live wheel static white, brightness 0
  1. live stages, stage 5 → 4300 (04/06, profile 00)       → read live (expect 4300), profile 1 (expect 4500)
  2. live wheel effect → static red (0F/02, profile 00)    → read live (expect red)    [brightness stays 0: not visible]
  3. live wheel brightness → 40 (0F/04, profile 00)        → read live (expect 40)     [wheel lights red ~25% briefly]
     then read profile 1 wheel brightness (expect 0)
  restore: live brightness 0, live effect static white, live stages 4500 — each read back.
If anything fails after the first write, the restore still runs.
Usage: python3 probe/hid-live-test.py   (Mouse Control running, mouse on HyperSpeed and awake)
"""
import json
import sys
import time
import urllib.request

URL = 'http://127.0.0.1:47811/api/hid/exchange'


def h(s):
    return bytes.fromhex(s.replace(' ', ''))


def frame(cls, cid, size, args):
    r = bytearray(90)
    r[1] = 0x1F
    r[5], r[6], r[7] = size, cls, cid
    r[8:8 + len(args)] = args
    c = 0
    for b in r[2:88]:
        c ^= b
    r[88] = c
    return bytes(r)


def x(cls, cid, size, args=b''):
    req = urllib.request.Request(URL, method='POST', headers={'Content-Type': 'application/json', 'Origin': 'http://127.0.0.1:47811'},
                                 data=json.dumps({'cls': cls, 'id': cid, 'size': size, 'args': args.hex()}).encode())
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return True, bytes.fromhex(json.load(r)['args'])
    except urllib.error.HTTPError as e:
        return False, json.load(e).get('error', str(e.code))
    except Exception as e:  # noqa: BLE001
        return False, str(e)


STAGES_NOW = h('04 05 01 07 08 07 08 00 00 02 09 c4 09 c4 00 00 03 0b b8 0b b8 00 00 04 0f a0 0f a0 00 00 05 11 94 11 94 00 00')
STAGES_TEST = h('04 05 01 07 08 07 08 00 00 02 09 c4 09 c4 00 00 03 0b b8 0b b8 00 00 04 0f a0 0f a0 00 00 05 10 cc 10 cc 00 00')
WHITE = h('01 00 00 01 ff ff ff')
RED = h('01 00 00 01 ff 00 00')

# (label, kind, cls, id, size, args, check(reply) or None)
def rd(label, cls, cid, size, args, want_off, want):
    return (label, 'read', cls, cid, size, args, lambda a: a[want_off:want_off + len(want)] == want, want)


def wr(label, cls, cid, size, args):
    return (label, 'write', cls, cid, size, args, None, None)


MAIN = [
    rd('live stages (expect …/4500, stage 4)', 0x04, 0x86, 0x26, h('00'), 1, STAGES_NOW),
    rd('profile 1 stages (expect …/4500)', 0x04, 0x86, 0x26, h('01'), 1, STAGES_NOW),
    rd('live wheel effect (expect static white)', 0x0F, 0x82, 0x0C, h('00 01'), 2, WHITE),
    rd('live wheel brightness (expect 00)', 0x0F, 0x84, 0x03, h('00 01'), 2, h('00')),
    wr('live stages: stage 5 → 4300', 0x04, 0x06, 0x26, h('00') + STAGES_TEST),
    rd('live stages read back (expect …/4300)', 0x04, 0x86, 0x26, h('00'), 1, STAGES_TEST),
    rd('profile 1 stages (expect unchanged …/4500)', 0x04, 0x86, 0x26, h('01'), 1, STAGES_NOW),
    wr('live wheel effect → static red', 0x0F, 0x02, 0x09, h('00 01') + RED),
    rd('live wheel effect read back (expect red)', 0x0F, 0x82, 0x0C, h('00 01'), 2, RED),
    wr('live wheel brightness → 40', 0x0F, 0x04, 0x03, h('00 01 40')),
    rd('live wheel brightness read back (expect 40)', 0x0F, 0x84, 0x03, h('00 01'), 2, h('40')),
    rd('profile 1 wheel brightness (expect unchanged 00)', 0x0F, 0x84, 0x03, h('01 01'), 2, h('00')),
]
RESTORE = [
    wr('restore live wheel brightness → 00', 0x0F, 0x04, 0x03, h('00 01 00')),
    rd('live wheel brightness (expect 00)', 0x0F, 0x84, 0x03, h('00 01'), 2, h('00')),
    wr('restore live wheel effect → static white', 0x0F, 0x02, 0x09, h('00 01') + WHITE),
    rd('live wheel effect (expect static white)', 0x0F, 0x82, 0x0C, h('00 01'), 2, WHITE),
    wr('restore live stages → …/4500', 0x04, 0x06, 0x26, h('00') + STAGES_NOW),
    rd('live stages (expect …/4500)', 0x04, 0x86, 0x26, h('00'), 1, STAGES_NOW),
    rd('profile 1 stages (expect …/4500)', 0x04, 0x86, 0x26, h('01'), 1, STAGES_NOW),
]
FIRST_WRITE = 4


def show_only():
    """Print every write frame (90 bytes; shown up to the args' end and the CRC) without sending anything."""
    for label, kind, cls, cid, size, args, _, _ in MAIN + RESTORE:
        if kind == 'write':
            f = frame(cls, cid, size, args)
            print(f'{label}\n  {f[:8 + len(args)].hex(" ")} … crc {f[88]:02x}')


def run():
    failed = False

    def step(s):
        label, kind, cls, cid, size, args, check, want = s
        f = frame(cls, cid, size, args)
        print(f'\n> {label}\n    {f[:8 + max(len(args), 1)].hex(" ")} … crc {f[88]:02x}')
        ok, a = x(cls, cid, size, args)
        if kind == 'read' and not ok and 'busy' in str(a):  # reads are safe to retry once
            time.sleep(0.7)
            ok, a = x(cls, cid, size, args)
        if not ok:
            print(f'  ✗ {a}')
            return False
        if kind == 'write':
            print('  ✓ write acknowledged')
            return True
        got = a[:max(len(args) + len(want) + 2, 12)]
        print(f'  value: {got.hex(" ")}')
        if check(a):
            print('  ✓ matches')
            return True
        print(f'  ✗ expected {want.hex(" ")}')
        return False

    for i, s in enumerate(MAIN):
        if not step(s):
            failed = True
            if i < FIRST_WRITE:
                print('  not writing anything')
                sys.exit(1)
            print('  → running the restore')
            break
    for s in RESTORE:
        if not step(s):
            failed = True
    print('\nFINISHED WITH DIFFERENCES (see ✗ above)' if failed else '\nDONE: all steps passed')
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    show_only() if '--show' in sys.argv else run()
