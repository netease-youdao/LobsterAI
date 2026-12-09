import SwiftUI
import UIKit

/// Appearance preferences belong to the installation, so they survive account changes.
final class AppAppearanceStore: ObservableObject {
    static let shared = AppAppearanceStore()
    static let themeKey = "app.appearance.theme.v1"
    static let followsSystemFontKey = "app.appearance.systemFont.v1"
    static let fontStepKey = "app.appearance.fontStep.v1"

    enum Theme: String, CaseIterable, Identifiable {
        case system, light, dark
        var id: String { rawValue }
        var title: String {
            switch self {
            case .system: return L10n.text("appearance.theme.system")
            case .light: return L10n.text("appearance.theme.light")
            case .dark: return L10n.text("appearance.theme.dark")
            }
        }
        var interfaceStyle: UIUserInterfaceStyle {
            switch self {
            case .system: return .unspecified
            case .light: return .light
            case .dark: return .dark
            }
        }
    }

    // Five discrete sizes with the second stop matching the app's original size.
    static let fontCategories: [ContentSizeCategory] = [.medium, .large, .extraLarge, .extraExtraLarge, .extraExtraExtraLarge]
    @Published private(set) var theme: Theme
    @Published private(set) var followsSystemFont: Bool
    @Published private(set) var fontStep: Int
    private let defaults: UserDefaults
    private let installedWindows = NSHashTable<UIWindow>.weakObjects()

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        theme = defaults.string(forKey: Self.themeKey).flatMap(Theme.init(rawValue:)) ?? .system
        followsSystemFont = defaults.object(forKey: Self.followsSystemFontKey) as? Bool ?? true
        fontStep = min(4, max(0, defaults.object(forKey: Self.fontStepKey) as? Int ?? 1))
    }

    func configure(_ window: UIWindow) {
        installedWindows.add(window)
        window.overrideUserInterfaceStyle = theme.interfaceStyle
    }

    func selectTheme(_ theme: Theme) {
        if self.theme != theme { AppAnalytics.record(.settings, [.settingKey: "theme", .oldValue: self.theme.rawValue, .newValue: theme.rawValue]) }
        defaults.set(theme.rawValue, forKey: Self.themeKey)
        self.theme = theme
        for window in installedWindows.allObjects { window.overrideUserInterfaceStyle = theme.interfaceStyle }
        for scene in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }) {
            for window in scene.windows { window.overrideUserInterfaceStyle = theme.interfaceStyle }
        }
    }

    func saveFont(followsSystem: Bool, step: Int) {
        let step = min(4, max(0, step))
        if followsSystemFont != followsSystem || fontStep != step {
            AppAnalytics.record(.settings, [.settingKey: "font", .oldValue: followsSystemFont ? "system" : String(fontStep), .newValue: followsSystem ? "system" : String(step)])
        }
        defaults.set(followsSystem, forKey: Self.followsSystemFontKey)
        defaults.set(step, forKey: Self.fontStepKey)
        followsSystemFont = followsSystem
        fontStep = step
    }

    func contentSize(system: ContentSizeCategory) -> ContentSizeCategory {
        followsSystemFont ? system : Self.fontCategories[fontStep]
    }

    var uiContentSizeCategory: UIContentSizeCategory {
        if followsSystemFont { return UIApplication.shared.preferredContentSizeCategory }
        return [.medium, .large, .extraLarge, .extraExtraLarge, .extraExtraExtraLarge][fontStep]
    }

    var bodyPointSize: CGFloat {
        UIFontMetrics(forTextStyle: .body).scaledValue(
            for: LobsterTypography.body.pointSize,
            compatibleWith: UITraitCollection(preferredContentSizeCategory: uiContentSizeCategory)
        )
    }
}

/// Base sizes at the standard app setting. Roles stay separate even when they
/// currently share metrics, so buttons and card titles can evolve independently.
enum LobsterTypography {
    case displayTitle, pageTitle, sectionTitle, navigationTitle
    case cardTitle, buttonLabel, body, secondaryBody, emphasis, caption, badge, compactBadge, generationNotice

    var pointSize: CGFloat {
        switch self {
        case .displayTitle: return 30
        case .pageTitle: return 26
        case .sectionTitle: return 22
        case .navigationTitle: return 17
        case .cardTitle, .buttonLabel: return 15.5
        case .body: return 16
        case .secondaryBody, .emphasis: return 14
        case .caption: return 12.5
        case .badge: return 11.5
        case .compactBadge: return 9
        case .generationNotice: return 11
        }
    }

    var weight: Font.Weight {
        switch self {
        case .displayTitle, .pageTitle: return .bold
        case .sectionTitle, .navigationTitle, .cardTitle, .buttonLabel: return .semibold
        case .emphasis, .badge, .compactBadge: return .medium
        case .body, .secondaryBody, .caption, .generationNotice: return .regular
        }
    }

    /// Use system SF Pro + PingFang SC fallback for clean CJK/Latin balance.
    var fontName: String? { nil }

    /// For UIKit metrics, attributed strings and fixed export canvases. Callers
    /// pass an already scaled size; this never applies Dynamic Type a second time.
    func uiFont(at size: CGFloat) -> UIFont {
        let uiWeight: UIFont.Weight
        switch weight {
        case .bold: uiWeight = .bold
        case .semibold: uiWeight = .semibold
        case .medium: uiWeight = .medium
        default: uiWeight = .regular
        }
        return UIFont.systemFont(ofSize: size, weight: uiWeight)
    }

    func font(at size: CGFloat) -> Font {
        .system(size: size, weight: weight, design: .default)
    }
}

/// Both semantic roles and legacy sizes use the existing app size category and
/// body scaling curve. Chat rendering keeps its existing independent typography.
private struct LobsterFontModifier: ViewModifier {
    @ScaledMetric private var size: CGFloat
    let weight: Font.Weight
    let design: Font.Design
    let fontName: String?

    init(size: CGFloat, weight: Font.Weight, design: Font.Design, fontName: String? = nil) {
        _size = ScaledMetric(wrappedValue: size, relativeTo: .body)
        self.weight = weight
        self.design = design
        self.fontName = fontName
    }

    func body(content: Content) -> some View {
        if let fontName = fontName, let font = UIFont(name: fontName, size: size) {
            // `size` already includes the app's scaling; do not scale it again.
            content.font(Font(font))
        } else {
            content.font(.system(size: size, weight: weight, design: design))
        }
    }
}

extension View {
    func lobsterNavigationTitle(_ title: String) -> some View {
        navigationBarTitle(Text(title), displayMode: .inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Text(title).lobsterFont(.navigationTitle)
                }
            }
    }

    func lobsterFont(_ role: LobsterTypography) -> some View {
        modifier(LobsterFontModifier(
            size: role.pointSize, weight: role.weight, design: .default, fontName: role.fontName
        ))
    }

    /// Reserved for preserved chat/editor typography and symbol glyphs.
    /// New interface text should use a semantic role instead.
    func lobsterFont(size: CGFloat, weight: Font.Weight = .regular, design: Font.Design = .default) -> some View {
        modifier(LobsterFontModifier(size: size, weight: weight, design: design))
    }
}

private struct AppSystemSizeCategoryKey: EnvironmentKey {
    static let defaultValue: ContentSizeCategory = .large
}

extension EnvironmentValues {
    var appSystemSizeCategory: ContentSizeCategory {
        get { self[AppSystemSizeCategoryKey.self] }
        set { self[AppSystemSizeCategoryKey.self] = newValue }
    }
}
