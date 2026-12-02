<img src="plugin/icon.png" width="96" align="right" alt="Plugin icon: a dust cyclone, a vacuum gauge, air and mist">

### Shelly Dust & Vacuum for ncSender

**Version 0.5.0** · [Download the latest release](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/releases/latest)

An [ncSender](https://github.com/siganberg/ncSender) plugin that switches a **dust extractor**, a **vacuum pump**, **mist coolant** and a laser's **air assist** through Shelly relays (Gen2 or newer) on your network. No cloud, no Home Assistant. Set up only the ones you have.

- **Dust extractor:** on when the spindle starts, off a few seconds after the machine stops.
- **Vacuum pump:** only you switch it, so it never lets go of the work on its own.
- **Mist coolant:** on at M7, off at M9, with an optional wait so the mist reaches the cutter before the cut.
- **Air assist:** on while the laser runs, or on M8 from your laser program.
- **A moving picture** of each device shows what it does. The card next to it shows whether it is running.
- **A real ncSender switch** for each, on the main screen and the pendant. It shows the Shelly's real state and borrows no controller output.
- **Safety options:** a device switches itself off if ncSender stops, and a job is paused if a device isn't running.

> [!WARNING]
> **Check the amps before you wire anything.** Every Shelly relay can only switch so much current, whatever your mains voltage: **16 A** for a Shelly 1 or 1PM, **8 A** for a Mini, **10 A per channel** for a 2PM. Gen3 and Gen4 are the same. They are listed under [Shelly relays and their limits](#shelly-relays-and-their-limits); do your own research for your exact device.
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

![The plugin window, floating over ncSender with a small margin: a tab for each device, a moving picture of the selected device and its state on the left, its settings, safety options and main-screen switch on the right, Close and Save at the bottom](docs/window.png)

![The four pictures: the dust extractor pulling chips up the hose, the vacuum table holding the sheet down, the mist nozzle spraying the cutter, and the laser with its air assist](docs/motion.gif)

#### Install

1. Download the zip from the [latest release](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/releases/latest). In ncSender open **Settings → Plugins → Install Plugin** and choose it. Do not unzip it.
2. Open **Dust & Vacuum**. On each tab type that Shelly's IP address, press **Test**, then **Save**.
3. Press **On** and **Off** on each tab to check the wiring.

#### Main-screen switches

On each tab turn on **Switch on the main screen**, give it a name, and **Save**. The switch appears on the main screen and the pendant. **Hold for 1 second to switch** guards against a stray tap, which is worth having for the vacuum pump.

This needs ncSender 2.0.246 (Pro 2.0.347) or newer. On an older ncSender the window offers a spare controller output (*M64 Pn*) for the switch instead.

In a macro or a program, `(PLUGIN:com.community.shellydustextractor:out dust 1)` switches the extractor on and `... 0)` off; use `pump`, `mist` or `air` for the others.

#### Mist coolant and air assist

These two go off with their own stop code instead of waiting for the machine, so they can switch off and on between operations. On every tab you can choose under **Switch off** which way a device behaves.

- **Right at the stop code** can be a moment early, because ncSender sends the code a little ahead of the cut. A few seconds of **Keep running afterwards** covers it.
- **Wait after switching on** (mist coolant only) makes the job dwell for up to 10 seconds after M7, so the mist is there before the cut. Do not use it on a laser: a pause with the beam on burns the work.
- **The laser** as a trigger needs ncSender Pro in laser mode. Otherwise let your laser program send M8 for air and choose **Flood coolant**.
- A Wi-Fi relay reacts in a fraction of a second and is not tied to the motion: fine per job or per operation, not for anything that must follow single moves.

#### Safety

All three are off until you turn them on.

- **Switch off by itself if ncSender stops** (every device but the vacuum pump): the Shelly gets a 90-second timer that ncSender keeps renewing. If ncSender or its computer stops, the device switches off by itself.
- **Pause the job if it stops running:** a feed hold and a notice if a device doesn't start, or goes off while a job is cutting.
- **When a job starts** (a device you switch yourself): a notice, or a paused job, if it is off.

#### Wiring

![Wiring a Shelly 1 (Gen3 or Gen4) and a Shelly 1 Mini (Gen3 or Gen4) in EU cable colours, with the terminals in the same order as on each device: brown live to L and I, O to the load, blue neutral, green-yellow earth straight to the load. SW is not used.](docs/wiring.png)

No wall switch is needed: the SW terminal stays empty.

The Gen4 versions are wired the same as the Gen3: same terminals, in the same order. Even so, go by the labels printed on your own device.

The picture uses European cable colours: brown live, blue neutral, green-yellow earth. In the USA and Canada the same connections are black (hot), white (neutral) and green or bare (ground). The Shelly itself runs on 110 to 240 V AC.

#### Shelly relays and their limits

Shelly's own figures for the Gen3 and Gen4 relays. Only the Shelly 1 Mini Gen3 has been run with the plugin so far; the others use the same local interface.

| Shelly | Switches up to, on mains | On DC, up to 30 V |
|---|---|---|
| 1 Gen3, 1 Gen4 | 16 A | 10 A |
| 1PM Gen3, 1PM Gen4 | 16 A | 10 A |
| 1 Mini Gen3, 1 Mini Gen4 | 8 A | 5 A |
| 1PM Mini Gen3, 1PM Mini Gen4 | 8 A | mains only |
| 2PM Gen3 | 10 A per channel, 16 A in total | 10 A |
| Plug S Gen3 | 12 A (2500 W) | mains only |
| Plug M Gen3 | 13 A (3000 W) | mains only |

**Do your own research before you buy or wire anything.** This table is a starting point, not a guarantee. Other models (Plus, Pro) and versions sold in other countries have their own limits. Check the label and Shelly's data sheet for your exact device against the rating plate of your machine.

**Low-voltage devices, up to 24 V.** Use Shelly relays with this plugin, and the [ncWirelessIO](https://docs.ncsender.xyz/accessories/ncwirelessio/) board for a 5, 12 or 24 V valve or relay coil. ncSender switches that board directly, without this plugin.

#### Good to know

- Needs ncSender 2.0.225 or newer; 2.0.246 (Pro 2.0.347) for the switch without a controller output.
- Authentication must be off on the Shelly (it is off out of the box).
- The relay must suit your machine's current: see the warning at the top and the table above.
- The dust extractor and its ncSender switch are tested on the author's machine with a real Shelly relay. Mist coolant, air assist, the job pause and the check at job start have so far only been tested against a simulated ncSender: try them on an air cut first. Reports from other machines are welcome in [Issues](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/issues).

#### License

[GPL-3.0](LICENSE)
