Switches a **dust extractor** and a **vacuum pump** through Shelly relays on your network. No cloud, no Home Assistant.

**New in 0.4**
• **Real ncSender switches.** Each device is an output of its own on the main screen and the pendant, and shows the Shelly's real state. No M64 pin is borrowed any more (ncSender 2.0.246 / Pro 2.0.347 or newer)
• **Set up in the plugin window.** Turn the switch on, name it, and ask for a 1-second hold if you like
• **Safety timer.** The extractor switches off by itself if ncSender or its computer stops
• **Job pause.** A feed hold if a device doesn't start, or goes off while cutting
• **Check at job start.** A notice, or a paused job, if the vacuum pump is off

The safety options are off until you turn them on.

⚠️ **Check the amps first.** A Shelly 1 Gen3 switches up to 16 A and a Shelly 1 Mini Gen3 up to 8 A, whatever your mains voltage. On 120 V (USA, Canada) the same machine draws about twice the amps it does on 230 V, and a motor draws several times its rated amps for a moment when it starts. If your extractor or pump is close to the relay's limit, let the Shelly switch a contactor instead.
