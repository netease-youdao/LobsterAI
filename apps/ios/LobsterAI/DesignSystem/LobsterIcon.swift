import SwiftUI

enum LobsterIconName: String {
    // Desktop permission picker, Heroicons 24.
    case permissionEye = "permission-eye"
    case permissionShieldCheck = "permission-shield-check"
    case permissionShieldExclamation = "permission-shield-exclamation"
    case permissionFolder = "permission-folder"
    case permissionCommandLine = "permission-command-line"
    case permissionGlobeAlt = "permission-globe-alt"
    // The same SVGs used by desktop ActivityStepLine, scoped to execution steps.
    case activityThinking = "activity-thinking"
    case activityCommand = "activity-command"
    case activityRead = "activity-read"
    case activityEdit = "activity-edit"
    case activitySearch = "activity-search"
    case activityWeb = "activity-web"
    case activityMedia = "activity-media"
    case activityAgent = "activity-agent"
    case activityTodo = "activity-todo"
    case activitySchedule = "activity-schedule"
    case activityTool = "activity-tool"
    case alertCircle = "tabler-alert-circle"
    case archive = "tabler-archive"
    case storageDrive = "StorageDrive"
    case arrowDownLeft = "tabler-arrow-down-left"
    case arrowUp = "tabler-arrow-up"
    case sendArrow = "send-arrow"
    case brain = "tabler-brain"
    case briefcase = "tabler-briefcase"
    case camera = "tabler-camera"
    case chartPie = "tabler-chart-pie"
    case check = "tabler-check"
    case checkCircleFilled = "tabler-check-circle-filled"
    case chevronDown = "tabler-chevron-down"
    case chevronLeft = "tabler-chevron-left"
    case chevronRight = "tabler-chevron-right"
    case close = "tabler-close"
    case closeCircleFilled = "tabler-close-circle-filled"
    case circlePlus = "tabler-circle-plus"
    case forkBranch = "fork-branch"
    case githubMark = "github-mark"
    case repoForked = "repo-forked"
    case computer = "tabler-computer"
    case composerAdd = "composer-add"
    case composerExpand = "tabler-composer-expand"
    case composerCollapse = "tabler-composer-collapse"
    case composerCamera = "tabler-composer-camera"
    case copy = "tabler-copy"
    case usageClock = "usage_clock"
    case usageInfo = "usage_info"
    case usageExternal = "usage_external"
    case crown = "tabler-crown"
    case cpu = "tabler-cpu"
    case devices = "desktop-devices"
    case phone = "tabler-phone"
    case document = "tabler-document"
    case documentFilled = "tabler-document-filled"
    case documentText = "tabler-document-text"
    case billingReceipt = "BillingReceipt"
    case folder = "desktop-folder"
    case folderFilled = "tabler-folder-filled"
    case folderPlus = "tabler-folder-plus"
    case gift = "tabler-gift"
    case giftFilled = "tabler-gift-filled"
    case globe = "tabler-globe"
    case grid = "tabler-grid"
    case helpSquare = "tabler-help-square"
    case homeCapabilityData = "home-capability-data"
    case homeCapabilityResearch = "home-capability-research"
    case homeCapabilityWebsite = "home-capability-website"
    case homeCapabilityImage = "home-capability-image"
    case history = "tabler-history"
    case infoCircle = "tabler-info-circle"
    case keyboard = "tabler-keyboard"
    case lock = "tabler-lock"
    case menu = "tabler-menu"
    case microphone = "tabler-microphone"
    case messagePlus = "tabler-message-plus"
    case messages = "tabler-messages"
    case palette = "tabler-palette"
    case paperclip = "tabler-paperclip"
    case pencil = "edit"
    case compose = "compose"
    case planSparkle = "plan-sparkle"
    case feedbackCircle = "feedback-circle"
    case model = "cube"
    case modelSubscriptionPriority = "model-vip-diamond"
    case modelLock = "model-lock"
    case photo = "tabler-photo"
    case creditsConsumed = "desktop-credits"
    case pointsStack = "tabler-points-stack"
    case presentation = "tabler-presentation"
    case puzzle = "tabler-puzzle"
    case refresh = "tabler-refresh"
    case search = "tabler-search"
    case share = "tabler-share"
    case stopFilled = "tabler-stop-filled"
    case table = "tabler-table"
    case terminal = "tabler-terminal"
    case users = "tabler-users"
    case clipboardList = "tabler-clipboard-list"
    case clock = "tabler-clock"
    case tool = "tabler-tool"
    case textSize = "tabler-text-size"
    case trash = "tabler-trash"
    case userFilled = "tabler-user-filled"
    case video = "tabler-video"
    case hapticFeedback = "haptic-feedback"
    case waveform = "tabler-waveform"
    case world = "tabler-world"
    case wifiOff = "tabler-wifi-off"

