import SwiftUI

struct TeamLoginOverlay: View {
    let stage: TeamLogin.Stage
    let choose: (Int64?) -> Void
    let retry: () -> Void
    let cancel: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var contentHeight: CGFloat = 0
    @State private var appeared = false

    var body: some View {
        GeometryReader { geometry in
            ZStack(alignment: .bottom) {
                LobsterTheme.Colors.overlay.ignoresSafeArea()
                switch stage {
                case .loading:
                    ProgressView()
                        .padding(24)
                        .background(LobsterTheme.Colors.surface, in: RoundedRectangle(cornerRadius: 18))
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .accessibilityLabel(Text(L10n.text("team.loading")))
                case .failed:
                    panel {
                        Text(L10n.text("team.failed"))
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .multilineTextAlignment(.center)
                        Button(L10n.text("common.retry"), action: retry)
                            .frame(minHeight: 44)
                    }
                case .choosing(let teams):
                    panel {
                        ScrollView {
                            VStack(spacing: 9) {
                                identity(nil, tint: LobsterTheme.Colors.secondaryText)
                                ForEach(teams) { team in
                                    identity(team, tint: [.blue, .teal, .indigo][Int(team.id % 3)])
                                }
                            }
                            .background(GeometryReader { content in
                                Color.clear
                                    .onAppear { contentHeight = content.size.height }
                                    .onChange(of: content.size.height) { contentHeight = $0 }
                            })
                        }
                        .frame(height: min(contentHeight > 0 ? contentHeight : CGFloat(teams.count + 1) * 77, geometry.size.height * 0.62))
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
        }
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape, cancel)
        .onAppear { withAnimation(reduceMotion ? nil : .easeOut(duration: 0.22)) { appeared = true } }
    }

    private func panel<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        VStack(spacing: 14) {
            HStack {
                Text(L10n.text("team.choose"))
                    .lobsterFont(size: 19, weight: .bold)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button(L10n.text("common.cancel"), action: cancel)
                    .lobsterFont(size: 15, weight: .medium)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .frame(minWidth: 44, minHeight: 44)
            }
            content()
        }
        .padding(20)
        .padding(.bottom, 20)
        .frame(maxWidth: 540)
        .background(RoundedRectangle(cornerRadius: 32, style: .continuous)
            .fill(LobsterTheme.Colors.surface).padding(.bottom, -36).ignoresSafeArea(edges: .bottom))
        .offset(y: appeared || reduceMotion ? 0 : 60)
        .accessibilityIdentifier("login.identitySheet")
    }

    private func identity(_ team: TeamIdentity?, tint: Color) -> some View {
        Button {
            LobsterHaptics.play(.selectionChanged)
            choose(team?.id)
        } label: {
            HStack(spacing: 12) {
                Image(systemName: team == nil ? "person" : "building.2")
                    .font(.system(size: 20, weight: .medium))
                    .foregroundColor(tint)
                    .frame(width: 40, height: 40)
                    .background(LobsterTheme.Colors.surface, in: RoundedRectangle(cornerRadius: 12))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(team?.name ?? L10n.text("team.personal"))
                        .lobsterFont(size: 16, weight: .semibold)
                        .foregroundColor(LobsterTheme.Colors.titleText)
                    if let team {
                        Text(team.roleTitle)
                            .lobsterFont(size: 13, weight: .regular)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                    }
                }
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .accessibilityHidden(true)
            }
            .padding(14)
            .background(LobsterTheme.Colors.secondarySurface, in: RoundedRectangle(cornerRadius: 18))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(team == nil ? "login.personal" : "login.team")
    }
}
