# Expert avatar UI regression

Run `python3 scripts/expert-avatar-regression/run.py --device <simulator-id>` from `apps/ios`. The script builds an isolated app and UI tests under a temporary directory. All HTTP requests from the injected production avatar store are intercepted; no account is needed.

The harness uses the production avatar component, parser, transport and store. It exercises shared image loading, replacing a key without retaining the previous image, environment changes, default expert assets, legacy icons, light/dark themes and larger text. Screenshots are attached to the generated xcresult.

The bundled WebP fixture is generated test artwork.
