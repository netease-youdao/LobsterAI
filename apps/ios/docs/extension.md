# Build with an account extension

Start from a separate development checkout. Set `EXTENSION` to the absolute path of your authorized extension checkout and export `LOBSTER_TEST_API_HOST` to its test hostname if needed. From `apps/ios`, run the following commands with your extension repository access enabled.

```sh
GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=.husky/_ \
  "$EXTENSION/Scripts/install.sh" "$PWD"
bundle exec ruby scripts/configure-extension.rb "$EXTENSION"
open LobsterAI.xcworkspace
```

The installer prepares the private SDK and installs the extension pods. The Ruby step points the local signing configuration at the supplied checkout and prepares the local Info.plist. Run both steps again after updating extension resources. Use an iPhone for this build and select the signing team provisioned by your organization. Keep the public checkout for simulator development. The extension checkout, generated Pods, local configuration and internally generated changes to the project and lockfile belong in the internal development environment.
