## What's Changed

### ✨ New: the amps check
- **The relay's limit, under the address.** The plugin reads the model of the Shelly it found and shows what it can switch: "This Shelly switches up to 8 A". For a model it doesn't know it shows a reminder instead of a number
- **One notice for each new Shelly.** The first time you save a new address, the window asks you to confirm that you checked the amps, with the 230 V / 120 V point and the advice to use a contactor. It asks once per address
- **Live current on a metering relay** (1PM, 1PM Mini, 2PM, Ogemray 25A): a meter in the state card shows the amps against the relay's limit. You get a notice when the load stays above 80 % of the limit for 15 seconds, and a stronger one when it stays above the limit. A motor's start-up surge is ignored
- **Relay temperature and faults.** Every relay shows its temperature. When the Shelly's own protection reports a fault (too hot, too much power, wrong mains voltage) you get a notice with the reason

### ℹ️ Notes
- **It only tells you.** The plugin never switches a device off and never pauses a job because of a current reading. The Shelly has its own protection, and a vacuum pump must not let go of the work on a guess
- Your settings are kept. Addresses already in use are not asked about again
- Limits are known for the Shelly 1, 1PM, 1 Mini, 1PM Mini and 2PM (Plus, Gen3 and Gen4) and the Ogemray Smart Relay 25A. The number comes from the model code, so still check the label on your own device
- **How it was tested:** 118 automated tests, and a click-through in a browser with the real plugin code against simulated Shellys at 25 screen sizes. On real hardware, read-only: two Shelly 1 Mini Gen3 report the model the plugin reads as 8 A. The load warnings and fault notices have only been tested in simulation, because no metering relay was available
- **Check the amps first:** 16 A for a Shelly 1 or 1PM, 8 A for a Mini, less on low-voltage DC. On 120 V a machine draws about twice the amps it does on 230 V

### 📦 Install
Download `com.community.shellydustextractor_v0.7.0.zip` below. In ncSender open Settings → Plugins → Install Plugin and choose it. Do not unzip it.
