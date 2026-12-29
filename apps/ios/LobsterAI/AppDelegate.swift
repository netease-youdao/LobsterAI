import UIKit
import SwiftUI
import os.log
import Toaster
#if canImport(LobsterNativeLogin)
import LobsterNativeLogin
#endif

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    // Legacy SDKs access UIApplication.shared.delegate.window even in scene-based apps.
    // SceneDelegate owns the window; this reference only exposes the compatibility API.
    weak var window: UIWindow?

    func application(
        _ application: UIApplication,
        supportedInterfaceOrientationsFor window: UIWindow?
    ) -> UIInterfaceOrientationMask {
        let sceneWindow = window ?? self.window
        if (sceneWindow?.traitCollection.userInterfaceIdiom ?? UIDevice.current.userInterfaceIdiom) == .pad { return .all }
        let sceneDelegate = sceneWindow?.windowScene?.delegate as? SceneDelegate
        return sceneDelegate?.supportsHingeRotation == true ? .all : .portrait
    }

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        let navigationAppearance = UINavigationBarAppearance()
        navigationAppearance.configureWithTransparentBackground()
        navigationAppearance.backgroundEffect = UIBlurEffect(style: .systemUltraThinMaterial)
        navigationAppearance.shadowColor = .clear
        let navigationBar = UINavigationBar.appearance()
        navigationBar.standardAppearance = navigationAppearance
        navigationBar.scrollEdgeAppearance = navigationAppearance
        navigationBar.compactAppearance = navigationAppearance
        navigationBar.compactScrollEdgeAppearance = navigationAppearance
        let toastAppearance = ToastView.appearance()
        toastAppearance.backgroundColor = LobsterTheme.Colors.toastSurfaceUI
        toastAppearance.textColor = LobsterTheme.Colors.toastTextUI
        if UserDefaults.standard.bool(forKey: InstallationConsent.key) {
            startConsentedServices()
        }
        return true
    }

    private var didStartConsentedServices = false

    func startConsentedServices() {
        guard !didStartConsentedServices else { return }
        didStartConsentedServices = true
        #if canImport(LobsterNativeLogin)
        LobsterNativeTelemetry.configure()
        LobsterNativeTelemetry.recordApplicationLaunchCompletion(true)
        #endif
    }

    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(
            name: "Default Configuration",
            sessionRole: connectingSceneSession.role
        )
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }

    func application(
        _ application: UIApplication,
        open url: URL,
        options: [UIApplication.OpenURLOptionsKey: Any] = [:]
    ) -> Bool {
        Self.handleIncomingURL(url)
    }

    @discardableResult
    static func handleIncomingURL(_ url: URL) -> Bool {
        guard UserDefaults.standard.bool(forKey: InstallationConsent.key) else { return false }
        #if canImport(LobsterNativeLogin)
        // Also initializes the host's session storage bridge on a cold launch.
        _ = LoginClient.shared
        return LobsterNativeAccount.shared.handleBrowserCallback(url) || LobsterNativeTelemetry.handleURL(url)
        #else
        return false
        #endif
    }

    func application(
        _ application: UIApplication,
        continue userActivity: NSUserActivity,
        restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void
    ) -> Bool {
        false
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private(set) var supportsHingeRotation = false

    func observeHinge(in window: UIWindow) {
        if #available(iOS 27.1, *) {
            // Observe the controller's content hierarchy. UIWindow itself is not
            // the view hierarchy that supplies hinge updates on all Duo poses.
            guard let contentView = window.rootViewController?.view else { return }
            contentView.addInteraction(UIHingeInteraction { [weak self, weak window] _, update in
                guard let self, let window else { return }
                // A hinge also enables rotation for phone scenes.
                guard window.traitCollection.userInterfaceIdiom == .phone,
                      update.hinge != nil,
                      !self.supportsHingeRotation else { return }
                // A nil update may mean the view left its hierarchy. Once detected,
                // retain the capability across folding and scene transitions.
                self.supportsHingeRotation = true
                os_log("Duo hinge rotation enabled", log: AppLog.lifecycle, type: .info)
                var controller = window.rootViewController
                while let presented = controller?.presentedViewController {
                    controller = presented
                }
                window.rootViewController?.setNeedsUpdateOfSupportedInterfaceOrientations()
                controller?.setNeedsUpdateOfSupportedInterfaceOrientations()
            })
        }
    }

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene else { return }
        window = AppRootInstaller.makeWindow(in: windowScene)
        handleURLs(connectionOptions.urlContexts)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        handleURLs(URLContexts)
    }

    #if DEBUG || LOBSTER_UI_TESTING
    private var previousIdleTimerDisabled: Bool?

    private func restoreIdleTimer() {
        guard let previous = previousIdleTimerDisabled else { return }
        UIApplication.shared.isIdleTimerDisabled = previous
        previousIdleTimerDisabled = nil
    }

    func sceneWillResignActive(_ scene: UIScene) {
        restoreIdleTimer()
    }
    #endif

    func sceneDidBecomeActive(_ scene: UIScene) {
        (UIApplication.shared.delegate as? AppDelegate)?.window = window
        #if DEBUG || LOBSTER_UI_TESTING
        if previousIdleTimerDisabled == nil,
           ProcessInfo.processInfo.arguments.contains("--automation-keep-awake") {
            previousIdleTimerDisabled = UIApplication.shared.isIdleTimerDisabled
            UIApplication.shared.isIdleTimerDisabled = true
        }
        #endif
    }

    func sceneDidDisconnect(_ scene: UIScene) {
        #if DEBUG || LOBSTER_UI_TESTING
        restoreIdleTimer()
        #endif
        guard let delegate = UIApplication.shared.delegate as? AppDelegate,
              delegate.window === window else { return }
        delegate.window = nil
    }

    private func handleURLs(_ contexts: Set<UIOpenURLContext>) {
        for context in contexts { AppDelegate.handleIncomingURL(context.url) }
    }
}

enum AppRootInstaller {
    static func makeWindow(in windowScene: UIWindowScene) -> UIWindow {
        os_log(
            "App environment configured; environment=%{public}@ api_host=%{public}@",
            log: AppLog.lifecycle,
            type: .info,
            AppConfiguration.environment.rawValue,
            AppConfiguration.apiBaseURL.host ?? "unknown"
        )
        let window = UIWindow(windowScene: windowScene)
        // Publish before configuration or visibility changes can trigger SDK callbacks.
        (UIApplication.shared.delegate as? AppDelegate)?.window = window
        AppAppearanceStore.shared.configure(window)
        let languageStore = AppLanguageStore.shared
        window.rootViewController = UIHostingController(
            rootView: InstallationConsentRootView(languageStore: languageStore)
                .environmentObject(languageStore)
                .lobsterDuoLayoutScope()
        )
        (windowScene.delegate as? SceneDelegate)?.observeHinge(in: window)
        window.makeKeyAndVisible()
        os_log("Application root window installed", log: AppLog.lifecycle, type: .info)
        return window
    }
}
