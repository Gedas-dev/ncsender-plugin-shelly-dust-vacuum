## What's Changed

### Bug Fixes
- **A relay could get stuck when a request was never answered**: if ncSender never came back with an answer, not even a timeout, the relay stayed busy and could not be switched any more, not even off. The plugin now gives up on a request after 8 seconds and tries again.
- **Old load figures after switching off**: the amps and the "close to the limit" state of a metering relay are now cleared the moment the relay is switched off or stops answering. A restart is judged as a new run, so its start-up surge is no longer added to the time before.
- **Start wait when the machine state can't be read**: no dwell is added to a job in that case, because a check-mode run can't be told from a real one.
- **A guarded job that could not be paused**: if a device stops during a job and the controller takes no command, you are now told to pause the job yourself. Before, nothing was said.
- **Test on something that is not a Shelly**: an odd answer is no longer shown as a device name or model.
- **Errors in ncSender's network call**: they can no longer stop the plugin's timer or break the window.

### Improvements
- **Faster feedback**: after On, Off or Test the window shows the result in about a third of a second, not at the next refresh.
