// Public-to-private login bridge and the shared legal-document presenter.
import Foundation
import SwiftUI
import UIKit
import WebKit

#if canImport(LobsterNativeLogin)
import LobsterNativeLogin

final class NativeLoginProviderAdapter: LoginProviding {
    private let login = LobsterNativeAccount.shared

    init() {
        login.browserConfiguration = {
            let revision = AppConfiguration.requestRevision
            return LobsterBrowserSessionConfiguration(baseURL: AppConfiguration.apiBaseURL, revision: revision) { id, access, refresh in
                guard AppConfiguration.requestRevision == revision else { throw AccountSessionRefreshError.cancelled }
                try RemoteCredentialStore.shared.save(authSession: RemoteAuthSession(
                    ownerKey: RemoteAuthService.browserOwnerKey(id), accessToken: access, refreshToken: refresh))
            }
        }
        login.diagnosticHandler = { DiagnosticLog.record($0) }
    }

    var isAvailable: Bool { true }

    var currentUser: LoginUser? {
        login.currentUser.flatMap {
            guard $0.browserOrigin == nil || $0.browserOrigin == AppConfiguration.apiBaseURL else { return nil }
            return LoginUser(usesBrowserSession: $0.browserOrigin != nil,
                userID: $0.userID, ydUserID: $0.ydUserID, phone: $0.phone,
                nickname: $0.nickname, avatarURL: $0.avatarURL
            )
        }
    }

    var stateChangeNotifications: [Notification.Name] {
        [LobsterNativeAccount.didChangeNotification, AppConfiguration.environmentDidChange]
    }

    func login(completion: @escaping (Bool) -> Void) {
        guard let presenter = Self.topViewController() else {
            completion(false)
            return
        }
        let controller = makeLoginNavigationController(allowsDismissal: true, completion: completion)
        controller.modalPresentationStyle = .fullScreen
        presenter.present(controller, animated: true)
    }

    func makeMandatoryLoginViewController(completion: @escaping (Bool) -> Void) -> UIViewController? {
        makeLoginNavigationController(allowsDismissal: false, completion: completion)
    }

    private func makeLoginNavigationController(
        allowsDismissal: Bool,
        completion: @escaping (Bool) -> Void
    ) -> UINavigationController {
        let loginView = login.makeLoginViewController(
            allowsDismissal: allowsDismissal,
            initialConsent: UserDefaults.standard.bool(forKey: InstallationConsent.key),
            localizeKey: { L10n.text($0) },
            localizeSource: { L10n.source($0) },
            openLegalDocument: { LobsterLegalDocumentPresenter.shared.present(url: $0, title: $1) },
            presentDialog: { presenter, dialog in
                let actions = dialog.actions.map { action -> LobsterAlert.Action in
                    switch action.style {
                    case .cancel: return .cancel(Text(action.title), action: action.handler)
                    case .destructive: return .destructive(Text(action.title), action: action.handler)
                    default: return .default(Text(action.title), isProminent: action.isProminent, action: action.handler)
                    }
                }
                func styledMessage(_ attributed: NSAttributedString) -> Text {
                    var text = AttributedString(attributed)
                    let legalLinkRanges = text.runs.compactMap { run in
                        run.link?.scheme == "login-legal" ? run.range : nil
                    }
                    for range in legalLinkRanges {
                        text[range].foregroundColor = LobsterTheme.Colors.titleText
                        text[range].underlineStyle = .single
                    }
                    return Text(text)
                }
                let message = dialog.attributedMessage.map(styledMessage)
                    ?? dialog.message.map { Text($0) }
                var alert = LobsterAlert(title: dialog.title.map { Text($0) },
                                         message: message, actions: actions)
                alert.emphasizesPrimaryAction = alert.emphasizesPrimaryAction || dialog.emphasizesPrimaryAction
                alert.usesCompactLayout = alert.usesCompactLayout || dialog.emphasizesPrimaryAction
                alert.openLink = dialog.openLink
                if dialog.emphasizesPrimaryAction, let attributed = dialog.attributedMessage {
                    var firstLink: Int?
                    attributed.enumerateAttribute(.link, in: NSRange(location: 0, length: attributed.length)) { value, range, stop in
                        if value != nil { firstLink = range.location; stop.pointee = true }
                    }
                    if let split = firstLink, split > 0 {
                        alert.compactMessageLines = [NSRange(location: 0, length: split),
                                                     NSRange(location: split, length: attributed.length - split)]
                            .map { styledMessage(attributed.attributedSubstring(from: $0)) }
                    }
                }
                presenter.present(LobsterAlertController(alert: alert), animated: false)
            },
            completion: completion
        )
        let controller = UINavigationController(rootViewController: loginView)
        controller.setNavigationBarHidden(true, animated: false)
        return controller
    }

