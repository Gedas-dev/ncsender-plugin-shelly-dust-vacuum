## What's Changed

**Test version.** It changes how the plugin window looks. What the plugin does to your machine and your devices is the same as in 0.5.0.

### ✨ New
- **Full-screen window.** The plugin window now fills the whole screen, edge to edge, on any monitor. On a wide screen the picture and the Off / On buttons are on the left and the settings take as many columns as fit (up to four). On an upright or narrow screen the picture goes on top
- **Moving pictures.** Each tab shows what its device does: the dust extractor pulls chips up the hose into the cyclone, the vacuum table pulls the sheet down and holds it, the mist nozzle sprays the cutter, the laser cuts with its air jet
- **Close is at the bottom right,** next to Save

### 🔧 Changed since beta.2
- The window is full width and full height (it was 96% wide and at most 85% high)
- Close sits beside Save, at the bottom right
- An upright screen puts the picture on top, with the settings under it

### ℹ️ Notes
- **The picture does not show whether a device is running.** For that, look at the card beside it (Running / Off) and the dot on each tab. They show what the Shelly reports
- Your settings are kept. `commands.js`, the part that switches the devices, is unchanged from 0.5.0
- The pictures are drawn inside the window. Nothing is loaded from the internet
- If your system is set to reduce motion, the pictures stay still
- **Not yet run on a real machine:** the new window has only been tested in a browser against a simulated ncSender, at 25 screen sizes from a 4K monitor to a small phone, upright and on its side (104 automated tests). The plugin overrides the size of ncSender's dialog to fill the screen; that has not been seen in the real app yet

### 📦 Install
Download `com.community.shellydustextractor_v0.6.0-beta.3.zip` below. In ncSender open Settings → Plugins → Install Plugin and choose it. Do not unzip it.
