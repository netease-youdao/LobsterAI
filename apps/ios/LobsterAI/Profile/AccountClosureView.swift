import SwiftUI

struct AccountClosureView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AccessibilityFocusState private var agreementFocused: Bool
    @StateObject private var model: AccountClosureModel
    @ObservedObject private var client: LoginClient
    @State private var hasLoaded = false
    @State private var firstConfirmation = false
    @State private var secondConfirmation = false
    let close: () -> Void
    let back: () -> Void

    init(client: LoginClient, close: @escaping () -> Void, back: @escaping () -> Void) {
        self.client = client
        self.close = close
        self.back = back
        _model = StateObject(wrappedValue: AccountClosureModel(client: client))
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView(showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 16) {
                        switch model.phase {
                        case .loading:
                            VStack(spacing: 8) {
                                LobsterActivityIndicator().accessibilityHidden(true)
                                Text(L10n.text("closure.loading")).lobsterFont(.secondaryBody)
                            }
                            .accessibilityElement(children: .combine)
                            .frame(maxWidth: .infinity).padding(.top, 40)
                        case .failed:
                            Text(model.message ?? L10n.text("closure.network_error"))
                        case .success:
                            statusHeader(icon: .checkCircleFilled, color: LobsterTheme.Colors.catalogSuccess,
                                         title: L10n.text("closure.success_title"),
                                         message: L10n.text("closure.success_message"))
                            if let error = client.errorMessage { errorLabel(error) }
                        case .blocked:
                            statusHeader(icon: .alertCircle, color: LobsterTheme.Colors.catalogWarning,
                                         title: L10n.text("closure.blocked_title"),
                                         message: L10n.text("closure.blocked_message"))
                            VStack(alignment: .leading, spacing: 20) {
                                if let key = model.lobsterEligibility?.reasonKey {
                                    reason(L10n.text("closure.lobster"), message: L10n.text(key))
                                    if model.sharedAccountBlocked { Divider() }
                                }
                                if model.sharedAccountBlocked {
                                reason(L10n.text("closure.dict"), message: L10n.text("closure.balance_reason"))
                                Divider()
                                reason(L10n.text("closure.trans"), message: L10n.text("closure.balance_reason"))
                                Divider()
                                reason(L10n.text("closure.course"), message: L10n.text("closure.course_reason"))
                                }
                            }.padding(18)
                                .background(LobsterTheme.Colors.elevatedSurface)
                                .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 18, style: .continuous)
                                        .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                                        .allowsHitTesting(false)
                                )
                        case .ready, .submitting:
                            Text(L10n.text("closure.risk_title")).lobsterFont(.sectionTitle).fixedSize(horizontal: false, vertical: true)
                                .accessibilityAddTraits(.isHeader).padding(.bottom, 4)
                            riskCard(L10n.text("closure.lobster"), icon: "LaunchLogo", rows: [
                                L10n.text("closure.lobster_benefits"),
                                L10n.text("closure.related_data")
                            ])
                            ForEach(Array(model.risks.enumerated()), id: \.offset) { _, risk in
                                riskCard(risk.name, remoteIcon: risk.iconURL, rows: risk.tips)
                            }
                            agreement.id("agreement")
                            Text(L10n.text("closure.notice"))
                                .lobsterFont(.secondaryBody).foregroundColor(LobsterTheme.Colors.secondaryText)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 12)
                    .padding(.bottom, 24)
                    .frame(maxWidth: LobsterTheme.Metrics.contentWidth, alignment: .leading)
                    .frame(maxWidth: .infinity)
                }
                .onChange(of: model.message) { _ in
                    if model.needsAgreement {
                        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) {
                            proxy.scrollTo("agreement", anchor: .center)
                        }
                        agreementFocused = true
                    }
                }
            }
            if model.phase == .ready || model.phase == .submitting {
                VStack(spacing: 0) {
                    Divider()
                    if let message = model.message, !model.needsAgreement {
                        errorLabel(message)
                            .padding(.horizontal, 20).padding(.top, 8)
                    }
                    Button {
                        if model.canConfirm() { firstConfirmation = true }
                    } label: {
                        HStack {
                            if model.phase == .submitting { LobsterActivityIndicator() }
                            Text(model.phase == .submitting ? L10n.text("closure.submitting") : L10n.text("closure.submit")).lobsterFont(.buttonLabel)
                        }.frame(maxWidth: .infinity, minHeight: 48)
                    }.buttonStyle(ClosureActionStyle(color: LobsterTheme.Colors.accountDeletionDanger))
                        .padding(.horizontal, 20).padding(.vertical, 12)
                        .disabled(model.phase == .submitting)
                }.frame(maxWidth: LobsterTheme.Metrics.contentWidth)
                    .frame(maxWidth: .infinity)
            } else if model.phase == .blocked || model.phase == .success {
                resultAction
            }
        }
        .foregroundColor(LobsterTheme.Colors.primaryText)
        .background(LobsterTheme.Colors.groupedCanvas)
        .onAppear {
            client.isAccountClosurePresented = true
            if !hasLoaded { hasLoaded = true; model.load() }
        }
        .onDisappear { client.isAccountClosurePresented = false }
        .onChange(of: model.phase) { phase in
            if phase == .failed {
                DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
                    if model.phase == .failed && client.isAccountClosurePresented { back() }
                }
            }
        }
        .lobsterAlert(isPresented: $firstConfirmation) {
            LobsterAlert(title: Text(L10n.text("closure.confirm_title")),
                message: Text(L10n.text("closure.confirm_message")),
                primaryButton: .destructive(Text(L10n.text("closure.continue"))) { secondConfirmation = true },
                secondaryButton: .cancel())
        }
        .overlay {
            Color.clear.frame(width: 0, height: 0)
                .lobsterAlert(isPresented: $secondConfirmation) {
                    LobsterAlert(title: Text(L10n.text("closure.confirm_final_title")),
                        message: Text(L10n.text("closure.confirm_final_message")),
                        primaryButton: .destructive(Text(L10n.text("closure.confirm_final"))) { model.submit() },
                        secondaryButton: .cancel())
                }
        }
    }

    private var agreement: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .center, spacing: 0) {
                Button {
                    model.accepted.toggle()
                    if model.needsAgreement { model.message = nil; model.needsAgreement = false }
                } label: {
                    ZStack {
                        RoundedRectangle(cornerRadius: 3)
                            .fill(model.accepted ? LobsterTheme.Colors.pickerSelectedSurface : LobsterTheme.Colors.elevatedSurface)
                        RoundedRectangle(cornerRadius: 3)
                            .stroke(model.accepted ? LobsterTheme.Colors.catalogAccent : LobsterTheme.Colors.secondaryText, lineWidth: 1)
                        if model.accepted {
                            LobsterIcon(.check, size: 13).foregroundColor(LobsterTheme.Colors.catalogAccent)
                        }
                    }.frame(width: 18, height: 18)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }.buttonStyle(ClosureAgreementStyle())
                    .accessibilityLabel(L10n.text("closure.accept"))
                    .accessibilityValue(model.accepted ? L10n.text("closure.selected") : L10n.text("closure.unselected"))
                    .accessibilityFocused($agreementFocused)
                Text(agreementText)
                    .lobsterFont(.secondaryBody)
                    .tint(LobsterTheme.Colors.catalogAccent)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .environment(\.openURL, OpenURLAction { url in
                        openDocument(url.absoluteString, title: L10n.text("closure.notice_title"), category: "closure_notice")
                        return .handled
                    })
            }
            if model.needsAgreement, let message = model.message { errorLabel(message) }
        }.disabled(model.phase == .submitting)
    }

    private var agreementText: AttributedString {
        var text = AttributedString(L10n.text("closure.accept"))
        if let range = text.range(of: L10n.text("closure.notice_title")) {
            text[range].link = URL(string: "https://c.youdao.com/dict/hardware/law/cancel_account.html")
            text[range].underlineStyle = .single
        }
        return text
    }

    private var resultAction: some View {
        VStack(spacing: 0) {
            Divider()
            Button {
                if model.phase == .blocked {
                    openDocument("https://shared.ydstatic.com/dict/market/cancel_dict_account/index.html", title: L10n.text("closure.manual_title"), category: "closure_manual")
                } else {
                    client.login { result in if case .success = result { close() } }
                }
            } label: {
                HStack {
                    if client.isLoginInProgress { LobsterActivityIndicator() }
                    Text(model.phase == .blocked ? L10n.text("closure.manual") :
                            (client.isLoginInProgress ? L10n.text("closure.login_progress") : L10n.text("closure.login")))
                        .lobsterFont(.cardTitle).fixedSize(horizontal: false, vertical: true)
                }.frame(maxWidth: .infinity, minHeight: 48)
            }.buttonStyle(ClosureActionStyle(color: LobsterTheme.Colors.catalogAccent,
                                             primary: model.phase == .blocked))
                .disabled(client.isLoginInProgress)
                .padding(.horizontal, 20).padding(.vertical, 12)
        }.frame(maxWidth: LobsterTheme.Metrics.contentWidth)
            .frame(maxWidth: .infinity)
    }

    private func statusHeader(icon: LobsterIconName, color: Color, title: String, message: String) -> some View {
        VStack(spacing: 14) {
            LobsterIcon(icon, size: 40).foregroundColor(color)
                .frame(width: 72, height: 72).background(color.opacity(0.1)).clipShape(Circle())
            Text(title).lobsterFont(.sectionTitle).accessibilityAddTraits(.isHeader)
            Text(message).lobsterFont(.body).foregroundColor(LobsterTheme.Colors.secondaryText)
        }.multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity).padding(.vertical, 24)
    }

    private func reason(_ title: String, message: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).lobsterFont(.cardTitle).accessibilityAddTraits(.isHeader)
            Text(message).lobsterFont(.secondaryBody).foregroundColor(LobsterTheme.Colors.secondaryText)
        }.fixedSize(horizontal: false, vertical: true)
    }

    private func errorLabel(_ message: String) -> some View {
        Text(message).lobsterFont(.secondaryBody).foregroundColor(LobsterTheme.Colors.accountDeletionDanger)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func riskCard(_ title: String, icon: String? = nil, remoteIcon: URL? = nil, rows: [String]) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            cardHeader(title, icon: icon, remoteIcon: remoteIcon)
            Divider()
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in warning(row) }
        }.padding(18).frame(maxWidth: .infinity, alignment: .leading)
            .background(LobsterTheme.Colors.elevatedSurface)
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                    .allowsHitTesting(false)
            )
    }

    private func cardHeader(_ title: String, icon: String?, remoteIcon: URL?) -> some View {
        HStack(spacing: 12) {
            if let icon {
                Image(icon).resizable().scaledToFit().frame(width: 24, height: 24).accessibilityHidden(true)
            } else if let remoteIcon {
                AsyncImage(url: remoteIcon) { phase in
                    if let image = phase.image {
                        image.resizable().scaledToFit()
                    } else {
                        Image(systemName: "square.grid.2x2").foregroundColor(LobsterTheme.Colors.secondaryText)
                    }
                }
                .frame(width: 24, height: 24)
                .accessibilityHidden(true)
            }
            Text(title).lobsterFont(.cardTitle).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
        }
    }

    private func warning(_ text: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Text("·").lobsterFont(.emphasis).foregroundColor(LobsterTheme.Colors.secondaryText).accessibilityHidden(true)
            Text(text).lobsterFont(.secondaryBody).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func openDocument(_ url: String, title: String, category: String) {
        AppAnalytics.record(.help, [.operation: "open_document", .page: "accountClosure", .category: category])
        LobsterLegalDocumentPresenter.shared.present(url: URL(string: url)!, title: title)
    }
}

private struct ClosureAgreementStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.65 : 1)
    }
}

private struct ClosureActionStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    let color: Color
    var primary = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .multilineTextAlignment(.center)
            .padding(.horizontal, 16).padding(.vertical, 4)
            .foregroundColor(primary ? LobsterTheme.Colors.primaryActionText : color)
            .background(primary ? LobsterTheme.Colors.primaryActionSurface : color.opacity(configuration.isPressed ? 0.16 : 0.08))
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(primary ? Color.clear : color.opacity(0.2), lineWidth: 1))
            .opacity(isEnabled ? (primary && configuration.isPressed ? 0.8 : 1) : 0.55)
    }
}
