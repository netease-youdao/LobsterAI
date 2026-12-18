Run: python3 scripts/daily-check-in-regression/run.py

Integration:
- The gift entry beside the iOS sidebar account information reuses the desktop
  daily-check-in contract: desktop_sidebar, containerApiVersion=2, darwin,
  clientVersion=2026.10.23 (desktop compatibility version, not iOS bundle version).
- All requests use RemoteAPIClient.shared and existing AppConfiguration.apiBaseURL
  test/production switching and authentication. No separate activity host exists.
- Account/environment generations discard stale callbacks, including a switch
  from production to test and back. Environment changes clear claim retry keys.
