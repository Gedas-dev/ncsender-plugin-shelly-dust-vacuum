## What's Changed

### New Features
- **Relay limit under the address**: the plugin reads the model of the Shelly it found and shows what it can switch, for example "This Shelly switches up to 8 A". For a model it doesn't know, it shows a reminder to check the label instead of a number.
- **Amps notice for a new Shelly**: the first time a new address is saved, the window asks you to confirm that you checked the amps. It asks once per address, and not for the addresses you already use.
- **Live current on a metering relay**: on a 1PM, 1PM Mini, 2PM or Ogemray 25A, a meter shows the amps against the relay's limit. You get a notice when the load stays above 80 % of the limit for 15 seconds, and a stronger one when it stays above the limit. A motor's start-up surge is ignored. This has only been tested in simulation so far.
- **Relay temperature and faults**: every relay shows its temperature, and you get a notice when the Shelly's own protection reports a fault such as overheating.

### Improvements
- **The checks only inform**: the plugin never switches a device off and never pauses a job because of a current reading. Your settings are kept.
