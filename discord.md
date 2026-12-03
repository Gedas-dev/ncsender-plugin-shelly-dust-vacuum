Switches a **dust extractor**, a **vacuum pump**, **mist coolant** and a laser's **air assist** through Shelly relays on your network. No cloud, no Home Assistant.

**New: dust and vacuum on the shop screen**
• The **CoreS3 Lite screen** from the Vacuum Gauge now shows the **dust extractor** and **vacuum pump** in a strip under the vacuum reading
• For each one, you see whether it's **on or off**, and its **amps** with a bar up to the relay's limit: orange when close, red when over (on a relay that measures current)
• Works on every view and on the clock page, with the screen lying flat or standing upright
• The screen only shows them; it never switches anything

**Also new: Shelly smart plugs**
• The plugin knows the limit of every Shelly smart plug that can switch: UK 13 A, USA 15 A, Europe 12 or 13 A, Italy 10 A
• No wiring: plug the machine into the Shelly

**To use the screen:** update the plugin to 0.7.3, then flash the screen with display 1.12 from the Vacuum Gauge web flasher and type your ncSender computer address there.

The screen strip and the plugs have only been tested in simulation so far, so reports are welcome.
