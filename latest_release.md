## What's Changed

### ✨ New
- **Big floating window.** The plugin window now takes nearly the whole screen on any monitor, with a small even margin all round so it floats over ncSender. On a wide screen the picture and the Off / On buttons are on the left and the settings take as many columns as fit (up to four). On an upright or narrow screen the picture goes on top
- **Moving pictures.** Each tab shows what its device does: the dust extractor pulls chips up the hose into the cyclone, the vacuum table pulls the sheet down and holds it, the mist nozzle sprays the cutter, the laser cuts with its air jet
- **Close is at the bottom right,** next to Save

### ℹ️ Notes
- **The picture does not show whether a device is running.** It always moves. For the state, look at the card beside it (Running / Off) and the dot on each tab: they show what the Shelly reports
- Your settings are kept. What the plugin does to your machine and your devices is the same as in 0.5.0: `commands.js`, the part that switches them, is unchanged
- The pictures are drawn inside the window. Nothing is loaded from the internet
- If your system is set to reduce motion, the pictures stay still
- **How it was tested:** the window was checked in a browser against a simulated ncSender, at 25 screen sizes from a 4K monitor to a small phone, upright and on its side (104 automated tests). The last test version also runs on a real ncSender Pro with two Shelly relays
- **Check the amps first:** 16 A for a Shelly 1 or 1PM, 8 A for a Mini, less on low-voltage DC. The README lists the Gen3 and Gen4 relays. Do your own research for your exact device

### 📦 Install
Download `com.community.shellydustextractor_v0.6.0.zip` below. In ncSender open Settings → Plugins → Install Plugin and choose it. Do not unzip it.
