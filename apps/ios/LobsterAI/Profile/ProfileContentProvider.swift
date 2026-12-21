import Foundation

enum ProfileLoadErrorPresentation {
    static func localizedMessage(for error: Error) -> String {
        if let apiError = error as? RemoteAPIError {
            if apiError.requiresProfileAuthentication {
                return L10n.text("iap.error.login")
            }
            if case let .server(status, code, _, _) = apiError {
                if status >= 500 || code == 500 {
                    return L10n.text("profile.service_unavailable")
                }
                return L10n.text("profile.load_failed")
            }
            return apiError.localizedDescription
        }
        if let localError = error as? LocalizedError {
            return localError.errorDescription ?? L10n.text("profile.load_failed")
        }
        return L10n.text("profile.load_failed")
    }
}

extension RemoteAPIError {
    // This legacy business response is specific to user queries. Never retry writes for code -1.
    var requiresProfileAuthentication: Bool {
        if isUnauthorized { return true }
        if case let .server(status, code, message, _) = self {
            return status == 200 && code == -1 && message == "未登录"
        }
        return false
    }
}

protocol ProfileContentProviding {
    func fetchProfileContent(
        for user: LoginUser,
        completion: @escaping (Result<ProfileContent, Error>) -> Void
    )
}

struct MockProfileContentProvider: ProfileContentProviding {
    func fetchProfileContent(
        for user: LoginUser,
        completion: @escaping (Result<ProfileContent, Error>) -> Void
    ) {
        completion(.success(ProfileContent(
            navigationTitle: L10n.text("profile.title"),
            identity: ProfileIdentity(
                displayName: user.maskedDisplayName,
                avatarText: "",
                avatarURL: DrawerAccountPresentation.validatedAvatarURL(user.avatarURL)
            ),
            creditsBalance: nil
        )))
    }
}

struct ProfileSummaryResponse: Decodable {
    let nickname: String?
    var avatarUrl: String? = nil
    let totalCreditsRemaining: Decimal?
    var enterpriseContext: TeamContext? = nil
}

final class APIProfileContentProvider: ProfileContentProviding {
    private let api: RemoteAPIClient
    private let auth: RemoteAuthenticating

    init(api: RemoteAPIClient, auth: RemoteAuthenticating) {
        self.api = api
        self.auth = auth
    }

    #if !REMOTE_UNIT_TESTS
    convenience init() {
        self.init(api: .shared, auth: RemoteAuthService.shared)
    }
    #endif

    func fetchProfileContent(
        for user: LoginUser,
        completion: @escaping (Result<ProfileContent, Error>) -> Void
    ) {
        auth.accessToken(for: user) { [weak self] result in
            guard let self = self else { return }
            switch result {
            case .failure(let error):
                completion(.failure(error))
            case .success(let accessToken):
                self.fetchSummary(
                    for: user,
                    accessToken: accessToken,
                    mayRefreshToken: true,
                    completion: completion
                )
            }
        }
    }

    private func fetchSummary(
        for user: LoginUser,
        accessToken: String,
        mayRefreshToken: Bool,
        completion: @escaping (Result<ProfileContent, Error>) -> Void
    ) {
        api.get(
            path: user.enterpriseID == nil ? "/api/user/profile-summary" : "/api/user/profile",
            accessToken: accessToken
        ) { [weak self] (result: Result<ProfileSummaryResponse, RemoteAPIError>) in
            guard let self = self else { return }
            switch result {
            case .success(let summary):
                guard summary.enterpriseContext?.identity.id == user.enterpriseID else {
                    completion(.failure(RemoteAPIError.invalidResponse))
                    return
                }
                completion(.success(Self.makeContent(from: summary, user: user)))
            case .failure(let error) where error.requiresProfileAuthentication && mayRefreshToken:
                self.auth.refreshAccessToken(for: user) { [weak self] refreshResult in
                    guard let self = self else { return }
                    switch refreshResult {
                    case .failure(let refreshError):
                        completion(.failure(refreshError))
                    case .success(let refreshedToken):
                        self.fetchSummary(
                            for: user,
                            accessToken: refreshedToken,
                            mayRefreshToken: false,
                            completion: completion
                        )
                    }
                }
            case .failure(let error):
                completion(.failure(error))
            }
        }
    }

    static func makeContent(from summary: ProfileSummaryResponse, user: LoginUser) -> ProfileContent {
        let serverNickname = summary.nickname?.trimmingCharacters(in: .whitespacesAndNewlines)
        let displayName = LoginUser.maskPhoneNumber(
            in: serverNickname.flatMap { $0.isEmpty ? nil : $0 } ?? user.displayName,
            knownPhone: user.phone
        )
        let avatarURL = DrawerAccountPresentation.resolvedAvatarURL(
            profileAvatarURL: DrawerAccountPresentation.validatedAvatarURL(from: summary.avatarUrl),
            fallbackAvatarURL: user.avatarURL
        )

        return ProfileContent(
            navigationTitle: L10n.text("profile.title"),
            identity: ProfileIdentity(displayName: displayName, avatarText: "", avatarURL: avatarURL),
            creditsBalance: (summary.enterpriseContext?.memberQuota.remaining ?? summary.totalCreditsRemaining).map(formattedCredits),
            team: summary.enterpriseContext
        )
    }

    static func formattedCredits(_ value: Decimal) -> String {
        let number = NSDecimalNumber(decimal: value)
        guard number != .notANumber else { return "—" }
        let nonNegative = number.compare(NSDecimalNumber.zero) == .orderedAscending ? NSDecimalNumber.zero : number
        let formatter = NumberFormatter()
        formatter.numberStyle = .decimal
        formatter.maximumFractionDigits = 2
        formatter.minimumFractionDigits = 0
        formatter.locale = L10n.locale
        return formatter.string(from: nonNegative) ?? nonNegative.stringValue
    }
}
