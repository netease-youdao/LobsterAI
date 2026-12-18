Sync failure UI review

Run from `apps/ios`:
  python3 scripts/sync-state-review/run.py --device <booted-simulator-UDID>

This temporary app compiles the production SwiftUI conversation and ViewModel.
It injects an unreadable initial projection or an empty failed session, using
supported service/device capability fixtures. It has no account/context and
cannot execute real commands. Down and Toaster are stubbed only in the temporary
copy; neither is used for these empty-message cases. Shipping sources and the
project configuration are not rewritten by this harness.

The initial 47014 fixture keeps task creation progress visible.
An empty conversation shows loading feedback during the grace period and an empty state after a complete read.
Display repair keeps cached messages visible. Verification shows the same delayed notice as initial import.
For stalled-state screenshots, --stalled injects 95 seconds of elapsed time in
the temporary view copy; the production 90-second threshold is unchanged.
The reduced-motion fixture supplies the accessibility flag to the shared spinner
in the temporary copy; it does not change the simulator's system preferences.
Screenshots cover both stalled/failure states in light/dark mode and 375-point width with the
largest accessibility text size. These are simulator UI state fixtures, not an
end-to-end reproduction or evidence that actual synchronization is repaired.

Run with --only testCompletedReplySurvivesRateLimitAndPrecedesReadFailure to
check a completed reply during refresh. The --refresh-limited fixture keeps the
reply visible without an alert. The --refresh-failed fixture shows the inline
retry action below the reply, as shown in compact-retry.png.
