import SwiftUI

@MainActor struct AppleRefundReviewView: View {
    @ObservedObject var model: AppleIAPCoordinator
    var trialPage = false
    var previewSelection: Binding<Bool?>?
    @State private var showingDetails = false

    var body: some View {
        let session = model.refundSession
        VStack(alignment: .leading, spacing: 6) {
            if let review = model.refundReview {
                let details = L10n.text("iap.refund.details")
                HStack(spacing: 0) {
                    checkbox(review, session: session)
                    Button { showingDetails = true } label: {
                        Text(L10n.text("iap.refund.details_inline", details))
                            .underline(trialPage)
                            .lobsterFont(size: trialPage ? 11.5 : LobsterTypography.caption.pointSize)
                            .lineLimit(1)
                            .foregroundColor(trialPage ? LobsterTheme.Colors.secondaryText : LobsterTheme.Colors.switchOn)
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .fixedSize(horizontal: true, vertical: false)
                    .accessibilityLabel(Text(details))
                    .accessibilityIdentifier("iap.refund.details")
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .dynamicTypeSize(...DynamicTypeSize.xxLarge)
                if previewSelection == nil && review.offsetsEnabled && review.cases.contains(where: { $0.hasPending && $0.authorized }) {
                    Text(L10n.text("iap.refund.checkout", String(review.capPercent) + "%"))
                        .lobsterFont(.caption).foregroundColor(LobsterTheme.Colors.secondaryText)
                }
            } else if let error = model.refundError {
                HStack {
                    Text(error).lobsterFont(.caption).foregroundColor(LobsterTheme.Colors.secondaryText)
                    Spacer()
                    Button(L10n.text("common.retry")) { Task { await model.updateRefund(session: session) } }
                        .lobsterFont(.secondaryBody).frame(minHeight: 44)
                }
            } else if model.updatingRefund {
                LobsterActivityIndicator().frame(maxWidth: .infinity, minHeight: 32)
            }
        }
        .sheet(isPresented: $showingDetails) {
            AppleRefundDetails(model: model, session: session, showCases: previewSelection == nil)
        }
    }

    private func checkbox(_ review: IAPRefundReview, session: Int) -> some View {
        let selected = previewSelection.map { $0.wrappedValue ?? review.checkoutConsentSelected } ?? model.checkoutRefundSelected
        return Button {
            LobsterHaptics.play(.selectionChanged)
            if let previewSelection {
                previewSelection.wrappedValue = !selected
            } else {
                Task { await model.setCheckoutRefundConsent(!selected, revision: review.consentRevision, session: session) }
            }
        } label: {
            HStack(spacing: 2) {
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 18, weight: .medium))
                    .foregroundColor(selected
                        ? (trialPage ? LobsterTheme.Colors.secondaryText : LobsterTheme.Colors.purchasePrimaryBorder)
                        : LobsterTheme.Colors.tertiaryText)
                    .frame(width: 40, height: 40)
                    .accessibilityHidden(true)
                Text(L10n.text("iap.refund.consent_short"))
                    .lobsterFont(size: trialPage ? 11.5 : LobsterTypography.caption.pointSize)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .lineLimit(trialPage ? nil : 2)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .allowsTightening(true)
                    .minimumScaleFactor(0.75)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.leading, -6)
        .disabled(model.updatingRefund || model.purchaseInProgress)
        .accessibilityLabel(Text(L10n.text("iap.refund.consent")))
        .accessibilityValue(Text(L10n.text(selected ? "iap.refund.selected" : "iap.refund.unselected")))
        .accessibilityIdentifier("iap.refund.consent")
    }
}

@MainActor private struct AppleRefundDetails: View {
    @ObservedObject var model: AppleIAPCoordinator
    let session: Int
    let showCases: Bool
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationView {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    card {
                        Text(L10n.text("iap.refund.privacy"))
                            .lobsterFont(.secondaryBody)
                            .foregroundColor(LobsterTheme.Colors.primaryText)
                    }
                    if showCases, session == model.refundSession, let review = model.refundReview {
                        ForEach(review.cases) { item in
                            card {
                                AppleRefundItem(model: model, item: item, session: session,
                                                cap: review.capPercent, enabled: review.offsetsEnabled)
                            }
                            .id(item.id + "-" + item.version)
                        }
                    } else if let error = model.refundError {
                        Text(error).lobsterFont(.caption).foregroundColor(LobsterTheme.Colors.secondaryText)
                        Button(L10n.text("common.retry")) { Task { await model.updateRefund(session: session) } }
                            .lobsterFont(.secondaryBody).frame(minHeight: 44)
                    }
                }
                .padding(16)
                .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
                .frame(maxWidth: .infinity)
            }
            .lobsterDuoLayoutScope()
            .background(LobsterTheme.Colors.modalSurface)
            .lobsterNavigationTitle(L10n.text("iap.refund.title"))
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(L10n.text("common.done")) { dismiss() }.lobsterFont(.buttonLabel)
                }
            }
        }
        .navigationViewStyle(.stack)
        .lobsterPresentationSurface()
    }

    private func card<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        content().frame(maxWidth: .infinity, alignment: .leading).padding(16)
            .background(LobsterTheme.Colors.elevatedSurface)
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
    }
}

