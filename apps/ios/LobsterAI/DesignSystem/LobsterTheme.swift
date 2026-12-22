import SwiftUI
import UIKit
import os.log

/// Capability is scoped to a scene. Page layout still uses that page's current
/// safe viewport, never a device-name or a cached screen size.
/// Do not modify safe-area insets here: navigation and presentations need the
/// system-provided region, including its intentional asymmetry on Duo.
private struct LobsterDuoEnabledKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    var lobsterDuoEnabled: Bool {
        get { self[LobsterDuoEnabledKey.self] }
        set { self[LobsterDuoEnabledKey.self] = newValue }
    }
}

private struct LobsterDuoScope: ViewModifier {
    @State private var detectedHinge = false
    @Environment(\.lobsterDuoEnabled) private var inheritedCapability

    @ViewBuilder func body(content: Content) -> some View {
        if #available(iOS 27.1, *) {
            content
                .environment(\.lobsterDuoEnabled, inheritedCapability || detectedHinge)
                .onHingeChange { _, context in
                    if !detectedHinge, UIDevice.current.userInterfaceIdiom == .phone, context.hinge != nil {
                        detectedHinge = true
                    }
                }
        } else {
            content
        }
    }
}

enum LobsterDuoLayout {
    /// Form dashboards can use more space than long-form reading surfaces.
    /// The caller still constrains this ceiling to the available safe viewport.
    static func formContentWidth(enabled: Bool, split: Bool) -> CGFloat {
        enabled ? (split ? 1080 : 800) : 720
    }

    /// Two useful columns, with room for text and 44-point actions in each.
    static func usesColumns(enabled: Bool, width: CGFloat, largeText: Bool) -> Bool {
        enabled && width >= 760 && !largeText
    }

    static func headerInset(enabled: Bool, width: CGFloat, safeTop: CGFloat) -> CGFloat {
        enabled ? max(0, 16 - safeTop) : 0
    }

    /// Lightweight focused UI moves as one group; scrolling documents do not.
    /// Book posture uses the trailing region, tabletop posture uses the top.
    static func focusedRegion(in geometry: GeometryProxy, enabled: Bool) -> CGRect {
        let bounds = CGRect(origin: .zero, size: geometry.size)
        guard enabled else { return bounds }
        if #available(iOS 27.1, *) {
            return focusedRegion(bounds: bounds, divisions: geometry.reservedRegions(kind: .division).map(\.frame))
        }
        return bounds
    }

    static func focusedRegion(bounds: CGRect, divisions: [CGRect]) -> CGRect {
        for frame in divisions {
            let fold = frame.intersection(bounds)
            guard !fold.isNull else { continue }
            if fold.height > fold.width, fold.height >= bounds.height * 0.5 {
                let trailing = CGRect(
                    x: fold.maxX + 16, y: bounds.minY,
                    width: max(0, bounds.maxX - fold.maxX - 16), height: bounds.height)
                if trailing.width >= 280 { return trailing }
            } else if fold.width >= bounds.width * 0.5 {
                let upper = CGRect(
                    x: bounds.minX, y: bounds.minY, width: bounds.width,
                    height: max(0, fold.minY - bounds.minY - 16))
                if upper.height >= 180 { return upper }
            }
        }
        // Avoid unusably small panels; scrolling content remains available.
        return bounds
    }

}

/// Changing the layout keeps the same child identities, focus and state.
/// Callers provide semantic groups rather than duplicate wide/narrow screens.
struct LobsterAdaptiveColumns<Content: View>: View {
    @State private var division: CGRect?
    var split: Bool
    var spacing: CGFloat = 24
    let content: Content

    init(split: Bool, spacing: CGFloat = 24, @ViewBuilder content: () -> Content) {
        self.split = split
        self.spacing = spacing
        self.content = content()
    }

    @ViewBuilder var body: some View {
        if #available(iOS 16.0, *) {
            let layout =
                split
                ? AnyLayout(LobsterFoldColumnsLayout(spacing: spacing, division: division))
                : AnyLayout(VStackLayout(alignment: .center, spacing: spacing))
            layout { content }
                .background {
                    GeometryReader { geometry in
                        if #available(iOS 27.1, *) {
                            let fold =
                                split
                                ? geometry.reservedRegions(kind: .division)
                                    .first(where: { $0.frame.height > $0.frame.width })?.frame : nil
                            Color.clear
                                .onAppear { division = fold }
                                .onChange(of: fold) { division = $0 }
                        }
                    }
                }
        } else {
            VStack(spacing: spacing) { content }
        }
    }
}

@available(iOS 16.0, *)
private struct LobsterFoldColumnsLayout: Layout {
    let spacing: CGFloat
    let division: CGRect?

    private func columns(_ width: CGFloat) -> (left: CGFloat, right: CGFloat) {
        if let division, division.minX > 280, width - division.maxX > 280 {
            return (division.minX - spacing / 2, division.maxX + spacing / 2)
        }
        return ((width - spacing) / 2, (width + spacing) / 2)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = max(0, proposal.width ?? 840)
        let (left, right) = columns(width)
        let heights = subviews.enumerated().map { index, view in
            view.sizeThatFits(.init(width: index == 0 ? left : max(0, width - right), height: nil)).height
        }
        return CGSize(width: width, height: heights.max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let (left, right) = columns(bounds.width)
        for (index, view) in subviews.enumerated() {
            view.place(
                at: CGPoint(x: bounds.minX + (index == 0 ? 0 : right), y: bounds.minY),
                proposal: .init(width: index == 0 ? left : max(0, bounds.width - right), height: nil))
        }
    }
}

extension View {
    func lobsterDuoLayoutScope() -> some View { modifier(LobsterDuoScope()) }
    func lobsterDuoPageInset() -> some View { modifier(LobsterDuoPageInset()) }
    func lobsterDuoFocusedPanel(maxWidth: CGFloat) -> some View {
        modifier(LobsterDuoFocusedPanel(maxWidth: maxWidth))
    }
}

private struct LobsterDuoFocusedPanel: ViewModifier {
    @Environment(\.lobsterDuoEnabled) private var enabled
    @State private var contentHeight: CGFloat = 0
    let maxWidth: CGFloat

