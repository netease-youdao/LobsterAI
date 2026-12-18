Storage maintenance regression

Run isolated production file/log cleanup checks on macOS:
  python3 scripts/storage-regression/run.py

Run the production SwiftUI page in an offline simulator harness:
  python3 scripts/storage-regression/run-ui.py --device <simulator-UDID>

Run real conversation/database, model and log tests in an isolated test project:
  python3 scripts/storage-regression/run-conversations.py --device <simulator-UDID>

The harness uses its own app container and fixtures; it never logs into an account.
Screenshots and xcresult output are saved in the temporary directory printed by the runner.

Boundary contract:
- Only complete ArtifactCache/InputAttachmentCache version folders are candidates.
- The file cleaner never deletes InputStaging, the remote SQLite database/WAL,
  preferences, credentials, analytics, purchase recovery or unknown directories.
- Conversation cleanup explicitly removes cached messages, tools, approvals,
  questions and sync cursors/waterlines, then compacts the database. Catalog,
  drafts, pending commands, recovery records and staged attachments remain.
- Epoch fences reject pre-cleanup cache/event writes. A fresh snapshot can persist
  normally without resurrecting old cached history.
- Cache versions opened during this process are protected through process exit,
  covering retained preview/share/composer URLs and active downloads.
- Only recognized feedback-, photo-video-, artifact-export- UUID temporary folders
  older than 24 hours and not protected by this process can be removed.
- Unknown metadata, partial downloads and symlinks are preserved.
- Diagnostic clearing runs on the log writer queue, preserves the account marker,
  and refuses to clear while an export is pending or in use by sharing/feedback.
- Reported bytes are file content sizes and serialized conversation payload sizes,
  not OS free-volume deltas.

UI checks use a conversation-store fixture; database behavior is covered by the
real RemoteStoreTests above. They cover confirmation/cancellation, conversation
and file cache cleanup and result, log cleanup,
light/dark appearance and accessibility text size. The page scrolls at large sizes.

The shared two-button dialog check also verifies cancel/confirm callback routing,
equal-width horizontal buttons, and vertical fallback at accessibility sizes in
light and dark mode using the production LobsterAlert renderer.
