import SwiftUI
#if LOBSTER_LOGIN_WELCOME_HEADER && canImport(LobsterNativeLogin) && !REMOTE_UNIT_TESTS
import LobsterNativeLogin
#endif

struct TeamLoginOverlay: View {
    let stage: TeamLogin.Stage
    let choose: (Int64?) -> Void
    let retry: () -> Void
    let signOut: () -> Void

    @Environment(\.lobsterDuoEnabled) private var duo
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @State private var contentHeight: CGFloat = 0

    var body: some View {
        let message = loadingMessage
        GeometryReader { geometry in
            let height = geometry.size.height
            let split = usesColumns(in: geometry.size)
            LobsterAdaptiveColumns(split: split, spacing: split ? 24 : 0) {
                welcome
                    .padding(.horizontal, 12)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .frame(height: split ? height : nil)
                    .accessibilityHidden(true)
                actions(panelHeight: split ? height - 50 : height * 0.54)
                    .frame(maxWidth: 500)
                    .frame(height: split ? height : nil)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 12)
        .background(backdrop.ignoresSafeArea())
        .allowsHitTesting(message == nil)
        .accessibilityHidden(message != nil)
        .overlay {
            if let message {
                LobsterLoadingOverlay(message: message, style: .compact)
                    .accessibilityIdentifier("login.workspaceProgress")
            }
        }
        .accessibilityAddTraits(.isModal)
    }

    private var loadingMessage: String? {
        switch stage {
        case .loading: return L10n.text("team.loading")
        case .entering: return L10n.text("team.entering")
        case .choosing, .failed: return nil
        }
    }

    private func usesColumns(in size: CGSize) -> Bool {
        if #available(iOS 16, *) {
            return duo || (size.width >= 680 && size.width > size.height)
        }
        return false
    }

    @ViewBuilder private var welcome: some View {
        #if LOBSTER_LOGIN_WELCOME_HEADER && canImport(LobsterNativeLogin) && !REMOTE_UNIT_TESTS
        LoginWelcomeHeader()
            .allowsHitTesting(false)
            .clipped()
        #else
        VStack(spacing: 14) {
            Image("LaunchLogo").resizable().scaledToFit().frame(width: 68, height: 68)
            Text("LobsterAI").lobsterFont(size: 23, weight: .bold)
            Text(L10n.text("login.method.subtitle")).lobsterFont(size: 13, weight: .medium)
        }
        .foregroundColor(LobsterTheme.Colors.titleText)
        .clipped()
        #endif
    }

    @ViewBuilder private var backdrop: some View {
        #if LOBSTER_LOGIN_WELCOME_HEADER && canImport(LobsterNativeLogin) && !REMOTE_UNIT_TESTS
        LoginWelcomeBackground().allowsHitTesting(false)
        #else
        LobsterTheme.Colors.groupedCanvas
        #endif
    }