    @ViewBuilder func body(content: Content) -> some View {
        if enabled {
            GeometryReader { viewport in
                let region = LobsterDuoLayout.focusedRegion(in: viewport, enabled: true)
                ScrollView {
                    content.background(
                        GeometryReader { measured in
                            Color.clear
                                .onAppear { contentHeight = measured.size.height }
                                .onChange(of: measured.size.height) { contentHeight = $0 }
                        })
                }
                .frame(
                    width: max(0, min(maxWidth, region.width - 32)),
                    height: min(
                        contentHeight > 0 ? contentHeight : region.height - 32,
                        max(0, region.height - 32))
                )
                .position(x: region.midX, y: region.midY)
            }
        } else {
            content
        }
    }
}

private struct LobsterDuoPageInset: ViewModifier {
    @Environment(\.lobsterDuoEnabled) private var enabled
    @ViewBuilder func body(content: Content) -> some View {
        if enabled {
            GeometryReader { viewport in
                content
                    .padding(
                        .top,
                        LobsterDuoLayout.headerInset(
                            enabled: enabled,
                            width: viewport.size.width, safeTop: viewport.safeAreaInsets.top)
                    )
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            }
        } else {
            content
        }
    }
}

/// Preserve the existing iPad navigation style; a Duo picker is a single screen.
struct LobsterDuoPickerNavigation: ViewModifier {
    @Environment(\.lobsterDuoEnabled) private var enabled
    @ViewBuilder func body(content: Content) -> some View {
        if enabled { content.navigationViewStyle(StackNavigationViewStyle()) } else { content }
    }
}

enum LobsterTheme {
    enum Colors {
        static let modelCustomTagText = Color(dynamicLight: 0x0F766E, dark: 0x5EEAD4)
        static let modelCustomTagSurface = Color(dynamicLight: 0xE6F7F5, dark: 0x163834)
        // Desktop ModelSelector promotional pills (Tailwind red/amber tokens).
        static let modelFreeTagSurface = Color(red: 239 / 255, green: 68 / 255, blue: 68 / 255).opacity(0.11)
        static let modelFreeTagText = Color(dynamicLight: 0xDC2626, dark: 0xF87171)
        static let modelPriorityTagSurface = Color(red: 245 / 255, green: 158 / 255, blue: 11 / 255).opacity(0.12)
        static let modelPriorityTagText = Color(dynamicLight: 0xB45309, dark: 0xFCD34D)
        static let completedUnread = Color(dynamicLight: 0x007AFF, dark: 0x0A84FF)
        // Restrained sidebar status palette:
        // - Red error micro-badge for unread abnormal/failed tasks
        // - Warm amber-orange for pending user confirmation / approval
        // - Crisp iOS blue for unread completed tasks
        // - Neutral secondary ink for in-flight task spinners
        static let sidebarStatusAccent = Color(dynamicLight: 0x007AFF, dark: 0x0A84FF)
        static let sidebarStatusAccentSurface = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: 0x0A84FF).withAlphaComponent(0.15)
                : UIColor(hex: 0x007AFF).withAlphaComponent(0.10)
        })
        static let sidebarStatusAttentionDot = Color(dynamicLight: 0xF59E0B, dark: 0xFBBF24)
        static let sidebarStatusAttentionText = Color(dynamicLight: 0xB45309, dark: 0xFBBF24)
        static let sidebarStatusAttentionSurface = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: 0xFBBF24).withAlphaComponent(0.16)
                : UIColor(hex: 0xF59E0B).withAlphaComponent(0.12)
        })
        static let sidebarStatusError = Color(dynamicLight: 0xDC2626, dark: 0xF87171)
        // Desktop-aligned busy-state activity indicator (--lobster-primary #3B82F6 / --lobster-text-secondary #808080).
        static let activityIndicatorDot = Color(dynamicLight: 0x3B82F6, dark: 0x60A5FA)
        static let activityShimmerBase = Color(dynamicLight: 0x808080, dark: 0x8B8FA3)
        // Credits use a warm gold palette distinct from the navigation accent.
        static let creditGold = Color(dynamicLight: 0xB45309, dark: 0xFBBF24)
        static let creditGoldSurface = Color(dynamicLight: 0xFEF3C7, dark: 0x3D2E14)
        static let creditNoticeSurface = Color(dynamicLight: 0xFFFBF0, dark: 0x221E17)
        static let creditNoticeBorder = Color(dynamicLight: 0xF3DFB5, dark: 0x4D3D20)
        // Unified Design System 2.0 brand focus (crisp indigo) + warm lobster signature.
        static let accent = Color(dynamicLight: 0x4F46E5, dark: 0x818CF8)
        static let lobsterWarm = Color(dynamicLight: 0xF05A3B, dark: 0xFF785A)
        static let purchaseAccent = Color(dynamicLight: 0xE04F35, dark: 0xFF8368)
        // Subscription paywall tokens: restrained monochrome high-contrast canvas & cards
        // aligned with Design System 2.0, reserving crisp iOS blue strictly for subtle badges & links.
        static let purchaseCanvas = Color(dynamicLight: 0xF5F6FA, dark: 0x0B0C10)
        static let purchaseStatusSurface = Color(dynamicLight: 0xFFFFFF, dark: 0x191C26)
        static let purchaseNeutralBadgeSurface = Color(dynamicLight: 0xF1F2F7, dark: 0x232736)
        static let purchaseCardUnselected = Color(dynamicLight: 0xFFFFFF, dark: 0x141720)
        static let purchaseCardSelected = Color(dynamicLight: 0xFFFFFF, dark: 0x1C202E)
        static let purchaseCardUnselectedBorder = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor.white.withAlphaComponent(0.08)
                : UIColor(hex: 0x0F172A).withAlphaComponent(0.07)
        })
        static let purchaseBenefitsSurface = Color(dynamicLight: 0xFFFFFF, dark: 0x191C26)
        static let purchaseBenefitsBorder = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor.white.withAlphaComponent(0.09)
                : UIColor(hex: 0x0F172A).withAlphaComponent(0.07)
        })
        static let purchasePrimary = Color(dynamicLight: 0x111318, dark: 0xF3F4F8)
        static let purchasePrimaryText = Color(dynamicLight: 0x0066D6, dark: 0x409CFF)
        static let purchasePrimaryBorder = Color(dynamicLight: 0x111318, dark: 0xEEF0F6)
        static let purchaseButtonForeground = Color(dynamicLight: 0xFFFFFF, dark: 0x0B0C10)
        static let purchaseButtonDisabledSurface = Color(dynamicLight: 0xE5E7EE, dark: 0x222634)
        static let purchaseButtonDisabledText = Color(dynamicLight: 0x8B91A3, dark: 0x6E758A)
        static let purchaseBadgeSurface = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: 0x0A84FF).withAlphaComponent(0.16)
                : UIColor(hex: 0x007AFF).withAlphaComponent(0.09)
        })
        // Readable foregrounds for compact labels on light and dark surfaces.
        static let navigationCaption = Color(dynamicLight: 0x5E6370, dark: 0x9CA3B5)
        static let catalogSecondaryText = Color(dynamicLight: 0x5E6370, dark: 0x9CA3B5)
        // Daily check-in warm reward accents.
        static let dailyGiftText = Color(dynamicLight: 0x59321F, dark: 0xF7D5C1)
        static let dailyGiftRewardText = Color(dynamicLight: 0xC2410C, dark: 0xFFA56F)
        static let dailyGiftSecondaryText = Color(dynamicLight: 0x805E4D, dark: 0xC6A28E)
        static let dailyGiftAccent = Color(dynamicLight: 0xF05A3B, dark: 0xFF785A)
        static let dailyGiftSurface = Color(dynamicLight: 0xFFF7F2, dark: 0x271D1A)
        static let dailyGiftBorder = Color(dynamicLight: 0xF3D4C2, dark: 0x593729)
        static let dailyGiftBannerBorder = Color(dynamicLight: 0xF4E4D8, dark: 0x4C3227)
        static let dailyGiftBannerActionSurface = Color(dynamicLight: 0xFFE8D7, dark: 0x4B2F20)
        static let catalogAccent = Color(dynamicLight: 0x4F46E5, dark: 0x818CF8)
        static let switchOn = Color(dynamicLight: 0x007AFF, dark: 0x0A84FF)
        static let catalogFilterSelectedSurface = Color(dynamicLight: 0xECEEF5, dark: 0x252936)
        static let drawerCanvas = Color(dynamicLight: 0xF7F8FA, dark: 0x111319)
        static let drawerSelectedSurface = Color(dynamicLight: 0xEAECEF, dark: 0x1E222E)
        static let drawerDockIconBadgeSurface = Color(dynamicLight: 0xEAECEF, dark: 0x1E222E)
        static let drawerDockSelectedIconBadgeSurface = Color(dynamicLight: 0xFFFFFF, dark: 0x2C3144)
        static let drawerScrim = Color(UIColor { traits in
            UIColor(hex: traits.userInterfaceStyle == .dark ? 0x000000 : 0x0F172A)
                .withAlphaComponent(traits.userInterfaceStyle == .dark ? 0.50 : 0.16)
        })
        static let catalogFilterSelectedText = Color(dynamicLight: 0x111318, dark: 0xF3F4F8)
        // High-contrast ChatGPT-inspired neutral primary actions.
        static let primaryActionSurface = Color(dynamicLight: 0x111318, dark: 0xF3F4F8)
        static let primaryActionText = Color(dynamicLight: 0xFFFFFF, dark: 0x0B0C10)
        static let primaryActionDisabledSurface = Color(dynamicLight: 0xE5E7EE, dark: 0x2A2E3B)
        static let primaryActionDisabledText = Color(UIColor.secondaryLabel)
        static let deviceActionSurface = Color(dynamicLight: 0x111318, dark: 0xF3F4F8)
        static let deviceActionText = Color(dynamicLight: 0xFFFFFF, dark: 0x0B0C10)
        static let deviceCurrentBadgeSurface = Color(dynamicLight: 0xF1F2F7, dark: 0x232736)
        static let deviceHelpLink = Color(dynamicLight: 0x0066D6, dark: 0x409CFF)
        static let catalogSuccess = Color(dynamicLight: 0x0F8A5F, dark: 0x34D399)
        // Shared native/Markdown conversation body colors.
        static let conversationTextLight: UInt = 0x151821
        static let conversationTextDark: UInt = 0xEEF0F6
        static let conversationText = Color(dynamicLight: conversationTextLight, dark: conversationTextDark)
        // Readable supporting text for thinking, tool arguments and tool output.
        static let processTextLight: UInt = 0x5C6170
        static let processTextDark: UInt = 0x9AA1B4
        static let processText = Color(dynamicLight: processTextLight, dark: processTextDark)
        static let statusOnline = Color(dynamicLight: 0x10B981, dark: 0x34D399)
        // Pricing selector tracks.
        static let pricingTabTrack = Color(dynamicLight: 0xF1F2F7, dark: 0x151821)
        static let pricingTabSelected = Color(dynamicLight: 0xFFFFFF, dark: 0x262B38)
        static let pricingCurrentText = Color(dynamicLight: 0xC2410C, dark: 0xFFB399)
        static let pricingCurrentSurface = Color(dynamicLight: 0xFFF0EA, dark: 0x3D241E)
        static let catalogWarning = Color(dynamicLight: 0xB45309, dark: 0xFBBF24)
        static let accentPressed = Color(dynamicLight: 0x3730A3, dark: 0x6366F1)
        // Design System 2.0 Surface hierarchy: pure paper Light, deep OLED charcoal Dark.
        static let canvas = Color(dynamicLight: 0xFFFFFF, dark: 0x0B0C10)
        static let surface = Color(dynamicLight: 0xFFFFFF, dark: 0x0B0C10)
        static let groupedCanvas = Color(dynamicLight: 0xF5F6FA, dark: 0x0B0C10)
        static let secondarySurface = Color(dynamicLight: 0xF5F6FA, dark: 0x141720)
        static let elevatedSurface = Color(dynamicLight: 0xFFFFFF, dark: 0x191C26)
        static let userBubbleSurface = Color(dynamicLight: 0xF2F3F8, dark: 0x222635)
        static let shareAccent = Color(dynamicLight: 0x4F46E5, dark: 0x818CF8)
        static let shareQuestionSurface = Color(dynamicLight: 0xF1F2F7, dark: 0x232735)
        static let shareSuccess = Color(dynamicLight: 0x0F8A5F, dark: 0x34D399)
        static let shareError = Color(dynamicLight: 0xDC2626, dark: 0xF87171)
        // Tool arguments/output and inline chips stay cleanly separated from canvas.
        static let toolContentSurface = Color(dynamicLight: 0xF4F5F9, dark: 0x161923)
        static let homeAuxiliarySurface = Color(dynamicLight: 0xF3F4F8, dark: 0x191D28)
        static let recommendationBlue = Color(dynamicLight: 0x3B82F6, dark: 0x60A5FA)
        static let recommendationGreen = Color(dynamicLight: 0x059669, dark: 0x34D399)
        static let recommendationViolet = Color(dynamicLight: 0x6366F1, dark: 0x818CF8)
        static let recommendationPink = Color(dynamicLight: 0xEC4899, dark: 0xF472B6)
        static let recommendationAmber = Color(dynamicLight: 0xF59E0B, dark: 0xFBBF24)
        // Warning capsule surfaces (e.g. read-only agent notice).
        static let liveAttentionSurface = Color(dynamicLight: 0xFFFBEB, dark: 0x261E12)
        static let liveAttentionBorder = Color(dynamicLight: 0xFDE68A, dark: 0x5C431C)
        static let filePdf = Color(dynamicLight: 0xEF4444, dark: 0xF87171)
        static let fileTable = Color(dynamicLight: 0x10B981, dark: 0x34D399)
        static let filePresentation = Color(dynamicLight: 0xF59E0B, dark: 0xFBBF24)
        // Soft floating glass chrome for navigation pills and buttons.
        static let navigationControlSurface = LinearGradient(
            colors: [Color(dynamicLight: 0xFFFFFF, dark: 0x1E222E),
                     Color(dynamicLight: 0xF9FAFC, dark: 0x181B25)],
            startPoint: .top, endPoint: .bottom)
        static let navigationControlBorder = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor.white.withAlphaComponent(0.10)
                : UIColor(hex: 0x0F172A).withAlphaComponent(0.08)
        })
        static let navigationControlShadow = Color(UIColor { traits in
            UIColor.black.withAlphaComponent(traits.userInterfaceStyle == .dark ? 0.28 : 0.05)
        })
        static let scrollToBottomSurface = Color(dynamicLight: 0xFFFFFF, dark: 0x1E222E)
        static let scrollToBottomShadow = Color(UIColor { traits in
            UIColor.black.withAlphaComponent(traits.userInterfaceStyle == .dark ? 0.36 : 0.10)
        })
        static let usageHeatmapEmpty = Color(dynamicLight: 0xEEEFF5, dark: 0x222634)
        // Voice overlay action pills.
        static let voiceCancelSelectedSurface = Color(dynamicLight: 0xDC2626, dark: 0xEF4444)
        static let voiceCancelSelectedText = Color.white
        static let voiceEditSelectedSurface = Color(dynamicLight: 0x4F46E5, dark: 0x6366F1)
        static let voiceEditSelectedText = Color.white
        // Composer primary send button & floating surface styling.
        static let composerSendBackground = Color(dynamicLight: 0x111318, dark: 0xFFFFFF)
        static let composerSendForeground = Color(dynamicLight: 0xFFFFFF, dark: 0x0B0C10)
        static let composerSendDisabledBackground = Color(dynamicLight: 0xDCDDE2, dark: 0x2C303D)
        static let composerSendDisabledForeground = Color(dynamicLight: 0xFFFFFF, dark: 0x7A8196)
        static let composerBorder = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor.white.withAlphaComponent(0.10)
                : UIColor(hex: 0x0F172A).withAlphaComponent(0.08)
        })
        static let composerFocusedBorder = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor.white.withAlphaComponent(0.18)
                : UIColor(hex: 0x0F172A).withAlphaComponent(0.14)
        })
        static let composerContextSurface = Color(dynamicLight: 0xF3F4F8, dark: 0x12151E)
        static let composerContextInnerBorder = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor.white.withAlphaComponent(0.08)
                : UIColor(hex: 0x0F172A).withAlphaComponent(0.065)
        })
        static let surfaceShadow = Color(UIColor { traits in
            UIColor.black.withAlphaComponent(traits.userInterfaceStyle == .dark ? 0.28 : 0.045)
        })
        static let composerTextUI = UIColor { traits in
            UIColor(hex: traits.userInterfaceStyle == .dark ? 0xEEF0F6 : 0x151821)
        }
        static let composerShadow = Color(UIColor { traits in
            UIColor.black.withAlphaComponent(traits.userInterfaceStyle == .dark ? 0.24 : 0.045)
        })
        static let composerFocusGlow = Color(UIColor { traits in
            UIColor.black.withAlphaComponent(traits.userInterfaceStyle == .dark ? 0.28 : 0.06)
        })
        // Shared Agent/model picker selection surfaces.
        static let pickerUnselectedSurface = Color(dynamicLight: 0xF6F7FB, dark: 0x191D28)
        static let pickerSelectedSurface = Color(dynamicLight: 0xEEF0FF, dark: 0x222640)
        static let pickerImageTagSurface = Color(dynamicLight: 0xE8F1FF, dark: 0x1B2F4A)
        static let pickerImageTagText = Color(dynamicLight: 0x2563EB, dark: 0x93C5FD)
        static let pickerToolsTagSurface = Color(dynamicLight: 0xE4F5F0, dark: 0x15352E)
        static let pickerToolsTagText = Color(dynamicLight: 0x0F766E, dark: 0x5EEAD4)
        static let pickerDefaultAgentTagSurface = Color(dynamicLight: 0xEFEAFF, dark: 0x2E244D)
        static let pickerDefaultAgentTagText = Color(dynamicLight: 0x6D28D9, dark: 0xC4B5FD)
        static let pickerOnAccent = Color(dynamicLight: 0xFFFFFF, dark: 0x0B0C10)
        static let pickerInlineSurface = Color(dynamicLight: 0xF4F5FA, dark: 0x1D212E)
        static let accountSurface = Color(dynamicLight: 0xF2F3FA, dark: 0x1A1E2B)
        static let accountAvatarSurface = Color(dynamicLight: 0xE8E9FB, dark: 0x272A45)
        static let accountPressed = Color(dynamicLight: 0xE0E2F2, dark: 0x30344A).opacity(0.6)
        // Desktop-aligned neutral drawer account avatar tokens (matching desktop UserAvatarIcon).
        static let drawerAvatarSurface = Color(UIColor { traits in
            let base = traits.userInterfaceStyle == .dark ? UIColor(hex: 0xF1F3F8) : UIColor(hex: 0x141720)
            return base.withAlphaComponent(0.11)
        })
        static let drawerAvatarForeground = Color(UIColor { traits in
            let base = traits.userInterfaceStyle == .dark ? UIColor(hex: 0xF1F3F8) : UIColor(hex: 0x141720)
            return base.withAlphaComponent(0.58)
        })
        static let promotionSurface = Color(dynamicLight: 0xF3F2FF, dark: 0x1F1E33)
        static let separator = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor.white.withAlphaComponent(0.08)
                : UIColor(hex: 0x0F172A).withAlphaComponent(0.07)
        })
        static let subtleBorder = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor.white.withAlphaComponent(0.09)
                : UIColor(hex: 0x0F172A).withAlphaComponent(0.07)
        })
        // Shared app labels.
        static let primaryText = Color(dynamicLight: 0x141720, dark: 0xF1F3F8)
        static let titleText = Color(dynamicLight: 0x0F1219, dark: 0xFFFFFF)
        static let supportingIcon = Color(dynamicLight: 0x646A7A, dark: 0x939AB0)
        static let secondaryText = Color(dynamicLight: 0x5E6475, dark: 0x949BB0)
        static let tertiaryText = Color(dynamicLight: 0x8B91A3, dark: 0x646B80)
        static let generationNoticeText = tertiaryText.opacity(0.85)
        static let supporting = Color(dynamicLight: 0x10B981, dark: 0x34D399)
        static let accountDeletionDanger = Color(dynamicLight: 0xDC2626, dark: 0xF87171)
        static let notification = Color(dynamicLight: 0xEF4444, dark: 0xF87171)
        // Long-press menu & modals.
        static let listMenuPreviewSurface = Color(dynamicLight: 0xFFFFFF, dark: 0x1E222E)
        static let listMenuPreviewBorder = Color(dynamicLight: 0xE5E7EE, dark: 0x33384A)
        static let listMenuPreviewIconSurface = Color(dynamicLight: 0xF3F4F8, dark: 0x252936)
        static let listMenuPreviewIconBorder = Color(dynamicLight: 0xE5E7EE, dark: 0x33384A)
        static let listMenuPreviewShadow = Color(UIColor { traits in
            UIColor.black.withAlphaComponent(traits.userInterfaceStyle == .dark ? 0.42 : 0.12)
        })
        static let listMenuOverlay = Color(UIColor { traits in
            UIColor.black.withAlphaComponent(traits.userInterfaceStyle == .dark ? 0.48 : 0.14)
        })
        static let listMenuSurface = Color(dynamicLight: 0xFFFFFF, dark: 0x1E222E)
        static let listMenuBorder = Color(dynamicLight: 0xE5E7EE, dark: 0x33384A)
        static let listMenuShadow = Color(UIColor { traits in
            UIColor.black.withAlphaComponent(traits.userInterfaceStyle == .dark ? 0.44 : 0.14)
        })
        static let listMenuPressedSurface = Color(dynamicLight: 0xF4F5F9, dark: 0x282D3D)
        static let modalSurface = Color(dynamicLight: 0xFFFFFF, dark: 0x181B24)
        static let modalBorder = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor.white.withAlphaComponent(0.11)
                : UIColor(hex: 0x0F172A).withAlphaComponent(0.08)
        })
        static let modalButtonSurface = Color(dynamicLight: 0xF3F4F8, dark: 0x242836)
        static let modalShadow = Color.black.opacity(0.28)
        // High-contrast floating toast surfaces (inverted against canvas in both Light & Dark).
        static let toastSurfaceUI = UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: 0xF3F4F8)
                : UIColor(hex: 0x141720).withAlphaComponent(0.94)
        }
        static let toastTextUI = UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: 0x0B0C10)
                : UIColor(hex: 0xFFFFFF)
        }
        static let toastSurface = Color(toastSurfaceUI)
        static let toastText = Color(toastTextUI)
        static let toastBorder = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor.white.withAlphaComponent(0.24)
                : UIColor.white.withAlphaComponent(0.08)
        })
        static let toastShadow = Color(UIColor { traits in
            UIColor.black.withAlphaComponent(traits.userInterfaceStyle == .dark ? 0.45 : 0.18)
        })
        static let questionCardShadow = Color(UIColor { traits in
            UIColor.black.withAlphaComponent(traits.userInterfaceStyle == .dark ? 0.45 : 0.08)
        })
        static let questionCardAmbientShadow = Color(UIColor { traits in
            UIColor.black.withAlphaComponent(traits.userInterfaceStyle == .dark ? 0.22 : 0.03)
        })
        static let questionDeckPeekSurface = Color(dynamicLight: 0xE8EAF0, dark: 0x11141C)
        static let questionDeckPeekBorder = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor.white.withAlphaComponent(0.08)
                : UIColor(hex: 0x0F172A).withAlphaComponent(0.08)
        })
        static let questionOptionRing = Color(dynamicLight: 0xD5D8E1, dark: 0x404658)
        static let questionInputSurface = Color(dynamicLight: 0xFFFFFF, dark: 0x12151E)
        static let questionInputBorder = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor.white.withAlphaComponent(0.12)
                : UIColor(hex: 0x0F172A).withAlphaComponent(0.11)
        })
        static let questionSecondaryButtonSurface = Color(dynamicLight: 0xFFFFFF, dark: 0x202432)
        static let questionSecondaryButtonBorder = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor.white.withAlphaComponent(0.14)
                : UIColor(hex: 0x0F172A).withAlphaComponent(0.12)
        })
        // Approval confirmation card risk palettes (aligned with desktop CoworkPermissionModal).
        static let approvalCautionIconSurface = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: 0xF59E0B).withAlphaComponent(0.18)
                : UIColor(hex: 0xFEF3C7)
        })
        static let approvalCautionAccent = Color(dynamicLight: 0xD97706, dark: 0xFBBF24)
        static let approvalCautionSurface = Color(dynamicLight: 0xFFFBEB, dark: 0x241D12)
        static let approvalCautionBorder = Color(dynamicLight: 0xFDE68A, dark: 0x5C431C)
        static let approvalCautionTitle = Color(dynamicLight: 0x92400E, dark: 0xFDE68A)
        static let approvalCautionBody = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: 0xFCD34D).withAlphaComponent(0.90)
                : UIColor(hex: 0xB45309).withAlphaComponent(0.92)
        })
        static let approvalCautionSnippetSurface = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: 0x332614)
                : UIColor(hex: 0xFEF3C7).withAlphaComponent(0.75)
        })
        static let approvalCautionSnippetBorder = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: 0x6E4F1D)
                : UIColor(hex: 0xFCD34D).withAlphaComponent(0.60)
        })
        static let approvalCautionLineHighlight = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: 0xF59E0B).withAlphaComponent(0.20)
                : UIColor(hex: 0xF59E0B).withAlphaComponent(0.15)
        })
        static let approvalDestructiveIconSurface = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: 0xEF4444).withAlphaComponent(0.18)
                : UIColor(hex: 0xFEE2E2)
        })
        static let approvalDestructiveAccent = Color(dynamicLight: 0xDC2626, dark: 0xF87171)
        static let approvalDestructiveSurface = Color(dynamicLight: 0xFEF2F2, dark: 0x271518)
        static let approvalDestructiveBorder = Color(dynamicLight: 0xFECACA, dark: 0x6B2127)
        static let approvalDestructiveTitle = Color(dynamicLight: 0xB91C1C, dark: 0xFCA5A5)
        static let approvalDestructiveBody = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: 0xFCA5A5).withAlphaComponent(0.90)
                : UIColor(hex: 0xDC2626).withAlphaComponent(0.90)
        })
        static let approvalDestructiveSnippetSurface = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: 0x381B1F)
                : UIColor(hex: 0xFEE2E2).withAlphaComponent(0.75)
        })
        static let approvalDestructiveSnippetBorder = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: 0x7F2930)
                : UIColor(hex: 0xFCA5A5).withAlphaComponent(0.65)
        })
        static let approvalDestructiveLineHighlight = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: 0xEF4444).withAlphaComponent(0.20)
                : UIColor(hex: 0xEF4444).withAlphaComponent(0.12)
        })
        static let approvalDiffAddedSurface = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: 0x34D399).withAlphaComponent(0.15)
                : UIColor(hex: 0x10B981).withAlphaComponent(0.11)
        })
        static let approvalDiffAddedText = Color(dynamicLight: 0x047857, dark: 0x6EE7B7)
        static let approvalDiffRemovedSurface = Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: 0xF87171).withAlphaComponent(0.15)
                : UIColor(hex: 0xEF4444).withAlphaComponent(0.10)
        })
        static let approvalDiffRemovedText = Color(dynamicLight: 0xB91C1C, dark: 0xFCA5A5)
        static let overlay = Color(UIColor { traits in
            UIColor.black.withAlphaComponent(traits.userInterfaceStyle == .dark ? 0.62 : 0.36)
        })

        static let accentUI = UIColor { traits in
            UIColor(hex: traits.userInterfaceStyle == .dark ? 0x818CF8 : 0x4F46E5)
        }
    }

    enum Spacing {
        static let xSmall: CGFloat = 4
        static let small: CGFloat = 8
        static let medium: CGFloat = 12
        static let large: CGFloat = 16
        static let xLarge: CGFloat = 24
        static let xxLarge: CGFloat = 32
    }

    enum Radius {
        static let control: CGFloat = 14
        static let panel: CGFloat = 20
        static let composer: CGFloat = 24
        static let sheet: CGFloat = 28
    }

    enum Motion {
        static let snappy: Animation = .spring(response: 0.28, dampingFraction: 0.82)
        static let smooth: Animation = .spring(response: 0.36, dampingFraction: 0.86)
        static let drawer: Animation = .interactiveSpring(response: 0.32, dampingFraction: 0.88)
    }

    enum Metrics {
        static let activityIndicatorSize: CGFloat = 20
        static let iconButton: CGFloat = 40
        static let contentWidth: CGFloat = 720
        static let pageHorizontalPadding: CGFloat = 20
    }
}

