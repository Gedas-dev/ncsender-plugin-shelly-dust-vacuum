## What's Changed

### New Features
- **iVAC Pro over WiFi**: a new guide shows how a Shelly 1 Gen3 on your WiFi triggers an iVAC Pro Tool Advantage, so the iVAC system starts the collector and opens the CNC gate. No wire to the controller is needed. The guide (iVAC-WiFi-Guide.pdf, attached to this release) has the wiring, the WiFi setup, the checks with a meter and the plugin settings.
- **Controller output**: any device can be switched by one of the controller's own outputs (M64 and M65) in place of a Shelly. Set Connected to on the device's tab to Controller output and pick the output. It gives a signal only, for a trigger input or the coil of a relay or contactor.

![The Shelly Dust & Vacuum window in version 0.12.0-beta.2](https://raw.githubusercontent.com/Gedas-dev/ncsender-plugin-shelly-dust-vacuum/v0.12.0-beta.2/docs/window.gif)