@MainActor private struct AppleRefundItem: View {
    @ObservedObject var model: AppleIAPCoordinator
    let item: IAPRefundReview.Item
    let session: Int
    let cap: Int
    let enabled: Bool
    @State private var confirm = false
    @State private var appealing = false
    @State private var reason = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(L10n.text("iap.refund.order", IAPDisplay.date(item.purchaseAt) ?? "—"))
                .lobsterFont(.sectionTitle).accessibilityAddTraits(.isHeader)
            Text(item.appleOrderId).lobsterFont(.caption).textSelection(.enabled)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
            if item.state == "reversed" {
                Text(L10n.text("iap.refund.reversed"))
            } else if item.reviewState == "waived" {
                Text(L10n.text("iap.refund.waived"))
            } else {
                if let percent = item.refundPercentage {
                    Text(L10n.text("iap.refund.usage", IAPDisplay.credits(item.granted), IAPDisplay.credits(item.used),
                                   IAPDisplay.credits(NSDecimalNumber(value: percent).dividing(by: 1000).stringValue)))
                }
                Text(L10n.text("iap.refund.balance", IAPDisplay.credits(item.recovered), IAPDisplay.credits(item.pending)))
                    .lobsterFont(.body).monospacedDigit()
                if let end = item.restrictedUntil {
                    Text(L10n.text("iap.refund.restricted", IAPDisplay.date(end) ?? "—"))
                }
                if item.reviewState == "appealed" {
                    Text(L10n.text("iap.refund.appealed"))
                } else {
                    if item.reviewState == "cleared" { Text(L10n.text("iap.refund.cleared")) }
                    if item.hasPending {
                        Text(L10n.text(item.authorized ? "iap.refund.active" : "iap.refund.terms", String(cap) + "%"))
                            .lobsterFont(.caption).foregroundColor(LobsterTheme.Colors.secondaryText)
                    }
                    if item.canAppeal || item.hasPending { actions }
                }
            }
        }
        .foregroundColor(LobsterTheme.Colors.primaryText)
        .lobsterFont(.secondaryBody)
        .disabled(model.updatingRefund)
        .lobsterAlert(isPresented: $confirm) {
            LobsterAlert(title: Text(L10n.text("iap.refund.confirm_title", IAPDisplay.credits(item.pending))),
                         message: Text(L10n.text("iap.refund.terms", String(cap) + "%")),
                         primaryButton: .default(Text(L10n.text("iap.refund.authorize"))) { submit(.authorize) },
                         secondaryButton: .cancel())
        }
    }

    @ViewBuilder private var actions: some View {
        if appealing {
            TextField(L10n.text("iap.refund.reason"), text: $reason)
                .textFieldStyle(.roundedBorder)
            HStack {
                Button(L10n.text("common.cancel")) { appealing = false }
                Spacer()
                Button(L10n.text("iap.refund.submit")) { submit(.appeal, reason: reason) }
                    .disabled(reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || reason.utf16.count > 200)
            }
            .frame(minHeight: 44).foregroundColor(LobsterTheme.Colors.switchOn)
        } else {
            HStack {
                if item.hasPending && (enabled || item.authorized) {
                    Button(L10n.text(item.authorized ? "iap.refund.pause" : "iap.refund.authorize")) {
                        if item.authorized { submit(.pause) } else { confirm = true }
                    }
                }
                Spacer()
                if item.canAppeal {
                    Button(L10n.text("iap.refund.appeal")) { appealing = true }
                }
            }
            .frame(minHeight: 44).foregroundColor(LobsterTheme.Colors.switchOn)
        }
    }

    private func submit(_ action: IAPRefundChange.Action, reason: String? = nil) {
        let change = IAPRefundChange.adjust(item: item, action: action, reason: reason)
        Task { await model.updateRefund(change, session: session) }
    }
}