/// Shared indeterminate loading indicator for pages, rows, and buttons.
/// Draw the spokes in SwiftUI so List reuse/snapshots cannot stop and hide a
/// bridged UIActivityIndicatorView while the loading row remains visible.
struct LobsterActivityIndicator: View {
    var color: UIColor = .secondaryLabel
    var size: CGFloat = LobsterTheme.Metrics.activityIndicatorSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let scale = size / LobsterTheme.Metrics.activityIndicatorSize
        TimelineView(.animation(minimumInterval: 1.0 / 20.0, paused: reduceMotion)) { context in
            let phase = reduceMotion ? 0 :
                context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 0.8) / 0.8
            ZStack {
                ForEach(0..<8) { index in
                    Capsule()
                        .fill(Color(color).opacity(spokeOpacity(index, phase: phase)))
                        .frame(width: 2.5 * scale, height: 5.5 * scale)
                        .offset(y: -6.75 * scale)
                        .rotationEffect(.degrees(Double(index) * 45))
                }
            }
        }
        .frame(width: size, height: size)
        .accessibilityElement(children: .ignore)
        .accessibility(label: Text(L10n.source("正在加载")))
    }

    private func spokeOpacity(_ index: Int, phase: Double) -> Double {
        let age = (phase - Double(index) / 8 + 1).truncatingRemainder(dividingBy: 1)
        return 0.18 + 0.82 * (1 - age)
    }
}