    fileprivate var mirrorsInRightToLeftLayout: Bool {
        switch self {
        case .arrowDownLeft, .chevronLeft, .chevronRight, .share:
            return true
        default:
            return false
        }
    }
}

struct LobsterIcon: View {
    private static let opticalScale: CGFloat = 1.05

    let name: LobsterIconName
    let size: CGFloat

    @Environment(\.layoutDirection) private var layoutDirection

    init(_ name: LobsterIconName, size: CGFloat = 20) {
        self.name = name
        self.size = size
    }

    private var iconImage: Image {
        // Reuse the model glyph from Agent settings through the shared icon renderer.
        name == .model ? Image(systemName: "cube") : Image(name.rawValue)
    }

    var body: some View {
        iconImage
            .renderingMode(.template)
            .resizable()
            .aspectRatio(contentMode: .fit)
            .frame(width: size, height: size)
            .scaleEffect(
                x: (name.mirrorsInRightToLeftLayout && layoutDirection == .rightToLeft ? -1 : 1)
                    * Self.opticalScale,
                y: Self.opticalScale
            )
            .accessibility(hidden: true)
    }
}

struct SessionForkIcon: View {
    var tint = LobsterTheme.Colors.secondaryText

    var body: some View {
        Image(LobsterIconName.forkBranch.rawValue)
            .renderingMode(.template)
            .resizable()
            .frame(width: 16, height: 16)
            .foregroundColor(tint)
            .accessibilityLabel(Text(L10n.source("分叉")))
    }
}

extension View {
    @ViewBuilder func sessionForkIndicator(_ isForked: Bool, tint: Color = LobsterTheme.Colors.secondaryText) -> some View {
        if isForked {
            HStack(spacing: 4) {
                SessionForkIcon(tint: tint)
                self
            }
            .accessibilityElement(children: .combine)
        } else {
            self
        }
    }
}

/// Desktop avatar identifiers are synchronized in RemoteAgentCatalogItem.icon.
/// Expert image keys use the shared public catalog; legacy icons keep their local rendering.
struct AgentAvatarIcon: View {
    let icon: String?
    var size: CGFloat = 28
    var isMainAgent = false

    // Stable local identity colors. The server selects an identifier, never a color.
    // Saturated tints keep distinct hue families and readable monochrome glyphs.
    struct Palette {
        let light: UInt
        let dark: UInt

        var background: Color { Color(dynamicLight: light, dark: dark) }
    }

    // Brand lobster coral identity for the main agent, aligned with LaunchLogo and lobsterWarm.
    // `dark` carries the deeper shade for light-surface rings; `light` carries the luminous shade for dark surfaces.
    static let mainAgentPalette = Palette(light: 0xFF785A, dark: 0xDF3F20)
    static let defaultPalette = Palette(light: 0xE9E7F0, dark: 0x393644)
    static let palettes: [String: Palette] = [
        "artboard": .init(light: 0xF79CF7, dark: 0x8C1D8C),
        "books": .init(light: 0x9C9CF7, dark: 0x1D1D8C),
        "brain": .init(light: 0xC99CF7, dark: 0x541D8C),
        "briefcase": .init(light: 0x9CBAF7, dark: 0x1D428C),
        "code": .init(light: 0x9CB9F7, dark: 0x1D408C),
        "creation": .init(light: 0xF79CC9, dark: 0x8C1D54),
        "data": .init(light: 0x9CD6F7, dark: 0x1D648C),
        "diagnosis": .init(light: 0x9CF7DE, dark: 0x187359),
        "document": .init(light: 0x9CC0F7, dark: 0x1D498C),
        "entertainment": .init(light: 0xD39CF7, dark: 0x601D8C),
        "experiment": .init(light: 0x9CF7A9, dark: 0x187525),
        "fitness": .init(light: 0xF7BF9C, dark: 0x8C481D),
        "folder": .init(light: 0xF7DE9C, dark: 0x7D621A),
        "graduation-cap": .init(light: 0x9CAFF7, dark: 0x1D348C),
        "headphones": .init(light: 0xB59CF7, dark: 0x3B1D8C),
        "heart": .init(light: 0xF79CAB, dark: 0x8C1D2F),
        "inspiration": .init(light: 0xF7E49C, dark: 0x796519),
        "lightning": .init(light: 0xF7D69C, dark: 0x865F1C),
        "lobster": .init(light: 0xF7B29C, dark: 0x8C371D),
        "meditation": .init(light: 0xBA9CF7, dark: 0x421D8C),
        "music": .init(light: 0xD79CF7, dark: 0x641D8C),
        "pet": .init(light: 0xF7CC9C, dark: 0x8C571D),
        "potted-plant": .init(light: 0xCEF79C, dark: 0x487117),
        "repair": .init(light: 0x9CDEF7, dark: 0x1D6D8C),
        "scales": .init(light: 0xF7E09C, dark: 0x7B6219),
        "shopping-cart": .init(light: 0xF7B89C, dark: 0x8C3F1D),
        "tag": .init(light: 0xF7D69C, dark: 0x865F1C),
        "translation": .init(light: 0x9CF7E9, dark: 0x187365),
        "translation-alt": .init(light: 0x9CF1F7, dark: 0x197177),
        "travel": .init(light: 0x9CCDF7, dark: 0x1D588C),
    ]

