import SwiftUI

private enum BillingSheet: Identifiable {
    case apply([BillingOrder])
    case detail(BillingOrder)

    var id: String {
        switch self {
        case .apply(let orders): return "apply:" + orders.map(\.id).joined(separator: ",")
        case .detail(let order): return "detail:" + order.id
        }
    }
}

struct BillingView: View {
    let service: BillingServing
    @ObservedObject var purchases: AppleIAPCoordinator
    let signIn: () async throws -> Void
    @State private var restoreFeedback: IAPPurchaseFeedback?
    @State private var orders: [BillingOrder]?
    @State private var failure: String?
    @State private var needsLogin = false
    @State private var loading = false
    @State private var selecting = false
    @State private var selected: Set<String> = []
    @State private var sheet: BillingSheet?
    @State private var refreshOnDismiss = false
    @State private var submitted = false
    @Environment(\.sizeCategory) private var sizeCategory

    private var eligible: [BillingOrder] { orders?.filter(\.canApply) ?? [] }
    private var selectedOrders: [BillingOrder] { eligible.filter { selected.contains($0.id) } }

    var body: some View {
        ScrollView(showsIndicators: false) {
            LazyVStack(alignment: .leading, spacing: 14) {
                if let orders, !orders.isEmpty { summary(orders) }
                // Apple subscriptions can exist even when there are no invoiceable orders.
                if !selecting { restorePurchasesRow }
                if let failure {
                    Text(failure).lobsterFont(.secondaryBody)
                    Button(L10n.text(needsLogin ? "usage.login" : "common.retry")) { Task { await reload(signInFirst: needsLogin) } }
                        .disabled(loading)
                        .frame(minHeight: 44)
                } else if let orders {
                    if orders.isEmpty {
                        VStack(spacing: 12) {
                            Image(systemName: "doc.text")
                                .font(.system(size: 28, weight: .regular))
                                .foregroundColor(LobsterTheme.Colors.tertiaryText)
                                .accessibilityHidden(true)
                            Text(L10n.text("billing.empty"))
                                .lobsterFont(size: 15, weight: .regular)
                                .foregroundColor(LobsterTheme.Colors.secondaryText)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 44)
                        .background(LobsterTheme.Colors.elevatedSurface)
                        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 18, style: .continuous)
                                .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                                .allowsHitTesting(false)
                        )
                    } else {
                        sectionHeader
                        ForEach(orders) { order in orderRow(order) }
                    }
                    appleBillingHelp
                } else {
                    LobsterActivityIndicator().frame(maxWidth: .infinity).padding(.top, 48)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 28)
            .frame(maxWidth: 660)
            .frame(maxWidth: .infinity)
        }
        .background(LobsterTheme.Colors.groupedCanvas)
        .foregroundColor(LobsterTheme.Colors.primaryText)
        .tint(LobsterTheme.Colors.primaryActionSurface)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if submitted {
                HStack(alignment: .center, spacing: 12) {
                    LobsterIcon(.checkCircleFilled, size: 22)
                        .foregroundColor(LobsterTheme.Colors.shareSuccess).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(L10n.text("billing.submitted")).lobsterFont(.emphasis)
                        Text(L10n.text("billing.delivery")).lobsterFont(.caption)
                    }
                    Spacer()
                    Button(L10n.text("common.done")) { submitted = false }
                        .frame(minWidth: 44, minHeight: 44)
                }.padding(.horizontal, 20).padding(.vertical, 8)
                    .frame(maxWidth: 660).frame(maxWidth: .infinity)
                    .background(LobsterTheme.Colors.elevatedSurface)
            } else if selecting {
                checkoutBar
            }
        }
        .task { await reload() }
        .refreshable { await reload() }
        .lobsterAlert(item: $restoreFeedback, abovePresentedSheet: true) { result in
            .restorePurchases(result, retry: restorePurchases)
        }
        .sheet(item: $sheet, onDismiss: {
            guard refreshOnDismiss else { return }
            refreshOnDismiss = false
            Task { await reload() }
        }) { destination in
            Group {
                switch destination {
                case .apply(let items):
                    InvoiceFormSheet(orders: items, service: service, onNeedsBillRefresh: {
                        refreshOnDismiss = true
                    }, onSuccess: {
                        finishForm(submitted: true)
                    }, onConflict: { finishForm(submitted: false) })
                case .detail(let order):
                    InvoiceDetailSheet(order: order, service: service)
                        .onAppear { refreshOnDismiss = true }
                }
            }
            .environment(\.sizeCategory, sizeCategory)
        }
    }

    private var restorePurchasesRow: some View {
        let restoring = purchases.restoreInProgress
        return Button(action: restorePurchases) {
            HStack(spacing: 12) {
                Group {
                    if restoring {
                        LobsterActivityIndicator(color: .label)
                    } else {
                        Image(systemName: "arrow.clockwise").font(.system(size: 18, weight: .medium))
                    }
                }
                .frame(width: 22, height: 22)
                .accessibilityHidden(true)
                Text(L10n.text(restoring ? "iap.restore.loading" : "iap.restore"))
                    .lobsterFont(.body)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .foregroundColor(LobsterTheme.Colors.primaryText)
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: 54)
            .background(LobsterTheme.Colors.elevatedSurface, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(LobsterScalePressStyle())
        .disabled(purchases.busy || needsLogin)
        .accessibilityIdentifier("billing.restorePurchases")
    }

    private func restorePurchases() {
        guard !purchases.busy, !needsLogin else { return }
        IAPDiagnostics.record("renderer restore_tapped source=billing unresolved=\(purchases.hasUnresolvedPurchase)")
        purchases.restoreFromUserAction { restoreFeedback = $0 }
    }

    private var appleBillingHelp: some View {
        let iconSize: CGFloat = 18
        let iconSpacing: CGFloat = 8
        let phone = "400-666-8800"
        let history = billingLink(L10n.text("billing.appleHistory"), url: URL(string: "https://reportaproblem.apple.com/")!)
        let support = billingLink(L10n.text("billing.appleSupport"), url: URL(string: "https://support.apple.com/zh-cn/contact")!)
        return VStack(alignment: .leading, spacing: 12) {
            Divider()
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .center, spacing: iconSpacing) {
                    LobsterIcon(.infoCircle, size: iconSize).accessibilityHidden(true)
                    Text(L10n.text("billing.helpTitle")).lobsterFont(.emphasis)
                        .accessibilityAddTraits(.isHeader)
                }
                VStack(alignment: .leading, spacing: 0) {
                    Text(L10n.text("billing.scope")).lobsterFont(.secondaryBody)
                        .fixedSize(horizontal: false, vertical: true)
                    if sizeCategory.isAccessibilityCategory {
                        history
                        support
                    } else {
                        HStack(alignment: .firstTextBaseline, spacing: 20) { history; support }
                    }
                    billingLink(
                        L10n.text("billing.applePhone", phone),
                        url: URL(string: "tel:" + phone)!,
                        alignment: .topLeading
                    )
                }
                .padding(.leading, iconSize + iconSpacing)
            }
        }
        .padding(.top, 8)
        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
    }

    private func billingLink(_ label: String, url: URL, alignment: Alignment = .center) -> some View {
        Link(destination: url) {
            Text(label).underline().lobsterFont(.secondaryBody)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .frame(minHeight: 44, alignment: alignment).contentShape(Rectangle())
        }
        .tint(LobsterTheme.Colors.catalogSecondaryText)
    }

    private func finishForm(submitted: Bool) {
        self.submitted = submitted
        refreshOnDismiss = true
        sheet = nil
        cancelSelection()
        orders = nil
    }

    private var checkoutBar: some View {
        let items = selectedOrders
        let total = BillingOrder.money(BillingOrder.invoiceAmount(for: items))
        let large = sizeCategory.isAccessibilityCategory
        let amount = VStack(alignment: .leading, spacing: 2) {
            Text(L10n.text("billing.selectedCount", items.count)).lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
            Text(total).lobsterFont(.sectionTitle).monospacedDigit()
                .foregroundColor(LobsterTheme.Colors.titleText)
        }.accessibilityElement(children: .combine)
        let next = Button {
            sheet = .apply(items)
        } label: {
            Text(L10n.text("billing.continue"))
        }
        .buttonStyle(InvoicePrimaryButton())
        .frame(maxWidth: large ? .infinity : 140)
        .disabled(items.isEmpty || loading)
        .accessibilityLabel(L10n.text("billing.checkout", items.count, total))
        .accessibilityIdentifier("billing.checkout")

        return Group {
            if large {
                VStack(alignment: .leading, spacing: 8) { amount; next }
            } else {
                HStack(spacing: 12) { amount; Spacer(minLength: 0); next }
            }
        }
        .padding(.horizontal, 20).padding(.vertical, 10)
        .frame(maxWidth: 660).frame(maxWidth: .infinity)
        .background(LobsterTheme.Colors.elevatedSurface)
        .overlay(alignment: .top) { Divider() }
    }

    private func summary(_ items: [BillingOrder]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L10n.text("billing.available")).lobsterFont(.secondaryBody)
                .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
            Text(BillingOrder.money(eligible.reduce(0) { $0 + $1.amount }))
                .lobsterFont(.displayTitle).monospacedDigit().foregroundColor(LobsterTheme.Colors.titleText)
            Divider().padding(.vertical, 6)
            let paid = metric("billing.paid", BillingOrder.money(items.reduce(0) { $0 + $1.amount }))
            let issued = metric("billing.issuedOrders", String(items.filter { $0.invoiceStatus == "issued" }.count))
            if sizeCategory.isAccessibilityCategory {
                VStack(alignment: .leading, spacing: 12) { paid; issued }
            } else {
                HStack(alignment: .top, spacing: 16) { paid; issued }
            }
        }
        .padding(18)
        .background(LobsterTheme.Colors.elevatedSurface)
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                .allowsHitTesting(false)
        )
    }

    private func metric(_ key: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(L10n.text(key)).lobsterFont(.caption).foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
            Text(value).lobsterFont(.cardTitle).monospacedDigit()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var sectionHeader: some View {
        let title = Text(L10n.text("billing.records")).lobsterFont(.navigationTitle)
            .foregroundColor(LobsterTheme.Colors.titleText).accessibilityAddTraits(.isHeader)
        if sizeCategory.isAccessibilityCategory {
            VStack(alignment: .leading, spacing: 4) {
                title
                selectionActions.frame(maxWidth: .infinity, alignment: .trailing)
            }
        } else {
            HStack(spacing: 8) {
                title
                Spacer(minLength: 0)
                selectionActions
            }
        }
    }

    private var selectionActions: some View {
        HStack(spacing: 24) {
            if selecting { selectAllButton }
            selectionModeButton
        }
    }

    private var selectAllButton: some View {
        let candidates = Set(eligible.prefix(InvoiceDraft.batchLimit).map(\.id))
        let allSelected = !candidates.isEmpty && selected == candidates
        let partial = !selected.isDisjoint(with: candidates) && !allSelected
        let label = L10n.text(eligible.count > InvoiceDraft.batchLimit ? "billing.first50" : "billing.selectAll")
        return Button {
            selected = allSelected ? [] : candidates
        } label: {
            HStack(spacing: 6) {
                checkbox(checked: allSelected, partial: partial)
                Text(label).lobsterFont(.emphasis)
            }
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityValue(L10n.text(allSelected ? "conversation.share.selected" :
                                      partial ? "billing.partiallySelected" : "conversation.share.unselected"))
        .accessibilityIdentifier("billing.selectAll")
    }

    private var selectionModeButton: some View {
        Button {
            submitted = false
            if selecting { cancelSelection() } else { selecting = true }
        } label: {
            Text(L10n.text(selecting ? "common.cancel" : "billing.batch")).lobsterFont(.emphasis)
                .foregroundColor(selecting || eligible.isEmpty ? LobsterTheme.Colors.catalogSecondaryText : LobsterTheme.Colors.primaryText)
                .padding(.horizontal, selecting ? 0 : 12).padding(.vertical, 6)
                .background(selecting ? Color.clear : LobsterTheme.Colors.catalogFilterSelectedSurface)
                .clipShape(Capsule())
                .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).disabled(!selecting && eligible.isEmpty)
    }

    private func checkbox(checked: Bool, partial: Bool = false) -> some View {
        let marked = checked || partial
        return ZStack {
            Circle()
                .fill(marked ? LobsterTheme.Colors.purchaseAccent : .clear)
            if marked {
                Image(systemName: partial ? "minus" : "checkmark")
                    .font(.system(size: 13, weight: .bold)).foregroundColor(LobsterTheme.Colors.primaryActionText)
            } else {
                Circle()
                    .strokeBorder(LobsterTheme.Colors.supportingIcon, lineWidth: 1.5)
            }
        }.frame(width: 22, height: 22).accessibilityHidden(true)
    }

    private func orderRow(_ order: BillingOrder) -> some View {
        let checked = selected.contains(order.id)
        let unavailable = selecting && (!order.canApply || (!checked && selected.count >= InvoiceDraft.batchLimit))
        let name = Text(order.planName ?? L10n.text("billing.order")).lobsterFont(.cardTitle)
        let amount = Text(BillingOrder.money(order.amount)).lobsterFont(.navigationTitle)
            .monospacedDigit().foregroundColor(LobsterTheme.Colors.titleText)
        return Button {
            submitted = false
            if selecting {
                if checked { selected.remove(order.id) } else { selected.insert(order.id) }
            } else {
                sheet = order.canApply ? .apply([order]) : .detail(order)
            }
        } label: {
            HStack(alignment: .top, spacing: 10) {
                if selecting { checkbox(checked: checked).padding(.top, 2) }
                VStack(alignment: .leading, spacing: 6) {
                    if sizeCategory.isAccessibilityCategory {
                        name
                        amount
                    } else {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            name
                            Spacer(minLength: 0)
                            amount.layoutPriority(1)
                        }
                    }
                    if let date = order.dateLabel {
                        Text(date).lobsterFont(.secondaryBody).foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    }
                    Text(L10n.text("billing.orderNumber", order.id)).lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    HStack(alignment: .center, spacing: 8) {
                        statusBadge(order.invoiceStatus)
                        Spacer(minLength: 0)
                        if !selecting {
                            HStack(spacing: 2) {
                                Text(L10n.text(order.canApply ? "billing.apply" : "billing.detail"))
                                LobsterIcon(.chevronRight, size: 14)
                            }.lobsterFont(.emphasis).foregroundColor(LobsterTheme.Colors.primaryText)
                        }
                    }.padding(.top, 4)
                }
            }
            .padding(18).frame(maxWidth: .infinity, alignment: .leading)
            .background(LobsterTheme.Colors.elevatedSurface)
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .strokeBorder(
                        checked ? LobsterTheme.Colors.supportingIcon : LobsterTheme.Colors.subtleBorder,
                        lineWidth: checked ? 1 : 0.5
                    )
                    .allowsHitTesting(false)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain).disabled(unavailable || loading)
        .opacity(unavailable ? 0.65 : 1)
        .accessibilityAddTraits(checked ? .isSelected : [])
    }

    private func statusBadge(_ status: String?) -> some View {
        let color: Color
        switch status {
        case "issued": color = LobsterTheme.Colors.shareSuccess
        case "failed": color = LobsterTheme.Colors.shareError
        case "pending", "issuing": color = LobsterTheme.Colors.catalogWarning
        default: color = LobsterTheme.Colors.catalogSecondaryText
        }
        return Text(BillingOrder.statusLabel(status)).lobsterFont(.badge)
            .foregroundColor(color).padding(.horizontal, 8).padding(.vertical, 3)
            .background(color.opacity(0.09)).clipShape(Capsule())
    }

    private func cancelSelection() {
        selecting = false
        selected.removeAll()
    }

    @MainActor private func reload(signInFirst: Bool = false) async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        do {
            if signInFirst { try await signIn() }
            let items = try await service.orders()
            try Task.checkCancellation()
            orders = items
            failure = nil
            needsLogin = false
            selected.formIntersection(items.filter(\.canApply).map(\.id))
            if eligible.isEmpty { cancelSelection() }
        } catch is CancellationError {
        } catch {
            orders = nil
            cancelSelection()
            needsLogin = signInFirst || UsageService.requiresLogin(error)
            failure = error.localizedDescription
        }
    }
}

extension LobsterAlert {
    static func restorePurchases(_ result: IAPPurchaseFeedback, retry: @escaping () -> Void) -> LobsterAlert {
        let title = Text(L10n.text(result.kind == .restoreResult ? "iap.restore" : "iap.restore.failed_title"))
        if result.kind == .restoreFailure {
            return LobsterAlert(title: title, message: Text(result.message),
                primaryButton: .default(Text(L10n.text("common.retry")), action: retry),
                secondaryButton: .cancel())
        }
        return LobsterAlert(title: title, message: Text(result.message),
                            dismissButton: .default(Text(L10n.text("common.done"))))
    }
}

struct InvoicePrimaryButton: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.lobsterFont(.buttonLabel)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 12).padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: 48)
            .foregroundColor(enabled ? LobsterTheme.Colors.primaryActionText : LobsterTheme.Colors.primaryActionDisabledText)
            .background(enabled ? LobsterTheme.Colors.primaryActionSurface : LobsterTheme.Colors.primaryActionDisabledSurface)
            .cornerRadius(12).opacity(configuration.isPressed ? 0.8 : 1)
    }
}
