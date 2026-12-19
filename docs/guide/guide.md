An [ncSender](https://github.com/siganberg/ncSender) plugin that switches a **dust extractor**, a **vacuum pump**, **mist coolant** and a laser's **air assist** through Shelly relays (Gen2 or newer) on your network. A low-voltage mist pump or air valve can run on Francis's [ncWirelessIO](https://docs.ncsender.xyz/accessories/ncwirelessio/) board instead. No cloud, no Home Assistant. Set up only the ones you have.

![The plugin window, floating over ncSender, going through its four tabs: the dust extractor pulling chips up the hose, the vacuum table pulling the sheet down, the mist nozzle spraying the cutter and the laser cutting with its air assist. The settings, safety options and main-screen switch of each device are beside its picture, with the status line and a big Close at the top and Save at the bottom right.](docs/window.gif)

- **Dust extractor:** on when the spindle starts, off a few seconds after the machine stops.
- **Vacuum pump:** only you switch it, so it never lets go of the work on its own.
- **Mist coolant:** on at M7, off at M9, with an optional wait so the mist reaches the cutter first.
- **Air assist:** on while the laser runs, or on M8 from your laser program.
- **A switch on ncSender's main screen** for each. It shows the Shelly's real state.
- **Amps check:** the window shows what your relay can switch, and on a metering relay the live current against that limit.
- **Wireless I/O board for mist and air:** a low-voltage mist pump or air valve (5, 12 or 24 V, about 0.8 A) can run on an output of the ncWirelessIO board instead of a Shelly, with the same automatic switching. The dust extractor and the vacuum pump always use a Shelly.
- **Update from the window:** when a new version is out, the plugin window says so and **Update now** installs it. Your settings are kept.

![The two switches on ncSender's main screen, off before the cut and on while cutting (illustration)](docs/main-screen-switches.png)

> [!WARNING]
> **Check the amps before you wire anything.** A Shelly 1 or 1PM switches up to **16 A**, a Mini **8 A**, a 2PM **10 A per channel**, the Ogemray Smart Relay 25A **25 A**, a smart plug **10 to 15 A**, whatever your mains voltage (all models are in "Shelly relays and plugs, and their limits"). Read the amps on your machine's rating plate, or divide its watts by your mains voltage:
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

## Install

1. Download the zip from the [latest release](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/releases/latest). In ncSender open **Settings → Plugins → Install Plugin** and choose it. Do not unzip it.
2. Open **Dust & Vacuum**. On each tab press **Find** to search your network for Shellys and press **Use** on the one you want, or type its IP address and press **Test**. Then press **Save**. A tab that isn't set up yet shows these steps.
3. Press **On** and **Off** on each tab to check the wiring.
4. For a switch on the main screen, turn on **Switch on the main screen** on that tab and **Save**.

## Find, the setup steps and the status line

![A new setup: the dust extractor tab shows the three setup steps, Find searches the network and lists every Shelly, Use puts the address in and tests it, and Save asks to check the amps once. The status line at the top then says all is good.](docs/find.gif)

- **Find** asks every address of your network (for example 192.168.1.1 to .254) what it is, a few seconds in all, and lists the Shellys with their model and name. It marks one that is already used, an older Gen1 Shelly the plugin can't use, a plug that only measures and a Shelly with a password. Nothing is switched or changed. It only searches home networks (192.168.x, 10.x and 172.16 to 172.31.x).
- **Setup steps:** a device that has no Shelly yet shows Find, Test and Save in order.
- **Status line:** next to the name at the top, one line says whether everything is fine or what needs attention first (a Shelly that can't be reached, a fault, a load close to or over the limit, a firmware update). Click it to go there.

## Wireless I/O board for mist coolant and air assist

![The air assist tab: Connected to is switched from Shelly relay to Wireless I/O, OUT3 is picked and the window says the board is linked. Save asks once to confirm it is a low-voltage device, then On switches OUT3 and the state card says Running. The Devices page shows the output instead of a Shelly.](docs/guide/img/wireless-io.jpg)

- On the **Mist coolant** or **Air assist** tab, set **Connected to** to **Wireless I/O**, pick the output (OUT1 to OUT4) and **Save**. The first time, the plugin asks you to confirm that the device is low voltage.
- It switches exactly as with a Shelly: mist on at M7 and off at M9 (with the optional wait), air on while the laser runs. The switch on the main screen, the job pause and the check at job start work the same.
- The window shows whether the board is linked to ncSender and whether the output is on, including when it is switched somewhere else.
- **Low voltage only.** Each output gives 5, 12 or 24 V, set by its jumper, and about 0.8 A. A mist pump or air valve that runs on mains needs a Shelly. The dust extractor and the vacuum pump always use a Shelly: they run on mains.
- An output the Pneumatic ATC uses for its tool clamp is never offered and never switched. An output that another device in this plugin uses is not offered either.
- The board has no timer of its own, so **Switch off by itself if ncSender stops** is not available on it. Its firmware is updated by ncSender under Accessories.

## Controller output, for an iVAC system or a contactor

Any of the four devices can be switched by one of the controller's own outputs (P0 to P7) in place of a Shelly. A controller output gives **a signal only**: a small low-voltage signal for a trigger input, or for the coil of a relay or contactor. It cannot run a machine, and mains must never be connected to it.

- On the device's tab, set **Connected to** to **Controller output**, pick the output and **Save**. The window asks once to confirm what is connected to it. Outputs that ncSender, another plugin or another device here already uses are not offered.
- The plugin switches it with `M64 P<n>` (on) and `M65 P<n>` (off), by the same rules as a Shelly: with the spindle, with M7 or M8, by hand, with the off delay and the start wait.
- It is sent only while the machine is connected and idle or running a job. During a jog or a hold it waits a few seconds for the machine; in an alarm it is not sent, and you are told.
- The controller does not report its outputs, so the window shows what was sent last. After the machine was disconnected the output counts as off, and it is never switched back on by itself.

**With an iVAC Pro system.** Do not put a relay on the dust collector itself: it would work against the iVAC switch. Give the CNC its own iVAC Pro Tool Advantage, set to the tool number of the CNC's blast gate, and trigger that. Its external trigger takes a 5 V signal through iVAC's patch cable (5 V on the tip of the plug, ground on the sleeve). When it is triggered the iVAC system does what it does for any tool: the collector starts and the CNC gate opens.

- Check in the controller's manual what your output gives. If it is not a 5 V signal, let the output switch a small relay, and let the relay's contact switch the 5 V of the patch cable.
- Follow iVAC's user guide for the Tool Advantage and the patch cable kit.

## iVAC Pro over WiFi, with a Shelly 1

The simplest way to trigger the Tool Advantage needs no wire to the controller: a Shelly 1 Gen3 (or Gen4) on your WiFi switches the 5 V wire of iVAC's patch cable.

![A Shelly 1 Gen3 between the iVAC patch cable and the Tool Advantage, terminals in the order on the device: the 12 V adapter's plus on 12V and its minus on L, the 5 V wire from the USB side on I, the 5 V wire to the tip of the plug on O, the ground wire joined straight through. SW and N are not used. WiFi links the Shelly to ncSender, and the iVAC radio links the Tool Advantage to the Pro Switch and the CNC gate.](docs/ivac-wiring.png)

- Use a **Shelly 1**, not a 1PM, a Mini or a plug: only the Shelly 1 has a contact that is separate from its own power.
- Power it from a **12 V DC adapter**: plus on **12V**, minus on **L**, which is the ground on 12 V. Everything then stays low voltage.
- Cut the patch cable once. The 5 V wire (the one to the plug's tip) from the USB side goes to **I**, the one to the plug goes to **O**. Join the ground wire straight through.
- Set the Tool Advantage's mode switch to **OFF/EXT** and give it the tool number of the CNC's blast gate.
- In the plugin it is an ordinary Shelly: **Find**, **Use**, **Save** on the Dust extractor tab. Set **Keep running afterwards** to 10 seconds or more, because iVAC asks for 6 seconds between two changes.
- In the Shelly's own settings, set the output to stay **off** after a power cut.

Every step, with the checks to make with a meter, is in the **[iVAC guide (PDF)](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/blob/main/docs/iVAC-WiFi-Guide.pdf)**.

## Update from the plugin window

![The plugin window with a bar under the top: version 0.10.0 is ready, What's new shows the release notes, and Update now installs it. Then it says to close the window and open it again.](docs/update.gif)

- When ncSender finds a newer version on GitHub, a bar under the top of the window says so. **What's new** shows the release notes and **Update now** installs it, the same as Settings → Plugins. Your settings are kept.
- It won't update while a job is running or paused.
- After the update, close the window and open it again to use the new version. ncSender asks GitHub at most every 15 minutes, so a new version can take that long to show.

## Amps check

![The dust extractor tab on an 8 A relay: the load meter goes from 5.2 A to 7.1 A, close to the limit, then 9.6 A, more than the relay can switch. Then a new Shelly address is typed on the air assist tab, Test finds a 25 A relay, and Save opens the notice to check the amps, which is confirmed once.](docs/safety.gif)

Always on. It only tells you: it never switches a device off and never pauses a job.

- **Under the address:** the limit of the relay it found, read from its model number, or a reminder when it doesn't know the model.
- **A new Shelly address:** Save first asks you to confirm, once, that you checked the amps.
- **A metering relay** (1PM, 1PM Mini, 2PM, Ogemray 25A): the live current against the limit. You get a notice when it stays above 80 % of the limit for 15 seconds, and a stronger one when it stays above the limit.
- **Every relay:** its temperature, and a notice when the Shelly's own protection reports a fault (too hot, too much power).

## Safety options

All are off until you turn them on.

- **Switch off by itself if ncSender stops:** the Shelly gets a 90-second timer that ncSender keeps renewing. Not offered for the vacuum pump.
- **Pause the job if it stops running:** a feed hold and a notice if a device doesn't start, or goes off while a job is cutting. If it goes off while the job is paused, you are told, and the job is paused again when you resume without it. If its Shelly can't be reached for 15 seconds, you are told and the job goes on.
- **When a job starts:** a notice, or a paused job, if a device you switch yourself is off.
- **Wait after switching on** (mist coolant only): the job dwells for up to 10 seconds after M7. Never use it on a laser: a pause with the beam on burns the work.

## Devices and firmware updates

**Devices**, at the top of the window, lists every Shelly the way ncSender's own Accessories window lists its devices: a green dot when it answers, and an arrow when Shelly has a newer firmware for it. For the one you choose it shows its connection, the firmware it runs and the latest one, and its address, model, ID, limit, temperature and what it does after a power cut.

**Update** asks the Shelly to download the latest stable firmware from the internet and install it. The Shelly restarts, which takes a minute or two. To keep the machine safe the update is only offered while:

- the device is off, and so is anything else on the same Shelly;
- no job is running or paused;
- the relay is not set to switch on by itself when it powers up (set that to Off in the Shelly app if it is).

The Shelly needs the internet to check for and download updates. ncSender only asks it, and never more than every 6 hours while the page is open.

![The Devices page: the Shellys listed on the left with their dots, the dust extractor and the mist coolant marked with an update. The mist coolant is chosen, Update to v1.5.1 is confirmed, and the page counts up while the Shelly installs and restarts, then shows it back on 1.5.1.](docs/devices.gif)

## Wiring

![Wiring a Shelly 1 (Gen3 or Gen4) and a Shelly 1 Mini (Gen3 or Gen4) in EU cable colours, with the terminals in the same order as on each device: brown live to L and I, O to the load, blue neutral, green-yellow earth straight to the load. SW is not used.](docs/wiring.png)

The SW terminal stays empty. Gen4 is wired the same as Gen3. The picture uses European colours; in the USA and Canada the same wires are black (hot), white (neutral) and green or bare (ground). Go by the labels printed on your own device.

The Ogemray Smart Relay 25A has its own terminals. Here it is on a 120 V circuit, in USA and Canada colours:

![Wiring an Ogemray Smart Relay 25A on a 120 V circuit in USA and Canada cable colours, with the terminals where they are on the device: white neutral to N, black hot to L, L1 as the switched hot to the load, the load's neutral joined to the supply neutral, green or bare ground straight to the load. COM and S1 are not used.](docs/wiring-ogemray.png)

## Shelly relays and plugs, and their limits

| Shelly | Switches up to, on mains | On DC, up to 30 V |
|---|---|---|
| 1 Gen3, 1 Gen4 | 16 A | 10 A |
| 1PM Gen3, 1PM Gen4 | 16 A | 10 A |
| 1 Mini Gen3, 1 Mini Gen4 | 8 A | 5 A |
| 1PM Mini Gen3, 1PM Mini Gen4 | 8 A | mains only |
| 2PM Gen3 | 10 A per channel, 16 A in total | 10 A |
| [Ogemray Smart Relay 25A](https://us.shelly.com/products/ogemray-25a-smart-relay) | 25 A (6000 W at 240 V) | mains only |

The **Ogemray Smart Relay 25A** is for bigger machines. It is "Powered by Shelly": Shelly's chip and software inside, so the plugin talks to it like any other Shelly. It has its own wiring picture above, and Shelly asks for an RC snubber on motors: follow its own manual.

**Smart plugs: nothing to wire.** The machine plugs into the Shelly, and the Shelly into the wall. Every plug below also measures the amps, so the plugin shows the load and warns when it stays close to the limit.

| Where | Shelly plug | Switches up to |
|---|---|---|
| UK | Plus Plug UK | 13 A |
| USA, Canada | Plug US Gen4, Plus Plug US | 15 A (1800 W at 120 V) |
| Europe | Plug S Gen3, Outdoor Plug S Gen3, AZ Plug, Plus Plug S | 12 A (2500 W) |
| Europe | Plug M Gen3 | 13 A (3000 W) |
| Italy | Plus Plug IT | 10 A |

![The dust extractor on a Shelly Plus Plug UK: the window shows that it switches up to 13 A, and the load meter goes from 6.2 A to 10.8 A, close to the limit. Then a Shelly Plug US Gen4 is tested and shows 15 A, and a Plug PM Gen3 is tested and the window says it only measures and can't switch a machine](docs/guide/img/plugs.jpg)

- Shelly gives the watts for heaters and lamps only. A motor draws several times its running amps while it starts, so keep the machine well under the limit. On 120 V, a 1500 W extractor already takes 12.5 A of a 15 A plug.
- The **Plug PM Gen3** only measures. It has no relay and can't switch a machine.
- The first Shelly Plug, Plug S and Plug US (no "Plus" or "Gen" in the name) and the Z-Wave "Wave" plugs don't work with this plugin.

These are Shelly's own figures. **Do your own research before you buy or wire anything:** check the label and data sheet of your exact device against your machine's rating plate.

**Low-voltage mist and air, up to 24 V.** A 5, 12 or 24 V mist pump or air valve can run on the [ncWirelessIO](https://docs.ncsender.xyz/accessories/ncwirelessio/) board instead of a Shelly: see "Wireless I/O board for mist coolant and air assist". Each output gives about 0.8 A.

## Good to know

- Needs ncSender 2.0.225 or newer; 2.0.246 (Pro 2.0.347) for the switch without a controller output.
- Authentication must be off on the Shelly (it is off out of the box).
- The laser as a trigger needs ncSender Pro in laser mode. Otherwise let your laser program send M8 and choose **Flood coolant**.
- **Shop screen:** the CoreS3 Lite screen of the [Vacuum Gauge](https://github.com/Gedas-dev/ncsender-plugin-vacuum-gauge) (display 1.12 or newer) shows the dust extractor and the vacuum pump in a strip at the bottom, with the amps when the Shelly measures them. It only shows them; it never switches anything. To set it up, flash the screen from the [web flasher](https://gedas-dev.github.io/ncsender-plugin-vacuum-gauge/flasher/) and type the ncSender computer's IP address in **ncSender computer address**: for `http://192.168.1.20:8090` type `192.168.1.20`. The flasher's *Good to know* section has the full steps.

  ![The CoreS3 Lite screen: the vacuum pump starts and the vacuum rises, then the dust extractor starts and its amps climb to 7.2 A of an 8 A relay, turning orange](docs/shop-screen.gif)

- In a macro, `(PLUGIN:com.community.shellydustextractor:out dust 1)` switches the extractor on and `... 0)` off; use `pump`, `mist` or `air` for the others.
- Try a new setup on an air cut first. Reports are welcome in [Issues](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/issues).

GPL-3.0.