struct LobsterLoadingOverlay: View {
    enum Style { case modal, compact }

    let message: String
    var style: Style = .modal

    var body: some View {
        ZStack {
            LobsterTheme.Colors.overlay
                .opacity(style == .compact ? 0.4 : 1)
                .ignoresSafeArea()
                .contentShape(Rectangle())
                .onTapGesture { }
            indicator.padding(.horizontal, 32)
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isModal)
    }

    @ViewBuilder private var indicator: some View {
        switch style {
        case .compact:
            HStack(spacing: 10) {
                LobsterActivityIndicator(size: 18).accessibilityHidden(true)
                label
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 14)
            .background(.regularMaterial, in: Capsule())
            .shadow(color: LobsterTheme.Colors.navigationControlShadow, radius: 8, y: 3)
        case .modal:
            VStack(spacing: 16) {
                LobsterActivityIndicator().accessibilityHidden(true)
                label
            }
            .padding(24)
            .lobsterModalSurface(cornerRadius: 16)
        }
    }

    private var label: some View {
        Text(message)
            .lobsterFont(.secondaryBody)
            .foregroundColor(LobsterTheme.Colors.primaryText)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
    }
}

private struct ComposerNoticeBottomSafeAreaKey: EnvironmentKey {
    static let defaultValue: CGFloat = 0
}

private struct ComposerViewportHeightKey: EnvironmentKey {
    static let defaultValue: CGFloat = .greatestFiniteMagnitude
}

extension EnvironmentValues {
    var composerViewportHeight: CGFloat {
        get { self[ComposerViewportHeightKey.self] }
        set { self[ComposerViewportHeightKey.self] = newValue }
    }

    var composerNoticeBottomSafeArea: CGFloat {
        get { self[ComposerNoticeBottomSafeAreaKey.self] }
        set { self[ComposerNoticeBottomSafeAreaKey.self] = newValue }
    }
}

/// Layout state is separate from editing focus so blur and keyboard dismissal
/// can arrive in either order without collapsing the toolbar early.
struct ComposerFocusLayout {
    private(set) var isExpanded = false
    private(set) var isFocused = false
    private(set) var keyboardIsDocked = false

    mutating func focusChanged(_ focused: Bool) {
        isFocused = focused
        if focused || !keyboardIsDocked { isExpanded = focused }
    }

    mutating func keyboardChanged(isDocked: Bool) {
        keyboardIsDocked = isDocked
        if !isDocked && !isFocused { isExpanded = false }
    }
}

enum ComposerKeyboardAnimation {
    static func duration(from notification: Notification) -> TimeInterval {
        let duration = notification.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0.25
        return duration.isFinite ? max(0, duration) : 0.25
    }

    static func animation(duration: TimeInterval) -> Animation {
        .easeOut(duration: max(0, duration))
    }
}

/// Tracks actual docked keyboard coverage, independently of editor focus.
final class ComposerKeyboardVisibility: ObservableObject {
    static let shared = ComposerKeyboardVisibility()
    @Published private(set) var obscuresBottom = false
    private var observers: [NSObjectProtocol] = []

    static func obscuresBottom(keyboardFrame: CGRect, windowBounds: CGRect) -> Bool {
        !keyboardFrame.isNull && !keyboardFrame.isEmpty && !windowBounds.isEmpty
            && keyboardFrame.width >= windowBounds.width * 0.8
            && keyboardFrame.maxY >= windowBounds.maxY - 1
            && keyboardFrame.intersection(windowBounds).height > 0
    }

    private init() {
        for name in [UIResponder.keyboardWillChangeFrameNotification, UIResponder.keyboardWillHideNotification] {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                guard let self = self else { return }
                let hidden: Bool
                if note.name == UIResponder.keyboardWillHideNotification {
                    hidden = false
                } else {
                    guard let screenFrame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect,
                          let window = UIApplication.shared.connectedScenes
                            .compactMap({ $0 as? UIWindowScene })
                            .filter({ $0.activationState == .foregroundActive })
                            .flatMap({ $0.windows }).first(where: { $0.isKeyWindow }) else { return }
                    hidden = Self.obscuresBottom(keyboardFrame: window.convert(screenFrame, from: nil),
                                                windowBounds: window.bounds)
                }
                guard self.obscuresBottom != hidden else { return }
                withAnimation(ComposerKeyboardAnimation.animation(duration: ComposerKeyboardAnimation.duration(from: note))) {
                    self.obscuresBottom = hidden
                }
            })
        }
    }

    deinit { observers.forEach { NotificationCenter.default.removeObserver($0) } }
}

/// Shared footer styling and spacing below the composer.
struct ComposerGenerationNotice: View {
    var text: String = L10n.source("内容由 AI 生成，仅供参考")
    var showsNotice: Bool = true
    @ScaledMetric(relativeTo: .body) private var fontSize = LobsterTypography.generationNotice.pointSize
    @Environment(\.composerNoticeBottomSafeArea) private var bottomSafeArea
    @Environment(\.colorSchemeContrast) private var contrast
    @ObservedObject private var keyboard = ComposerKeyboardVisibility.shared

    // Only this noninteractive label enters the upper portion of the safe area.
    // Keep at least 20pt below the label for the Home indicator. Hosts supply zero
    // when the keyboard overlaps the page, so no text moves into the keyboard.
    private var bottomExtension: CGFloat { min(12, max(0, bottomSafeArea - 20)) }

    var body: some View {
        content(obscuresBottom: keyboard.obscuresBottom)
    }

    @ViewBuilder func content(obscuresBottom: Bool) -> some View {
        if obscuresBottom || !showsNotice || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            // Keep the composer clear of the docked keyboard and screen bottom edge.
            Color.clear
                .frame(height: 12)
                .accessibilityHidden(true)
        } else {
            Text(text)
                .lobsterFont(.generationNotice)
                .foregroundColor(contrast == .increased
                    ? LobsterTheme.Colors.primaryText
                    : LobsterTheme.Colors.generationNoticeText)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
                .padding(.horizontal, 16)
                .frame(maxWidth: .infinity, minHeight: fontSize * 1.2)
                .padding(.top, 8)
                .padding(.bottom, -bottomExtension)
                .transition(.identity)
        }
    }
}

extension View {
    @ViewBuilder func lobsterReadingWidth() -> some View {
        if UIDevice.current.userInterfaceIdiom == .pad {
            frame(maxWidth: LobsterTheme.Metrics.contentWidth).frame(maxWidth: .infinity)
        } else {
            self
        }
    }

    /// Floating Liquid Glass chrome on iOS 26+, with crisp frosted fallback on iOS 15-25.
    @ViewBuilder
    func lobsterGlassControl<S: Shape>(in shape: S, interactive: Bool = true) -> some View {
        if #available(iOS 26, *) {
            self.glassEffect(interactive ? .regular.interactive() : .regular, in: shape)
        } else {
            self
                .background(shape.fill(LobsterTheme.Colors.navigationControlSurface))
                .overlay(shape.stroke(LobsterTheme.Colors.navigationControlBorder, lineWidth: 0.75))
                .shadow(color: LobsterTheme.Colors.navigationControlShadow, radius: 6, y: 2)
        }
    }
}

