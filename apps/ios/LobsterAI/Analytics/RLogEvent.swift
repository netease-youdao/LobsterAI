import Foundation

/// Installation-wide preference for rlog only; independent of U-APM and login.
enum RLogPreferences {
    static let usageEnabledKey = "installation.rlog.usageAnalyticsEnabled"
    static let privacyConsentKey = "installation.privacyConsent.accepted"

    static func isEnabled(defaults: UserDefaults = .standard) -> Bool {
        // Match desktop behavior for new and existing installations.
        (defaults.object(forKey: usageEnabledKey) as? Bool) ?? true
    }

    static func permitsCollection(buildEnabled: Bool, defaults: UserDefaults = .standard) -> Bool {
        buildEnabled && defaults.bool(forKey: privacyConsentKey) && isEnabled(defaults: defaults)
    }
}

// All event names include the iOS platform identifier.
enum RLogAction: String {
    case appStarted = "lobsterai_ios_app_started"
    case lifecycle = "lobsterai_ios_lifecycle"
    case auth = "lobsterai_ios_auth_action"
    case inputSubmit = "lobsterai_ios_input_submit"
    case command = "lobsterai_ios_remote_command"
    case device = "lobsterai_ios_device_action"
    case model = "lobsterai_ios_model_selected"
    case agent = "lobsterai_ios_agent_selected"
    case voice = "lobsterai_ios_voice_input"
    case purchase = "lobsterai_ios_purchase_action"
    case ad = "lobsterai_ios_ad_action"
    case feedback = "lobsterai_ios_feedback_action"
    case settings = "lobsterai_ios_setting_changed"
    case navigation = "lobsterai_ios_navigation"
    case recommendation = "lobsterai_ios_recommendation"
    case file = "lobsterai_ios_file_action"
    case history = "lobsterai_ios_history_action"
    case usage = "lobsterai_ios_usage_action"
    case search = "lobsterai_ios_search_action"
    case agentSettings = "lobsterai_ios_agent_settings_action"
    case conversation = "lobsterai_ios_conversation_action"
    case checkIn = "lobsterai_ios_check_in_action"
    case storage = "lobsterai_ios_storage_action"
    case drawer = "lobsterai_ios_drawer_action"
    case help = "lobsterai_ios_help_action"
    case pricing = "lobsterai_ios_pricing_action"
}

enum RLogField: String, Hashable {
    case operation, operationID = "operation_id", stage, outcome
    case reasonCode = "reason_code", durationMS = "duration_ms", page, entry, section
    case commandID = "command_id", commandType = "command_type", commandStatus = "command_status"
    case conversationState = "conversation_state", inputMode = "input_mode"
    case attachmentCount = "attachment_count", totalBytes = "total_bytes"
    case devicePlatform = "device_platform", deviceVersion = "device_app_version"
    case connectionStatus = "connection_status", grantStatus = "grant_status"
    case modelSource = "model_source", selectionMode = "selection_mode", agentKind = "agent_kind"
    case decision, recordingMS = "recording_duration_ms", hasTranscript = "has_transcript"
    case productID = "product_id", planID = "plan_id", storeEnvironment = "store_environment"
    case fulfillmentStatus = "fulfillment_status", category, imageCount = "image_count", includeLogs = "include_logs"
    case settingKey = "setting_key", oldValue = "old_value", newValue = "new_value"
    case placement, adID = "ad_id", adRevision = "ad_revision", creativeType = "creative_type"
    case recommendationID = "recommendation_id", exampleID = "example_id"
    case versionMode = "version_mode"
    case resourceSource = "resource_source", fileCategory = "file_category", fileBytes = "file_bytes"
    case activityMode = "activity_mode", resultCount = "result_count"
}

extension RLogAction {
    var allowedFields: Set<RLogField> {
        let common: Set<RLogField> = [.operation, .operationID, .stage, .outcome, .reasonCode, .durationMS, .page, .entry]
        let specific: Set<RLogField>
        switch self {
        case .command, .inputSubmit: specific = [.commandID, .commandType, .commandStatus, .conversationState, .inputMode, .attachmentCount, .decision]
        case .conversation: specific = [.decision]
        case .device: specific = [.devicePlatform, .deviceVersion, .connectionStatus, .grantStatus]
        case .model: specific = [.modelSource, .selectionMode]
        case .agent: specific = [.agentKind]
        case .voice: specific = [.recordingMS, .hasTranscript]
        case .purchase: specific = [.productID, .planID, .storeEnvironment, .fulfillmentStatus]
        case .ad: specific = [.placement, .adID, .adRevision, .creativeType]
        case .feedback: specific = [.category, .imageCount, .includeLogs]
        case .settings: specific = [.settingKey, .oldValue, .newValue]
        case .recommendation: specific = [.recommendationID, .exampleID]
        case .file: specific = [.versionMode, .resourceSource, .fileCategory, .fileBytes, .totalBytes, .attachmentCount]
        case .history, .search: specific = [.resultCount]
        case .usage: specific = [.activityMode, .category]
        case .navigation, .agentSettings: specific = [.section]
        case .storage, .help, .pricing: specific = [.category]
        default: specific = []
        }
        return common.union(specific)
    }
}

