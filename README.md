<img src="plugin/icon.png" width="96" align="right" alt="Plugin icon: a cyclone dust collector and a vacuum gauge">

### Shelly Dust & Vacuum for ncSender

**Version 0.3.2** · [Download the latest release](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/releases/latest)

An [ncSender](https://github.com/siganberg/ncSender) plugin that switches a **dust extractor** and a **vacuum pump** through Shelly relays (Gen2 or newer) on your network. No cloud, no Home Assistant.

- **Dust extractor:** on when the spindle starts, off a few seconds after the machine stops.
- **Vacuum pump:** only you switch it, so it never lets go of the work on its own.
- **Main-screen switch** for each, which also shows when it runs.

> [!WARNING]
> **Check the amps before you wire anything.** A Shelly relay can only switch so much current:
>
> - **Shelly 1 Gen3:** up to 16 A at 240 V AC
> - **Shelly 1 Mini Gen3:** up to 8 A at 240 V AC (2000 W)
>
> Read the amps (A) on the rating plate of your dust extractor or pump, or divide its watts by your mains voltage (1500 W ÷ 230 V ≈ 6.5 A). A motor draws several times that for a moment when it starts, so leave a wide margin. If your machine is close to the relay's limit or over it, or runs on 3-phase, let the Shelly switch a **contactor** and the contactor switch the machine. An overloaded relay overheats, or its contacts weld shut and the machine can't be switched off any more. Other Shelly models have their own limit: look it up in the device's data sheet. If you are not sure, ask an electrician.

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
- The relay must suit your machine's current: see the warning at the top.
- Tested on the author's machine with real Shelly relays, and by automated tests against a simulated ncSender. Reports from other machines are welcome in [Issues](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/issues).

#### License

[GPL-3.0](LICENSE)
