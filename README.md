<img src="plugin/icon.png" width="96" align="right" alt="Plugin icon: a cyclone dust collector and a vacuum gauge">

### Shelly Dust & Vacuum for ncSender

**Version 0.4.0** · [Download the latest release](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/releases/latest)

An [ncSender](https://github.com/siganberg/ncSender) plugin that switches a **dust extractor** and a **vacuum pump** through Shelly relays (Gen2 or newer) on your network. No cloud, no Home Assistant.

- **Dust extractor:** on when the spindle starts, off a few seconds after the machine stops.
- **Vacuum pump:** only you switch it, so it never lets go of the work on its own.
- **A real ncSender switch** for each, on the main screen and the pendant. It shows the Shelly's real state and borrows no controller output.
- **Safety options:** the extractor switches itself off if ncSender stops, and a job is paused if a device isn't running.

> [!WARNING]
> **Check the amps before you wire anything.** Every Shelly relay can only switch so much current, whatever your mains voltage: **16 A** for a Shelly 1 or 1PM, **8 A** for a Mini, **10 A per channel** for a 2PM. Gen3 and Gen4 are the same. All models are listed under [Shelly relays and their limits](#shelly-relays-and-their-limits).
>
> Read the amps (A) on the rating plate of your dust extractor or pump, or divide its watts by your mains voltage. On 120 V the same machine draws about twice the amps it does on 230 V, so a relay that is big enough in Europe can be too small in North America:
>
> | Machine | 230 V (Europe, most of the world) | 120 V (USA, Canada) |
> |---|---|---|
> | 750 W | 3.3 A | 6.3 A |
> | 1500 W | 6.5 A | 12.5 A |
> | 2200 W | 9.6 A | 18.3 A |
>
> A motor draws several times its rated amps for a moment when it starts, so leave a wide margin. Let the Shelly switch a **contactor**, and the contactor switch the machine, if the machine is close to the relay's limit or over it, runs on 3-phase, or is a 240 V machine in North America (it has two hot wires, and the Shelly switches only one). An overloaded relay overheats, or its contacts weld shut and the machine can't be switched off any more. Go by the label on your own device. If you are not sure, ask an electrician.

![The two switches on ncSender's main screen, off before the cut and on while cutting (illustration)](docs/main-screen-switches.png)

![The plugin window: one tab for the dust extractor, one for the vacuum pump, each with its safety options and its main-screen switch](docs/window.png)

#### New in the 0.5 beta: mist coolant and laser air assist

A test version with two more devices is on the [releases page](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/releases). The stable version is still 0.4.0.

- **Mist coolant:** on at M7, off right at M9, so it can go off and on between operations. A wait of a few seconds after switching on lets the mist reach the cutter before the cut.
- **Air assist:** on while the laser runs (ncSender Pro in laser mode), or on M8 if your laser program sends that for air.
- Each has its own tab, Shelly, safety options and ncSender switch, like the extractor and the pump.

It has only been tested against a simulated ncSender so far, not on a real machine: try it on an air cut first. The beta's own instructions are in the [beta branch](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/tree/beta#readme).

![The plugin window in the 0.5 beta, with tabs for mist coolant and air assist](docs/window-mist-air.png)

#### Install

1. Download the zip from the [latest release](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/releases/latest). In ncSender open **Settings → Plugins → Install Plugin** and choose it. Do not unzip it.
2. Open **Dust & Vacuum**. On each tab type that Shelly's IP address, press **Test**, then **Save**.
3. Press **On** and **Off** on each tab to check the wiring.

#### Main-screen switches

On each tab turn on **Switch on the main screen**, give it a name, and **Save**. The switch appears on the main screen and the pendant. **Hold for 1 second to switch** guards against a stray tap, which is worth having for the vacuum pump.

This needs ncSender 2.0.246 (Pro 2.0.347) or newer. On an older ncSender the window offers a spare controller output (*M64 Pn*) for the switch instead.

In a macro or a program, `(PLUGIN:com.community.shellydustextractor:out dust 1)` switches the extractor on and `... 0)` off; use `pump` for the vacuum pump.

#### Safety

All three are off until you turn them on.

- **Switch off by itself if ncSender stops** (dust extractor): the Shelly gets a 90-second timer that ncSender keeps renewing. If ncSender or its computer stops, the extractor switches off by itself.
- **Pause the job if it stops running:** a feed hold and a notice if a device doesn't start, or goes off while a job is cutting.
- **When a job starts** (a device you switch yourself): a notice, or a paused job, if it is off.

#### Wiring

![Wiring a Shelly 1 (Gen3 or Gen4) and a Shelly 1 Mini (Gen3 or Gen4) in EU cable colours, with the terminals in the same order as on each device: brown live to L and I, O to the load, blue neutral, green-yellow earth straight to the load. SW is not used.](docs/wiring.png)

No wall switch is needed: the SW terminal stays empty.

The Gen4 versions are wired the same as the Gen3: same terminals, in the same order. Even so, go by the labels printed on your own device.

The picture uses European cable colours: brown live, blue neutral, green-yellow earth. In the USA and Canada the same connections are black (hot), white (neutral) and green or bare (ground). The Shelly itself runs on 110 to 240 V AC.

#### Shelly relays and their limits

Any Shelly of generation 2 or newer with a relay works with this plugin: Plus, Pro, Gen3 and Gen4. These are Shelly's own figures. Only the Shelly 1 Mini Gen3 has been run with the plugin so far; the others use the same local interface.

| Shelly | Switches up to, on mains | On DC, up to 30 V |
|---|---|---|
| 1 Gen3, 1 Gen4, Plus 1 | 16 A | 10 A |
| 1PM Gen3, 1PM Gen4, Plus 1PM | 16 A | 10 A |
| 1 Mini Gen3, 1 Mini Gen4 | 8 A | 5 A |
| 1PM Mini Gen3, 1PM Mini Gen4 | 8 A | mains only |
| 2PM Gen3 | 10 A per channel, 16 A in total | 10 A |
| Plus 2PM | 10 A per channel, 16 A in total | not given |
| Pro 1, Pro 1PM | 16 A | mains only |
| Pro 2, Pro 2PM | 16 A per channel, 25 A in total | mains only |
| Pro 3 | 16 A per channel, 48 A in total | mains only |
| Pro 4PM | 16 A per channel, 40 A in total | mains only |
| Plug S Gen3 | 12 A (2500 W) | mains only |
| Plug M Gen3 | 13 A (3000 W) | mains only |

- **North American versions can be lower:** 15 A for the Pro 1, 12.5 A per channel for the Pro 2, 8 A per channel for the Plus 2PM UL. Go by the label on your device.
- **Several devices on one Shelly:** give each tab the same address and its own relay channel. A 2PM must be set to switch mode, not cover mode.
- **A low-voltage valve** (12 or 24 V DC) needs a flyback diode across its coil.
- **These do not work:** Shelly Wave (Z-Wave only), Plug PM Gen3 (it measures but has no relay), and first-generation Shelly. The 1L and 2L Gen3 are for lights (200 W), not for motors.
- **Not in the table?** Look for "Max. switching current" on your device's page at shelly.com.

#### Good to know

- Needs ncSender 2.0.225 or newer; 2.0.246 (Pro 2.0.347) for the switch without a controller output.
- Authentication must be off on the Shelly (it is off out of the box).
- The relay must suit your machine's current: see the warning at the top and the table above.
- Tested on the author's machine with real Shelly relays, and by automated tests against a simulated ncSender. The job pause and the check at job start have so far only been tested against the simulated ncSender: try them on an air cut first. Reports from other machines are welcome in [Issues](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/issues).

#### License

[GPL-3.0](LICENSE)