struct RLogContext {
    var revision: String
    var fields: [String: String]
}

/// A fresh collection epoch prevents delayed operations from a revoked consent session
/// from being uploaded after consent is granted again, even in the same environment.
struct AnalyticsCollectionGate {
    private(set) var enabled = false
    private(set) var revision = UUID().uuidString
    private var environmentRevision: String?

    @discardableResult
    mutating func update(enabled: Bool, environmentRevision: String) -> Bool {
        guard self.enabled != enabled || self.environmentRevision != environmentRevision else { return false }
        self.enabled = enabled; self.environmentRevision = environmentRevision
        revision = UUID().uuidString
        return true
    }
}

struct RLogEvent {
    let id: String
    let createdAt: Date
    let context: RLogContext
    let action: RLogAction
    let fields: [RLogField: String]

    init?(action: RLogAction, fields: [RLogField: String], context: RLogContext,
          id: String = UUID().uuidString.lowercased(), date: Date = Date()) {
        guard UUID(uuidString: id) != nil, date.timeIntervalSince1970.isFinite,
              date.timeIntervalSince1970 >= 0, date.timeIntervalSince1970 < 253_402_300_800,
              fields.count <= 32,
              Set(fields.keys).isSubset(of: action.allowedFields),
              fields.allSatisfy({ Self.valid($0.value, for: $0.key) }) else { return nil }
        self.id = id; createdAt = date; self.context = context; self.action = action; self.fields = fields
    }

    private static func valid(_ value: String, for field: RLogField) -> Bool {
        guard !value.isEmpty, value.utf8.count <= 256 else { return false }
        switch field {
        case .operationID, .commandID: return UUID(uuidString: value) != nil
        case .durationMS, .recordingMS, .attachmentCount, .totalBytes, .imageCount, .fileBytes, .resultCount:
            return UInt64(value) != nil
        case .hasTranscript, .includeLogs: return value == "true" || value == "false"
        default:
            // No free text, URLs, paths, query strings or arbitrary error descriptions.
            return value.utf8.count <= 96 && value.range(of: "^[A-Za-z0-9_.-]+$", options: .regularExpression) != nil
        }
    }

    func url(installationID: String, firstChannel: String, currentChannel: String) -> URL? {
        guard UUID(uuidString: installationID) != nil else { return nil }
        var params = context.fields
        fields.forEach { params[$0.key.rawValue] = $0.value }
        params["_npid"] = "wisdom"
        params["_ncat"] = "actions"
        params["action"] = action.rawValue
        params["uuid"] = installationID
        params["eventId"] = id
        params["uts"] = String(Int64((createdAt.timeIntervalSince1970 * 1_000).rounded()))
        params["os_platform"] = "ios"
        params["client_schema_version"] = "1"
        params["firstKeyfrom"] = firstChannel
        params["latestKeyfrom"] = currentChannel
        params["keyfrom"] = currentChannel
        params["distribution_channel"] = currentChannel
        var url = URLComponents(string: "https://rlogs.youdao.com/rlog.php")!
        url.queryItems = params.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) }
        // PHP form-query parsers treat a literal plus as a space.
        url.percentEncodedQuery = url.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        guard let result = url.url, result.absoluteString.utf8.count <= 8 * 1024 else { return nil }
        return result
    }
}

// Kept independent of login SDKs. Only server-confirmed identities enter this cache.
struct AnalyticsIdentityState {
    private(set) var owner: String?
    private(set) var generation = UUID()
    private var yid: String?
    private var status: String?
    private var statusDate: Date?

    mutating func select(owner: String?, force: Bool = false) {
        guard force || self.owner != owner else { return }
        self.owner = owner; generation = UUID(); yid = nil; status = nil; statusDate = nil
    }

    mutating func confirm(yid: String?, status: String?, enterprise: Bool, generation: UUID, at date: Date) {
        guard self.generation == generation, owner != nil else { return }
        let normalized = yid?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let normalized, !normalized.isEmpty, normalized.utf8.count <= 256 { self.yid = normalized }
        self.status = enterprise ? "enterprise" : status
        statusDate = date
    }

    mutating func invalidateSubscription() { status = nil; statusDate = nil }

    func fields(at date: Date) -> [String: String] {
        var result = ["is_logged_in": String(owner != nil), "log_Usid": yid ?? "",
                      "user_identity_state": owner == nil ? "anonymous" : yid == nil ? "missing" : "available"]
        if let yid { result["user_id"] = yid }
        if owner == nil {
            result["identityType"] = "free"; result["is_subscriber"] = "false"
        } else if let timestamp = statusDate, date.timeIntervalSince(timestamp) >= 0,
                  date.timeIntervalSince(timestamp) < 300, let status,
                  ["free", "active", "enterprise"].contains(status) {
            result["subscriptionStatus"] = status
            result["identityType"] = status == "active" ? "subscription" : status
            result["is_subscriber"] = String(status == "active")
        }
        return result
    }
}
