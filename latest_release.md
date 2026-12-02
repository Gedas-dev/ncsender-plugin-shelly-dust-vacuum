## What's Changed

**Test version.** It changes how the plugin window looks. What the plugin does to your machine and your devices is the same as in 0.5.0.

### ✨ New
- **Wide window that fits every screen.** On a big monitor: the picture and the Off / On buttons on the left, the settings in two columns on the right. On a smaller or upright screen it goes to two columns, then one. On a small touch panel or a phone it uses nearly the whole screen, either way up
- **Moving pictures.** Each tab shows what its device does: the dust extractor pulls chips up the hose into the cyclone, the vacuum table pulls the sheet down and holds it, the mist nozzle sprays the cutter, the laser cuts with its air jet
- **Close is at the bottom,** next to Save

### 🔧 Changed since beta.1
- The pictures now always move. They no longer wait for the device to be switched on
- Close moved from the top to the bottom bar
- Layouts for every screen size and both orientations

### ℹ️ Notes
- **The picture does not show whether a device is running.** For that, look at the card beside it (Running / Off) and the dot on each tab. They show what the Shelly reports
- Your settings are kept. `commands.js`, the part that switches the devices, is unchanged from 0.5.0
- The pictures are drawn inside the window. Nothing is loaded from the internet
- If your system is set to reduce motion, the pictures stay still
- **Not yet run on a real machine:** the new window has only been tested in a browser against a simulated ncSender, at 25 screen sizes from a 4K monitor to a small phone, upright and on its side (104 automated tests)

### 📦 Install
Download `com.community.shellydustextractor_v0.6.0-beta.2.zip` below. In ncSender open Settings → Plugins → Install Plugin and choose it. Do not unzip it.