    func checkAccountClosure(completion: @escaping (Result<Data, Error>) -> Void) {
        login.checkAccountClosure { result in
            completion(result.mapError { error in
                guard let failure = error as? LobsterNativeSessionRefreshError else { return error }
                switch failure {
                case .expired: return AccountClosureError.sessionExpired
                case .accountChanged: return AccountClosureError.accountChanged
                default: return error
                }
            })
        }
    }
    func closeAccount(completion: @escaping (Result<Data, Error>) -> Void) { login.closeAccount(completion: completion) }
    func logout(completion: @escaping (Bool) -> Void) { login.logout(completion: completion) }
    func invalidateLocalSession(completion: @escaping (Bool) -> Void) { login.invalidateLocalSession(completion: completion) }
    func refreshAccountSession(completion: @escaping (Result<Void, Error>) -> Void) {
        login.refreshSession { result in
            completion(result.mapError { error in
                guard let failure = error as? LobsterNativeSessionRefreshError else { return error }
                switch failure {
                case .expired: return AccountSessionRefreshError.expired
                case .accountChanged: return AccountSessionRefreshError.cancelled
                default: return AccountSessionRefreshError.unavailable
                }
            })
        }
    }

    private static func topViewController() -> UIViewController? {
        let scene = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive }
        let root = scene?.windows.first(where: \.isKeyWindow)?.rootViewController
        return topViewController(from: root)
    }

    private static func topViewController(from controller: UIViewController?) -> UIViewController? {
        if let presented = controller?.presentedViewController { return topViewController(from: presented) }
        if let navigation = controller as? UINavigationController { return topViewController(from: navigation.visibleViewController) }
        if let tab = controller as? UITabBarController { return topViewController(from: tab.selectedViewController) }
        return controller
    }
}
#endif

final class LobsterLegalDocumentPresenter {
    static let shared = LobsterLegalDocumentPresenter()

    private init() {}

    func present(url: URL, title: String) {
        guard let presenter = Self.topViewController() else { return }
        let documentController = LobsterLegalDocumentViewController(url: url, title: title)
        let navigationController = UINavigationController(rootViewController: documentController)
        navigationController.modalPresentationStyle = .fullScreen
        presenter.present(navigationController, animated: true)
    }

    private static func topViewController() -> UIViewController? {
        let scene = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive }
        let root = scene?.windows.first(where: \.isKeyWindow)?.rootViewController
        return topViewController(from: root)
    }

    private static func topViewController(from controller: UIViewController?) -> UIViewController? {
        if let presented = controller?.presentedViewController {
            return topViewController(from: presented)
        }
        if let navigation = controller as? UINavigationController {
            return topViewController(from: navigation.visibleViewController)
        }
        if let tab = controller as? UITabBarController {
            return topViewController(from: tab.selectedViewController)
        }
        return controller
    }
}

private final class LobsterLegalDocumentViewController: UIViewController, WKNavigationDelegate {
    private let documentURL: URL
    private let webView = WKWebView(frame: .zero)
    private let progressView = UIProgressView(progressViewStyle: .bar)
    private var progressObservation: NSKeyValueObservation?

    init(url: URL, title: String) {
        documentURL = url
        super.init(nibName: nil, bundle: nil)
        self.title = title.trimmingCharacters(in: CharacterSet(charactersIn: "《》"))
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        navigationItem.leftBarButtonItem = UIBarButtonItem(
            barButtonSystemItem: .close,
            target: self,
            action: #selector(close)
        )

        navigationItem.leftBarButtonItem?.accessibilityIdentifier = "legal.close"
        webView.navigationDelegate = self
        webView.translatesAutoresizingMaskIntoConstraints = false
        progressView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        view.addSubview(progressView)

        NSLayoutConstraint.activate([
            progressView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            progressView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            progressView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.topAnchor.constraint(equalTo: progressView.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])

        progressObservation = webView.observe(\.estimatedProgress, options: [.new]) { [weak self] webView, _ in
            self?.progressView.progress = Float(webView.estimatedProgress)
            self?.progressView.isHidden = webView.estimatedProgress >= 1
        }
        webView.load(URLRequest(url: documentURL))
    }

    @objc private func close() {
        dismiss(animated: true)
    }
}
