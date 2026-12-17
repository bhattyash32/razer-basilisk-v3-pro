# Phase 0 – HID probe findings

These findings come from passively reading the IORegistry (`ioreg`). The device was never opened and nothing was sent to it.

Device: **Razer Basilisk V3 Pro via HyperSpeed dongle**, VID `0x1532`, PID `0x00AB` (171), bcdDevice 1.00,
USB full-speed. The wired mouse is PID `0x00AA`. Synapse refers to it as `usb_5426_170`.

## HID interfaces on the dongle

| USB if | Top-level collection(s) | Reports | Notes |
|---|---|---|---|
| 0 | Mouse `0x01:0x02` | Input: 8 B, no report ID. **Feature: 90 B, no report ID, vendor usage `0xFF00:0x02` declared *inside* the Mouse collection** | **This is the Razer control channel** (OpenRazer 90-byte report). |
| 1 | Keyboard `0x01:0x06` | Boot keyboard, 8 B in, 1 B out (LEDs) | |
| 2 | Keyboard `0x01:0x06` (rid 1), Mouse `0x01:0x02` (rid 0x0A), Consumer `0x0C:0x01` (rid 2), System Ctrl `0x01:0x80` (rid 3), Undefined `0x01:0x00` (rids 4, 5, 8, 9, each 15 B in) | Input only | The rid 4/5/8/9 inputs are most likely the device's async event/notification reports (to be confirmed in Phase 1). |
| 3/4 | Lighting & Illumination `0x59:0x01` (**HID LampArray**) | Feature rids 1–6 (max 51 B) | This is the standard Dynamic Lighting interface. **Chrome does not block page 0x59**, so WebHID may be able to drive RGB directly. |

Raw descriptor of interface 0, decoded:
```
05 01 09 02 A1 01          Usage Page GD, Usage Mouse, Collection(Application)
  09 01 A1 00 … C0           Pointer: 5 buttons, AC Pan, Wheel, X/Y int16
  06 00 FF 09 02             Usage Page 0xFF00, Usage 0x02
  15 00 25 01 75 08 95 5A    8-bit x 90
  B1 01                      Feature (Const)   <-- 90-byte control report
C0
```

## WebHID results (Chrome, 2026-12-05)

Chrome listed 4 HID interfaces for PID 0x00AB:
- **Mouse `0x01:0x02` with `feat id=0 90B`: the control report IS exposed to WebHID.** Only the keyboard
  (`0x01:0x06`) and system-control (`0x01:0x80`) collections were hidden.
- The composite interface shows mouse rid 10, consumer rid 2, and undefined-usage rids 4/5/8/9 (15 B inputs).
- LampArray appears twice. Its attributes (report 1) are: **13 lamps, LampArrayKind=2 (Mouse), bounding box
  80.1 × 126.8 × 42.73 mm, MinUpdateInterval 33.333 ms** (about 30 fps).

## Conclusions

1. **No separate vendor collection exists.** The control feature report lives inside the Mouse top-level
   collection. ~~Chrome blocks it~~ **Chrome exposes it** (see above). WebHID might therefore drive the device
   directly, without the bridge. That still has to be confirmed with an actual send/receive round trip.
2. Feature report without report ID → with hidapi: `hid_send_feature_report(buf[0]=0x00 + 90 bytes)`,
   `hid_get_feature_report(buf[0]=0x00, len 91)`. Open interface 0 / usage `0x01:0x02`.
3. The LampArray interface (page 0x59) is a possible standard path for RGB, either over WebHID or through the bridge.
   It still needs checking whether it controls both wheel and underglow zones.
4. **Razer's DriverKit extension (`com.razer.appengine.driver`, `RazerGenericHIDDriverKit`) is attached as the
   HID event service on interfaces 0–2.** It stays loaded after you quit Synapse. It may intercept or compete with
   the device. Phase 1 will show whether hidapi can open interface 0 while it is present.

## WebHID test

`probe/webhid.html`. Serve it from localhost, because WebHID needs a secure context:
```
python3 -m http.server 8765 --bind 127.0.0.1 --directory probe
```
Then open http://127.0.0.1:8765/webhid.html in Chrome. Red lines are protected collections.
