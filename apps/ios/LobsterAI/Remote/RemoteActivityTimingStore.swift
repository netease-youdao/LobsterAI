import CryptoKit
import Foundation

/// Presentation metadata, independent of the replaceable remote message window.
/// Main-thread owned by RemoteSessionsViewModel. Stores no message text or raw IDs.
final class RemoteActivityTimingStore {
    private struct Anchor: Codable, Equatable {
        let start: Date
        let runKey: String?
        let updatedAt: Date
    }

    static let storageKey = "remote.activity.anchors.v1"
    private let defaults: UserDefaults
    private let capacity: Int
    private let log: (String) -> Void
    private var anchors: [String: Anchor]

    init(defaults: UserDefaults = .standard, capacity: Int = 256,
         log: @escaping (String) -> Void = { RemoteSyncDiagnostics.record($0) }) {
        self.defaults = defaults
        self.capacity = max(1, capacity)
        self.log = log
        anchors = defaults.data(forKey: Self.storageKey)
            .flatMap { try? JSONDecoder().decode([String: Anchor].self, from: $0) } ?? [:]
    }

    /// Called on detail publication, never on a timer tick or while rendering.
    func observe(_ cache: RemoteSessionCache, namespace: String, now: Date = Date()) {
        let previous = anchors
        anchors = anchors.filter {
            $0.value.start.timeIntervalSince1970.isFinite && $0.value.start.timeIntervalSince1970 > 0
                && now.timeIntervalSince($0.value.updatedAt) < 30 * 24 * 3_600
        }
        var latestKeys = Set<String>()
        for response in Self.groups(cache.messages) {
            let context = context(for: response, cache: cache, namespace: namespace)
            guard let key = context.key, let candidate = context.interval?.start else { continue }
            latestKeys = Set([key, context.alias].compactMap { $0 })
            let start = [candidate, anchors[key]?.start, context.alias.flatMap { anchors[$0]?.start }]
                .compactMap { $0 }.min()!
            let old = anchors[key]
            let runKey = context.runKey ?? old?.runKey
            // Identical snapshots and streaming deltas must not cause disk writes.
            if old?.start != start || old?.runKey != runKey {
                anchors[key] = Anchor(start: start, runKey: runKey, updatedAt: now)
                log("activity_anchor key=\(key.prefix(8)) source=message reason=\(old == nil ? "observed" : "earlier_evidence") start_ms=\(Int64(start.timeIntervalSince1970 * 1_000))")
            }
            if let alias = context.alias, alias != key,
               anchors[alias]?.start != start || anchors[alias]?.runKey != runKey {
                anchors[alias] = Anchor(start: start, runKey: runKey, updatedAt: now)
            }
        }
        if anchors.count > capacity {
            let keep = anchors.sorted {
                if latestKeys.contains($0.key) != latestKeys.contains($1.key) { return latestKeys.contains($0.key) }
                return $0.value.updatedAt == $1.value.updatedAt ? $0.key < $1.key : $0.value.updatedAt > $1.value.updatedAt
            }.prefix(capacity)
            anchors = Dictionary(uniqueKeysWithValues: keep.map { ($0.key, $0.value) })
        }
        if anchors != previous, let data = try? JSONEncoder().encode(anchors) {
            defaults.set(data, forKey: Self.storageKey)
        }
    }

    func interval(for response: [RemoteMessageItem], cache: RemoteSessionCache,
                  namespace: String) -> DateInterval? {
        let context = context(for: response, cache: cache, namespace: namespace)
        guard let interval = context.interval else { return nil }
        let start = [interval.start, context.key.flatMap { anchors[$0]?.start },
                     context.alias.flatMap { anchors[$0]?.start }].compactMap { $0 }.min()!
        return DateInterval(start: start, end: max(start, interval.end))
    }

    /// Same boundaries used by the conversation rows. References are boundaries;
    /// adjacent fragments without a run ID stay with their response.
    static func groups(_ messages: [RemoteMessageItem], startingResponseAt boundary: String? = nil) -> [[RemoteMessageItem]] {
        var groups = [[RemoteMessageItem]]()
        var previousWasReply = false
        var groupRun: String?
        for item in messages where RemoteConversationVisibility.isVisible(item) {
            guard case .message(let message) = item, message.role != "user" else {
                groups.append([item])
                previousWasReply = false
                groupRun = nil
                continue
            }
            if message.messageId != boundary && previousWasReply && (groupRun == nil || message.runId == nil || groupRun == message.runId) {
                groups[groups.count - 1].append(item)
                if groupRun == nil { groupRun = message.runId }
            } else {
                groups.append([item])
                groupRun = message.runId
            }
            previousWasReply = true
        }
        return groups
    }

    private func context(for response: [RemoteMessageItem], cache: RemoteSessionCache, namespace: String)
        -> (key: String?, alias: String?, runKey: String?, interval: DateInterval?) {
        let replies = response.compactMap { item -> RemoteMessage? in
            if case .message(let value) = item { return value }; return nil
        }
        guard let first = response.first else { return (nil, nil, nil, nil) }
        var user = replies.first.flatMap { $0.role == "user" ? $0 : nil }
            ?? cache.messages.compactMap { item -> RemoteMessage? in
                guard case .message(let value) = item, value.role == "user",
                      RemoteDecimalString.compare(value.effectiveDisplayOrdinal, first.displayOrdinal) == .orderedAscending
                else { return nil }
                return value
            }.max { RemoteDecimalString.compare($0.effectiveDisplayOrdinal, $1.effectiveDisplayOrdinal) == .orderedAscending }
        let explicitRun = replies.compactMap(\.runId).first
        func key(_ kind: String, _ id: String) -> String {
            let components = [namespace, cache.session.deviceId, cache.session.sessionId, kind, id]
            let value = components.map { "\($0.utf8.count):\($0)" }.joined(separator: "|")
            return SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
        }
        // A preceding user from another run is not a start-time candidate.
        // Bind a legacy user-only anchor at most once when its run ID arrives.
        if let explicitRun, let preceding = user {
            let boundRun = anchors[key("user", preceding.messageId)]?.runKey
            if (preceding.runId != nil && preceding.runId != explicitRun)
                || (boundRun != nil && boundRun != key("run", explicitRun)) {
                user = nil
            }
        }
        let runKey = (explicitRun ?? user?.runId).map { key("run", $0) }
        let alias = user.map { key("user", $0.messageId) }
        let interval = RemoteActivityPresentation.turnInterval(
            response: response, messages: user.map { [.message($0)] } ?? [], tools: cache.tools)
        return (runKey ?? alias, alias, runKey, interval)
    }
}
