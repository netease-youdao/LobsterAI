import Foundation

struct ProfileContent {
    let navigationTitle: String
    let identity: ProfileIdentity
    let creditsBalance: String?
    var team: TeamContext? = nil

    static let empty = ProfileContent(
        navigationTitle: "",
        identity: ProfileIdentity(displayName: "", avatarText: ""),
        creditsBalance: nil
    )
}

struct ProfileIdentity {
    let displayName: String
    let avatarText: String
    var avatarURL: URL? = nil
}

enum ProfileDocument: Equatable {
    var analyticsCategory: String {
        switch self {
        case .userAgreement: return "terms"
        case .privacyPolicy: return "privacy"
        case .personalInformation: return "personal_information"
        case .thirdPartySharing: return "third_party_sharing"
        }
    }
    case userAgreement
    case privacyPolicy
    case personalInformation
    case thirdPartySharing

    var title: String {
        switch self {
        case .userAgreement: return L10n.text("profile.document.user_agreement")
        case .privacyPolicy: return L10n.text("profile.document.privacy_policy")
        case .personalInformation: return L10n.text("profile.document.personal_information")
        case .thirdPartySharing: return L10n.text("profile.document.third_party_sharing")
        }
    }

    var configurationKey: String {
        switch self {
        case .userAgreement: return "ProfileUserAgreementURL"
        case .privacyPolicy: return "ProfilePrivacyPolicyURL"
        case .personalInformation: return "ProfilePersonalInformationListURL"
        case .thirdPartySharing: return "ProfileThirdPartySharingListURL"
        }
    }

    var url: URL? {
        guard let value = Bundle.main.infoDictionary?[configurationKey] as? String,
              let url = URL(string: value), let scheme = url.scheme?.lowercased(),
              scheme == "https" || scheme == "http" else { return nil }
        return url
    }
}

struct TeamContext: Decodable {
    struct Permissions: Decodable { let manageEnterprise: Bool }
    struct Quota: Decodable {
        let remaining: Decimal
        let limit: Decimal
    }

    let identity: TeamIdentity
    let permissions: Permissions
    let memberQuota: Quota

    private enum CodingKeys: CodingKey { case permissions, memberQuota }

    init(from decoder: Decoder) throws {
        identity = try TeamIdentity(from: decoder)
        let values = try decoder.container(keyedBy: CodingKeys.self)
        permissions = try values.decode(Permissions.self, forKey: .permissions)
        memberQuota = try values.decode(Quota.self, forKey: .memberQuota)
    }

    var canManage: Bool { permissions.manageEnterprise && identity.isAdministrator }

    enum Destination { case console, usage }

    func portalURL(_ destination: Destination) -> URL? {
        let path: String
        switch destination {
        case .console:
            guard canManage else { return nil }
            path = "console/\(identity.id)/overview"
        case .usage:
            path = "profile/\(identity.id)"
        }
        let host = AppConfiguration.environment == .production
            ? "lobsterai.youdao.com" : Bundle.main.object(forInfoDictionaryKey: "LobsterTestPortalHost") as? String
        guard let host, !host.isEmpty else { return nil }
        var components = URLComponents()
        components.scheme = "https"
        components.host = host
        components.path = "/portal"
        components.fragment = "/enterprise/" + path
        return components.url
    }
}
