## Beta: mist coolant and laser air assist

This is a **test version**. The stable version is [0.4.0](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/releases/latest). The dust extractor and the vacuum pump work as in 0.4.0, and your settings are kept.

### ✨ New
- **Two more devices**, each on its own tab with its own Shelly, settings, safety options and ncSender switch: **Mist coolant** and **Air assist**. A tab does nothing until you give it a Shelly address
- **Mist coolant** follows `M7` (off at `M9`) and switches off right at the stop code, so it can go off and on between operations
- **Wait after switching on** (coolant triggers): the job dwells for up to 10 seconds after `M7` / `M8`, so the mist reaches the cutter before the cut. Never in laser mode
- **Air assist** has a new trigger, **The laser**: on at `M3` / `M4` while ncSender Pro is in laser mode, off at `M5`. If your laser program sends `M8` for air instead, choose **Flood coolant**
- **Switch off** is a choice on every tab: once the machine has stopped moving (the extractor's way), or right at the stop code

### 🔧 Changed in beta 4
- **Wait after switching on** is now only offered for the mist coolant. The air assist is a laser's device, and a pause with the beam on would burn the work
- New icon showing the four devices
- Seven more automated tests, including a whole milling job and a whole laser job with all four devices set up

### 🔧 Fixed in beta 3
- The four fields under **Switch it automatically** now read across: **Switch on with** sits beside **Wait after switching on**, and **Switch off** beside **Keep running afterwards**. Before, the two right-hand fields were in each other's place. Only the layout changed; what each field does is the same

### ℹ️ Notes
- Not yet run on a real machine: everything new here has only been tested against a simulated ncSender. Try it on an air cut first
- "Right at the stop code" can be a moment early, because ncSender sends the code a little ahead of the cut. Add a few seconds of **Keep running afterwards** if it is
- A Wi-Fi relay reacts in a fraction of a second and is not tied to the motion: fine per job or per operation, not for anything that must follow single moves
- **Check the amps first**, also for a valve or a small compressor. On low-voltage DC the limits are lower: 10 A at 30 V for a Shelly 1 Gen3, 5 A at 30 V for a Shelly 1 Mini Gen3. A DC solenoid valve needs a flyback diode across its coil
- Going back: install the 0.4.0 zip over this one. Your settings stay

### 📦 Install
Download `com.community.shellydustextractor_v0.5.0-beta.4.zip` below. In ncSender open Settings → Plugins → Install Plugin and choose it. Do not unzip it.
