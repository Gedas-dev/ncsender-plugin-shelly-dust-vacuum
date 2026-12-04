## What's Changed

### New Features
- **Devices page**: a new Devices page, laid out like ncSender's own Accessories window, lists every Shelly with a dot that shows whether it answers. For each one it shows its connection, the firmware it runs and the latest one, and its address, model, ID, limit, temperature and what it does after a power cut.
- **Firmware updates**: Update asks the Shelly to download and install the latest stable firmware, then shows it restarting and coming back on the new version. It is only offered while the device is off, no job is running, and the relay does not switch on by itself at power-up. This has only been tested in simulation so far.