struct LobsterNavigationBackButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "chevron.left")
                .font(.system(size: 16.5, weight: .semibold))
                .foregroundColor(LobsterTheme.Colors.primaryText)
                .frame(width: 40, height: 40)
                .lobsterGlassControl(in: Circle())
                .frame(
                    width: LobsterTheme.Metrics.iconButton,
                    height: LobsterTheme.Metrics.iconButton
                )
                .contentShape(Circle())
        }
        .buttonStyle(LobsterScalePressStyle())
        .accessibility(label: Text(L10n.text("common.back")))
    }
}

enum LobsterSwitchSize {
    case regular
    case compact
}

extension View {
    @ViewBuilder
    func lobsterSwitch(_ size: LobsterSwitchSize = .regular) -> some View {
        switch size {
        case .regular:
            toggleStyle(SwitchToggleStyle(tint: LobsterTheme.Colors.switchOn))
        case .compact:
            toggleStyle(LobsterCompactSwitchStyle())
        }
    }
}

private struct LobsterCompactSwitchStyle: ToggleStyle {
    func makeBody(configuration: Configuration) -> some View {
        Button {
            configuration.isOn.toggle()
        } label: {
            HStack {
                configuration.label
                Spacer(minLength: 8)
                Toggle(isOn: configuration.$isOn) {
                    configuration.label
                }
                .labelsHidden()
                .lobsterSwitch()
                .scaleEffect(0.9, anchor: .trailing)
                .allowsHitTesting(false)
            }
            // Keep the row tappable at full height while shrinking only the switch.
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(PlainButtonStyle())
        .accessibilityRepresentation {
            Toggle(isOn: configuration.$isOn) {
                configuration.label
            }
            .lobsterSwitch()
        }
    }
}

/// A guarded child reports whether its page may start/complete an interactive pop.
/// The navigation container remains the sole owner of the page's translation.
struct LobsterBackGuard: Equatable {
    var isEnabled = false
    var requiresConfirmation = false
}

struct LobsterBackGuardKey: PreferenceKey {
    static let defaultValue: LobsterBackGuard? = nil
    static func reduce(value: inout LobsterBackGuard?, nextValue: () -> LobsterBackGuard?) {
        if let next = nextValue() { value = next }
    }
}

/// Install the navigation chrome first so constructing a form does not delay
/// the slide's first layout. Keep the form mounted for the rest of the visit.
struct LobsterPageBody<Content: View>: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var ready = false
    var immediate = false
    @ViewBuilder var content: () -> Content

    var body: some View {
        if #available(iOS 17.0, *), !immediate {
            ZStack {
                if ready || reduceMotion { content() }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .task {
                guard !ready else { return }
                if !reduceMotion { await Task.yield() }
                guard !Task.isCancelled else { return }
                var transaction = Transaction()
                transaction.disablesAnimations = true
                withTransaction(transaction) { ready = true }
            }
        } else {
            content().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

enum LobsterPageMotion {
    static let entryDuration = 0.30

    static var entry: Animation {
        if #available(iOS 17.0, *) {
            return .spring(duration: entryDuration, bounce: 0)
        }
        return .spring(response: entryDuration, dampingFraction: 1, blendDuration: 0)
    }

    enum Dismissal {
        case stack, overlay

        // Both animations reach the edge before navigation releases the page.
        var duration: Double { self == .stack ? 0.34 : 0.22 }
        var animation: Animation {
            self == .stack ? .easeOut(duration: duration) : .easeIn(duration: duration)
        }
    }
}

extension View {
    /// Keep the header, UIKit controls and a newly installed form in the
    /// coordinate space of the moving page throughout its insertion.
    @ViewBuilder func lobsterPageGeometry() -> some View {
        if #available(iOS 17.0, *) { geometryGroup() } else { self }
    }

    func lobsterNotice(title: String, message: Binding<String?>) -> some View {
        lobsterAlert(isPresented: Binding(get: { message.wrappedValue != nil }, set: { if !$0 { message.wrappedValue = nil } })) {
            LobsterAlert(title: Text(title), message: Text(message.wrappedValue ?? ""),
                         dismissButton: .default(Text(L10n.source("知道了"))), dismissesOnBackdrop: true)
        }
    }

    func lobsterRetainedPush(isPresented: Bool, isInteractive: Bool, width: CGFloat,
                             insertedWithTransition: Bool = false, dismissal: LobsterPageMotion.Dismissal = .stack,
                             presentationProgress: Binding<CGFloat>? = nil,
                             requiresBackConfirmation: Bool = false,
                             back: @escaping () -> Void, onDismiss: (() -> Void)? = nil) -> some View {
        modifier(LobsterRetainedPushModifier(isPresented: isPresented, isInteractive: isInteractive,
                                            width: width, insertedWithTransition: insertedWithTransition,
                                            dismissal: dismissal,
                                            presentationProgress: presentationProgress,
                                            requiresBackConfirmation: requiresBackConfirmation,
                                            back: back, onDismiss: onDismiss))
    }

    func lobsterEdgeSwipeBack(isEnabled: Bool = true, preserveTranslationOnCommit: Bool = false, action: @escaping () -> Void) -> some View {
        modifier(LobsterEdgeSwipeBackModifier(isEnabled: isEnabled, preserveTranslationOnCommit: preserveTranslationOnCommit, action: action))
    }

    /// Decorate the whole page, including the safe-area background, during a pop.
    func lobsterBackPage(translation: CGFloat) -> some View {
        modifier(LobsterBackPageModifier(translation: translation))
    }
}

extension AnyTransition {
    static var lobsterPage: AnyTransition {
        .asymmetric(insertion: .move(edge: .trailing), removal: .modifier(
            active: LobsterPageRemoval(progress: 1), identity: LobsterPageRemoval(progress: 0)))
    }
}

private struct LobsterPageRemoval: ViewModifier {
    let progress: CGFloat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        GeometryReader { geometry in
            content.lobsterBackPage(translation: reduceMotion ? 0 : geometry.size.width * progress)
                .opacity(reduceMotion ? Double(1 - progress) : 1)
        }
    }
}

private struct LobsterBackPageModifier: ViewModifier {
    let translation: CGFloat
    var decorated = true
    var shadesBackdrop = true
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme

    func body(content: Content) -> some View {
        GeometryReader { geometry in
            let decorationOffset = decorated && !reduceMotion ? translation : 0
            ZStack {
                if shadesBackdrop {
                    LobsterBackPageShade(translation: decorationOffset, width: geometry.size.width,
                                         scrimOpacity: colorScheme == .dark ? 0.18 : 0.09)
                        .ignoresSafeArea()
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
                // Animate the transform and the mask without rebuilding or
                // shadowing the full page for each interpolated frame.
                content
                    .frame(width: geometry.size.width, height: geometry.size.height)
                    .clipShape(LobsterBackPageShape(translation: decorationOffset, insets: geometry.safeAreaInsets))
                    .offset(x: translation)
            }
        }
    }
}

private struct LobsterBackPageShape: Shape {
    var translation: CGFloat
    let insets: EdgeInsets

    var animatableData: CGFloat {
        get { translation }
        set { translation = newValue }
    }

    func path(in rect: CGRect) -> Path {
        // Clip at the screen edges rather than rounding below the status bar.
        let bounds = CGRect(x: rect.minX, y: rect.minY - insets.top,
                            width: rect.width, height: rect.height + insets.top + insets.bottom)
        let radius = min(48, rect.width * 0.12) * min(1, max(0, translation / 64))
        return RoundedRectangle(cornerRadius: radius, style: .continuous).path(in: bounds)
    }
}

private struct LobsterBackPageShade: View, Animatable {
    var translation: CGFloat
    let width: CGFloat
    let scrimOpacity: Double

    var animatableData: CGFloat {
        get { translation }
        set { translation = newValue }
    }

    var body: some View {
        let reveal = min(1, max(0, translation / 64))
        let progress = min(1, max(0, translation / max(1, width)))
        let strength = Double(reveal * (1 - progress))
        let shadowWidth: CGFloat = 16
        ZStack(alignment: .leading) {
            Color.black.opacity(strength * scrimOpacity)
            LinearGradient(colors: [.clear, .black.opacity(strength * 0.20)],
                           startPoint: .leading, endPoint: .trailing)
                .frame(width: shadowWidth)
                .offset(x: translation - shadowWidth)
        }
    }
}

/// App-owned alerts share opaque surfaces and a single adaptive scrim. Keep the
/// action model separate from rendering so UIKit login and SwiftUI use one UI.
struct LobsterAlert {
    struct Action {
        let title: Text
        let role: ButtonRole?
        let perform: () -> Void
        var isProminent = false

        static func `default`(_ title: Text, isProminent: Bool = false, action: @escaping () -> Void = {}) -> Self {
            Self(title: title, role: nil, perform: action, isProminent: isProminent)
        }
        static func cancel(_ title: Text = Text(L10n.text("common.cancel")), action: @escaping () -> Void = {}) -> Self {
            Self(title: title, role: .cancel, perform: action)
        }
        static func destructive(_ title: Text, action: @escaping () -> Void = {}) -> Self {
            Self(title: title, role: .destructive, perform: action)
        }
    }

    let title: Text?
    let message: Text?
    let actions: [Action]
    var dismissesOnBackdrop = false
    var emphasizesPrimaryAction = false
    var usesLeadingTextAlignment = false
    var centersText: Bool { emphasizesPrimaryAction && !usesLeadingTextAlignment }
    var usesCompactLayout = false
    var openLink: ((URL) -> Void)?
    var compactMessageLines: [Text]?
    var checkbox: (label: Text, isOn: Binding<Bool>)?

    init(title: Text?, message: Text? = nil, dismissButton: Action, dismissesOnBackdrop: Bool = false) {
        self.title = title
        self.message = message
        self.actions = [dismissButton]
        self.dismissesOnBackdrop = dismissesOnBackdrop
    }

    init(title: Text?, message: Text? = nil, primaryButton: Action, secondaryButton: Action) {
        self.title = title
        self.message = message
        var primary = primaryButton
        primary.isProminent = primary.role != .cancel
        self.actions = [secondaryButton, primary]
        self.usesCompactLayout = true
        self.emphasizesPrimaryAction = true
    }

    init(title: Text?, message: Text?, actions: [Action]) {
        self.title = title
        self.message = message
        self.actions = actions
        self.usesCompactLayout = actions.count == 2
        self.emphasizesPrimaryAction = actions.count == 2
    }

    // Resolve emphasis by semantic role, never by array position: the two-button
    // initializer stores cancel first, while login supplies the primary first.
    var prominentActionIndex: Int? {
        // A single dismissal (including cancel-role “Done”) is the only primary action.
        if actions.count == 1 { return actions.startIndex }
        return actions.indices.first { actions[$0].isProminent && actions[$0].role != .cancel }
            ?? (emphasizesPrimaryAction
                ? actions.indices.first { actions[$0].role != .cancel } : nil)
    }
}

extension View {
    func lobsterAlert(isPresented: Binding<Bool>, content: @escaping () -> LobsterAlert) -> some View {
        background(LobsterAlertPresenter(alert: isPresented.wrappedValue ? content() : nil,
                                         dismiss: { isPresented.wrappedValue = false })
            .frame(width: 0, height: 0))
    }

