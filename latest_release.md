## Beta: three safety options to try

This is a **test version**. The stable version is still [0.3.2](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/releases/latest). Everything works as in 0.3.2 until you turn one of the new options on: they are all **off** by default, and your settings are kept.

### ✨ New (in the plugin window, under **Safety**)
- **Switch off by itself if ncSender stops** (dust extractor). Every switch-on gives the Shelly a 90-second timer, which ncSender renews about every 30 seconds while the extractor runs. If ncSender or its computer stops, nothing renews it and the Shelly switches the extractor off by itself. Not offered for the vacuum pump, which must never stop on a timer
- **Pause the job if it stops running** (both). If the device doesn't switch on, or goes off while a job is cutting (the Shelly app, a wall switch, the Shelly's own protection), ncSender pauses the job with a feed hold and tells you why
- **When a job starts** (a device you switch by hand, such as the vacuum pump). ncSender asks the Shelly whether it is on, and tells you or pauses the job if it isn't

### ℹ️ Notes
- A paused job is a feed hold: the spindle keeps turning. Get the device running, then resume
- Switching a device off yourself, in the window or with its main-screen switch, never pauses a job
- Going back: install the 0.3.2 zip over this one. Your settings stay

### 📦 Install
Download `com.community.shellydustextractor_v0.4.0-beta.1.zip` below. In ncSender open Settings → Plugins → Install Plugin and choose it. Do not unzip it.
