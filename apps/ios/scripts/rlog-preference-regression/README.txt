Run from `apps/ios`:
  python3 scripts/rlog-preference-regression/run.py --device <booted-simulator-UDID>

The harness copies the production rlog runtime, reporter, preference model,
privacy page content, typography, theme and localization resources. It uses
fixture login/environment services and intercepts EVERY analytics HTTP session
with a local URLProtocol, including profile/subscription reads. No request is
sent to a real server; no real account, purchase or U-APM service is initialized.

Coverage:
- Off at process start, enable without restarting, no duplicate app-start event.
- Disable blocks events and identity requests; re-enable restores account context.
- Persist off across process relaunch, then enable and report new events.
- Account switch/logout and background/foreground while opted out preserve the
  setting and privacy consent; enabling uses the current account or anonymous state.
- Desktop-matching Chinese/English copy; 375pt content width, dark mode,
  largest Dynamic Type and landscape; screenshots retained in xcresult.

RLogReporterTests separately cover the build/privacy/user gate combinations,
request cancellation, clearing pending events and rejecting delayed events.
The harness extracts the production privacy content but substitutes the outer
navigation shell. It does not replace a full application/device acceptance run.
Run sequentially on a simulator; concurrent UI runners can terminate each other.
Use --only-testing <method-name> to run a single regression case.