    func lobsterAlert<Item: Identifiable>(item: Binding<Item?>, abovePresentedSheet: Bool = false, content: @escaping (Item) -> LobsterAlert) -> some View {
        background(LobsterAlertPresenter(alert: item.wrappedValue.map(content), abovePresentedSheet: abovePresentedSheet,
                                         dismiss: { item.wrappedValue = nil })
            .frame(width: 0, height: 0))
    }

    /// System sheets/popovers keep their native gestures and system dimming,
    /// while app-owned content uses the same opaque foreground token.
    @ViewBuilder func lobsterPresentationSurface() -> some View {
        if #available(iOS 16.4, *) {
            self.background(LobsterTheme.Colors.modalSurface.ignoresSafeArea())
                .presentationBackground(LobsterTheme.Colors.modalSurface)
        } else {
            self.background(LobsterTheme.Colors.modalSurface.ignoresSafeArea())
        }
    }

    func lobsterModalSurface(cornerRadius: CGFloat = 24) -> some View {
        background(LobsterTheme.Colors.modalSurface)
            .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                .strokeBorder(LobsterTheme.Colors.modalBorder, lineWidth: 0.5)
                .allowsHitTesting(false))
            .shadow(color: LobsterTheme.Colors.modalShadow.opacity(0.65), radius: 22, y: 10)
    }
}

/// Floating composer surface with crisp hairline border and light neutral elevation.
struct ComposerSurface: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let isFocused: Bool
    let radius: CGFloat
    var fill: Color = LobsterTheme.Colors.elevatedSurface

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        content
            .clipShape(shape)
            .background {
                shape.fill(fill)
                    .shadow(color: isFocused ? LobsterTheme.Colors.composerFocusGlow : LobsterTheme.Colors.composerShadow,
                            radius: isFocused ? 10 : 8, y: isFocused ? 3 : 2)
                    .animation(reduceMotion ? nil : LobsterTheme.Motion.snappy, value: isFocused)
                    .allowsHitTesting(false)
            }
            .overlay {
                shape.strokeBorder(isFocused ? LobsterTheme.Colors.composerFocusedBorder
                                             : LobsterTheme.Colors.composerBorder, lineWidth: 0.75)
                    .animation(reduceMotion ? nil : LobsterTheme.Motion.snappy, value: isFocused)
                    .allowsHitTesting(false)
            }
    }
}

/// Elevated inner input card nested inside a gray-wrapped composer context header.
struct ComposerNestedCardSurface: ViewModifier {
    let radius: CGFloat
    var isActive = true

    @ViewBuilder
    func body(content: Content) -> some View {
        if isActive {
            let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
            content
                .background(shape.fill(LobsterTheme.Colors.elevatedSurface))
                .clipShape(shape)
                .overlay {
                    shape.strokeBorder(LobsterTheme.Colors.composerContextInnerBorder, lineWidth: 0.75)
                        .mask {
                            Color.clear.overlay(alignment: .top) {
                                LinearGradient(
                                    stops: [
                                        .init(color: .black, location: 0),
                                        .init(color: .black, location: 0.65),
                                        .init(color: .clear, location: 1)
                                    ],
                                    startPoint: .top,
                                    endPoint: .bottom
                                )
                                .frame(height: radius * 1.4)
                            }
                        }
                        .allowsHitTesting(false)
                }
        } else {
            content
        }
    }
}

private struct LobsterAlertView: View {
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.openURL) private var inheritedOpenURL
    @Environment(\.lobsterDuoEnabled) private var duo
    @State private var contentHeight: CGFloat = 0
    let alert: LobsterAlert
    var headerImage: Image?
    let select: (LobsterAlert.Action) -> Void

    var body: some View {
        GeometryReader { geometry in
            let region = LobsterDuoLayout.focusedRegion(in: geometry, enabled: duo)
            ZStack {
                LobsterTheme.Colors.overlay.ignoresSafeArea()
                    .onTapGesture {
                        if alert.dismissesOnBackdrop, let action = alert.actions.first { select(action) }
                    }
                    .accessibilityHidden(true)
                ScrollView {
                    VStack(alignment: .leading, spacing: alert.usesCompactLayout ? 16 : 20) {
                        if let image = headerImage {
                            image.resizable().scaledToFit()
                                .frame(width: 64, height: 64)
                                .frame(maxWidth: .infinity)
                                .accessibilityHidden(true)
                        }
                        if let title = alert.title {
                            title.lobsterFont(alert.usesCompactLayout ? .navigationTitle : .sectionTitle)
                                .foregroundColor(LobsterTheme.Colors.titleText)
                                .frame(maxWidth: .infinity, alignment: alert.centersText ? .center : .leading)
                                .accessibilityAddTraits(.isHeader)
                        }
                        if let message = alert.message {
                            messageContent(message)
                                .frame(maxWidth: .infinity, alignment: alert.centersText ? .center : .leading)
                                .tint(LobsterTheme.Colors.catalogAccent)
                                .foregroundColor(alert.usesCompactLayout ? LobsterTheme.Colors.secondaryText : LobsterTheme.Colors.primaryText)
                                .fixedSize(horizontal: false, vertical: true)
                                .multilineTextAlignment(alert.centersText ? .center : .leading)
                                .environment(\.openURL, OpenURLAction { url in
                                    if let openLink = alert.openLink { openLink(url) }
                                    else { inheritedOpenURL(url) }
                                    return .handled
                                })
                        }
                        if let checkbox = alert.checkbox {
                            Button { checkbox.isOn.wrappedValue.toggle() } label: {
                                HStack(spacing: 8) {
                                    Image(systemName: checkbox.isOn.wrappedValue ? "checkmark.square.fill" : "square")
                                    checkbox.label.lobsterFont(.secondaryBody)
                                }
                                .foregroundColor(LobsterTheme.Colors.primaryText)
                                .frame(minHeight: 44)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityRepresentation {
                                Toggle(isOn: checkbox.isOn) { checkbox.label }
                            }
                        }
                        if alert.usesCompactLayout && alert.actions.count <= 2 && !sizeCategory.isAccessibilityCategory && region.width >= 350 {
                            HStack(spacing: 12) { actionButtons }
                                .padding(.top, 8)
                        } else {
                            VStack(spacing: 10) { actionButtons }
                        }
                    }
                    .padding(24)
                    .background(GeometryReader { contentGeometry in
                        Color.clear
                            .onAppear { contentHeight = contentGeometry.size.height }
                            .onChange(of: contentGeometry.size.height) { contentHeight = $0 }
                    })
                }
                .frame(height: min(contentHeight > 0 ? contentHeight : region.height - 32,
                                   max(0, region.height - 32)))
                .frame(width: max(0, min(alert.usesCompactLayout ? 340 : 400, region.width - 48)))
                .lobsterModalSurface()
                .position(x: region.midX, y: region.midY)
                .accessibilityIdentifier("lobster.alert")
                .accessibilityAddTraits(.isModal)
                .accessibilityAction(.escape) {
                    if let cancel = alert.actions.first(where: { $0.role == .cancel }) {
                        select(cancel)
                    } else if alert.actions.count == 1, let only = alert.actions.first {
                        select(only)
                    }
                }
            }
            .frame(width: geometry.size.width, height: geometry.size.height)
        }
    }
    private var actionIndices: [Int] {
        let indices = Array(alert.actions.indices)
        guard alert.usesCompactLayout else { return indices }
        return indices.filter { alert.actions[$0].role == .cancel }
            + indices.filter { alert.actions[$0].role != .cancel }
    }

    private var actionButtons: some View {
        ForEach(actionIndices, id: \.self) { index in
            let action = alert.actions[index]
            let emphasized = alert.prominentActionIndex == index
            Button(role: action.role) { select(action) } label: {
                action.title.lobsterFont(.buttonLabel)
                    .foregroundColor(emphasized ? LobsterTheme.Colors.primaryActionText : (action.role == .destructive
                        ? LobsterTheme.Colors.accountDeletionDanger
                        : LobsterTheme.Colors.primaryText))
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity, minHeight: alert.usesCompactLayout ? 40 : 48)
                    .padding(.horizontal, alert.usesCompactLayout ? 8 : 12)
                    .padding(.vertical, 4)
                    .background(emphasized ? LobsterTheme.Colors.primaryActionSurface : LobsterTheme.Colors.modalButtonSurface)
                    .clipShape(RoundedRectangle(cornerRadius: alert.usesCompactLayout ? 12 : 14))
            }
            .buttonStyle(LobsterAlertButtonStyle())
        }
    }

    @ViewBuilder private func messageContent(_ message: Text) -> some View {
        if let lines = alert.compactMessageLines {
            if #available(iOS 16.0, *) {
                // Prefer one complete line; narrow fold panels and larger text
                // fall back to semantic groups instead of an orphaned last word.
                ViewThatFits(in: .horizontal) {
                    message.fixedSize(horizontal: true, vertical: true)
                    VStack(spacing: 4) {
                        ForEach(lines.indices, id: \.self) { lines[$0] }
                    }
                }
                .lobsterFont(size: 13)
            } else {
                // iOS 15 has no ViewThatFits; keep semantic groups readable
                // on the smallest supported screens as well.
                VStack(spacing: 4) {
                    ForEach(lines.indices, id: \.self) { lines[$0] }
                }
                .lobsterFont(size: 13)
            }
        } else if alert.usesCompactLayout {
            message.lobsterFont(size: 13)
        } else {
            message.lobsterFont(.body)
        }
    }

}

extension LobsterAlert {
    /// A non-urgent prompt stays behind system sheets, including during their dismissal.
    func inlineView(headerImage: Image, dismiss: @escaping () -> Void) -> some View {
        LobsterAlertView(alert: self, headerImage: headerImage) { action in
            dismiss()
            action.perform()
        }
    }
}

private struct LobsterAlertButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.65 : 1)
    }
}

final class LobsterAlertController: UIHostingController<AnyView> {
    // Keep the design-system renderer usable by standalone UIKit hosts and UI harnesses.
    private static let log = OSLog(subsystem: Bundle.main.bundleIdentifier ?? "com.example.lobsterai", category: "Renderer")
    private var finished = false
    var onDismiss: () -> Void = {}

    init(alert: LobsterAlert) {
        super.init(rootView: AnyView(EmptyView()))
        modalPresentationStyle = .overFullScreen
        view.backgroundColor = .clear
        view.accessibilityViewIsModal = true
        update(alert: alert)
    }

