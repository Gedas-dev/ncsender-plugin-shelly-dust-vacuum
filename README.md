<img src="plugin/icon.png" width="96" align="right" alt="Plugin icon: a cyclone dust collector and a vacuum gauge">

### Shelly Dust & Vacuum for ncSender

**Version 0.3.2** · [Download the latest release](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/releases/latest)

An [ncSender](https://github.com/siganberg/ncSender) plugin that switches a **dust extractor** and a **vacuum pump** through Shelly relays (Gen2 or newer) on your network. No cloud, no Home Assistant.

- **Dust extractor:** on when the spindle starts, off a few seconds after the machine stops.
- **Vacuum pump:** only you switch it, so it never lets go of the work on its own.
- **Main-screen switch** for each, which also shows when it runs.

> [!WARNING]
> **Check the amps before you wire anything.** A Shelly relay can only switch so much current, whatever your mains voltage:
>
> - **Shelly 1 Gen3:** up to 16 A
> - **Shelly 1 Mini Gen3:** up to 8 A
>
> Read the amps (A) on the rating plate of your dust extractor or pump, or divide its watts by your mains voltage. On 120 V the same machine draws about twice the amps it does on 230 V, so a relay that is big enough in Europe can be too small in North America:
>
> | Machine | 230 V (Europe, most of the world) | 120 V (USA, Canada) |
> |---|---|---|
> | 750 W | 3.3 A | 6.3 A |
> | 1500 W | 6.5 A | 12.5 A |
> | 2200 W | 9.6 A | 18.3 A |
>
> A motor draws several times its rated amps for a moment when it starts, so leave a wide margin. Let the Shelly switch a **contactor**, and the contactor switch the machine, if the machine is close to the relay's limit or over it, runs on 3-phase, or is a 240 V machine in North America (it has two hot wires, and the Shelly switches only one). An overloaded relay overheats, or its contacts weld shut and the machine can't be switched off any more. Other Shelly models have their own limit: go by the label and data sheet of your device. If you are not sure, ask an electrician.

![The two switches on ncSender's main screen, off before the cut and on while cutting (illustration)](docs/main-screen-switches.png)

#### New in the 0.4 beta

A test version with these additions is on the [releases page](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/releases) (0.4.0-beta.3). The stable version is still 0.3.2.

- **Real ncSender switches:** each device is an output of its own on the main screen and the pendant, and shows the Shelly's real state. No M64 output is borrowed any more (ncSender 2.0.246 / Pro 2.0.347 or newer).
- **Set up in the plugin window:** turn the switch on, name it, and ask for a 1-second hold if you like.
- **Safety timer:** the extractor switches off by itself if ncSender or its computer stops.
- **Job pause:** a feed hold if a device doesn't start, or goes off while a job is cutting.
- **Check at job start:** a notice, or a paused job, if the vacuum pump is off.

The safety options are off until you turn them on. The steps further down are for the stable version; the beta's own instructions are in the [beta branch](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/tree/beta#readme).

![The plugin window in the 0.4 beta: one tab for the dust extractor, one for the vacuum pump, each with its safety options and its main-screen switch](docs/window.png)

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

The picture uses European cable colours: brown live, blue neutral, green-yellow earth. In the USA and Canada the same connections are black (hot), white (neutral) and green or bare (ground). The Shelly itself runs on 110 to 240 V AC.

#### Good to know

- Needs ncSender 2.0.225 or newer.
- Authentication must be off on the Shelly (it is off out of the box).
- The relay must suit your machine's current: see the warning at the top.
- Tested on the author's machine with real Shelly relays, and by automated tests against a simulated ncSender. Reports from other machines are welcome in [Issues](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/issues).

#### License

[GPL-3.0](LICENSE)
