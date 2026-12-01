Switches a **dust extractor**, a **vacuum pump**, **mist coolant** and a laser's **air assist** through Shelly relays on your network. No cloud, no Home Assistant.

**New in 0.5**
• **Mist coolant:** on at M7, off at M9, with an optional wait so the mist reaches the cutter before the cut
• **Air assist:** on while the laser runs (ncSender Pro in laser mode), or on M8 from your laser program
• **Each has its own tab,** Shelly, safety options and ncSender switch, like the extractor and the pump
• **New icon.** The name stays Shelly Dust & Vacuum after all

Mist coolant and air assist are new and have only been tested against a simulated ncSender so far: try them on an air cut first.

This plugin switches Shelly relays. For low-voltage devices up to 24 V, Francis's ncWirelessIO board switches them straight from ncSender.

⚠️ **Check the amps first.** 16 A for a Shelly 1 or 1PM, 8 A for a Mini, whatever your mains voltage, and less on low-voltage DC. The README lists the Gen3 and Gen4 relays; do your own research for your exact device.