    @MainActor required dynamic init?(coder aDecoder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        os_log("Modal appeared; dark=%{public}@", log: Self.log, type: .debug,
               traitCollection.userInterfaceStyle == .dark ? "true" : "false")
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        os_log("Modal disappeared; action_selected=%{public}@", log: Self.log, type: .debug, finished ? "true" : "false")
    }

    deinit { os_log("Modal controller released", log: Self.log, type: .debug) }

    func update(alert: LobsterAlert, sizeCategory: ContentSizeCategory? = nil) {
        let content = LobsterAlertView(alert: alert) { [weak self] action in
            guard let self = self, !self.finished else { return }
            self.finished = true
            os_log("Modal action selected; role=%{public}@", log: Self.log, type: .debug,
                   action.role == .cancel ? "cancel" : (action.role == .destructive ? "destructive" : "default"))
            // Finish dismissal before callbacks can present another confirmation,
            // retry authentication, navigate away, or launch subscription management.
            self.dismiss(animated: false) {
                self.onDismiss()
                action.perform()
            }
        }
        if let sizeCategory = sizeCategory {
            rootView = AnyView(content.environment(\.sizeCategory, sizeCategory).lobsterDuoLayoutScope())
        } else {
            rootView = AnyView(content.lobsterDuoLayoutScope())
        }
    }
}

private struct LobsterAlertPresenter: UIViewControllerRepresentable {
    let alert: LobsterAlert?
    var abovePresentedSheet = false
    let dismiss: () -> Void

    func makeUIViewController(context: Context) -> Presenter { Presenter() }

    func updateUIViewController(_ presenter: Presenter, context: Context) {
        let sizeCategory = context.environment.sizeCategory
        let colorScheme = context.environment.colorScheme
        presenter.updateAlert = { [weak presenter] in
            guard let presenter = presenter else { return }
            guard let alert = alert else {
                if let controller = presenter.alertController {
                    presenter.alertController = nil
                    controller.dismiss(animated: false)
                }
                return
            }
            if let controller = presenter.alertController {
                controller.overrideUserInterfaceStyle = colorScheme == .dark ? .dark : .light
                controller.update(alert: alert, sizeCategory: sizeCategory)
            } else if presenter.viewIfLoaded?.window != nil, presenter.presentedViewController == nil {
                var host: UIViewController = presenter
                if abovePresentedSheet, let root = presenter.view.window?.rootViewController {
                    host = root
                    while let sheet = host.presentedViewController { host = sheet }
                    if (host.isBeingPresented || host.isBeingDismissed), let transition = host.transitionCoordinator,
                       transition.animate(alongsideTransition: nil, completion: { [weak presenter] _ in
                           presenter?.scheduleAlertUpdate()
                       }) { return }
                }
                let controller = LobsterAlertController(alert: alert)
                controller.overrideUserInterfaceStyle = colorScheme == .dark ? .dark : .light
                controller.update(alert: alert, sizeCategory: sizeCategory)
                controller.onDismiss = { [weak presenter] in
                    presenter?.alertController = nil
                    dismiss()
                }
                presenter.alertController = controller
                presenter.view.window?.endEditing(true)
                host.present(controller, animated: false)
            }
        }
        // Ending text input can update the composer's bindings. Present the cloud
        // prompt after SwiftUI finishes its current view update.
        if abovePresentedSheet { presenter.scheduleAlertUpdate() }
        else { presenter.updateAlert?() }
    }

    static func dismantleUIViewController(_ presenter: Presenter, coordinator: ()) {
        presenter.updateAlert = nil
        presenter.alertController?.dismiss(animated: false)
        presenter.alertController = nil
    }

    final class Presenter: UIViewController {
        var alertController: LobsterAlertController?
        var updateAlert: (() -> Void)?
        private var updateScheduled = false
        func scheduleAlertUpdate() {
            guard !updateScheduled else { return }
            updateScheduled = true
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.updateScheduled = false
                self.updateAlert?()
            }
        }
        override func viewDidLoad() { super.viewDidLoad(); view.backgroundColor = .clear }
        override func viewDidAppear(_ animated: Bool) { super.viewDidAppear(animated); updateAlert?() }
    }
}

/// Retained pages keep their scroll state while offscreen. A stack can own the
/// initial insertion transition and hand interactive and subsequent moves here.
private struct LobsterRetainedPushModifier: ViewModifier {
    let isPresented: Bool
    let isInteractive: Bool
    let width: CGFloat
    let insertedWithTransition: Bool
    let dismissal: LobsterPageMotion.Dismissal
    let presentationProgress: Binding<CGFloat>?
    let requiresBackConfirmation: Bool
    let back: () -> Void
    let onDismiss: (() -> Void)?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var offset: CGFloat
    @State private var tracking = false
    @State private var completing = false
    @State private var returning = false
    @State private var completionToken = UUID()

    init(isPresented: Bool, isInteractive: Bool, width: CGFloat,
         insertedWithTransition: Bool, dismissal: LobsterPageMotion.Dismissal, presentationProgress: Binding<CGFloat>?,
         requiresBackConfirmation: Bool, back: @escaping () -> Void,
         onDismiss: (() -> Void)?) {
        self.isPresented = isPresented
        self.isInteractive = isInteractive
        self.width = width
        self.insertedWithTransition = insertedWithTransition
        self.dismissal = dismissal
        self.presentationProgress = presentationProgress
        self.requiresBackConfirmation = requiresBackConfirmation
        self.back = back
        self.onDismiss = onDismiss
        _offset = State(initialValue: insertedWithTransition && isPresented ? 0 : width)
    }

    func body(content: Content) -> some View {
        content
            .overlay(alignment: .leading) {
                VStack(spacing: 0) {
                    Color.clear.frame(height: 56).allowsHitTesting(false)
                    Color.clear.contentShape(Rectangle()).gesture(drag)
                }
                .frame(width: 28).frame(maxHeight: .infinity)
                .allowsHitTesting(isPresented && isInteractive && !completing)
                .accessibilityHidden(true)
            }
            .allowsHitTesting(!completing)
            .modifier(LobsterBackPageModifier(translation: offset, decorated: returning, shadesBackdrop: dismissal == .stack))
            .onAppear {
                // A newly pushed stack entry already moves in its insertion transaction.
                guard !insertedWithTransition else { return }
                DispatchQueue.main.async { move(to: isPresented ? 0 : width) }
            }
            .onChange(of: isPresented) { presented in
                returning = !presented
                completionToken = UUID()
                tracking = false
                completing = false
                if !presented, let onDismiss = onDismiss {
                    let token = completionToken
                    move(to: width) {
                        guard completionToken == token else { return }
                        onDismiss()
                    }
                } else {
                    move(to: presented ? 0 : width)
                }
            }
            .onChange(of: isInteractive) { interactive in
                if !interactive && (tracking || completing) {
                    completionToken = UUID()
                    tracking = false
                    completing = false
                    move(to: isPresented ? 0 : width)
                }
            }
            .onChange(of: width) { newWidth in
                completionToken = UUID()
                completing = false
                tracking = false
                var transaction = Transaction()
                transaction.disablesAnimations = true
                withTransaction(transaction) { setOffset(isPresented ? 0 : newWidth) }
                if !isPresented { onDismiss?() }
            }
            .onDisappear { completionToken = UUID() }
    }

    private func setOffset(_ value: CGFloat) {
        offset = value
        // The revealed page must track the drag, cancellation and completion in
        // the same transaction, rather than start another animation after back().
        presentationProgress?.wrappedValue = width > 0 ? 1 - min(1, max(0, value / width)) : 0
    }

    private func move(to value: CGFloat, completion: (() -> Void)? = nil) {
        let entering = value == 0
        let motion = entering ? LobsterPageMotion.entry : dismissal.animation
        let animation: Animation? = reduceMotion || offset == value ? nil : motion
        if let completion = completion, let animation = animation {
            if #available(iOS 17.0, *) {
                withAnimation(animation, completionCriteria: .logicallyComplete) { setOffset(value) } completion: { completion() }
            } else {
                withAnimation(animation) { setOffset(value) }
                let duration = entering ? LobsterPageMotion.entryDuration : dismissal.duration
                DispatchQueue.main.asyncAfter(deadline: .now() + duration) { completion() }
            }
        } else {
            withAnimation(animation) { setOffset(value) }
            completion?()
        }
    }

    private var drag: some Gesture {
        DragGesture(minimumDistance: 10, coordinateSpace: .global)
            .onChanged { value in
                guard isPresented, isInteractive, !completing else { return }
                if !tracking {
                    guard value.translation.width > 0,
                          value.translation.width > abs(value.translation.height) * 1.25 else { return }
                    tracking = true
                    returning = true
                }
                setOffset(min(width, max(0, value.translation.width)))
            }
            .onEnded { value in
                guard tracking else { return }
                tracking = false
                guard isPresented, isInteractive else { return }
                guard offset > 90 || value.predictedEndTranslation.width > 180 else {
                    move(to: 0)
                    return
                }
                completing = true
                let token = UUID()
                completionToken = token
                // A guarded page settles back before asking to discard a draft.
                // Otherwise finish directly from the finger's current position.
                move(to: requiresBackConfirmation ? 0 : width) {
                    guard completionToken == token, isPresented, isInteractive else { return }
                    if requiresBackConfirmation { completing = false }
                    back()
                }
            }
    }
}

private struct LobsterEdgeSwipeBackModifier: ViewModifier {
    let isEnabled: Bool
    let preserveTranslationOnCommit: Bool
    let action: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var translation: CGFloat = 0
    @State private var isTracking = false
    @State private var committed = false

    func body(content: Content) -> some View {
        content
            .lobsterBackPage(translation: translation)
            // Own touches in the edge strip. A simultaneous gesture lets the
            // UIKit history list also select the row under the swipe on release.
            .overlay(alignment: .leading) {
                VStack(spacing: 0) {
                    Color.clear.frame(height: 56).allowsHitTesting(false)
                    Color.clear
                        .contentShape(Rectangle())
                        .gesture(backGesture)
                }
                .frame(width: 28)
                .frame(maxHeight: .infinity)
                .allowsHitTesting(isEnabled && !committed)
                .accessibilityHidden(true)
            }
            .onChange(of: isEnabled) { enabled in
                if !enabled {
                    isTracking = false
                    committed = false
                    translation = 0
                }
            }
    }

    private var backGesture: some Gesture {
        DragGesture(minimumDistance: 10, coordinateSpace: .global)
            .onChanged { value in
                guard isEnabled, !committed else { return }
                if !isTracking {
                    guard value.translation.width > 0,
                          value.translation.width > abs(value.translation.height) * 1.25 else { return }
                    isTracking = true
                }
                translation = max(0, value.translation.width)
            }
            .onEnded { value in
                guard isTracking else { return }
                isTracking = false
                if isEnabled && (translation > 90 || value.predictedEndTranslation.width > 180) {
                    // The parent owns dismissal. Do not jump back to the origin
                    // before its slide-out transition begins.
                    if preserveTranslationOnCommit { committed = true }
                    else { translation = 0 }
                    action()
                } else {
                    withAnimation(reduceMotion ? nil : .spring(response: 0.3, dampingFraction: 0.85)) {
                        translation = 0
                    }
                }
            }
    }
}

