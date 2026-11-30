<img src="plugin/icon.png" width="96" align="right" alt="Plugin icon: a cyclone dust collector and a vacuum gauge">

### Shelly Dust & Vacuum for ncSender

**Version 0.3.2** · [Download the latest release](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/releases/latest)

> **Beta branch.** This is 0.4.0-beta.3, a test version. With ncSender 2.0.246 / Pro 2.0.347 or newer the main-screen switches are outputs of the plugin's own, so no controller output is borrowed, and you set them up in the plugin window. It also adds three safety options (all off by default): a timer that switches the extractor off if ncSender stops, a job pause if a device stops running, and a check of the vacuum pump when a job starts. Get it from the [releases page](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/releases); the stable version is 0.3.2.

An [ncSender](https://github.com/siganberg/ncSender) plugin that switches a **dust extractor** and a **vacuum pump** through Shelly relays (Gen2 or newer) on your network. No cloud, no Home Assistant.

- **Dust extractor:** on when the spindle starts, off a few seconds after the machine stops.
- **Vacuum pump:** only you switch it, so it never lets go of the work on its own.
- **Main-screen switch** for each, which also shows when it runs.

![The two switches on ncSender's main screen, off before the cut and on while cutting (illustration)](docs/main-screen-switches.png)

![The plugin window: one tab for the dust extractor, one for the vacuum pump](docs/window.png)

#### Install

1. Download the zip from the [latest release](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/releases/latest). In ncSender open **Settings → Plugins → Install Plugin** and choose it. Do not unzip it.
2. Open **Dust & Vacuum**. On each tab type that Shelly's IP address, press **Test**, then **Save**.
3. Press **On** and **Off** on each tab to check the wiring.

#### Main-screen switches

1. In the plugin window, pick a spare controller output for each device (for example P0 and P1) and **Save**.
2. In ncSender open **Settings → Auxiliary I/O → Add Output**, name it, and choose the same output (*M64 P0*, *M64 P1*).

Use outputs with nothing wired to them: the plugin turns them on by itself.

#### Wiring

![Wiring a Shelly 1 Gen3 and a Shelly 1 Mini Gen3 in EU cable colours, with the terminals in the same order as on each device: brown live to L and I, O to the load, blue neutral, green-yellow earth straight to the load. SW is not used.](docs/wiring.png)

No wall switch is needed: the SW terminal stays empty.

#### Good to know

- Needs ncSender 2.0.225 or newer.
- Authentication must be off on the Shelly (it is off out of the box).
- For a motor, let the Shelly switch a contactor, not the motor itself.
- Tested on the author's machine with real Shelly relays, and by automated tests against a simulated ncSender. Reports from other machines are welcome in [Issues](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/issues).

#### License

[GPL-3.0](LICENSE)
