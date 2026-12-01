## What's Changed

### ✨ New
- **Two more devices: mist coolant and air assist.** Each has its own tab, its own Shelly, its own safety options and its own ncSender switch, like the dust extractor and the vacuum pump. A tab does nothing until you give it a Shelly address
- **Mist coolant** follows `M7` (off at `M9`) and switches off right at the stop code, so it can go off and on between operations
- **Wait after switching on** (mist coolant): the job dwells for up to 10 seconds after `M7`, so the mist reaches the cutter before the cut. Off unless you set it
- **Air assist** follows the laser: on at `M3` / `M4` while ncSender Pro is in laser mode, off at `M5`. If your laser program sends `M8` for air instead, choose **Flood coolant**
- **Switch off** is a choice on every tab: when the machine has stopped (the extractor's way, unchanged), or right at the stop code
- **New icon** showing the four devices. The name stays Shelly Dust & Vacuum

### ℹ️ Notes
- Your settings are kept, and the dust extractor and the vacuum pump behave as in 0.4.0
- **Not yet run on a real machine:** mist coolant, air assist, the job pause and the check at job start have only been tested against a simulated ncSender (97 automated tests). Try them on an air cut first
- The wait is the only place the plugin adds a line (`G4`) to a job. It is never added in laser mode or in a Check run, and never for the air assist. Do not use it on a laser: a pause with the beam on burns the work
- "Right at the stop code" can be a moment early, because ncSender sends the code a little ahead of the cut. Add a few seconds of **Keep running afterwards** if it is
- **Check the amps first**, also for a valve or a small compressor: 16 A for a Shelly 1 or 1PM, 8 A for a Mini, less on low-voltage DC. The README lists the Gen3 and Gen4 relays. Do your own research for your exact device

### 📦 Install
Download `com.community.shellydustextractor_v0.5.0.zip` below. In ncSender open Settings → Plugins → Install Plugin and choose it. Do not unzip it.
