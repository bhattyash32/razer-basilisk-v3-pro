#!/usr/bin/env python3
"""READ-ONLY dry run of the dongle switch (launcher/hidswitch.swift): reads stored profile N and the live layer, then
prints the exact write frames a switch to N would send. Sends no writes.  Usage: python3 probe/hid-switch-dryrun.py [N]"""
import json, sys, urllib.request

URL = 'http://127.0.0.1:47811/api/hid/exchange'
BUTTONS = [0x01, 0x02, 0x03, 0x04, 0x05, 0x09, 0x0A, 0x34, 0x35, 0x6A, 0x60, 0x0F, 0x0E]
LEDS = [0x01, 0x04, 0x0A]


def rd(cls, cid, size, args=b''):
    assert cid & 0x80, 'reads only'
    req = urllib.request.Request(URL, method='POST', headers={'Content-Type': 'application/json', 'Origin': 'http://127.0.0.1:47811'},
                                 data=json.dumps({'cls': cls, 'id': cid, 'size': size, 'args': bytes(args).hex()}).encode())
    with urllib.request.urlopen(req, timeout=10) as r:
        return bytes.fromhex(json.load(r)['args'])


def frame(cls, cid, size, args):
    r = bytearray(90); r[1] = 0x1F; r[5], r[6], r[7] = size, cls, cid; r[8:8 + len(args)] = args
    c = 0
    for b in r[2:88]: c ^= b
    r[88] = c
    return f'{bytes(r[:8 + len(args)]).hex(" ")} … crc {c:02x}'


p = int(sys.argv[1]) if len(sys.argv) > 1 else 1
count = rd(0x05, 0x80, 1)[0]; ids = list(rd(0x05, 0x81, 6)[1:1 + max(count, 1)])
print(f'profiles on mouse: {ids}')
if p not in ids: sys.exit(f'profile {p} not on the mouse: the switch would stop here, nothing written')
writes = []
st = rd(0x04, 0x86, 0x26, [p]); live = rd(0x04, 0x86, 0x26, [0])
if st[2] == 5:
    writes.append(('stages', 0x04, 0x06, 0x26, bytes([0]) + st[1:38], live[1:38] == st[1:38]))
for led in LEDS:
    b = rd(0x0F, 0x84, 3, [p, led]); lb = rd(0x0F, 0x84, 3, [0, led])
    writes.append((f'brightness led {led:02x} = {b[2]}', 0x0F, 0x04, 3, bytes([0, led, b[2]]), lb[2] == b[2]))
diff = 0
for layer in (0, 1):
    for btn in BUTTONS:
        want = rd(0x02, 0x8C, 0x0A, [p, btn, layer])[3:10]; lv = rd(0x02, 0x8C, 0x0A, [0, btn, layer])[3:10]
        if want == lv or (btn == 1 and layer == 0): continue
        diff += 1
        writes.append((f'button {btn:02x} layer {layer} (live {lv.hex(" ")})', 0x02, 0x0C, 0x0A, bytes([0, btn, layer]) + want, False))
print(f'buttons differing from live: {diff}\n')
for label, cls, cid, size, args, same in writes:
    print(f'{label}{"  (same as live now)" if same else "  (CHANGES live)"}\n  {frame(cls, cid, size, args)}')
