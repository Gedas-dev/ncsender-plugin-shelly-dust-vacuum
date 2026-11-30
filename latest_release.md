## Beta 3: set up the main-screen switch in the plugin window

This is a **test version**. The stable version is still [0.3.2](https://github.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/releases/latest). Everything works as in 0.3.2 until you turn one of the new options on: they are all **off** by default, and your settings are kept.

### ✨ New in beta 3: the switch is set up in the plugin window
- Under **Switch on the main screen** each device now has its own fields: a switch to show it, the **name** on it, and **Hold for 1 second to switch** (worth having for the vacuum pump, where a stray tap lets go of the work). Press Save and the switch is on the main screen and the pendant
- The window writes the entry to ncSender's Auxiliary Outputs for you; your other outputs are left as they are. ncSender's own Settings list shows it after a reload
- Needs ncSender 2.0.246 / ncSender Pro 2.0.347 or newer; older versions keep the controller-output way

### ✨ New in beta 2: the switch no longer borrows a controller output
- With **ncSender 2.0.246 / ncSender Pro 2.0.347** or newer, the dust extractor and the vacuum pump are registered with ncSender as outputs of their own (`pluginContext.outputs`). They are listed in **Settings → Auxiliary Outputs** as **Dust Extractor** and **Vacuum Pump**: add a switch for them there and it appears on the main screen and the pendant
- The switch shows the real state of the Shelly, however it was switched: by the spindle, in the window, at a wall button or in the Shelly app
- No `M64` / `M65` is sent any more. A switch set up the old way keeps working until you move it: edit it in Auxiliary Outputs, choose the new output, then pick **No switch** in the plugin window and Save
- In a macro or a program: `(PLUGIN:com.community.shellydustextractor:out dust 1)` switches the extractor on, `... 0)` off; `pump` for the vacuum pump
- On an older ncSender nothing changes: the switch works through a spare controller output as before

### ✨ New in beta 1 (in the plugin window, under **Safety**)
- **Switch off by itself if ncSender stops** (dust extractor). Every switch-on gives the Shelly a 90-second timer, which ncSender renews about every 30 seconds while the extractor runs. If ncSender or its computer stops, nothing renews it and the Shelly switches the extractor off by itself. Not offered for the vacuum pump, which must never stop on a timer
- **Pause the job if it stops running** (both). If the device doesn't switch on, or goes off while a job is cutting (the Shelly app, a wall switch, the Shelly's own protection), ncSender pauses the job with a feed hold and tells you why
- **When a job starts** (a device you switch by hand, such as the vacuum pump). ncSender asks the Shelly whether it is on, and tells you or pauses the job if it isn't

### ℹ️ Notes
- **Check the amps first.** A Shelly 1 Gen3 switches up to 16 A and a Shelly 1 Mini Gen3 up to 8 A, whatever your mains voltage. On 120 V (USA, Canada) the same machine draws about twice the amps it does on 230 V, and a motor draws several times its rated amps for a moment when it starts. If your extractor or pump is close to the relay's limit, let the Shelly switch a contactor instead
- A paused job is a feed hold: the spindle keeps turning. Get the device running, then resume
- Switching a device off yourself, in the window or with its main-screen switch, never pauses a job
- Going back: install the 0.3.2 zip over this one. Your settings stay

### 📦 Install
Download `com.community.shellydustextractor_v0.4.0-beta.3.zip` below. In ncSender open Settings → Plugins → Install Plugin and choose it. Do not unzip it.
