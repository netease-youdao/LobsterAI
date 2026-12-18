# Conversation share regression

From `apps/ios`, build the public workspace for your simulator. Pass its Down framework directory to the native harness.

```sh
python3 scripts/conversation-share-regression/native.py --hosted --device <simulator-udid> --down-framework-dir <derived-data>/Build/Products/Debug-iphonesimulator/Down
```

The harness checks image export, formula wrapping, and content completeness using sample conversations.
