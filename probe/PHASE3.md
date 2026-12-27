# Phase 3 – button remapping and onboard profiles

## Research (razerqdhid docs, wired Basilisk V3 PID 0x0099. Machine-translated and unverified on our device)

Source: github.com/geezmolycos/razerqdhid → docs/basic-en.md, cmd_basic-en.md, cmd_button-en.md, cmd_profile-en.md.

### The first argument byte is a PROFILE number, not "VARSTORE"
- `00` = **direct**: takes effect immediately, is NOT saved, and is lost at power-off.
- `01`–`05` = onboard profiles (white, red, green, blue, cyan). These are stored in flash.
- ⇒ Every Phase 2 test that used `01` wrote **onboard profile 1**. All of them were restored to their original values.
  The web UI also writes profile 1 (persistent). Whether profile 1 is the *active* profile still needs checking.

### Profile commands
| Cmd | class/id | Data |
|---|---|---|
| total profile count | 05/8A | 1 B (expect 5) |
| available (enabled) count | 05/80 | 1 B |
| profile list | 05/81 | total, then the enabled profile numbers |
| create / delete profile | 05/02 | profile number (create and delete are documented with the same ID, which is ambiguous; **do not use**) |
| profile info | 05/88 read, 05/08 write | writable only right after creation (**do not use**) |

No command for setting the active profile is documented. Switching is only done through a button bound to function 0x07.

