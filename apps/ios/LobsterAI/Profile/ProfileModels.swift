import Foundation

struct ProfileContent {
    let navigationTitle: String
    let identity: ProfileIdentity
    let creditsBalance: String?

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