    @ViewBuilder
    private func actions(panelHeight: CGFloat) -> some View {
        switch stage {
        case .loading:
            Color.clear.frame(height: max(0, panelHeight))
        case .failed:
            panel(title: L10n.text("team.failed")) {
                Button(L10n.text("common.retry"), action: retry)
                    .frame(minHeight: 44)
                Button(L10n.text("team.sign_out"), action: signOut)
                    .frame(minHeight: 44)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
            }
            .onAppear { contentHeight = 0 }
        case .choosing(let teams), .entering(let teams):
            let maxListHeight = max(88, panelHeight - 70)
            let estimatedHeight = CGFloat(teams.count + 1) * 64 + 42
            panel(title: L10n.text("team.choose")) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 8) {
                        ModelPickerGroupedCard { identity(nil) }
                        Text(L10n.text("team.enterprise_spaces"))
                            .lobsterFont(.emphasis)
                            .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                            .padding(.leading, 4)
                            .padding(.top, 8)
                            .accessibilityAddTraits(.isHeader)
                        ModelPickerGroupedCard {
                            ForEach(teams) { team in
                                if team.id != teams.first?.id {
                                    ModelPickerRowSeparator(leadingInset: 66)
                                }
                                identity(team)
                            }
                        }
                    }
                    .background(GeometryReader { content in
                        Color.clear
                            .onAppear { contentHeight = content.size.height }
                            .onChange(of: content.size.height) { contentHeight = $0 }
                    })
                }
                .frame(height: min(contentHeight > 0 ? contentHeight : estimatedHeight, maxListHeight))
                .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            }
        }
    }

    private func panel<Content: View>(title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(spacing: 0) {
            Text(title)
                .lobsterFont(.sectionTitle)
                .foregroundColor(LobsterTheme.Colors.titleText)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 4)
                .padding(.top, 20)
                .padding(.bottom, 16)
                .accessibilityAddTraits(.isHeader)
            content()
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 16)
        .background(panelBackground)
        .accessibilityIdentifier("login.identitySheet")
    }

    @ViewBuilder private var panelBackground: some View {
        let shape = RoundedRectangle(cornerRadius: 34, style: .continuous)
        let tint = Color(dynamicLight: 0x566077, dark: 0x758099).opacity(0.12)
        if reduceTransparency {
            shape.fill(Color(dynamicLight: 0xE6E8EE, dark: 0x242733))
        } else if #available(iOS 26, *) {
            Color.clear.glassEffect(.regular.tint(tint), in: shape)
        } else {
            shape.fill(.regularMaterial)
                .overlay(shape.fill(tint))
                .overlay(shape.strokeBorder(LobsterTheme.Colors.modalBorder, lineWidth: 0.5))
                .shadow(color: LobsterTheme.Colors.modalShadow.opacity(0.38), radius: 20, y: 6)
        }
    }

    private func identity(_ team: TeamIdentity?) -> some View {
        Button {
            LobsterHaptics.play(.selectionChanged)
            choose(team?.id)
        } label: {
            HStack(spacing: 12) {
                avatar(team)
                    .frame(width: 40, height: 40)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(team?.name ?? L10n.text("team.personal"))
                        .lobsterFont(.navigationTitle)
                        .foregroundColor(LobsterTheme.Colors.titleText)
                    if let team {
                        Text(team.roleTitle)
                            .lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                    }
                }
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(LobsterTheme.Colors.secondaryText.opacity(0.65))
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(ModelPickerFlatRowButtonStyle())
        .accessibilityIdentifier(team == nil ? "login.personal" : "login.team")
    }

    @ViewBuilder private func avatar(_ team: TeamIdentity?) -> some View {
        if let team {
            let colors = [
                Color(dynamicLight: 0x5053C6, dark: 0xB6B5FF),
                Color(dynamicLight: 0x2461BC, dark: 0x94BDFF),
                Color(dynamicLight: 0x08766E, dark: 0x72DCD2)
            ]
            let tint = colors[Int(team.id.magnitude % UInt64(colors.count))]
            let letters = team.name.prefix(2)
            let initials = letters.allSatisfy { $0.isASCII && $0.isUppercase } ? letters : letters.prefix(1)
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(LinearGradient(colors: [tint.opacity(0.09), tint.opacity(0.21)],
                                     startPoint: .topLeading, endPoint: .bottomTrailing))
                .overlay(Text(verbatim: String(initials)).lobsterFont(.navigationTitle)
                    .foregroundColor(tint).lineLimit(1).minimumScaleFactor(0.5))
        } else {
            let coral = Color(dynamicLight: 0xEA4F33, dark: 0xFF977F)
            Circle()
                .fill(LinearGradient(colors: [coral.opacity(0.1), coral.opacity(0.23)],
                                     startPoint: .top, endPoint: .bottom))
                .overlay(Image(systemName: "person.fill")
                    .font(.system(size: 19)).foregroundColor(coral))
        }
    }
}

#if LOBSTER_LOGIN_WELCOME_HEADER && canImport(LobsterNativeLogin) && !REMOTE_UNIT_TESTS
private struct LoginWelcomeBackground: UIViewRepresentable {
    func makeUIView(context: Context) -> UIView { LoginWelcomeHeaderView.makeBackground() }
    func updateUIView(_ view: UIView, context: Context) {}
}

private struct LoginWelcomeHeader: UIViewRepresentable {
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver

    func makeUIView(context: Context) -> LoginWelcomeHeaderView {
        LoginWelcomeHeaderView(ink: UIColor(LobsterTheme.Colors.titleText), localize: { L10n.text($0) })
    }

    func updateUIView(_ view: LoginWelcomeHeaderView, context: Context) {
        view.setPlaybackEnabled(phase == .active && !reduceMotion && !voiceOver)
    }

    static func dismantleUIView(_ view: LoginWelcomeHeaderView, coordinator: ()) {
        view.setPlaybackEnabled(false)
    }
}
#endif
