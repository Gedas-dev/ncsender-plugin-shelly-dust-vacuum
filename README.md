<img src="plugin/icon.png" width="96" align="right" alt="Plugin icon: a dust cyclone, a vacuum gauge, air and mist">

# Shelly Dust & Vacuum for ncSender

**Version 0.12.0-beta.2** · [Download](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/releases/latest) · **[Setup and use guide (PDF)](docs/Shelly-Dust-Vacuum-Guide.pdf)**

An [ncSender](https://github.com/siganberg/ncSender) plugin that switches a dust extractor, a vacuum pump, mist coolant and a laser's air assist through Shelly relays on your network.

![The Shelly Dust & Vacuum window: four devices, switching by hand with live amps, the relay test, a Wireless I/O output, a controller output, finding Shellys, and the Devices page with a firmware update](docs/window.gif)

## What it does

- **Dust extractor:** on when the spindle starts, off a few seconds after the machine stops.
- **Vacuum pump:** only you switch it, so it never lets go of the work on its own.
- **Mist coolant:** on at M7, off at M9.
- **Air assist:** on while the laser runs, or on M8.
- **Controller output instead of a Shelly:** any device can be switched by one of the controller's own outputs (M64 / M65), for a trigger input or a contactor's coil.
- **iVAC Pro systems:** a Shelly 1 on WiFi triggers an iVAC Pro Tool Advantage. See the [iVAC guide (PDF)](docs/iVAC-WiFi-Guide.pdf) and its [animation](docs/ivac/README.md).
- **A switch on ncSender's main screen** for each, showing the Shelly's real state.
- **Guards the job:** if you want, a job is paused when a device it needs is off or stops running.
- **Amps check:** shows what your relay can switch, and on a metering relay the live current against that limit.
- **Looks after the Shellys:** finds them on the network and updates their firmware.

> [!WARNING]
> **Check the amps before you wire anything.** A Shelly 1 or 1PM switches up to **16 A**, a Mini **8 A**, a 2PM **10 A per channel**, the Ogemray Smart Relay 25A **25 A**, a smart plug **10 to 15 A**, whatever your mains voltage (all models are in the [guide](docs/Shelly-Dust-Vacuum-Guide.pdf)). Read the amps on your machine's rating plate, or divide its watts by your mains voltage:
>
> | Machine | 230 V (Europe, most of the world) | 120 V (USA, Canada) |
> |---|---|---|
> | 750 W | 3.3 A | 6.3 A |
> | 1500 W | 6.5 A | 12.5 A |
> | 2200 W | 9.6 A | 18.3 A |
>
> **In the USA and Canada this matters most.** On 120 V the same machine draws about twice the amps it does on 230 V. A 1500 W extractor draws 12.5 A, too much for an 8 A Mini. A 2200 W one draws 18.3 A, too much for a 16 A Shelly 1: use the 25 A relay or a contactor.
>
> A motor draws several times that for a moment when it starts, so leave a wide margin. If the machine is near the relay's limit, runs on 3-phase, or is a 240 V machine in North America, let the Shelly switch a **contactor** and the contactor switch the machine. An overloaded relay can weld shut, and then the machine can't be switched off. If you are not sure, ask an electrician.

## What you need

- ncSender 2.0.225 or newer.
- A Shelly relay or plug, Gen2 or newer, for each machine. The [guide](docs/Shelly-Dust-Vacuum-Guide.pdf) lists the models, their limits and the wiring.
- For a low-voltage mist pump or air valve, the [ncWirelessIO](https://docs.ncsender.xyz/accessories/ncwirelessio/) board can be used instead of a Shelly.

## Install

1. In ncSender: **Settings → Plugins → Install Plugin**, choose the zip from the [latest release](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/releases/latest). Do not unzip it.
2. Open **Dust & Vacuum**. On each tab press **Find**, then **Use** on your Shelly, then **Save**.
3. Press **On** and **Off** on each tab to check the wiring. The **[guide (PDF)](docs/Shelly-Dust-Vacuum-Guide.pdf)** has the rest.

GPL-3.0, see [LICENSE](LICENSE). Try a new setup on an air cut first.