    private static func supportedName(for icon: String?) -> String? {
        let value = icon?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        // The remote protocol uses ':'; retain '_' for legacy cached identifiers.
        // Strip only the prefix so names such as 'translation-alt' stay intact.
        for prefix in ["agent-avatar-svg:", "agent-avatar-svg_"] where value.hasPrefix(prefix) {
            let name = String(value.dropFirst(prefix.count))
            return palettes[name] != nil ? name : nil
        }
        return nil
    }

    static func cloudIcon(avatarKey: String?, expertID: String) -> String {
        let key = avatarKey?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let fallback = expertID == "dsh-general" ? "document" : expertID
        let name = [key, fallback].first { palettes[$0] != nil } ?? "lobster"
        return "agent-avatar-svg:\(name)"
    }

    static func assetName(for icon: String?) -> String {
        "agent-avatar-\(supportedName(for: icon) ?? "lobster")"
    }

    static func palette(for icon: String?) -> Palette {
        if ExpertAvatarReference.isExpert(icon) { return defaultPalette }
        // Emoji retain their neutral surface; fallback lobster glyphs use the lobster palette.
        if emoji(for: icon) != nil { return defaultPalette }
        let name = supportedName(for: icon) ?? "lobster"
        return palettes[name] ?? defaultPalette
    }

    static func emoji(for icon: String?) -> String? {
        guard let value = icon?.trimmingCharacters(in: .whitespacesAndNewlines),
              value.count == 1, value.utf8.count <= 128 else { return nil }
        let scalars = value.unicodeScalars
        // One emoji grapheme (including flags, keycaps and ZWJ sequences), never arbitrary text.
        guard scalars.contains(where: { $0.properties.isEmojiPresentation ||
            ($0.properties.isEmoji && $0.value > 0x7F) || $0.value == 0x20E3 }),
              scalars.allSatisfy({ $0.properties.isEmoji || $0.value == 0x200D ||
                  $0.value == 0xFE0F || $0.value == 0xFE0E || $0.value == 0x20E3 ||
                  (0xE0020...0xE007F).contains($0.value) }) else { return nil }
        return value
    }

    var body: some View {
        Group {
            if !isMainAgent, let icon = icon, ExpertAvatarReference.isExpert(icon) {
                ExpertAvatarView(icon: icon, size: size)
            } else {
                localAvatar
            }
        }
        .accessibilityHidden(true)
    }

    private var localAvatar: some View {
        AgentAvatarLocalBadge(
            icon: icon,
            size: size,
            isMainAgent: isMainAgent
        )
    }
}

private struct AgentAvatarLocalBadge: View {
    @Environment(\.colorScheme) private var colorScheme
    let icon: String?
    let size: CGFloat
    let isMainAgent: Bool

    private var isDark: Bool { colorScheme == .dark }

    private var emojiText: String? {
        AgentAvatarIcon.emoji(for: icon)
    }

    private var glyphAssetName: String {
        let resolved = AgentAvatarIcon.assetName(for: icon)
        // Use the filled brand lobster silhouette for the main agent's default icon
        // so its visual mass aligns with illustrated expert avatars while keeping the exact silhouette.
        if isMainAgent && resolved == "agent-avatar-lobster" {
            return "agent-main-lobster"
        }
        return resolved
    }

