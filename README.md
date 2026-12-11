# Ulanzi D100H × Vorssaint Dial Bridge

**Version 0.9.8 — the last version confirmed working on a real Mac.**

An unofficial macOS integration that uses the Ulanzi D100H knob to control [Vorssaint](https://github.com/vorssaint/vorssaint-utils)'s radial menu, while keeping normal and held rotation configurable in **Ulanzi Studio**. Not affiliated with Ulanzi or Vorssaint.

## Requirements

- **macOS**, a **Ulanzi D100H** (Dial), **[Ulanzi Studio](https://www.ulanzi.com/)** and the **Vorssaint app** with its radial menu enabled.
- **Both Ulanzi Studio and Vorssaint must be running** for the integration to work. They **do not** need to be the foreground application or have their windows open. You can add both to **System Settings → General → Login Items & Extensions** if you want them to start at login.
- Python 3 and Apple's Command Line Tools (`xcode-select --install`) for the helper and Objective-C media-key library.
- Internet access during initial installation to retrieve a pinned version of the official Ulanzi HTML SDK.
- macOS permission to send keyboard/input events, if prompted. The background helper may require its own permission, separate from Terminal.

## Controls

| Knob gesture | Behaviour |
| --- | --- |
| Click and release | Open the Vorssaint radial menu |
| Rotate while Vorssaint menu is active | Move between radial menu items |
| Click again | Select the highlighted item |
| Rotate when the menu is inactive | Configurable in Ulanzi Studio (default: system volume) |
| Hold the knob and rotate | Independent, configurable action |
| Hold without rotating for approximately 1 second | Reset the bridge's internal menu-navigation state |

Normal volume rotation uses macOS **system media-key events**, including the **native volume indicator**, using the 80 ms key-hold mechanism tested on the original Mac. The bridge does **not** rely on the undocumented Ulanzi SDK `VolumeUp`/`VolumeDown` hotkey strings.

## Installation — first time

> **The fresh installer is newly assembled from the tested v0.9.8 source and has not been hardware-tested as a clean installation.** The underlying v0.9.8 plugin and helper were tested successfully on the original Mac. The fresh installer deliberately refuses to overwrite an existing installation.

1. Install **Ulanzi Studio** and **Vorssaint**, and configure Vorssaint's radial menu to open with **Control + Option + Command + Space** (`⌃⌥⌘Space`). Enable **Press to open** in Vorssaint's radial-menu settings.
2. Install Python 3, if necessary, and run `xcode-select --install` in Terminal to install Apple's Command Line Tools.
3. Download this repository using **Code → Download ZIP** on GitHub, then extract the ZIP.
4. **Quit Ulanzi Studio** completely before installing.
5. Open Terminal and run the installer from the extracted repository directory:

   ```bash
   bash install_fresh.command
   ```

   Alternatively, type `bash ` followed by a space, drag `install_fresh.command` into the Terminal window and press Return.

6. Start **both Ulanzi Studio and Vorssaint**. In Ulanzi Studio, select the D100H's **Knob** and assign **Vorssaint radial menu dial (Mac helper)**.
7. Press to open the Vorssaint menu, rotate to navigate, and press again to select. With the menu closed, try ordinary rotation to change volume.
8. Grant macOS input-event/Automation permissions if prompted. If the menu or volume fails to respond, inspect the logs below.

**At login:** The installer creates a user-level macOS `launchd` LaunchAgent for the background helper; you do not need to keep Terminal open. The LaunchAgent starts automatically when you sign in, but **Ulanzi Studio and Vorssaint must separately be running**. Add them to Login Items for a fully automatic setup.

### Upgrading an existing installation

`install_upgrade.command` preserves the **original v0.9.8 release upgrade script**, which **only upgrades v0.9.7 to v0.9.8**. It is not a general updater. If you're already running v0.9.8, **do not reinstall it**. `rollback.command` reverses only that upgrade using its backup.

## Configure rotation

Open Ulanzi Studio, select the assigned **Vorssaint radial menu dial (Mac helper)** action, then use its settings panel to configure clockwise, anticlockwise, held-clockwise and held-anticlockwise actions. Supported types include system volume, keyboard shortcuts, existing defaults and disabling an action.

Use **Reset to normal rotation** in that panel if the bridge still thinks Vorssaint's menu is open after the menu has been dismissed elsewhere. The plugin cannot directly observe Vorssaint's menu visibility; it maintains its own state.

## How it works

```text
D100H knob
   ↓
Ulanzi Studio (must be running)
   ↓ Ulanzi HTML plugin / SDK
Local HTTP bridge at 127.0.0.1:49327 (with per-install token)
   ↓ user-level Python helper, started by launchd
   ├─ Apple System Events → Vorssaint shortcut / radial navigation
   ├─ Native macOS volume media-key events → volume + native UI
   └─ Keyboard shortcuts → other configured gestures
                  Vorssaint app must also be running
```

The local helper uses a generated token and listens on **localhost only**. Never commit your own `config.json` or `plugin/bridge-config.js`. This repository excludes both, as well as local logs and compiled libraries. Five HTML SDK files are downloaded at install time from a pinned, integrity-checked revision of [`UlanziTechnology/UlanziDeckPlugin-SDK`](https://github.com/UlanziTechnology/UlanziDeckPlugin-SDK); they are not bundled in the source tree.

## Diagnostics and troubleshooting

```bash
# Is the local helper running?
curl -fsS http://127.0.0.1:49327/health

# Recent actions and errors
tail -n 25 "$HOME/Library/Logs/VorssaintDialBridge-background.log"
tail -n 25 "$HOME/Library/Logs/VorssaintDialBridge-background-error.log"

# Watch actions while turning the knob
tail -f "$HOME/Library/Logs/VorssaintDialBridge-background.log"
```

If no events appear, check that **Ulanzi Studio is running**, the D100H is powered/connected, and the custom action is still assigned to the knob; removing and re-adding the action has previously recovered a stalled Ulanzi plugin. If the helper reports input-permission errors, review the permission for the process responsible. For volume, look for `MEDIA_KEY` entries and check that macOS displays the native sound indicator.

## Development

```bash
node --test tests/plugin.test.cjs
python3 -m unittest discover -s tests -p 'test_*.py'
```

The project includes original v0.9.8 sources and an older Core Audio backend retained for historical reference. No repository-wide licence has been selected yet. Existing third-party names and SDK sources remain the property of their respective maintainers.