## What's Changed

### New Features
- **Paused jobs**: with Pause the job if it stops running switched on, you are now also told when a device goes off while the job is paused. If you resume without it, the job is paused again.
- **Shelly out of reach**: with the same option on, you are told once when a Shelly stops answering for 15 seconds during a job. The job goes on.
- **Two-channel Shellys**: the amps of both channels are now added up and checked against the limit for the two together.

### Improvements
- **Air assist and mist**: they now switch off when the program reaches the stop code, not when the code is sent. If you added seconds to make up for that, you can take them away.
- **Moving a device**: the address, channel or output of a device can only be changed while it is off, so nothing is left running at the old one.

### Bug Fixes
- **Switching off too early**: a device that switches automatically could go off during the cut, after a pause or an open door near the end of a job, or in a short program.
- **Check runs**: a Check run no longer switches off a device that is running.
- **Laser mode**: the laser's stop code no longer switches off a dust extractor you switched on yourself.
- **Check at job start**: the job is now paused at once when the Shelly does not answer, not up to a minute later.
- **Board to Shelly**: after changing mist or air from the Wireless I/O board to a Shelly, it could stay on Switching on for good.
- **Wireless I/O**: an old report from the board is no longer taken as proof that a switch worked.
- **Codes without spaces**: M9M5 and the like are now read in full.
- **Firmware updates**: a device is no longer switched on while its Shelly is updating. You are told instead.

![The Shelly Dust & Vacuum window in version 0.11.0](https://raw.githubusercontent.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/v0.11.0/docs/window.gif)
