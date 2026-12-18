import SwiftUI

struct ProfileFontSizeView: View {
    @Environment(\.lobsterDuoEnabled) private var duo
    @Environment(\.sizeCategory) private var sizeCategory
    @ObservedObject private var appearance = AppAppearanceStore.shared
    @Environment(\.appSystemSizeCategory) private var systemSize
    let close: () -> Void

    private let canvasBackground = Color(dynamicLight: 0xF5F6FA, dark: 0x0B0C10)

    init(close: @escaping () -> Void = {}) {
        self.close = close
    }

    var body: some View {
        GeometryReader { viewport in
            let split = LobsterDuoLayout.usesColumns(
                enabled: duo, width: viewport.size.width,
                largeText: sizeCategory.isAccessibilityCategory)
            ScrollView(showsIndicators: false) {
                LobsterAdaptiveColumns(split: split, spacing: 16) {
                    previewCard
                    controlsCard
                }
                .padding(.horizontal, 16)
                .padding(.top, 12)
                .padding(.bottom, 28)
                .frame(maxWidth: LobsterDuoLayout.formContentWidth(enabled: duo, split: split))
                .frame(maxWidth: .infinity)
            }
        }
        .foregroundColor(LobsterTheme.Colors.primaryText)
        .background(canvasBackground.edgesIgnoringSafeArea(.all))
    }

    private var previewCard: some View {
        let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)
        return VStack(alignment: .leading, spacing: 20) {
            HStack {
                Spacer(minLength: 28)
                Text(L10n.text("appearance.font.preview_prompt"))
                    .lobsterFont(.body)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 11)
                    .background(
                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .fill(LobsterTheme.Colors.userBubbleSurface)
                    )
            }
            Text(L10n.text("appearance.font.preview_body"))
                .lobsterFont(.body)
                .foregroundColor(LobsterTheme.Colors.primaryText)
                .lineSpacing(5.5)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 48)
        }
        .padding(18)
        .frame(maxWidth: .infinity, minHeight: 280, alignment: .topLeading)
        .background(LobsterTheme.Colors.elevatedSurface)
        .clipShape(shape)
        .overlay(
            shape.strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                .allowsHitTesting(false)
        )
        .environment(\.sizeCategory, appearance.contentSize(system: systemSize))
    }

    private var controlsCard: some View {
        let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)
        return VStack(alignment: .leading, spacing: 16) {
            Toggle(isOn: Binding(
                get: { appearance.followsSystemFont },
                set: { value in
                    if appearance.followsSystemFont != value {
                        LobsterHaptics.play(.selectionChanged)
                        appearance.saveFont(followsSystem: value, step: appearance.fontStep)
                    }
                }
            )) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(L10n.text("appearance.font.follow_system"))
                        .lobsterFont(size: 15, weight: .regular)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                    Text(L10n.text("appearance.font.follow_system_hint"))
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                }
            }
            .lobsterSwitch()
            .frame(minHeight: 44)
            .accessibilityLabel(Text(L10n.text("appearance.font.follow_system")))
            .accessibilityHint(Text(L10n.text("appearance.font.follow_system_hint")))

            Rectangle()
                .fill(LobsterTheme.Colors.separator)
                .frame(height: 0.5)

            VStack(spacing: 10) {
                Slider(
                    value: Binding(
                        get: { Double(appearance.fontStep) },
                        set: { value in
                            let newStep = Int(value.rounded())
                            if appearance.followsSystemFont || appearance.fontStep != newStep {
                                LobsterHaptics.play(.selectionChanged)
                                appearance.saveFont(followsSystem: false, step: newStep)
                            }
                        }
                    ),
                    in: 0...4,
                    step: 1,
                    onEditingChanged: { editing in
                        if editing && appearance.followsSystemFont {
                            LobsterHaptics.play(.selectionChanged)
                            appearance.saveFont(followsSystem: false, step: appearance.fontStep)
                        }
                    }
                )
                .tint(LobsterTheme.Colors.switchOn)
                .opacity(appearance.followsSystemFont ? 0.5 : 1)
                .accessibilityLabel(Text(L10n.text("profile.font_size.title")))
                .accessibilityValue(Text(sizeLabel))

                HStack(alignment: .firstTextBaseline, spacing: 0) {
                    Text(verbatim: "A")
                        .font(LobsterTypography.caption.font(at: LobsterTypography.caption.pointSize))
                        .fixedSize()
                        .frame(width: 0)
                    Spacer(minLength: 0)
                    Text(L10n.text("appearance.font.standard"))
                        .lobsterFont(.caption)
                        .fixedSize()
                        .frame(width: 0)
                    Spacer(minLength: 0)
                    Color.clear.frame(width: 0, height: 1)
                    Spacer(minLength: 0)
                    Color.clear.frame(width: 0, height: 1)
                    Spacer(minLength: 0)
                    Text(verbatim: "A")
                        .font(LobsterTypography.pageTitle.font(at: LobsterTypography.pageTitle.pointSize))
                        .fixedSize()
                        .frame(width: 0)
                }
                .padding(.horizontal, 14)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
            }
        }
        .padding(18)
        .background(LobsterTheme.Colors.elevatedSurface)
        .clipShape(shape)
        .overlay(
            shape.strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                .allowsHitTesting(false)
        )
    }

    private var sizeLabel: String {
        appearance.followsSystemFont ? L10n.text("appearance.font.follow_system") : "\(appearance.fontStep + 1) / 5"
    }
}
