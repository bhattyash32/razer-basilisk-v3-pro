# Mouse Control for the Razer Basilisk V3 Pro (macOS)

A small Mac app that replaces Razer Synapse for the **Basilisk V3 Pro**. It works over the **HyperSpeed dongle** and over
**Bluetooth**. Everything runs on your Mac: no account, no cloud, no background services from Razer.

> Not affiliated with or endorsed by Razer. Use at your own risk. It never sends firmware, bootloader or reset commands.

![Buttons](docs/screenshots/buttons.png)

<table>
  <tr>
    <td><img src="docs/screenshots/performance.png" alt="Sensitivity: DPI stages and polling rate"></td>
    <td><img src="docs/screenshots/lighting.png" alt="Lighting per zone"></td>
    <td><img src="docs/screenshots/profiles.png" alt="Profiles and backup"></td>
  </tr>
  <tr><td align="center">Sensitivity</td><td align="center">Lighting</td><td align="center">Profiles</td></tr>
</table>

These screenshots are from demo mode (`?demo`), which uses a simulated mouse.

## What it does

- **Buttons**: remap any button, including Hypershift (second layer) mappings.
- **Sensitivity**: up to 5 DPI stages, the active stage, and the polling rate.
- **Lighting**: static colour or spectrum, and brightness per zone (scroll wheel, logo, underglow).
- **Power and wheel**: sleep timer, scroll mode, scroll acceleration and Smart Reel.
- **Profiles**: up to 5 stored on the mouse. You can copy, delete, back up to a file and restore.
- **Switch profile by app**: changes the profile when you switch to another app.
- **Menu bar**: battery level and current DPI. It starts at login in the background.

## Install

1. Download [`release/Mouse Control.dmg`](release/Mouse%20Control.dmg) and open it.
2. Drag **Mouse Control** onto **Applications**.
3. First launch: the app is self-signed rather than signed with an Apple Developer ID, so macOS blocks it once. Open it,
   then go to **System Settings → Privacy & Security** and click **Open Anyway**. Or run:
   ```bash
   xattr -dr com.apple.quarantine "/Applications/Mouse Control.app"
   ```
4. Quit Razer Synapse if it's installed. Don't run both at once.
5. For the dongle: go to **System Settings → Privacy & Security → Input Monitoring**, turn on **Mouse Control**, then
   quit and reopen it. Bluetooth works without this.

Requires macOS 13 or later, on Apple Silicon or Intel.

SHA-256 of `Mouse Control.dmg`:

```
238a4714a78911a4dffd0021e1dd2d5cc7291eeeebfc31359e557574285f7497
```

Check your download with `shasum -a 256 "Mouse Control.dmg"`.

## Build from source

```bash
./launcher/build.sh
```

The build needs the Xcode Command Line Tools and Node.js. It runs the tests, builds the web UI and the app, signs the app
and writes `release/Mouse Control.dmg`. See [launcher/README.md](launcher/README.md) for signing and permissions.

## Repository layout

| Folder | Contents |
|---|---|
| `web/` | The settings UI (TypeScript and Vite), the USB protocol and the Bluetooth translation, with tests. It also runs in Chrome over WebHID: see [web/README.md](web/README.md). |
| `launcher/` | The Mac app (Swift). It has the window, the menu-bar icon, the dongle and Bluetooth bridges, per-app switching and open at login. |
| `probe/` | Scripts and notes used to work out and verify the protocol (`PHASE*.md`). |
| `release/` | The built DMG. |
| `BLUETOOTH_PLAN.md` | How Bluetooth support was worked out and verified. |

## Safety

Every write the app can send was first checked on a real mouse. The app only sends writes in those checked formats, with
their values range-checked, and each build tests that list. Firmware, bootloader and reset commands are never sent.
