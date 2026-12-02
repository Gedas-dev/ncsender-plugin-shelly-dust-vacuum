## What's Changed

**Test version.** It changes how the plugin window looks. What the plugin does to your machine and your devices is the same as in 0.5.0.

### ✨ New
- **Wide window.** The plugin window now uses the width of the screen: the picture, the state and the Off / On buttons on the left, the settings in two columns on the right. On a small screen it folds back to one column
- **Moving pictures.** Each tab shows its device at work: the dust extractor pulls chips up the hose into the cyclone, the vacuum table pulls the sheet down, the mist nozzle sprays the cutter, the laser cuts with its air jet
- **The picture shows the real state.** It moves only while the Shelly reports the relay on. Off, it stands still and grey

### ℹ️ Notes
- Your settings are kept. `commands.js`, the part that switches the devices, is unchanged from 0.5.0
- The pictures are drawn inside the window. Nothing is loaded from the internet
- If your system is set to reduce motion, the pictures stay still
- **Not yet run on a real machine:** the new window has only been tested in a browser against a simulated ncSender, at five window widths (102 automated tests)

### 📦 Install
Download `com.community.shellydustextractor_v0.6.0-beta.1.zip` below. In ncSender open Settings → Plugins → Install Plugin and choose it. Do not unzip it.
