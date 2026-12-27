# Mouse Control (install and use)

`Mouse Control.app` is a small Mac app (about 1 MB, Apple Silicon and Intel) for the Razer Basilisk V3 Pro. It opens
its own window with the settings, and keeps a menu-bar icon. The interface is served from `http://127.0.0.1:47811`, which
works only on that Mac, never from the network. Nothing else (Chrome, Node, Python, Synapse) needs to be installed.

What it does besides showing the window:
- **USB access**: the window uses Apple's web view, which can't reach USB devices, so the app talks to the
  HyperSpeed dongle, or to the mouse on its USB cable, for it.
- **Bluetooth bridge**: Chrome can't reach the mouse's settings over Bluetooth, so the app relays them.
- **Switch profile by app**: changes the mouse's profile when you switch apps, even with the browser closed.
  Works over Bluetooth, the HyperSpeed dongle and the USB cable.

## Build (on this Mac)

```bash
./launcher/build.sh
```

This runs the tests, builds the web UI and the app (Apple Silicon and Intel), signs it, and writes
`release/Mouse Control.dmg` (for installing) and `release/Mouse Control.zip`.

**Signing.** If the login keychain has a code-signing certificate named **Mouse Control Local Signing**, the build signs
with it; otherwise it signs ad-hoc. Use the certificate: macOS ties Input Monitoring and Bluetooth permission to the
signature, and with ad-hoc signing every rebuild loses them (the app then shows the permission as granted in System
Settings but can't open the dongle). The certificate is a self-signed one made once with `openssl` (code-signing
usage only) and imported into the login keychain; it isn't an Apple Developer ID, so Gatekeeper still blocks the first
launch on other Macs (see step 3 below).

## Install (on another Mac)

1. Copy `release/Mouse Control.dmg` over (AirDrop, USB, cloud drive) and double-click it.
2. In the window that opens, drag **Mouse Control** onto **Applications**, then eject the disk image.
   (The zip works too: unzip it and drag the app into Applications.)
3. First launch only: the app isn't from the App Store or signed with an Apple Developer ID, so macOS blocks it. Do one of these:
   - Double-click it, click **Done** on the warning, then go to **System Settings → Privacy & Security**. Scroll down to
     "Mouse Control was blocked" and click **Open Anyway**.
   - Or in Terminal: `xattr -dr com.apple.quarantine "/Applications/Mouse Control.app"`
4. Quit Razer Synapse if it's installed (don't run both), then open Mouse Control. Its window opens and a mouse icon
   appears in the menu bar; it connects to the mouse by itself (or click **Connect**).
5. Permissions macOS asks for, once:
   - **Bluetooth**: the first time the mouse is used over Bluetooth. Allow it.
   - **Input Monitoring**: needed for the **dongle and the USB cable** (macOS only lets an app talk to a mouse's USB interface with
     it). Without it the window can still use the mouse over Bluetooth. Clicking **Connect** (or turning on **Switch profile by app**) shows the prompt once; open **System
     Settings → Privacy & Security → Input Monitoring**, turn **Mouse Control** on, then quit and reopen the app.
     The app never records input; it only sends Razer settings commands.
6. Nothing to do for startup: the app adds itself to **Login Items** the first time it runs and starts in the
   background (menu-bar icon only) after each restart.

Cost: nothing. The one thing a paid Apple Developer Program membership (US$99/year) would add is a Developer ID
signature plus notarization, which removes the first-launch warning in step 3. Everything else works without it.

Requirements: macOS 13 or later. Optional: **Open in Browser** (menu-bar icon or app menu) opens the same page in
Chrome, Edge or Brave instead; there the browser talks to the dongle itself and needs its own Input Monitoring.

## Use

- **Open at Login**: turned on the first time the app runs (System Settings > General > Login Items lists it as
  Mouse Control). At login it starts in the background, menu-bar icon only; opening it by hand opens the window.
  Turn it off with **Open at Login** in the menu-bar menu.
- **Window**: closing it leaves the app running in the menu bar (and removes its Dock icon); **Open Mouse Control**
  brings it back. Quit with ⌘Q or from the menu-bar icon.
- **Menu-bar icon**: shows the battery level and the current DPI (read when you open the menu, over Bluetooth, the dongle or the cable), the app in front, the last profile switch, a **Switch profile by app** toggle,
  **Choose apps…**, **Open Mouse Control** and **Quit**. The app has no Dock icon.
- **Low battery notification**: one at 20% and one more at 10%, not while charging; charging (or a reading above 30%)
  resets it. The app reads the battery every 10 minutes for this (a read only; a mouse that's asleep just doesn't
  answer). macOS asks once to allow notifications. **Low Battery Notification** in the menu turns it off. To see a sample,
  quit the app and run `open "/Applications/Mouse Control.app" --args --background --test-low-battery`.
- **Live DPI**: the mouse announces DPI changes itself, so the menu updates at once and nothing is polled. A small overlay
  shows the new DPI in the bottom-right corner for 2 seconds; **Show DPI on Screen** in the menu turns it off. Over the
  dongle or the cable this needs Input Monitoring.
- **Apps page** (in the UI): turn switching on, pick a profile per app, and one for every other app. Rules are kept in
  `~/Library/Application Support/Mouse Control/app-profiles.json`.
- **Profiles page**: list, detect the active profile, create a profile as a copy, delete, and **Make active** (Bluetooth).
  **Back up profiles** exports every profile to a JSON file and imports one back. Import shows what it will do first,
  writes only settings that differ (each one read back), and never deletes a profile.
- Settings live on the mouse itself, so it keeps them after you quit the app.
- To update: rebuild on this Mac and replace the app on the other one. With the same signing certificate the
  permissions carry over; otherwise remove Mouse Control from Input Monitoring and allow it again.

### Bluetooth vs. USB (dongle or cable)

The cable works like the dongle. While it's plugged in the mouse answers only there (the dongle replies "no mouse"), so
the app uses the cable first and the dongle otherwise, checking on every command.

| | Dongle (HyperSpeed) or USB cable | Bluetooth (through the app) |
|---|---|---|
| DPI stages, sleep timer | ✓ | ✓ |
| Current DPI, add/remove stage, polling rate, scroll wheel | ✓ | — |
| Brightness, buttons | all profiles | profile 1 only |
| Lighting colour (static / spectrum) | ✓ | all profiles |
| Create / delete profiles | ✓ | — |
| Make a profile active | bottom button on the mouse | ✓ ("Make active") |
| Switch profile by app | loads the profile's DPI stages, brightness and buttons into the **live** settings (not colours; not kept after the mouse restarts) | real profile switch |
| Export colours | — (over USB the mouse reports the live colour, not the saved one) | ✓ |

## Safety

- The app answers only this Mac (`127.0.0.1`), checks the Host header, accepts only JSON POSTs from pages on
  `127.0.0.1:47811` (and the dev server `127.0.0.1:5173`).
- Every command goes through an allowlist of formats verified on this mouse: `launcher/ble.swift` (Bluetooth) and
  `launcher/hid.swift` (USB). USB writes are limited to the exact formats the page uses, each verified on this
  mouse, with value ranges checked; the build tests that list against every write the page can build.
- Never sent: firmware/bootloader and reset-flash commands (USB `06/0A`, `00/03`, `00/04`, `05/08`; Bluetooth
  `01 02 00 00`). Left click on the normal layer can't be remapped away from left click.

Backups and "restore to original" baselines in the button editor are saved per browser: the app's window, Chrome and
the dev server (`127.0.0.1:5173`) each keep their own.
