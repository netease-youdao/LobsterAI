import Combine
import Foundation
import os.log

final class ProfileViewModel: ObservableObject {
    @Published private(set) var content = ProfileContent.empty
    @Published private(set) var isLoading = false
    @Published private var loadError: Error?
    @Published private(set) var actionErrorMessage: String?

    var errorMessage: String? {
        loadError.map(ProfileLoadErrorPresentation.localizedMessage)
    }

    private let provider: ProfileContentProviding
    private var balanceRevision = 0
    private var hasLoaded = false
    private var user: LoginUser?
    private var ownerKey: String?
    private var loadGeneration = 0
    private var entitlementRefreshRequested = false

    init(provider: ProfileContentProviding) {
        self.provider = provider
    }

    func loadIfNeeded(for user: LoginUser) {
        configure(for: user)
        guard !hasLoaded, !isLoading else { return }
        load()
    }

    func refresh(for user: LoginUser) {
        configure(for: user)
        refreshAfterEntitlementChange()
    }

    func updateCreditsBalance(_ balance: Decimal, for user: LoginUser) {
        guard user.enterpriseID == nil, ownerKey == RemoteAuthService.ownerKey(for: user) else { return }
        balanceRevision += 1
        content = ProfileContent(navigationTitle: content.navigationTitle, identity: content.identity,
                                 creditsBalance: APIProfileContentProvider.formattedCredits(balance))
    }

    /// A payment may settle while an older summary is in flight. Coalesce invalidations,
    /// then read once more instead of dropping the refresh or publishing a second parallel request.
    func refreshAfterEntitlementChange() {
        if isLoading {
            entitlementRefreshRequested = true
            os_log("Profile entitlement refresh coalesced", log: AppLog.profile, type: .info)
        } else { load() }
    }

    func load() {
        guard let user = user, !isLoading else { return }
        isLoading = true
        loadGeneration += 1
        let generation = loadGeneration
        let requestedBalanceRevision = balanceRevision
        os_log("Profile content load started", log: AppLog.profile, type: .info)
        provider.fetchProfileContent(for: user) { [weak self] result in
            DispatchQueue.main.async {
                guard let self = self, self.loadGeneration == generation else { return }
                self.isLoading = false

                switch result {
                case .success(let content):
                    self.hasLoaded = true
                    self.content = ProfileContent(
                        navigationTitle: content.navigationTitle, identity: content.identity,
                        creditsBalance: requestedBalanceRevision == self.balanceRevision
                            ? content.creditsBalance : self.content.creditsBalance,
                        team: content.team)
                    self.loadError = nil
                    os_log("Profile content load succeeded", log: AppLog.profile, type: .info)
                case .failure(let error):
                    self.hasLoaded = false
                    self.loadError = error
                    os_log("Profile content load failed", log: AppLog.profile, type: .error)
                }
                if self.entitlementRefreshRequested {
                    self.entitlementRefreshRequested = false
                    self.load()
                }
            }
        }
    }

    func reset() {
        loadGeneration += 1
        entitlementRefreshRequested = false
        user = nil
        ownerKey = nil
        hasLoaded = false
        isLoading = false
        content = .empty
        loadError = nil
        actionErrorMessage = nil
    }

    func selectAction(id: String) {
        os_log("Profile action selected; action_id=%{public}@", log: AppLog.profile, type: .info, id)
    }

    func setActionError(_ message: String?) {
        actionErrorMessage = message
    }

    private func configure(for user: LoginUser) {
        let newOwnerKey = RemoteAuthService.ownerKey(for: user)
        if ownerKey != newOwnerKey {
            loadGeneration += 1
            entitlementRefreshRequested = false
            hasLoaded = false
            isLoading = false
            content = .empty
            loadError = nil
        }
        self.user = user
        ownerKey = newOwnerKey
    }
}
