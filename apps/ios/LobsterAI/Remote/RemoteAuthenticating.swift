import Foundation

protocol RemoteAuthenticating: AnyObject {
    func accessToken(
        for user: LoginUser,
        completion: @escaping (Result<String, Error>) -> Void
    )

    func refreshAccessToken(
        for user: LoginUser,
        completion: @escaping (Result<String, Error>) -> Void
    )
}


enum AccountSessionRefreshError: LocalizedError, Equatable {
    case expired, unavailable, cancelled
    var errorDescription: String? {
        switch self {
        case .expired: return L10n.text("login.session.expired")
        case .unavailable: return L10n.text("login.session.unavailable")
        case .cancelled: return L10n.text("login.session.changed")
        }
    }
}

protocol AccountSessionRefreshing: AnyObject {
    func refreshAccountSession(for user: LoginUser, completion: @escaping (Result<Void, Error>) -> Void)
}

protocol RemoteAuthSessionStoring: AnyObject {
    func authSession(for ownerKey: String) throws -> RemoteAuthSession?
    func restoredUser(_ account: LoginUser) throws -> LoginUser?
    func save(authSession: RemoteAuthSession) throws
    func clearAuthSession()
}
