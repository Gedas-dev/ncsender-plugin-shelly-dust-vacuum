🛠️ Shelly Dust & Vacuum is becoming AutoSwitch

The plugin is growing beyond dust and vacuum, and beyond Shelly, so it is getting a new name: **AutoSwitch**, the Dust, Vacuum, Air & Mist Smart Controller. Same plugin, same settings; it updates in place.

**Planned for 0.5**
• **Mist coolant:** on at M7, off at M9, with an optional wait so the mist reaches the cutter before the cut
• **Air assist:** on while the laser runs, or on M8 from your laser program
• **Not only Shelly:** wire a solenoid valve, or a relay for a pump, to a spare output of Francis's **ncWirelessIO** instead, and let the plugin switch it the same way
• **Safety options** as today: job pause and check at job start

A first beta with the Shelly side is on GitHub for anyone who wants to try it, still under the old name. It has only been tested against a simulated ncSender so far, so start with an air cut.

If you run mist or air assist, tell me which valve or pump you use and how you'd wire it. That decides what gets built and tested first.

**Beta download:** https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/releases