**Resolved from source (public/py/qdrazer/device.py, 2026-12-05):** `new_profile` = **05/02**, `delete_profile` = **05/03**,
both with 1 byte = the profile number (the docs' "0502 for both" is a typo). `delete_profile` is never called in the code, so it is unexercised.
Profile info: read 05/88 args `profile offH offL` → reply `profile offH offL sizeH sizeL` + 64-byte chunk (data size 0x45);
write 05/08 `profile off len chunk`. Per the code and docs this is an optional Synapse metadata blob (name, IDs). There is no active-profile get/set
in the code. Switching is only via a button function 07 (01 next, 02 prev, 03+N fixed, 04 next-wrap, 05 prev-wrap).
Create sequence in the tool: create → write each setting (scroll, polling, DPI, stages, buttons, info, LEDs).

### Button function
GET 02/8C, SET 02/0C, size 0x0A. Args: `profile button hypershift | category len d0 d1 d2 d3 d4`.

Buttons (wired V3): 01 left, 02 right, 03 middle, 04 rear side, 05 front side, 09 wheel up, 0a wheel down,
0e bottom oval, 0f side "aiming" (clutch), 34 tilt left, 35 tilt right, 60 lower button below the wheel, 6a upper button below the wheel.

Categories: 00 disabled · 01 mouse (btn) · 02 keyboard (mod, key) · 03/04/05/0f macro · 06 DPI · 07 profile ·
09 system power · 0a consumer (u16) · 0b double-click · 0c hypershift · 0d key turbo · 0e mouse turbo · 12 scroll-mode toggle.

Example from the doc: tilt-left = Ctrl+C → `01 34 00 02 02 01 06 00 00 00`.

## Confirmed on our device (2026-12-05, read-only)

- Profiles: total **5**, enabled **1**, list `05 01` ⇒ only **profile 1** exists.
- DPI by profile byte: `00` (direct) = 4000, `01` = 4000, `02`–`05` = 1600 (defaults of disabled profiles).
  ⇒ Profile 1 is active, and the direct state mirrors it. **The Phase 2 writes went to onboard profile 1.**
- Button IDs: exactly the wired-V3 set (01 02 03 04 05 09 0a 0e 0f 34 35 60 6a). No others in 0x01–0x7F.
- **Reply byte 2 is NOT an echo of the requested hypershift flag.** It is `01` for wheel up/down, clutch (0f), 60 and 6a, and `00`
  for the rest, in both layers, while the data differs by layer. So the request's 3rd byte selects the layer, and
  the reply's 3rd byte is some other per-button field (meaning unknown).
- Mouse-turbo replies show len=`01` but three data bytes (`68 00 14`) ⇒ "len" may not be a byte count for every category.

### Mapping backup, profile 1 (reply args: profile button ? | cat len d0..d4)

Normal layer:
```
01 01 00 01 01 01 00 00 00 00  left        → mouse left
01 02 00 01 01 02 00 00 00 00  right       → mouse right
01 03 00 01 01 03 00 00 00 00  middle      → mouse middle
01 04 00 01 01 04 00 00 00 00  rear side   → mouse back
01 05 00 01 01 05 00 00 00 00  front side  → mouse forward
01 09 01 01 01 09 00 00 00 00  wheel up    → wheel up
01 0a 01 01 01 0a 00 00 00 00  wheel down  → wheel down
01 0e 00 07 01 04 00 00 00 00  bottom oval → profile next (wrap)
01 0f 01 0c 01 01 00 00 00 00  clutch      → hypershift
01 34 00 02 02 00 50 00 00 00  tilt left   → key Left Arrow
01 35 00 02 02 00 4f 00 00 00  tilt right  → key Right Arrow
01 60 01 06 01 06 00 00 00 00  below wheel (lower) → DPI next (wrap)
01 6a 01 12 01 01 00 00 00 00  below wheel (upper) → scroll-mode toggle
```
Hypershift layer (differences only; everything else is the same as normal):
```
01 09 01 0a 02 00 e9 00 00 00  wheel up    → Volume Up
01 0a 01 0a 02 00 ea 00 00 00  wheel down  → Volume Down
01 34 00 0e 01 68 00 14 00 00  tilt left   → turbo tilt-left 20 ms
01 35 00 0e 01 69 00 14 00 00  tilt right  → turbo tilt-right 20 ms
01 60 01 06 01 02 00 00 00 00  lower       → DPI previous
01 6a 01 06 01 01 00 00 00 00  upper       → DPI next
```

### First remap write (2026-12-05, run twice)
SET 02/0C `00 34 00 02 02 00 04 00 00 00` (profile 0/direct, tilt-left → key "a"): the device echoed it with status 02,
and the profile-0 read-back showed "a" while **profile 1 stayed Left Arrow** (direct and stored layers are separate).
The restore `… 00 50 …` was read back as Left Arrow. Physical effect: **the user confirmed tilt-left typed "a"**. Direct (profile 0) remaps take effect live and immediately,
which makes them a safe "try before saving" layer.

### Saved remap (2026-12-05)
SET 02/0C `01 34 00 02 02 00 04 …` (profile 1): read back "a" in profile 1, **and profile 0 (direct) also changed to "a"**.
The user confirmed tilt-left typed "a". Restoring profile 1 to Left Arrow also brought profile 0 back.

**Model:** direct (00) is the live layer. Writing the *active* stored profile writes flash **and** the live layer.
Writing direct changes only the live layer, and a power cycle reverts it. For the UI this means **Try = write profile 00**,
**Save = write the active profile (01)**, and **Revert = write the backed-up bytes to both**.

### Profile slots, read-only (2026-12-05)
- List `05 01`: only profile 1 is enabled.
- **Disabled slots 2–5 are readable and hold factory defaults:** DPI 1600, stages 400/800/1600/3200/6400 (active 3), smart-reel off,
  LEDs effect `03 01 28 01 00 ff 00` (spectrum with extra params) at brightness **85**, buttons the same as profile 1 except
  clutch (0f) = DPI op 05, tilt L/R = mouse turbo 20 ms.
- Profile 1: as in the backup above (lighting brightness 0, spectrum with no params).
- **Profile info 05/88 `p 00 00` returns status 03 (failure) for every profile, including 1.** Either the arg layout differs on this device or the dongle doesn't support it. It isn't needed.
- Per-profile reads work for DPI, stages, smart-reel (reply echoes the profile byte: `02 00`), LEDs and buttons.
  The polling reply is `01` for every slot (the reply's first byte is the rate, not a profile echo).

### Web UI remap editor (2026-12-05)
web/src/buttons.ts provides Try (profile 00), Save (active profile + live sync), Revert / Revert all (from a localStorage baseline),
and Download backup. Left click on the normal layer is locked in both the UI and protocol.ts. **The user confirmed it works on the device.**
Still to do in Phase 3: profile management (enable profiles 2–5, switch, copy). Needs research first.

### Profile create/delete (2026-12-05, write-verified)
- CREATE 05/02 `02` (`00 1f 00 00 00 01 05 02 02 … crc 04`): echoed with status 02. Count went 1 → 2, list `05 01 02`.
  The new profile 2 holds factory defaults: DPI 1600 and stages 400/800/1600/3200/6400 with stage 3 active.
- DELETE 05/03 `02` (`… 05 03 02 … crc 05`): echoed with status 02. Count back to 1, list `05 01`.
- Profile 1 (DPI 4000, stages 1800/2500/3000/4000/4500) was unchanged throughout.
- ⇒ 05/02 = create and 05/03 = delete, as in the razerqdhid source. Added to web/src/protocol.ts (profiles 2–5 only) with golden tests.
- Still unknown: what happens when the *active* profile is deleted, and how to tell which profile is active
  (no command exists; the direct-layer DPI mirroring the active profile is the best indirect signal).

### Profile switching (2026-12-05, verified)
- Created profile 2 and kept it. The bottom button (function 07/04, next profile with wrap) switched 1 → 2: the live (direct, 00) layer
  then showed profile 2's DPI 1600 and stages. Pressing it again switched back to 1 (live = 4000, profile 1 stages).
- **Active profile detection works indirectly:** the live layer mirrors the active profile, so compare the live DPI stage list
  (count + stages, ignoring the active-stage index) with each enabled profile's list. This only works when the profiles' stage lists differ.
- Profile 2 was deleted while profile 1 was active: list back to [1], profile 1 still active and unchanged.
- Never tested: deleting the active profile.

### Writing an inactive profile (2026-12-05, verified)
SET 04/06 with profile byte `02` (`00 1f 00 00 00 26 04 06 02 04 05 01 07 08 …` crc 26), sent while profile 1 was active:
echoed with status 02, and profile 2's stages read back as 1800/2500/3000/4000/4500 with stage 4 active. Profile 1 and the live layer
(DPI 4000, same stages) were unchanged. ⇒ An inactive profile can be written without affecting the active profile or the live settings.
Profile 2 was then deleted (list [1]).

### Web UI profile manager (2026-12-05, the user confirmed it works on the device)
The user approved the confirmed set commands with profile byte 2–5. In web/src/profiles.ts:
- `readState` reads the list and finds the active profile by stage comparison.
- `createCopy` runs create, then stages, DPI, smart-reel, 3×(effect, brightness), then the buttons that differ, each verified by read-back.
- `remove` never deletes profile 1, the active profile, or anything while the active profile is unknown.
Every per-profile card edits the selected profile. Polling and sleep are device-wide.

### Dangerous / avoid
- `06/0A` reset_flash ("format flash, clear all macros"). **Never send.**
- Device-mode `01` = enter the bootloader. **Never send.**
- Profile info write 05/08: avoid. Create/delete are confirmed (above). **Never delete profile 1 or the active profile** until that case is understood.
- No documented factory reset for button mappings ⇒ **back up every mapping before any remap write.**

## Bluetooth check (2026-12-05, read-only)
- Over Bluetooth the mouse is `BSK V3 PRO`, VID `0x068E`, PID `0x00AC` (not Razer's USB VID 0x1532).
- WebHID shows only input reports: Consumer `0x000C:0x0001` (id 2, 7 B) and two Generic Desktop collections
  (ids 4 and 5, 8 B). **No feature reports**, so no 90-byte control report (the dongle exposes it as feature id 0 on 0x0001:0x0002).
- Nothing was sent (step 2 refused because the control report is absent).
- Conclusion: the app can't change settings over Bluetooth via WebHID. Settings live on the mouse, so configure via the dongle (or cable)
  and they stay when switching to Bluetooth. Untested idea: Razer may use a vendor GATT service over BLE, which Web Bluetooth could
  reach; that would need fresh protocol research.

## Bluetooth, second look (2026-12-05, read-only)
- macOS HID descriptor over BLE (`ioreg`): mouse (report 1), consumer (2), system control (3), two 8-byte vendor-ish inputs (4, 5),
  keyboard (6). No feature or output reports, so no HID command channel. macOS loads Razer's DriverKit driver (`com.razer.appengine.driver`).
- GATT services (CoreBluetooth, `probe/ble-services.swift`, discovery only): Device Information 180A, Battery 180F, and a **vendor
  service `52401523-F97C-7F90-0E7F-6C6F4E36DB1C`** with characteristics `…1524` [write], `…1525` [read, notify], `…1526` [read, notify].
  This looks like a command (write) / reply (notify) channel, probably what Synapse uses over Bluetooth. Packet format unknown.
- Nothing was written. Any write to `…1524` needs the exact bytes approved first.

## Bluetooth protocol research (2026-12-05)
Source: OpenSnek (Apache-2.0, https://github.com/gh123man/OpenSnek), which ships Basilisk V3 Pro Bluetooth support (PID 0x00AC)
validated on hardware. See its `docs/research/BLE_REVERSE_ENGINEERING.md`, `docs/research/BASILISK_V3_PRO_BT_EXTENDED.md`, `docs/DEVICE_SUPPORT.md`.
- Request: write 8 bytes to `…1524`: `[req id, payload len, 00, 00, key0, key1, key2, key3]`; a write then sends payload in 20-byte chunks.
- Reply: notify on `…1525`: 20-byte header `[req echo, data len, …, status @7]` (02 ok, 03 error, 05 bad parameter), then 20-byte data chunks.
- Keys (GET has bit 7 set in byte 2 of the key, like USB): battery `05 81 00 01`, DPI stages `0B 84 01 00` (set `0B 04 01 00`, 38-byte
  payload), sleep `05 84`/`05 04`, low-battery `05 82`/`05 02`, lighting brightness `10 85 01 01`/`10 05 01 00`, buttons `08 04 01 <slot>` + 10 bytes.
- Per OpenSnek on V3 Pro over BT: DPI stages, sleep timeout, battery, per-zone brightness + static colour, button remap (slots 1–5, 9, 10, 52, 53)
  and onboard profiles work. Poll rate, scroll controls, effects other than static, clutch/profile-button remap are not available over BT.
- Avoid: key `01 02 00 00` (mode write) can put the radio into an unstable blinking state.
- Probe ready, not yet run: `probe/ble-read.swift` sends only two GETs: `30 00 00 00 05 81 00 01` and `31 00 00 00 0B 84 01 00`.

## Bluetooth read test (2026-12-05) — VERIFIED
Sent only `30 00 00 00 05 81 00 01` and `31 00 00 00 0B 84 01 00` (user-approved). On macOS, CoreBluetooth delivers an
**8-byte** reply header (not 20): `[req, data len, 00 00 00 00 00, status]`, then the data in chunks of up to 20 bytes.
- An unsolicited `01 00 00 00 00 00 00 03` arrived first (stale error for request id 01; not ours). Match replies by request id.
- Battery: `30 01 … 02` then `ff` → 255/255 = 100%.
- DPI stages: `31 24 … 02` (36 bytes): `04 05` then 5 × 7 bytes `[n, X lo, X hi, Y lo, Y hi, 00, 00]`:
  1800, 2500, 3000, 4000, 4500; active stage 4 (4000 DPI). Matches the USB profile. **Little-endian** (USB is big-endian).

## Bluetooth write test (2026-12-05) — VERIFIED
`probe/ble-write-test.swift`, user-approved bytes. Header `<req> 26 00 00 0b 04 01 00` + 38-byte table in chunks of 20 + 18
(the readback, padded to 38, with only stage 5 changed). Each write → 8-byte ACK `<req> 00 00 00 00 00 00 02`.
- Stage 5 4500 → 4400: ACK 02, readback 4400. Restore → 4500: ACK 02, readback 4500. Final state equals the starting state.
- The stray `01 00 00 00 00 00 00 03` notification appears once per session at subscribe time; ignore replies whose id isn't ours.
- Still unknown: whether `0b 04 01 00` persists to stored profile 1 or only the live layer (OpenSnek calls it the live/projected table).

## Bluetooth read-only pass (step 3), 2026-12-05 — VERIFIED

All GETs, sent through the launcher bridge (no writes). Replies (data after the 8-byte header, status 02 unless noted):

| Key | Reply | Meaning |
|---|---|---|
| `05 85 00 01` | `00` | charging: no (on battery) |
| `05 84 00 00` | `2c 01` | sleep timer 300 s (u16 LE) |
| `05 82 00 00` | `4d` | low-battery threshold raw (USB read `55` earlier; meaning unknown on both) |
| `05 80 00 01` | `01` | battery status |
| `10 80 00 01` | `04 01 0a` | lighting zones: logo, wheel, underglow |
| `10 85 01 <led>` | `00` | brightness 0 on all three zones (lights off); `10 85 00 00` → status 03 |
| `10 83 00/01 <led>` | `03 00 …` (10 B) | zone effect 03 = spectrum (static would be `01 00 00 01 r g b`) |
| `03 80 00 00` | `01` | stored profiles: [1] |
| `03 82 00 00` | `01` | active profile 1 |
| `0B 84 00 00` | (empty) | target 00 has no DPI table; use target 01 |
| `08 84 00/01 <slot>` | 16 B | button mapping, see below |

Button reply: `[slot, flag, n0, h0, n1, h1, …, n6, h6, 00 00]`. The normal-layer function block (cat len d0..d4) is on the even
bytes after the first two, the Hypershift block on the odd ones; `flag` equals USB reply byte 2. All 13 slots matched the
USB dump above byte for byte on both layers (e.g. tilt-left `34 00 02 0e 02 01 00 68 50 00 00 14` → normal Left Arrow,
Hypershift turbo 0x68 20 ms). Targets 00 and 01 returned the same data (only profile 1 exists).

## Bluetooth write tests (step 4 a–c), 2026-12-05 — VERIFIED

Bytes approved by the user in chat; run with `swift probe/ble-write-test2.swift sleep|bright|button` from the Terminal
panel (the Bash tool's shell has no Bluetooth permission: TCC kills it before anything is sent). Every step ACKed status 02.

| Test | Key | Change payload | Read back | Restore payload | Read back |
|---|---|---|---|---|---|
| Sleep timer | `05 04 00 00` | `68 01` (360 s) | `68 01` | `2c 01` (300 s) | `2c 01` |
| Wheel brightness | `10 05 01 01` | `40` | `40` | `00` | `00` |
| Tilt-right remap | `08 04 01 35` | `01 35 00 02 02 00 04 00 00 00` (key A) | normal lane `02 02 00 04 …`, Hypershift `0e 01 69 00 14` unchanged | `01 35 00 02 02 00 4f 00 00 00` | original |

Button payload: `[01, slot, 00, cat, len, d0..d4]` sets the normal layer of profile 1 (byte 2 = layer; Hypershift not tested).
The launcher bridge now allows exactly these: sleep (2 bytes, 60–900 s), brightness `10 05 01 {01,04,0a}` (1 byte),
button `08 04 01 <known slot>` with `[01, slot, 00, …]`. Not yet tested: static colour, Hypershift-layer writes,
profiles, and whether writes survive a power cycle.

## Bluetooth writes from the app (step 5), 2026-12-05 — VERIFIED

Through the launcher bridge, from the web UI, each with read-back, then restored: sleep 5→6→5 min (`68 01`/`2c 01`),
wheel brightness 0→25 %→0 (`40`/`00`), DPI stage 5 4500→4400→4500 (same 38-byte payload as the probe test),
tilt-right Right Arrow→A→Right Arrow (`01 35 00 02 02 00 04/4f 00 00 00`). After the button write to target 01, the
target-00 (live) read showed the new mapping too, so on Bluetooth a profile-1 write is also live.
Bug found and fixed: the button "original" baseline had been saved empty during an earlier connect whose reads all failed;
the app now ignores empty baselines and only records one when every button was read.

## Bluetooth static colour test, 2026-12-05 — VERIFIED (live only)

Approved bytes, `swift probe/ble-colour-test.swift` (Terminal panel). Scroll wheel (LED 01), brightness stayed 0.
Every step ACKed 02.

- Before: live `10 83 00 01` and stored profile 1 `10 83 01 01` both `03 00 00 00 00 00 00 00 00 00` (spectrum).
- `10 03 00 01` + `01 00 00 01 ff 00 00 00 00 00` (static red) → live reads `01 00 00 01 ff 00 00 00 00 00`;
  **stored profile 1 still spectrum**: the target-00 key changes only the live lighting, not the saved profile.
- `10 03 00 01` + `03 00 00 00 00 00 00 00 00 00` (spectrum) → live reads spectrum again. So the spectrum payload
  (inferred, not in OpenSnek for this mouse) works too. Stored never changed, so no stored restore was needed.

Open: writing the stored profile (`10 03 01 <led>`) to make a colour survive power-off is untested.

## Bluetooth saved colour + power cycle, 2026-12-05 — VERIFIED

Approved bytes, `swift probe/ble-colour-stored.swift set|check|restore` (Terminal panel). Wheel (LED 01), brightness 0.

- `set`: live and stored both spectrum → `10 03 01 01` + `01 00 00 01 ff 00 00 00 00 00` ACK 02 → stored reads red,
  **live reads red too** (profile 1 is active, so a saved write also applies live).
- User turned the mouse off and on (stayed on Bluetooth). `check` (reads only): stored red, live red → **the saved colour
  survives a power cycle**.
- `restore`: `10 03 01 01` + `03 00 …` ACK 02, stored reads spectrum. The next request (live spectrum `10 03 00 01`) and the
  read after it got **no reply within 2 s**. A fresh read-only `check` right after: stored spectrum, live spectrum.
  So the saved write had already restored live, and the mouse briefly stopped answering after a saved write
  (likely busy writing flash). Fully restored.

Takeaways: for lighting, write the saved key `10 03 01 <led>` (persists and applies live while profile 1 is active);
the live key `10 03 00 <led>` is lost on power-off. Allow a pause or a retry after saved writes.

## Bluetooth colour from the app, 2026-12-05 — VERIFIED

App sends effects to the saved key `10 03 01 <led>` (bridge allows only static `01 00 00 01 r g b 00 00 00` and spectrum
`03 00 …`). Wheel, through the UI with read-back: static white @ 25 % → static red (`01 00 00 01 ff 28 28 …`) → spectrum →
off (brightness 0). Ends as before: spectrum, brightness 0. Reads that get no reply are retried twice (700 ms apart);
writes are not retried. No retry was needed in this run.

## Bluetooth Hypershift button write, 2026-12-05 — format VERIFIED (script reported FAILED on one flag byte)

Approved bytes, `swift probe/ble-hypershift-test.swift` (Terminal panel). Wheel tilt right (slot 0x35), profile 1. Every write ACKed 02.

- Before: `35 00 02 0e 02 01 00 69 4f 00 00 14 00 00 00 00` (normal Right Arrow, Hypershift turbo tilt-right).
- `08 04 01 35` + `01 35 01 02 02 00 04 00 00 00` → `35 01 02 02 02 02 00 00 4f 04 00 00 00 00 00 00`:
  **Hypershift lane = key A, normal lane unchanged**, so payload byte 2 = `01` selects the Hypershift layer.
  The only difference from my expected bytes: reply byte 1 (the flag that matches USB reply byte 2) went `00` → `01`.
  The script treats any mismatch as a failure, so it ran the restore.
- Restore: `01 35 01 0e 01 69 00 14 00 00` (Hypershift as read) and `01 35 00 02 02 00 4f 00 00 00` (normal, verified)
  → `35 00 02 0e 02 01 00 69 4f …`, identical to before (flag back to `00`).
- So the flag follows the content (it isn't set by the write's layer byte). Its meaning is still unknown, as on USB. The app
  already ignores it when comparing functions.

## Bluetooth Hypershift editing in the app, 2026-12-05 — VERIFIED

Bridge and app now allow button payload byte 2 = `00` or `01` (profile 1). In the app, Hypershift tab: tilt right → A
(Save, verified: `35 01 02 02 02 02 00 00 4f 04 …`), then "Restore original" → turbo tilt (verified: `35 01 02 0e 02 01 00 69
4f 00 00 14 …`). Functions identical to the start, but flag byte 1 stayed `01`. Re-sending the already-approved normal-layer
write `01 35 00 02 02 00 4f 00 00 00` through the bridge (sent twice: the first request had a stray space in the hex, which
the bridge strips, so the bytes were identical) brought it back to `35 00 02 0e 02 01 00 69 4f 00 00 14 …`, exactly as before.
So flag byte 1 looks like "last write was to the Hypershift layer" and is cleared by a normal-layer write; it doesn't change
what either button does.

## Bluetooth profile selector, 2026-12-05 — VERIFIED (single profile)

Approved bytes, `swift probe/ble-profile-test.swift` (Terminal panel). List `03 80 00 00` → `01`; active `03 82 00 00` → `01`;
select `03 02 00 00` + `02` (not assigned) → **status 03, rejected**, active still `01`; select `03 02 00 00` + `01`
(already active) → status 02, active `01`. Nothing changed.
A real switch (1 → 2 → 1) needs a second profile. Note OpenSnek's target model for this mouse over Bluetooth: target 0 =
read-only mirror of the active profile, 1 = base/live profile (all our writes so far), 2–5 = stored profiles.
So while another profile is active, the app's Bluetooth writes (target 1) would not edit the active profile.

## Bluetooth profile switch 1 → 2 → 1, 2026-12-05 — VERIFIED

Profile 2 was created over the dongle (app's "Copy profile 1 here", all steps ✓), so it is identical to profile 1.
Over Bluetooth: `03 80` → `01 02`; targets 3–5 hold factory DPI (400/800/1600/3200/6400), target 2 = copy of profile 1,
so USB profile n = Bluetooth target n for stored profiles.
`swift probe/ble-profile-test.swift switch` (approved bytes): active `01` → select `03 02 00 00` + `02` ACK 02 → active `02`
→ select `+ 01` ACK 02 → active `01`. Every step as expected; the mouse ends on profile 1.
While profile 2 was active, target 0 (`0B 82 00 00`) and target 1 (`0B 84 01 00`) both showed 1800/2500/3000/4000/4500,
but the two profiles are identical, so this can't tell whether target 1 follows the active profile. To settle it, make
profile 2 different first (e.g. stage 5 = 4400 over the dongle).

## Bluetooth target model settled, 2026-12-05 — VERIFIED

Profile 2's stage 5 was set to 4400 over the dongle (profile 1 stays 4500). Then over Bluetooth, approved bytes,
`swift probe/ble-profile-test.swift switch`: select 02 ACK 02 → active `02`; while on profile 2:
- target 0 `0B 82 00 00` → stage 5 **4400** (mirrors the active profile)
- target 1 `0B 84 01 00` → stage 5 **4500** (always profile 1, does NOT follow the active profile)
- target 2 `0B 84 02 00` → stage 5 **4400** (profile 2's stored table, full format with stage ids)
select 01 ACK 02 → active `01`. Mouse ends on profile 1.

So on Bluetooth: target n = stored profile n (1–5), target 0 = read-only mirror of whichever is active, `03 82` = active id.
The app's Bluetooth writes (all target 1) always edit profile 1, which is also live only while profile 1 is active.
Writes to targets 2–5 are untested.

## App: multiple profiles over Bluetooth, 2026-12-05

- Active profile is read from the mouse (`03 82 00 00`), not guessed from DPI stages.
- Profiles 1–5 are read from their own targets (`0B 84 p 00`, `10 85 p led`, `10 83 p led`, `08 84 p btn`) — reads only.
- "Make active" on a profile card sends the verified switch `03 02 00 00` + id; the bridge allows exactly that (1 byte, 1–5).
- Writes still go to target 1 only. Over Bluetooth, profiles 2–5 are view-only (Save hidden, button Save/Restore off).
- Checked in the app: profile list `01 02`, profile 1 shown Active, profile 2 opened view-only with stage 5 = 4400.
- After waking the mouse: profile 2 read all 13 buttons (view-only, Save off, Restore all off).
- "Make active" in the app: 1 → 2 (app showed "✓ Profile 2 is active") → 1 ("✓ Profile 1 is active").
  Direct read afterwards: `03 82` → `01`, `03 80` → `01 02`. Mouse ends on profile 1.
- Auto-fallback (2026-12-05): dongle connected but mouse on Bluetooth → the app switches to Bluetooth by itself;
  with no dongle remembered it connects over Bluetooth on load. Confirmed by the user in Chrome.

## Bluetooth write to stored profile 2 (DPI stages), 2026-12-05 — VERIFIED (with a quiet moment)

`swift probe/ble-profile2-write.swift` (approved bytes), profile 1 active throughout:
- gate reads ✓ (active 01, list 01 02, p2 …/4400, p1 …/4500)
- `0B 04 02 00` + 38 bytes (stage 5 = 4300) → ACK 02; p2 read back …/4300 ✓; p1 unchanged …/4500 ✓
- then the mouse went quiet: live-mirror read (`0B 82 00 00`), the restore write (stage 5 = 4400), and the next two reads
  all got no reply within 3 s.
- Read-only check through the bridge right after: active `01`; p2 = …/4400 (**restore applied**); p1 = …/4500;
  live mirror = profile 1's table (4500). Mouse back to its starting state.
So target 2 takes the same DPI-table write as target 1 and it changes only profile 2. Lighting and buttons on targets 2–5
are still untested.
- Turned on in the app (2026-12-05): DPI stages save to any stored profile over Bluetooth (`0B 04 p 00` + 38 bytes; the
  launcher allows p = 1–5). Checked on profile 2 in the app: 4400 → 4300 "✓ DPI stages saved" (read: p2 …/4300, p1 and
  live unchanged) → 4400 "✓ DPI stages saved" (read: p2 back to the original). Lighting/buttons on 2–5 stay view-only.

## Bluetooth lighting write to stored profile 2, 2026-12-05 — brightness NOT stored

`swift probe/ble-profile2-lighting.swift` (approved bytes), profile 1 active, wheel (LED 01):
- gate: active 01; p2 brightness 00 + spectrum; p1 brightness 00; p1 and live effect recorded as static `ff 28 28`
  (changed since the last lighting test, not by these probes).
- `10 05 02 01` + `40` → ACK 02, but p2 read back **00**. Restore ran: `10 03 02 01` + spectrum (already spectrum) ACK,
  `10 05 02 01` + `00` ACK; reads p2 spectrum / 00; active 01.
- Bridge reads afterwards: p1 brightness 00 on all zones, p2 00 on all zones, p1 + live effect still `ff 28 28`,
  p2 spectrum. The 40 did not land anywhere we can see. (Target 3, which doesn't exist, reads wheel brightness `55`.)
So a brightness write to an inactive profile is acknowledged but not kept. The effect write to target 2 was not reached
(the probe stopped at the brightness check). Lighting on profiles 2–5 stays view-only in the app.

## Bluetooth colour (effect) write to stored profile 2, 2026-12-05 — VERIFIED

`swift probe/ble-profile2-colour.swift` (approved bytes), profile 1 active, wheel (LED 01), brightness not touched:
gate ✓ (active 01, p2 spectrum, p1 + live recorded `ff 28 28`) → `10 03 02 01` + static red ACK 02 → p2 reads red ✓,
p1 and live unchanged ✓ → restore `10 03 02 01` + spectrum ACK → p2 spectrum ✓ → active 01 ✓. All steps passed.
So on an inactive profile the effect/colour is stored, but brightness (`10 05 02 <led>`) is not (see above).
- Turned on in the app (2026-12-05): over Bluetooth, colour/effect (static or spectrum) saves to profiles 2–5 via
  `10 03 p <led>` (launcher allows p = 1–5); brightness and "Off" are locked there. Golden test matches the verified
  bytes. Not yet checked in the app on the mouse: the user deleted profile 2 (list now `01`).

## Phase 4 groundwork, 2026-12-05

- Mouse Control is now a menu-bar app (LSUIElement) with per-app rules (launcher/apps.swift,
  ~/Library/Application Support/Mouse Control/app-profiles.json) and an Apps page in the web app. Bluetooth switching uses
  the verified `03 02 00 00` + id. Not yet exercised on the mouse (only profile 1 exists).
- Dongle from the app itself (launcher/hid.swift, IOKit, read-only allowlist): needs **Input Monitoring** (the 90-byte
  feature report is only on the Mouse collection, usage 01/02). Builds are now signed with a local self-signed
  "Mouse Control Local Signing" cert (login keychain) so the permission survives rebuilds.
- GetReport must use a 90-byte buffer (a 91-byte buffer came back as all zeros). Read OK via the app:
  firmware 2.1, battery 98%.

## Dongle live-layer (profile 00) writes from the Mouse Control app, 2026-12-05 — VERIFIED

`python3 probe/hid-live-test.py` (approved bytes, sent by the app through /api/hid/exchange), all steps passed:
- 04/06 profile 00, stage 5 → 4300: live read back 4300; profile 1 stayed 4500. Restored to 4500 ✓.
- 0F/02 profile 00 wheel static red: live read back red. Restored to static white ✓.
- 0F/04 profile 00 wheel brightness 40: live read back 40; profile 1 brightness stayed 00 (reply echoes profile 01).
  Restored to 00 ✓.
- Note: 0F/82 (effect read) for profile 01 echoes profile byte 00 — over the dongle the effect read may always be live.
The app's dongle allowlist now permits exactly these shapes, live layer only: 04/06 (5 stages), 0F/02 static, 0F/04.
These are the building blocks for dongle per-app switching (load a profile's settings into the live layer).

## Dongle per-app switching (2026-12-05)
`launcher/hidswitch.swift` (`HidSwitcher`, after `BleSwitcher` in `AppWatcher.switchers`). USB has no "select profile"
command, so a switch copies stored profile N into the live layer (profile 00): DPI stages (04/86 → 04/06, 5-stage only),
brightness for leds 01/04/0A (0F/84 → 0F/04), and buttons on both layers that differ from live (02/8C → 02/0C; left
click on the normal layer is never touched). Colour isn't copied (the 0F/82 read echoes live). Not saved: on power-up the
mouse runs its active stored profile again. `RazerHid.allowed` now also allows 02/0C with profile 00, exact shape only.
- Dry run (reads only): `python3 probe/hid-switch-dryrun.py N` prints the exact frames a switch would send.
- Test: switching on, every other app → profile 1: "Profile 1 (Dongle)", 4 writes (stages + 3 brightness, all equal to
  live), read back unchanged ✓. Default → profile 2 (not on the mouse): refused before any write ✓. Switching then turned
  off again (as it was).

## Export / import of all profiles (2026-12-05)
`web/src/backup.ts` + Profiles view "Back up profiles" card. Export reads every stored profile (stages, DPI, smart-reel,
effect + brightness per zone, both button layers) into `mouse-profiles-YYYY-MM-DD.json` (format
`mouse-control-profiles`, version 1). Reads the connection can't do are stored as null. Import validates the file
(ranges, known buttons/zones, static/spectrum effects only), shows a review dialog (update / create / skipped / left as
is), then writes only settings that differ, each read back. Uses only the confirmed per-profile set commands; missing
profiles are created over the dongle (05/02) only; nothing is deleted; left click on the normal layer is never written;
writes Bluetooth can't do (brightness/buttons on 2–5, DPI, smart-reel) are skipped before sending.
- Tests: `src/backup.test.ts` (sim): export writes nothing; import onto same mouse writes nothing; restores exactly the
  changed settings; creates profile 3 and leaves profile 2 alone; Bluetooth limits skipped; bad files refused ✓.
- Demo mode in the app (127.0.0.1:47811/?demo): export, review dialog, import (profile 1 updated, profile 3 created,
  12 settings written), bad file refused ✓. Not yet run on the real mouse.
- Real mouse export (dongle, 2026-12-05, reads only via `probe/export-profiles.ts`): `probe/mouse-profiles-2026-12-05.json`,
  profile 1: stages 1800/2500/3000/4000/4500 (stage 4), DPI 4000, smart-reel on, 26 buttons, all brightness 0; file passes
  the import check. Caveat: wheel effect exported as static white = the LIVE colour (0F/82 echoes live over USB); over
  Bluetooth profile 1's stored wheel colour read ff 28 28 earlier. So colour in a dongle export may be the live colour.
- Fix (2026-12-05, user's choice): dongle exports leave colours out (effect null; import then leaves colours alone).
  Bluetooth exports still include them. Re-exported: effects null, brightness 0 ×3, 26 buttons ✓.
  Same root cause still in "Copy profile N here" over the dongle (createCopy reads 0F/82 → copies the live colour).
- Fix: "Copy profile N here" over the dongle no longer copies colours (left at default, noted in the dialog and result); brightness, stages, buttons still copied. Test added ✓.
- Real mouse (2026-12-05): profile 2 created in Chrome via "Copy profile 1 here" (dongle). Read back: profiles [1,2]; profile 2 stages/DPI/smart-reel/brightness/26 buttons = profile 1; profile 1 unchanged vs backup ✓. Colours not verifiable over USB (read echoes live).
- Real mouse: profile 2 stages → 400/800/1600/3200/6400 (stage 3) saved in Chrome. Read back: p2 = new stages; p1 and live unchanged (…/4500, stage 4) → profile 1 is active and now detectable ✓.
- Real mouse per-app switching over the dongle (2026-12-05): TextEdit → 2, others → 1. TextEdit front → "Profile 2 (Dongle)", live stages 400–6400 (stage 3) ✓; Terminal front → "Profile 1 (Dongle)", live back to 1800–4500 (stage 4) ✓; stored profiles 1 and 2 unchanged ✓. Switching then turned off, rule removed.
- Native window (2026-12-14, other Mac): dongle through the app. Save stages from the window, profile 2 stage 5 6400 → 6000 → 6400: "✓ DPI stages saved" both times; reads: only profile 2 changed, then restored; profile 1 and live unchanged ✓.
- Live DPI (2026-12-22, dongle): each DPI-button press sends input report 05 = `05 02 xHi xLo yHi yLo …`; the app only listens (`launcher/dpi.swift`). Menu and overlay follow it, confirmed on the mouse ✓. Bluetooth not tested.
- USB cable (2026-12-27, PID `0x00AA`): same interfaces and report sizes as the dongle; with the cable in, the dongle answers
  firmware reads with status 4. All reads work through the app. Approved write over the cable: 04/06 profile 2 stage 5
  6400 → 6000 → 6400, both read back ✓, profile 1 and live unchanged ✓. The app prefers the cable (`launcher/hid.swift`).
  Live DPI over the cable: the same report 05 on each DPI-button press ✓. Unplugging: the app moves to the dongle without a restart ✓.