    private var visualStyle: AgentAvatarVisualStyle {
        if emojiText != nil {
            return .emoji(isDark: isDark)
        }
        if isMainAgent {
            return .mainAgent(isDark: isDark)
        }
        return .tinted(palette: AgentAvatarIcon.palette(for: icon), isDark: isDark)
    }

    var body: some View {
        let style = visualStyle
        ZStack {
            AgentAvatarSurface(style: style, size: size, isDark: isDark)

            if let emoji = emojiText {
                Text(verbatim: emoji)
                    .font(.system(size: size * 0.60))
                    .shadow(
                        color: .black.opacity(isDark ? 0.22 : 0.10),
                        radius: size * 0.04,
                        x: 0,
                        y: size * 0.02
                    )
            } else {
                LinearGradient(
                    colors: style.glyphColors,
                    startPoint: .top,
                    endPoint: .bottom
                )
                .mask(
                    Image(glyphAssetName)
                        .renderingMode(.template)
                        .resizable()
                        .scaledToFit()
                        .foregroundColor(.black)
                )
                .padding(size * style.glyphPaddingRatio)
                .shadow(
                    color: style.glyphShadow,
                    radius: size * 0.055,
                    x: 0,
                    y: size * 0.028
                )
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// Unified "airy tinted studio surface + vibrant colored foreground" recipe
/// matching the figure-ground balance of illustrated expert avatars.
private struct AgentAvatarVisualStyle {
    let surfaceTop: Color
    let surfaceBottom: Color
    let centerGlow: Color
    let borderTop: Color
    let borderBottom: Color
    let glyphColors: [Color]
    let glyphShadow: Color
    let glyphPaddingRatio: CGFloat

    static func mainAgent(isDark: Bool) -> Self {
        if isDark {
            return Self(
                surfaceTop: Color(hexRGB: 0x3B211B),
                surfaceBottom: Color(hexRGB: 0x241411),
                centerGlow: Color(hexRGB: 0xFF704D).opacity(0.22),
                borderTop: Color(hexRGB: 0xFF967D).opacity(0.30),
                borderBottom: .white.opacity(0.06),
                glyphColors: [Color(hexRGB: 0xFF8E72), Color(hexRGB: 0xF24C2B)],
                glyphShadow: .black.opacity(0.30),
                glyphPaddingRatio: 0.165
            )
        }
        return Self(
            surfaceTop: Color(hexRGB: 0xFFF6F3),
            surfaceBottom: Color(hexRGB: 0xFFE1D6),
            centerGlow: Color(hexRGB: 0xFF5A36).opacity(0.15),
            borderTop: .white.opacity(0.82),
            borderBottom: Color(hexRGB: 0xDF3417).opacity(0.18),
            glyphColors: [Color(hexRGB: 0xFF6442), Color(hexRGB: 0xDF3417)],
            glyphShadow: Color(hexRGB: 0xD42E14).opacity(0.24),
            glyphPaddingRatio: 0.165
        )
    }

    static func emoji(isDark: Bool) -> Self {
        if isDark {
            return Self(
                surfaceTop: Color(hexRGB: 0x2E3240),
                surfaceBottom: Color(hexRGB: 0x1E212C),
                centerGlow: .clear,
                borderTop: .white.opacity(0.16),
                borderBottom: .white.opacity(0.04),
                glyphColors: [.white, .white],
                glyphShadow: .clear,
                glyphPaddingRatio: 0.165
            )
        }
        return Self(
            surfaceTop: Color(hexRGB: 0xFFFFFF),
            surfaceBottom: Color(hexRGB: 0xEDEFF5),
            centerGlow: .clear,
            borderTop: .white.opacity(0.90),
            borderBottom: .black.opacity(0.08),
            glyphColors: [.black, .black],
            glyphShadow: .clear,
            glyphPaddingRatio: 0.165
        )
    }

    static func tinted(palette: AgentAvatarIcon.Palette, isDark: Bool) -> Self {
        let lightRGB = AvatarRGB(hex: palette.light)
        let darkRGB = AvatarRGB(hex: palette.dark)
        let darkHSB = darkRGB.hsb

        if isDark {
            let surfaceTop = AvatarRGB(hex: 0x1D202C).mixed(with: darkRGB, amount: 0.36).color
            let surfaceBottom = AvatarRGB(hex: 0x13151E).mixed(with: darkRGB, amount: 0.24).color
            let glyphTop = lightRGB.mixed(with: AvatarRGB(hex: 0xFFFFFF), amount: 0.22).color
            let glyphBottom = Color(
                hue: darkHSB.h,
                saturation: 0.68,
                brightness: min(0.94, darkHSB.b * 1.65)
            )
            return Self(
                surfaceTop: surfaceTop,
                surfaceBottom: surfaceBottom,
                centerGlow: lightRGB.color.opacity(0.18),
                borderTop: lightRGB.color.opacity(0.30),
                borderBottom: .white.opacity(0.06),
                glyphColors: [glyphTop, glyphBottom],
                glyphShadow: .black.opacity(0.28),
                glyphPaddingRatio: 0.165
            )
        }

        let white = AvatarRGB(hex: 0xFFFFFF)
        let surfaceTop = white.mixed(with: lightRGB, amount: 0.18).color
        let surfaceBottom = white.mixed(with: lightRGB, amount: 0.52).color
        let glyphTop = Color(
            hue: darkHSB.h,
            saturation: 0.78,
            brightness: min(0.86, darkHSB.b * 1.48)
        )
        let glyphBottom = Color(
            hue: darkHSB.h,
            saturation: 0.86,
            brightness: min(0.64, darkHSB.b * 1.12)
        )
        return Self(
            surfaceTop: surfaceTop,
            surfaceBottom: surfaceBottom,
            centerGlow: glyphTop.opacity(0.14),
            borderTop: .white.opacity(0.80),
            borderBottom: glyphBottom.opacity(0.16),
            glyphColors: [glyphTop, glyphBottom],
            glyphShadow: glyphBottom.opacity(0.22),
            glyphPaddingRatio: 0.165
        )
    }
}

private struct AvatarRGB {
    let r: Double
    let g: Double
    let b: Double

    init(hex: UInt) {
        r = Double((hex >> 16) & 0xFF) / 255.0
        g = Double((hex >> 8) & 0xFF) / 255.0
        b = Double(hex & 0xFF) / 255.0
    }

    init(r: Double, g: Double, b: Double) {
        self.r = min(max(r, 0), 1)
        self.g = min(max(g, 0), 1)
        self.b = min(max(b, 0), 1)
    }

    func mixed(with other: Self, amount t: Double) -> Self {
        Self(
            r: r + (other.r - r) * t,
            g: g + (other.g - g) * t,
            b: b + (other.b - b) * t
        )
    }

    var hsb: (h: Double, s: Double, b: Double) {
        let maxC = max(r, max(g, b))
        let minC = min(r, min(g, b))
        let delta = maxC - minC
        let brightness = maxC
        let saturation = maxC > 0 ? delta / maxC : 0
        var hue: Double = 0
        if delta > 0 {
            if maxC == r {
                hue = ((g - b) / delta).truncatingRemainder(dividingBy: 6)
            } else if maxC == g {
                hue = (b - r) / delta + 2
            } else {
                hue = (r - g) / delta + 4
            }
            hue /= 6
            if hue < 0 { hue += 1 }
        }
        return (hue, saturation, brightness)
    }

    var color: Color { Color(red: r, green: g, blue: b) }
}

private extension Color {
    init(hexRGB hex: UInt) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255.0,
            green: Double((hex >> 8) & 0xFF) / 255.0,
            blue: Double(hex & 0xFF) / 255.0
        )
    }
}

/// Soft studio-lit backdrop with subtle radial depth behind the glyph.
private struct AgentAvatarSurface: View {
    let style: AgentAvatarVisualStyle
    let size: CGFloat
    let isDark: Bool

    var body: some View {
        Circle()
            .fill(
                LinearGradient(
                    colors: [style.surfaceTop, style.surfaceBottom],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
            )
            .overlay(
                Circle().fill(
                    RadialGradient(
                        colors: [style.centerGlow, .clear],
                        center: .center,
                        startRadius: size * 0.04,
                        endRadius: size * 0.48
                    )
                )
            )
            .overlay(
                Circle().strokeBorder(
                    LinearGradient(
                        colors: [style.borderTop, style.borderBottom],
                        startPoint: .top,
                        endPoint: .bottom
                    ),
                    lineWidth: 0.5
                )
            )
            .shadow(
                color: .black.opacity(isDark ? 0.14 : 0.06),
                radius: size * 0.04,
                x: 0,
                y: size * 0.025
            )
    }
}