// Shared by design-system components, including the Agent avatar palette.
extension Color {
    init(dynamicLight lightHex: UInt, dark darkHex: UInt) {
        self.init(UIColor { traits in
            UIColor(hex: traits.userInterfaceStyle == .dark ? darkHex : lightHex)
        })
    }
}

private extension UIColor {
    convenience init(hex: UInt) {
        self.init(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: 1
        )
    }
}

/// Informational state, not a separate touch target. No animation or layout scaling.
struct RemoteCompletedUnreadDot: View {
    var size: CGFloat = 7
    var body: some View {
        Circle()
            .fill(LobsterTheme.Colors.completedUnread)
            .frame(width: size, height: size)
            .fixedSize()
            .accessibilityLabel(Text(L10n.text("remote.session.completed_unread")))
    }
}

/// Compact semantic error micro-badge (crisp white exclamation mark in a red circle)
/// for unread failed/interrupted tasks and Agent alerts.
struct LobsterStatusErrorBadge: View {
    var size: CGFloat = 13
    var accessibilityText: String? = nil

    var body: some View {
        Image(systemName: "exclamationmark")
            .font(.system(size: max(6.5, size * 0.54), weight: .heavy))
            .foregroundColor(.white)
            .frame(width: size, height: size)
            .background(Circle().fill(LobsterTheme.Colors.sidebarStatusError))
            .fixedSize()
            .accessibilityLabel(Text(accessibilityText ?? L10n.source("执行失败")))
    }
}

/// Checks the active input in this window, so a stale keyboard-frame notification
/// after rotation cannot reserve space after editing has ended.
extension UIView {
    var lobsterContainsFirstResponder: Bool {
        isFirstResponder || subviews.contains { $0.lobsterContainsFirstResponder }
    }
}


/// Shared page chrome. Extend only the background into the status bar, never controls.
struct LobsterNavigationGlass: View {
    var fadesBottom = true
    var obscuresContent = false
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    var body: some View {
        Group {
            if reduceTransparency {
                LobsterTheme.Colors.surface
            } else if obscuresContent {
                Rectangle().fill(.regularMaterial)
                    .overlay(LobsterTheme.Colors.surface.opacity(0.90))
                    .mask(LinearGradient(stops: [
                        .init(color: .black, location: 0),
                        .init(color: .black, location: 0.86),
                        .init(color: .clear, location: 1)
                    ], startPoint: .top, endPoint: .bottom))
            } else if !fadesBottom {
                Rectangle().fill(.ultraThinMaterial)
            } else {
                Rectangle().fill(.ultraThinMaterial)
                    .mask(LinearGradient(stops: [
                        .init(color: .black, location: 0),
                        .init(color: .black, location: 0.45),
                        .init(color: .black.opacity(0.75), location: 0.7),
                        .init(color: .clear, location: 1)
                    ], startPoint: .top, endPoint: .bottom))
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

private struct LobsterNavigationGlassModifier: ViewModifier {
    var fadesBottom: Bool
    var obscuresContent: Bool
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    func body(content: Content) -> some View {
        content.background(
            LobsterNavigationGlass(fadesBottom: fadesBottom, obscuresContent: obscuresContent)
                .padding(.bottom, reduceTransparency || !fadesBottom ? 0 : (obscuresContent ? -10 : -24))
                .ignoresSafeArea(edges: .top)
        )
    }
}

extension View {
    func lobsterNavigationGlass(fadesBottom: Bool = true, obscuresContent: Bool = false) -> some View {
        modifier(LobsterNavigationGlassModifier(fadesBottom: fadesBottom, obscuresContent: obscuresContent))
    }
}

private struct LobsterTopBar<Bar: View>: ViewModifier {
    var fadesBottom: Bool
    var obscuresContent: Bool
    var solidBackground: Bool
    @ViewBuilder var bar: () -> Bar

    func body(content: Content) -> some View {
        if #available(iOS 26, *), !solidBackground {
            content
                .safeAreaBar(edge: .top, spacing: 0, content: bar)
                .scrollEdgeEffectStyle(.soft, for: .top)
        } else {
            content.safeAreaInset(edge: .top, spacing: 0) {
                if solidBackground {
                    bar().background(LobsterTheme.Colors.surface)
                } else {
                    bar().lobsterNavigationGlass(fadesBottom: fadesBottom, obscuresContent: obscuresContent)
                }
            }
        }
    }
}

extension View {
    func lobsterTopBar<Bar: View>(fadesBottom: Bool = true, obscuresContent: Bool = false,
                                  solidBackground: Bool = false, @ViewBuilder content: @escaping () -> Bar) -> some View {
        modifier(LobsterTopBar(fadesBottom: fadesBottom, obscuresContent: obscuresContent,
                               solidBackground: solidBackground, bar: content))
    }
}

// MARK: - Design System 2.0 Micro-interaction Primitives

/// Subtle breathing status dot used for active Agents, online devices, and live execution.
struct LobsterBreathingDot: View {
    var color: Color = LobsterTheme.Colors.statusOnline
    var size: CGFloat = 8
    var isPulsing = true
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var expanded = false

    var body: some View {
        ZStack {
            if isPulsing && !reduceMotion {
                Circle()
                    .fill(color.opacity(expanded ? 0 : 0.36))
                    .frame(width: size, height: size)
                    .scaleEffect(expanded ? 2.15 : 1)
            }
            Circle()
                .fill(color)
                .frame(width: size, height: size)
        }
        .frame(width: size, height: size)
        .onAppear {
            guard isPulsing && !reduceMotion else { return }
            withAnimation(.easeOut(duration: 1.5).repeatForever(autoreverses: false)) {
                expanded = true
            }
        }
        .onChange(of: isPulsing) { pulsing in
            if pulsing && !reduceMotion {
                expanded = false
                withAnimation(.easeOut(duration: 1.5).repeatForever(autoreverses: false)) {
                    expanded = true
                }
            } else {
                expanded = false
            }
        }
        .accessibilityHidden(true)
    }
}

/// Delicate monochrome ring spinner matching the desktop sidebar's `LoadingIcon`
/// (subtle 22% track + round-capped rotating arc in neutral secondary ink).
struct LobsterSidebarSpinner: View {
    var color: Color = LobsterTheme.Colors.secondaryText
    var size: CGFloat = 13
    var lineWidth: CGFloat = 1.5
    var isActive = true
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: !isActive || reduceMotion)) { context in
            let degrees = (isActive && !reduceMotion)
                ? (context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 0.9) / 0.9) * 360
                : 0
            ZStack {
                Circle()
                    .stroke(color.opacity(0.22), lineWidth: lineWidth)
                Circle()
                    .trim(from: 0, to: 0.25)
                    .stroke(color, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
                    .rotationEffect(.degrees(degrees - 90))
            }
        }
        .frame(width: size, height: size)
        .fixedSize()
        .accessibilityHidden(true)
    }
}

/// Desktop-aligned busy-state activity dot (`.activity-indicator-dot`):
/// a single crisp blue circle gently breathing in place (`opacity 0.35...0.90`,
/// `scale 0.80...1.0`, `1.8s` ease-in-out) with no expanding halo ring.
struct LobsterActivityDot: View {
    var color: Color = LobsterTheme.Colors.activityIndicatorDot
    var size: CGFloat = 8
    var isActive = true
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 24.0, paused: !isActive || reduceMotion)) { context in
            let metrics: (opacity: Double, scale: CGFloat) = {
                guard isActive && !reduceMotion else { return (0.7, 1.0) }
                let phase = context.date.timeIntervalSinceReferenceDate
                    .truncatingRemainder(dividingBy: 1.8) / 1.8
                let wave = 0.5 - 0.5 * cos(phase * .pi * 2)
                return (0.35 + 0.55 * wave, CGFloat(0.80 + 0.20 * wave))
            }()
            Circle()
                .fill(color)
                .frame(width: size, height: size)
                .scaleEffect(metrics.scale)
                .opacity(metrics.opacity)
        }
        .frame(width: size, height: size)
        .fixedSize()
        .accessibilityHidden(true)
    }
}

/// Quiet opacity-pulsing dot matching the desktop sidebar's `animate-pulse` status dot
/// without an expanding halo ring.
struct LobsterSubtlePulseDot: View {
    var color: Color = LobsterTheme.Colors.sidebarStatusAccent
    var size: CGFloat = 5
    var isPulsing = true
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 24.0, paused: !isPulsing || reduceMotion)) { context in
            let opacity: Double = {
                guard isPulsing && !reduceMotion else { return 1 }
                let phase = context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 2.0) / 2.0
                return 0.38 + 0.62 * (0.5 + 0.5 * cos(phase * .pi * 2))
            }()
            Circle()
                .fill(color.opacity(opacity))
                .frame(width: size, height: size)
        }
        .frame(width: size, height: size)
        .fixedSize()
        .accessibilityHidden(true)
    }
}

/// Desktop-aligned shimmer sweep (`.shimmer-text`) for thinking / executing status labels.
struct LobsterShimmerText: View {
    let text: String
    var font: LobsterTypography = .secondaryBody
    var baseColor: Color = LobsterTheme.Colors.activityShimmerBase
    var staticColor: Color = LobsterTheme.Colors.secondaryText
    var highlightColor: Color = LobsterTheme.Colors.primaryText
    var isActive = true
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let label = Text(verbatim: text)
            .lobsterFont(font)
            .lineLimit(1)
            .truncationMode(.tail)
        if isActive && !reduceMotion {
            TimelineView(.animation(minimumInterval: 1.0 / 30.0)) { context in
                let phase = context.date.timeIntervalSinceReferenceDate
                    .truncatingRemainder(dividingBy: 2.4) / 2.4
                let center = CGFloat(phase * 1.7 - 0.35)
                label
                    .foregroundColor(baseColor)
                    .overlay {
                        LinearGradient(
                            stops: [
                                .init(color: .clear, location: max(0, center - 0.18)),
                                .init(color: highlightColor, location: min(1, max(0, center))),
                                .init(color: .clear, location: min(1, center + 0.18))
                            ],
                            startPoint: UnitPoint(x: 0, y: 0.42),
                            endPoint: UnitPoint(x: 1, y: 0.58)
                        )
                        .mask(label)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                    }
            }
        } else {
            label.foregroundColor(staticColor)
        }
    }
}

/// Shared tactile press feedback for modern pill and card controls.
struct LobsterScalePressStyle: ButtonStyle {
    var scale: CGFloat = 0.97
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && !reduceMotion ? scale : 1)
            .opacity(configuration.isPressed ? 0.84 : 1)
            .animation(reduceMotion ? nil : LobsterTheme.Motion.snappy, value: configuration.isPressed)
    }
}
