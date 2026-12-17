# Phase 2 – writes (log)

Each write command type gets its exact bytes approved before it is first sent. Each one is verified by reading the value back.

## Confirmed

| Command | class/id | size | args | Verified |
|---|---|---|---|---|
| Set DPI (current) | 04/05 | 07 | `01 XH XL YH YL 00 00` (01 = VARSTORE) | 2026-12-05: 4000 → 3200 (read back) → 4000 (read back). The device echoes the request with status 02. |

| Set DPI stages | 04/06 | 26 | `01 ACTIVE COUNT` + COUNT × `[n XH XL YH YL 00 00]` | 2026-12-05: stage 5 4500 → 4400 → 4500, full 80-byte args read back exact; active DPI unaffected. |

| Set polling rate | 00/05 | 01 | `01`=1000, `02`=500, `08`=125 Hz | 2026-12-05: 1000 → 500 (read back) → 1000 (read back). The legacy command works on this device; `00/40` was not needed. |

| Set sleep timer | 07/03 | 02 | `HI LO` seconds (big-endian) | 2026-12-05: 300 → 360 (read back) → 300 (read back). |

| Set LED brightness | 0F/04 | 03 | `01 LED LEVEL` | 2026-12-05: wheel (01) 0 → 255 (read back; the wheel visibly lit up) → 0 (read back). |
| Set LED effect | 0F/02 | 09 (static) / 06 (spectrum) | static: `01 LED 01 00 00 01 R G B`; spectrum: `01 LED 03 00 00 00` | 2026-12-05: wheel spectrum → static red (read back) → spectrum (read back). The user saw red, after a brief transition through another color (probably the firmware fading from the previous frame). |
| Set smart-reel | 02/17 | 02 | `01 VALUE` (00 off, 01 on) | 2026-12-05: on → off (read back) → on (read back). |

Note: on a successful write the reply is the request echoed back with byte 0 = `02`.

## Baseline state read 2026-12-05 (restore to these values)

| Setting | GET class/id | Reply args | Value |
|---|---|---|---|
| DPI stages | 04/86 (args `01`) | `01 04 05` + 5 × `[n XH XL YH YL 00? 00?]` | active 4 of 5: 1800 / 2500 / 3000 / **4000** / 4500 |
| Polling | 00/85 | `01` | 1000 Hz |
| Sleep timer | 07/83 | `01 2c` | 300 s |
| Low-battery threshold | 07/82 | `55` | raw 0x55 (meaning not yet known) |
| Scroll mode | 02/94 (args `01`) | `01 00` | tactile |
| Scroll acceleration | 02/96 | `01 00` | off |
| Smart-reel | 02/97 | `01 01` | on |
| Brightness LED 00 | 0F/84 | status 03 | **failure**: ID 00 not valid |
| Brightness wheel (01) / logo (04) | 0F/84 | `01 01 00` / `01 04 00` | **0/255**. The user confirmed all LEDs are physically off, so the read is accurate. |

## Pending (reads first, then propose writes)

RGB (wheel, logo and underglow).

RGB scan, 2026-12-05 (brightness GET 0F/84 `01 LED` for IDs 0x00–0x1F):
- Accepted: **`01` (wheel), `04` (logo), `0a` (underglow, inferred)**. Every other ID returned status 03.
- All three are at brightness 0. The user confirmed the lights are physically off.
- Effect GET 0F/82 (`01 LED`): each replies `00 LED 03 00…`. `03` = spectrum cycling in OpenRazer's extended-matrix effect IDs. So the effect is still configured; only the brightness is 0. The leading `00` (instead of the `01` sent) is unexplained.
- **The effect GET also returns the colors.** After static red it replied `00 01 01 00 00 01 ff 00 00`, which is the same layout as the SET args. So the current effect and color of each zone can be read back.
- 2026-12-05: logo (`04`) static red and underglow (`0a`) static green were each set, read back and seen by the user, then restored to spectrum and brightness 0. **LED IDs confirmed: 01 wheel, 04 logo, 0a underglow.**

## Phase 2 status: COMPLETE (2026-12-05)

Every listed setting has a write confirmed by reading it back. Per-LED underglow colors (LampArray or a Razer matrix frame) are not done yet. They are optional.
