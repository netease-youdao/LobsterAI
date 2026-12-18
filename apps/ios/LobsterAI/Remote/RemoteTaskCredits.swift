import Foundation

/// Display snapshots only. Never used for billing or command construction.
enum RemoteCreditsValidation {
    static func amount(_ value: String) -> Bool {
        value.range(of: #"^(0|[1-9][0-9]{0,11})\.[0-9]{2}$"#, options: .regularExpression) != nil
    }
    static func date(_ value: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }
}

/// Display-only credits summary shared by remote desktop and cloud turns.
struct TurnCreditsDisplay: Equatable {
    let displayCreditsUsed: String?
    let formattedFooterValue: String
    let statusLabel: String
}

struct RemoteTurnUsage: Codable, Equatable {
    let schemaVersion: Int
    let source: String
    let status: String
    let billingScope: String
    let displayCreditsUsed: String?
    let requestCount: Int
    let failedRequestCount: Int
    let mediaPending: Bool
    let updatedAt: String
    var validated: Self? {
        guard schemaVersion == 1, source == "desktop_ledger_snapshot",
              ["pending", "settled", "partial", "failed"].contains(status),
              ["personal", "enterprise", "unknown"].contains(billingScope),
              displayCreditsUsed.map(RemoteCreditsValidation.amount) ?? true,
              requestCount >= 0, failedRequestCount >= 0, failedRequestCount <= requestCount,
              RemoteCreditsValidation.date(updatedAt) != nil else { return nil }
        return self
    }

    var statusLabel: String {
        if mediaPending || status == "pending" { return L10n.source("统计中") }
        if status == "failed" { return L10n.source("统计未完成") }
        return L10n.source(status == "partial" ? "部分统计" : "已统计")
    }

    /// Matches desktop formatTurnUsageCredits: prefix partial totals with "≥" since
    /// some model calls are not yet settled in the ledger.
    var formattedFooterValue: String {
        if let amount = displayCreditsUsed {
            return status == "partial" ? "≥\(amount)" : amount
        }
        return statusLabel
    }

    var display: TurnCreditsDisplay {
        TurnCreditsDisplay(
            displayCreditsUsed: displayCreditsUsed,
            formattedFooterValue: formattedFooterValue,
            statusLabel: statusLabel
        )
    }
}

/// Display snapshot for a single cloud task run, sourced from cloud_ledger.
struct CloudTurnUsage: Codable, Equatable {
    let schemaVersion: Int
    let source: String
    let billingScope: String
    let status: String
    let displayCreditsUsed: String?

    var validated: Self? {
        guard schemaVersion == 1, source == "cloud_ledger",
              ["personal", "enterprise"].contains(billingScope),
              ["pending", "partial", "settled", "unavailable"].contains(status) else { return nil }
        switch status {
        case "settled", "partial":
            guard let amount = displayCreditsUsed, RemoteCreditsValidation.amount(amount) else { return nil }
        case "pending", "unavailable":
            guard displayCreditsUsed == nil else { return nil }
        default:
            return nil
        }
        return self
    }

    var needsRefresh: Bool {
        status == "pending" || status == "partial"
    }

    func shouldDisplay(runIsTerminal: Bool) -> Bool {
        switch status {
        case "settled", "partial": return displayCreditsUsed != nil
        case "pending": return runIsTerminal
        default: return false
        }
    }

    var statusLabel: String {
        switch status {
        case "pending": return L10n.source("统计中")
        case "partial": return L10n.source("部分统计")
        case "settled": return L10n.source("已统计")
        default: return ""
        }
    }

    var formattedFooterValue: String {
        if let amount = displayCreditsUsed {
            return status == "partial" ? "≥\(amount)" : amount
        }
        return statusLabel
    }

    func display(runIsTerminal: Bool) -> TurnCreditsDisplay? {
        guard shouldDisplay(runIsTerminal: runIsTerminal) else { return nil }
        return TurnCreditsDisplay(
            displayCreditsUsed: displayCreditsUsed,
            formattedFooterValue: formattedFooterValue,
            statusLabel: statusLabel
        )
    }
}

struct RemoteTaskUsage: Codable, Equatable {
    struct Total: Codable, Equatable {
        let billingScope: String
        let displayCreditsUsed: String
    }
    let schemaVersion: Int
    let source: String
    let sourceVersion: String
    let scope: String
    let coverage: String
    let totals: [Total]
    let totalTurnCount: Int
    let knownTurnCount: Int
    let pendingTurnCount: Int
    let unavailableTurnCount: Int
    let updatedAt: String
    let reasons: [String]
    var validated: Self? {
        guard schemaVersion == 1, source == "desktop_ledger_snapshot", scope == "local_session_turns",
              sourceVersion.range(of: #"^[1-9][0-9]{0,18}$"#, options: .regularExpression) != nil,
              ["complete", "partial", "unavailable"].contains(coverage), totals.count <= 2,
              Set(totals.map(\.billingScope)).count == totals.count,
              totals.allSatisfy({ ["personal", "enterprise"].contains($0.billingScope) && RemoteCreditsValidation.amount($0.displayCreditsUsed) }),
              totalTurnCount >= 0, [knownTurnCount, pendingTurnCount, unavailableTurnCount].allSatisfy({ $0 >= 0 && $0 <= totalTurnCount }),
              reasons.count <= 6, Set(reasons).count == reasons.count,
              reasons.allSatisfy({ ["missing_usage", "pending_usage", "duplicate_attribution", "scan_limit", "unknown_scope", "invalid_usage"].contains($0) }),
              RemoteCreditsValidation.date(updatedAt) != nil else { return nil }
        return self
    }
    static func newer(_ current: Self?, _ incoming: Self?) -> Self? {
        guard let incoming else { return current }
        guard let current else { return incoming }
        // Numeric version ordering independent of controlVersion and amount.
        if current.sourceVersion.count != incoming.sourceVersion.count {
            return current.sourceVersion.count > incoming.sourceVersion.count ? current : incoming
        }
        return current.sourceVersion >= incoming.sourceVersion ? current : incoming
    }
}
