# RK-S98 – Phase 0 probe (2026-12-05)

Device: **Royal Kludge RK-S98RGB**. USB (dongle/cable): VID `0x258A` (SINOWEALTH), PID `0x0150`, product "Gaming KB",
full-speed. It is also paired over Bluetooth as `RK-S98RGB`.

## HID layout (IORegistry, loc 0x02122000)

| Collection | Reports |
|---|---|
| Keyboard `0x01:0x06` (boot, separate interface) | 8 B in, 1 B LEDs out |
| Vendor `0xFF02:0x02` | **rid 0x13: 19 B in + 19 B out** |
| Consumer / System / NKRO keyboard (rid 4) / mouse (rid 7) / digitizer (rid 0x0B) | input only |
| Vendor `0xFF00:0x01` | **feature rid 5: 5 B; feature rid 6: 1031 B** |
| Vendor `0xFF01:0x01` | **feature rid 0x0A: 7 B** |

All vendor collections are reachable by WebHID (only `0x01:0x06` and `0x01:0x80` are blocked).

## Read-only GET_FEATURE (probe/rk-read.swift, no writes)

- rid 05 → `04 03 09 04 b8 0b`: stale USB buffer (the first 4 bytes are the string-descriptor-0 / LANGID 0x0409).
- rid 0A → `06 a0 02 88 66 fc a8 03`: stale too.
- rid 06 → stall (`0xe0005000`).

Conclusion: the firmware only answers GETs after a SET command. Passive reads give no state.

## Public protocol knowledge

- Kludge Knight / Rangoli / rkcu use the **older** RK protocol: 65-byte feature report 0x0A
  (lighting `0a 01 01 02 29 …`, keymap 9×`0a 09 nn …`, per-key RGB 7×`0a 07 nn …`).
  **The S98's 0x0A report is 7 bytes, and it has a 1031-byte report 6, so that is a different (newer) protocol. Do NOT send the old packets.**
  Kludge Knight has no config for PID 0150 (its `public/rk/Dev/0150/KB.ini` is 404).
- RK offers an **official web driver** for the S98 (WebHID, Chrome on macOS; linked from rkgaming.com).

## Next step

Learn the protocol by watching the official web driver. Paste `probe/rk-capture.js` into DevTools on that page
before connecting, then do one change at a time (brightness, mode, one colour, one key remap) and save the
`__rkLog` after each. The logger wraps send/receive only and sends nothing itself.
