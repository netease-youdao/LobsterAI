# iOS model icons

Desktop reference: `LobsterAI` commit `dd9dd2c2`,
`src/renderer/components/ModelSelector.tsx` (`renderProviderIcon`, `MODEL_ICON_PROVIDER_HINTS`),
`src/renderer/providers/uiRegistry.tsx`, and `src/shared/providers/constants.ts`.

The desktop uses dedicated Balanced/Ultimate preset icons, explicit provider keys,
then the existing model name/ID brand hints. An unknown provider/model uses the
wireframe cube from `CustomProviderIcon.tsx`. Its Chinese/English preset labels are
快速/Fast and 旗舰/Flagship. The desktop currently uses bundled SVG components,
not the models-by-id endpoint.

The iOS remote catalog currently has displayName/providerLabel and opaque modelRef,
not the desktop modelId/providerKey. Name matching uses the provided models-by-id
mapping (including provider display names), case-insensitively after trimming.
It does not invent Chinese provider aliases or strip model-name punctuation.
Explicit recognized desktop provider keys take precedence over name hints, and
preset icons take precedence over providers. Ambiguous or unmapped names use the
same desktop brand hints and default cube. Never interpret modelRef as modelId.
The resolver accepts an optional real model ID for a later service integration;
it is not currently populated by the app.

The mapping endpoint follows the selected app environment. The public build uses the production catalog by default.

Requests are public, without authentication headers/cookies. Cache entries are
separate by environment; switching cancels the old request and replaces its
visible mapping with the new environment's cache. Request tokens and the existing
AppConfiguration revision prevent stale A→B→A replies. Failures retain only the
current environment's cache; mapping fetches never block model selection or sends.

The endpoint's iconKey selects a bundled light/dark SVG pair, matching desktop's
bundled-asset approach. Twenty pairs come directly from the supplied mapping's
icons.light/icons.dark URLs; Custom, Doubao and LmStudio are copied directly from
the desktop components with JSX attributes converted to SVG attributes. These
are source brand vectors, not AI-generated or redrawn icons. New unsupported
icon keys use the desktop default cube until their vector assets are added.

Validation: `python3 scripts/model-icons-regression/run.py` runs the actual resolver
and URLSession store with controlled responses. The navigation UI harness includes
`testDesktopModelIconsLightAndDark` for asset appearance and the composer capsule.
