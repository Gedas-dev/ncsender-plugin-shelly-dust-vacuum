## What's Changed

### ✨ New
- **Real ncSender switches.** The dust extractor and the vacuum pump are now outputs of the plugin's own: each gets a switch on the main screen and the pendant that shows the Shelly's real state, however it was switched. No `M64` / `M65` output is borrowed any more. Needs ncSender 2.0.246 / ncSender Pro 2.0.347 or newer
- **Set up in the plugin window.** Under **Switch on the main screen** turn the switch on, name it, and ask for a 1-second hold if you like (worth having for the vacuum pump, where a stray tap lets go of the work). Press Save and it is there
- **In a macro or a program:** `(PLUGIN:com.community.shellydustextractor:out dust 1)` switches the extractor on, `... 0)` off; `pump` for the vacuum pump
- **Safety timer** (dust extractor): the Shelly gets a 90-second timer that ncSender keeps renewing. If ncSender or its computer stops, the extractor switches off by itself
- **Job pause:** a feed hold and a notice if a device doesn't switch on, or goes off while a job is cutting
- **Check at job start** (a device you switch yourself, such as the vacuum pump): a notice, or a paused job, if it is off

### ℹ️ Notes
- **Check the amps first.** A Shelly 1 Gen3 switches up to 16 A and a Shelly 1 Mini Gen3 up to 8 A, whatever your mains voltage. On 120 V (USA, Canada) the same machine draws about twice the amps it does on 230 V, and a motor draws several times its rated amps for a moment when it starts. If your extractor or pump is close to the relay's limit, let the Shelly switch a contactor instead
- The three safety options are off until you turn them on, and your settings are kept
- The job pause and the check at job start have so far only been tested against a simulated ncSender: try them on an air cut first. A paused job is a feed hold: the spindle keeps turning
- A switch set up the old way (a spare controller output) keeps working until you move it: turn on the new switch in the plugin window, pick **No switch** for the old output, Save, then delete the old `M64` entry in Settings → Auxiliary Outputs
- On an ncSender older than 2.0.246 / Pro 2.0.347 the switch still works through a spare controller output, as before

### 📦 Install
Download `com.community.shellydustextractor_v0.4.0.zip` below. In ncSender open Settings → Plugins → Install Plugin and choose it. Do not unzip it.
