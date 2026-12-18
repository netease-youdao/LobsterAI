# Remote-control protocol

The client negotiates the highest supported data projection advertised by the service:

- HTTP API paths: `/api/remote/v1`, plus capability-gated endpoints such as `/api/remote/v2/sessions/{id}/read-view`.
- WebSocket transport: `protocolVersion = 1`.
- Data projection: `projectionVersion = 4` or `5`; projections 1–3 are unsupported.
- Input commands: `inputSchemaVersion = 2`, independent of the projection version.

Projection 4 requires `reply_content_v1`; projection 5 requires `question_response_v1`. Target desktop capabilities and permissions gate individual operations. Ticket/hello must confirm the negotiated projection, and HTTP reads, history, events, and WebSocket connections use that same context. A `47009 / PROTOCOL_UNSUPPORTED` response stops automatic reconnection and requires the environment to be corrected; it does not silently downgrade the active connection.

With projection 5 and `partial_read_view_v1`, session details use the dedicated read-view endpoint. Missing history does not mean there are no pending decisions. An explicit 4xx `47017 / CAPABILITY_UNSUPPORTED` switches reads to the original snapshot endpoint for the current service context, without changing the projection or resubmitting commands. Pagination discards old read cursors and rebuilds the snapshot before continuing. Authentication, deletion, generic 404, rate-limit, and dependency failures do not trigger this fallback. The fallback resets when the service context is invalidated or its projection changes.

A device can accept new tasks while older sessions are still being synchronized. The app requests `historyCoverage=1` on device and session lists. Without that parameter the server skips the additional queries. The optional `historySummary` on a device reports counts for authorized sessions. The optional `historyCoverage` on a session describes the last desktop inventory checked by the service. Older servers can omit both. The client indicates the beginning of a conversation only after a successful current read, a verified inventory for the applied sequence, an exact match with the loaded message count, and exhaustion of the earlier-page cursor.

For snapshots, read views, and message pages the client sends `historyAnchor=1` and treats the server cursor as opaque. A page with `orderChanged=true` can be merged by message ID and revision, followed by a refresh to reconcile insertions between pages. Invalid cursors still use the existing snapshot recovery path. User-initiated reads can include `historyPriority=1` to prioritize the authorized session on its desktop. The server sends hints only to a desktop that opted in on its current connection. This hint grants no access and starts no task.

`independent_subscriptions_v1` enables per-session subscription results. Catalog and session subscriptions are sent separately; a failed session is retried independently. Unsupported subscription fields fall back to the old request format.

Artifact reading supports projections 4 and 5. Session details include paginated artifacts, pinned/latest version selection, authenticated full or single-range downloads, resume support, Quick Look previews, and system sharing. Downloads are isolated by account, space, session, artifact, and version; ETag, Range, and SHA-256 are checked. Protected caches are cleared on sign-out, authorization revocation, session deletion, or access denial. Input attachments, uploads, and artifact downloads remain gated by their respective capabilities, feature flags, and file policy.

The desktop's explicit `MEDIA:` delivery uses the existing artifact protocol. A local path or the words “sent” are not download credentials: only authoritative ready artifact metadata permits a fixed-version download. Existing queued uploads recover through their original upload state after a desktop update. Files that were never queued require a new explicit delivery request; upgrading does not scan old replies.

Historical input attachments are authorized through their original session and message references. Images use bounded in-memory previews. Other files support range-based resume, Quick Look, and system sharing after authoritative metadata is checked. Their protected caches are isolated by account, space, session, message, asset, and version. An attachment can be downloaded only when it is ready and still referenced by the active message snapshot.
