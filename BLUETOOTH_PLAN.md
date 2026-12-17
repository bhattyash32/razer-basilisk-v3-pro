# Bluetooth support plan

Goal: use the same app to change the Basilisk V3 Pro's settings while it's connected over Bluetooth.

## What we know (verified on this mouse, 2026-12-05)

- Chrome can't reach the settings channel over Bluetooth. macOS exposes it only as a Bluetooth LE vendor service
  (`52401523-…`, write `…1524`, replies on `…1525`), which a native Mac app can use.
- Format: request `[req id, payload len, 00, 00, key0..key3]` (+ payload in 20-byte chunks). Reply: 8-byte header
  `[req id, data len, 00 00 00 00 00, status]` (`02` = OK), then data chunks. Numbers are little-endian.
- Verified: battery read, DPI-stage read, DPI-stage write + restore.
- Protocol reference: OpenSnek (Apache-2.0), which ships Bluetooth support for this mouse.

## How it fits together

```
Chrome (web UI) ──HTTP, same origin──▶ Mouse Control.app (launcher, 127.0.0.1:47811)
                                           ├─ serves the web UI (as today)
                                           └─ /api/ble/* ──CoreBluetooth──▶ mouse (vendor service)
```

- **The launcher becomes the bridge.** It already serves the UI on `127.0.0.1:47811`, so the UI can call `/api/ble/*`
  on the same address. The rules we set for a bridge still hold: loopback only, Host check, and an Origin allowlist
  (`http://127.0.0.1:47811`, plus `http://127.0.0.1:5173` only for development).
- **The UI doesn't change much.** Every screen already talks to the mouse through one function, `send(cmd)`. A new
  Bluetooth device type translates each USB-style command into the matching Bluetooth key, and converts the reply
  back into the USB layout the screens already understand. That's the same trick the demo simulator uses.
- **Unsupported settings are hidden**, not broken: polling rate, scroll mode / acceleration / smart-reel, lighting
  effects other than static, clutch and profile-button remaps. Over Bluetooth those get a short "only with the dongle" note.

## Safety rules (unchanged)

- The bridge only forwards keys on an allowlist. Reads are allowed; each write key is added only after its exact
  bytes pass a test you approve (show bytes → your OK → write → read back → restore).
- Never sent: key `01 02 00 00` (mode write; known to leave the radio blinking), anything firmware-related.
- One request at a time; replies matched by request id (the stray `01 … 03` at subscribe time is ignored).

## Steps

1. ✅ **Bridge in the launcher** (done 2026-12-05: `launcher/ble.swift`; battery + DPI reads verified through it; foreign
   origins, wrong content type, GET, bad Host, the mode-write key, unlisted writes and wrong lengths all refused). Add the CoreBluetooth connection and `POST /api/ble/status`, `POST /api/ble/exchange`
   (body: request bytes; returns status + data). Key allowlist, Origin/Host checks, 3-second timeout, auto-reconnect.
   Allowed at first: the reads below, plus the already-verified DPI-stage write.
2. ✅ **Bluetooth device in the web app** (done 2026-12-05: `web/src/ble.ts` + golden tests; Connect falls back to
   Bluetooth through the launcher; verified on the mouse: "Connected · Bluetooth", battery 100%, DPI stages 1800/2500/
   3000/4000/4500 with stage 4 active; other settings show "—" and writes are refused for now). `ble.ts`: the translator + golden tests (like `protocol.test.ts`), using the
   verified replies as fixtures. Connect flow: the Connect button offers "Bluetooth" when the launcher reports the mouse.
   Status line shows "Connected · Bluetooth".
3. ✅ **Read-only pass in the app** (done 2026-12-05: charging, sleep, low-battery, profiles, brightness, colour/effect and all
   button mappings, both layers, read and shown; polling rate and scroll-wheel cards swapped for a "use the dongle" note.
   Details in probe/PHASE3.md). Battery, charging, DPI stages, sleep timer, brightness per zone, button mappings,
   profile list and active profile — all reads, shown in the UI. No writes yet.
4. **Write tests, one feature at a time** (each needs your OK on exact bytes, with restore):
   a. Does a DPI write with target `01` save to profile 1 or only the live settings? (read before/after a power cycle)
      Likely saved: the lighting key with target `01` was saved and applied live (verified with a power cycle).
   b. ✅ Sleep timer (`05 04`), verified 2026-12-05.
   c. Brightness per zone (`10 05 <profile> <led>`): ✅ verified 2026-12-05 on the wheel. Static colour and spectrum: ✅ verified 2026-12-05 on the live key `10 03 00 <led>` (does not change stored profile 1). Saved key `10 03 01 <led>`: ✅ verified 2026-12-05, survives a power cycle and also applies live; the mouse may not answer for a moment right after it.
   d. ✅ One button remap + restore (`08 04 01 35` + `[01, slot, 00, cat, len, d0..d4]`), verified 2026-12-05 (normal layer; Hypershift with byte 2 = `01` verified and turned on in the app the same day).
   e. Profiles: active profile (`03 82` / `03 02`), list (`03 80`). Create/delete last, like we did on USB.
      ✅ 2026-12-05: selector verified with one profile (unassigned 02 rejected with status 03; select 01 accepted).
      ✅ Switch 1 → 2 → 1 verified the same day with a second profile (created over the dongle).
      ✅ Settled with profile 2 at 4400: target n = profile n, target 0 = active mirror. Target 1 is always profile 1.
      ✅ App (2026-12-05): active via `03 82`, profiles 2–5 read via target n (view-only), "Make active" via `03 02` — checked in the app (1 → 2 → 1).
      ✅ DPI-table write to target 2 verified 2026-12-05 (changes only profile 2); on in the app for profiles 1–5.
      ✗ Brightness write to target 2 (inactive) is ACKed but not stored (2026-12-05). ✅ Effect write to target 2 is stored; on in the app for 2–5 (in-app check pending a second profile). Button
        writes to 2–5 are untested. Lighting/buttons on 2–5 stay view-only.
5. ✅ **Turn each verified write on in the app** (done 2026-12-05: DPI stages (5 stages), sleep, brightness per zone and
   normal-layer button Save on profile 1, each tested in the app with read-back and restored. Over Bluetooth the app hides:
   add/remove stage, set-DPI-directly, Try, profile create/delete). Static colour and spectrum turned on
   2026-12-05 via the saved key `10 03 01 <led>`).
   Original step:, with read-back verification as today.
6. ✅ **Rebuild the launcher zip** and update the install notes (done 2026-12-05: `launcher/README.md` covers signing,
   Bluetooth and Input Monitoring permissions, the menu bar, switching by app, backups, and a Bluetooth-vs-dongle table).

## Not covered

- Using Bluetooth from the plain dev server or another browser without the launcher (Chrome can't reach the channel).
- Settings Razer doesn't offer over Bluetooth on this firmware (see the hidden list above).
