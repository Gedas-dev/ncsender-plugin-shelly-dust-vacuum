Switches a **dust extractor**, a **vacuum pump**, **mist coolant** and a laser's **air assist** through Shelly relays on your network. No cloud, no Home Assistant.

**New in 0.7: the amps check**
• **Your relay's limit, in the window:** the plugin reads the Shelly's model and shows what it can switch, such as "This Shelly switches up to 8 A"
• **One notice for each new Shelly:** before a new address is saved you confirm, once, that you checked the amps
• **Live current on a metering relay** (1PM, 1PM Mini, 2PM, Ogemray 25A): a meter against the limit, and a notice when the load stays close to it or over it
• **Relay temperature and faults:** shown for every relay, with a notice when the Shelly's own protection trips

It only tells you: it never switches a device off and never pauses a job. The load warnings have only been tested in simulation so far, so reports from metering relays are welcome.

⚠️ **In the USA and Canada this matters most.** On 120 V a machine draws about twice the amps it does on 230 V: a 1500 W extractor is 12.5 A, too much for an 8 A Mini.
