import SwiftUI
import StoreKit
import os.log

/// Subscription checkout using server presentation and live StoreKit prices.
@MainActor struct PurchaseView: View {
    @ObservedObject var model: AppleIAPCoordinator
    @EnvironmentObject private var languageStore: AppLanguageStore
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    @ScaledMetric(relativeTo: .subheadline) private var planMinimumWidth: CGFloat = 132
    @ScaledMetric(relativeTo: .subheadline) private var planSelectorHeight: CGFloat = 122

    @ScaledMetric(relativeTo: .body) private var benefitTitleSize = LobsterTypography.cardTitle.pointSize
    @ScaledMetric(relativeTo: .body) private var benefitDetailSize = LobsterTypography.caption.pointSize
    @ScaledMetric(relativeTo: .body) private var agreementFontSize = LobsterTypography.badge.pointSize
    @ScaledMetric(relativeTo: .body) private var priceFontSize: CGFloat = 23
    @ScaledMetric(relativeTo: .body) private var billingPeriodFontSize: CGFloat = 11.5

    var onPurchaseCompleted: () -> Void = {}

    @State private var copiedSupportReference: String?
    @State private var selectedPlanID = ""
    @State private var hasAcceptedAgreement = false
    @State private var toastMessage: String?
    @State private var toastID = UUID()
    @State private var lastToastMessage: String?
    @State private var benefitExplanation: BenefitExplanation?

    @State private var managingAppleSubscription = false

    private var appleManagementNotice: String? {
        guard let selected = selectedOffer, model.checkoutStage == .idle,
              model.needsAppleManagement(for: selected.id), model.scheduledSource(for: selected.id) == nil else { return nil }
        if let local = model.currentAppleOffer(for: selected.id) {
            return L10n.text("iap.change.separate_apple_plan", currentPlanName, local.title)
        }
        return L10n.text("iap.change.multiple_apple_plans", currentPlanName)
    }

    private struct BenefitExplanation: Identifiable {
        let id: String
        let title: String
        let text: String
    }

    private let renewalURL = URL(string: "https://c.youdao.com/dict/hardware/law/auto_penewal.html")!
    private let agreementURL = URL(string: "https://c.youdao.com/dict/hardware/law/service_terms.html")!

    private let canvasBackground = LobsterTheme.Colors.purchaseCanvas
    private let statusSurface = LobsterTheme.Colors.purchaseStatusSurface
    private let neutralBadgeSurface = LobsterTheme.Colors.purchaseNeutralBadgeSurface
    private let ink = LobsterTheme.Colors.primaryText
    private let titleInk = LobsterTheme.Colors.titleText
    private let muted = LobsterTheme.Colors.secondaryText
    private let card = LobsterTheme.Colors.purchaseBenefitsSurface
    private let primaryAction = LobsterTheme.Colors.purchasePrimary
    private let accentText = LobsterTheme.Colors.purchasePrimaryText
    private let selectedBorder = LobsterTheme.Colors.purchasePrimaryBorder
    private let badgeSurface = LobsterTheme.Colors.purchaseBadgeSurface

    var body: some View {
        GeometryReader { geometry in
            let bottomOverlap = max(0, min(14, geometry.safeAreaInsets.bottom - 20))
            let inlineCheckout = sizeCategory.isAccessibilityCategory || geometry.size.height < 500
            ScrollView(showsIndicators: false) {
                VStack(alignment: .leading, spacing: 18) {
                    if model.membershipStatusStale { staleStatusBanner }
                    if showsSupportNotice || model.canCheckStatus { purchaseStatus }
                    membershipContent
                    if inlineCheckout {
                        checkoutBar.padding(.horizontal, -16)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 12)
                .padding(.bottom, 24)
                .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
                .frame(maxWidth: .infinity)
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if !inlineCheckout {
                    checkoutBar.padding(.bottom, -bottomOverlap)
                }
            }
            .onAppear {
                os_log("Purchase footer layout; safe_bottom=%{public}.1f overlap=%{public}.1f",
                       log: AppLog.renderer, type: .debug,
                       Double(geometry.safeAreaInsets.bottom), Double(bottomOverlap))
            }
        }
        .background(canvasBackground.edgesIgnoringSafeArea(.all))
        .lobsterFont(.body)
        .onAppear {
            reconcileSelection()
            model.refresh()
            model.setCheckoutVisible(true)
            model.recordCheckoutState(agreement: hasAcceptedAgreement, purchasable: selectedOffer?.purchasable == true, currentPlan: model.isCurrentPlan(selectedPlanID), enabled: canSubscribe)
            IAPDiagnostics.record("renderer appeared")
            os_log("Purchase screen appeared; subscription_only=true offers=%{public}ld",
                   log: AppLog.renderer, type: .info, model.offers.count)
        }
        .task(id: model.entitlementRevision) {
            let revision = model.entitlementRevision
            guard model.entitlements?.membership.hasMultipleActiveApplePlans == true else {
                model.setDeviceSubscriptions([], revision: revision)
                return
            }
            var subscriptions: [AppleIAPCoordinator.DeviceSubscription] = []
            for await result in StoreKit.Transaction.currentEntitlements {
                guard !Task.isCancelled else { return }
                if case .verified(let transaction) = result, transaction.productType == .autoRenewable,
                   transaction.ownershipType == .purchased, transaction.revocationDate == nil, !transaction.isUpgraded,
                   let expiry = transaction.expirationDate, expiry > Date() {
                    subscriptions.append(.init(originalID: String(transaction.originalID), productID: transaction.productID, expiry: expiry))
                }
            }
            if !Task.isCancelled { model.setDeviceSubscriptions(subscriptions, revision: revision) }
        }
        .manageSubscriptionsSheet(isPresented: $managingAppleSubscription)
        .onChange(of: managingAppleSubscription) { presented in
            if !presented { model.refresh() }
        }
        .onChange(of: languageStore.resolvedLanguage) { _ in
            os_log("Purchase language changed; refreshing catalog", log: AppLog.renderer, type: .info)
            model.refresh()
        }
        .onChange(of: scenePhase) { phase in
            if phase == .active {
                os_log("Purchase scene became active; refreshing catalog", log: AppLog.renderer, type: .info)
                model.refresh()
            }
        }
        .onChange(of: model.offers.map(\.id)) { _ in reconcileSelection() }
        .onChange(of: checkoutDiagnosticState) { _ in
            model.recordCheckoutState(agreement: hasAcceptedAgreement, purchasable: selectedOffer?.purchasable == true, currentPlan: model.isCurrentPlan(selectedPlanID), enabled: canSubscribe)
        }
        .onChange(of: checkoutTitle) { title in
            UIAccessibility.post(notification: .announcement, argument: title)
        }
        .onChange(of: model.message) { message in
            if message == nil { lastToastMessage = nil }
            showStatusToastIfNeeded()
        }
        .onChange(of: model.busy) { busy in
            if busy { toastMessage = nil }
            else { showStatusToastIfNeeded() }
        }
        .overlay {
            if let message = toastMessage {
                Text(message)
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.toastText)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 20).padding(.vertical, 14)
                    .background(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .fill(LobsterTheme.Colors.toastSurface)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .strokeBorder(LobsterTheme.Colors.toastBorder, lineWidth: 0.5)
                    )
                    .shadow(color: LobsterTheme.Colors.toastShadow, radius: 16, y: 6)
                    .padding(.horizontal, 32)
                    .allowsHitTesting(false)
                    .task(id: toastID) {
                        do { try await Task.sleep(nanoseconds: 2_000_000_000) }
                        catch { return }
                        guard !Task.isCancelled else { return }
                        toastMessage = nil
                    }
            }
        }
        .onChange(of: model.feedback?.id) { _ in
            if let feedback = model.feedback {
                IAPDiagnostics.record("renderer feedback kind=\(feedback.kind)")
                os_log("IAP feedback ready on purchase screen; kind=%{public}@", log: AppLog.renderer,
                       type: .info, String(describing: feedback.kind))
            }
        }
        .lobsterAlert(item: Binding(get: { model.feedback }, set: { _ in model.dismissFeedback() })) { feedback in
            os_log("IAP feedback alert constructed; kind=%{public}@", log: AppLog.renderer,
                   type: .info, String(describing: feedback.kind))
            switch feedback.kind {
            case .success, .scheduledChange:
                IAPDiagnostics.record("renderer success_alert_constructed")
                return LobsterAlert(title: Text(L10n.text(feedback.kind == .scheduledChange ? "iap.change.success" : "iap.purchase.success")), message: Text(feedback.message),
                    dismissButton: .default(Text(L10n.text("common.done"))) {
                        os_log("IAP success acknowledged; returning_to_profile=true", log: AppLog.renderer, type: .info)
                        model.dismissFeedback()
                        onPurchaseCompleted()
                    })
            case .failure:
                return LobsterAlert(title: Text(L10n.text("iap.purchase.failed")), message: Text(feedback.message),
                    primaryButton: .default(Text(L10n.text("common.retry"))) {
                        os_log("IAP failed purchase retry tapped", log: AppLog.renderer, type: .info)
                        model.dismissFeedback()
                        if canSubscribe, let offer = selectedOffer { model.buy(offer.id) }
                    }, secondaryButton: .cancel(Text(L10n.text("common.cancel"))))
            case .preflightBlocked:
                return LobsterAlert(title: Text(L10n.text("iap.preflight.title")), message: Text(feedback.message),
                    dismissButton: .default(Text(L10n.text("common.done"))) { model.dismissFeedback() })
            case .subscriptionConflict:
                if feedback.canManageApple {
                    return LobsterAlert(title: Text(L10n.text("iap.conflict.title")), message: Text(feedback.message),
                        primaryButton: .default(Text(L10n.text("iap.conflict.manage_apple"))) {
                            model.dismissFeedback()
                            AppAnalytics.record(.purchase, [.operation: "manage_subscription"])
                            openURL(IAPSubscriptionConflict.appleManagementURL)
                        }, secondaryButton: .cancel(Text(L10n.text("common.done"))))
                }
                return LobsterAlert(title: Text(L10n.text("iap.conflict.title")), message: Text(feedback.message),
                    primaryButton: .default(Text(L10n.text("iap.conflict.recheck"))) {
                        model.dismissFeedback()
                        AppAnalytics.record(.purchase, [.operation: "recheck"])
                        model.refresh()
                    }, secondaryButton: .cancel(Text(L10n.text("common.done"))))
            case .ownershipReviewRequired, .unconfirmed:
                let needsOwnershipCheck = feedback.kind == .ownershipReviewRequired
                let title = needsOwnershipCheck ? "iap.preflight.title" : "iap.purchase.checking"
                return LobsterAlert(title: Text(L10n.text(title)), message: Text(feedback.message),
                    primaryButton: .default(Text(L10n.text("iap.restore"))) {
                        model.dismissFeedback()
                        if needsOwnershipCheck { model.restore(synchronizeWithApple: true) }
                        else { model.restoreFromUserAction() }
                    }, secondaryButton: .cancel(Text(L10n.text("common.done"))))
            case .restoreResult:
                return LobsterAlert(title: Text(L10n.text("iap.restore")), message: Text(feedback.message),
                    dismissButton: .default(Text(L10n.text("common.done"))) { model.dismissFeedback() })
            case .restoreAccountConflict:
                return LobsterAlert(title: Text(L10n.text("iap.restore.failed_title")), message: Text(feedback.message),
                    dismissButton: .default(Text(L10n.text("common.done"))) { model.dismissFeedback() })
            case .restoreFailure:
                return LobsterAlert(title: Text(L10n.text("iap.restore.failed_title")), message: Text(feedback.message),
                    primaryButton: .default(Text(L10n.text("common.retry"))) {
                        os_log("IAP restore retry tapped", log: AppLog.renderer, type: .info)
                        model.dismissFeedback()
                        model.restoreFromUserAction()
                    }, secondaryButton: .cancel(Text(L10n.text("common.cancel"))))
            }
        }
        .onDisappear {
            model.setCheckoutVisible(false)
            toastMessage = nil
            lastToastMessage = nil
            IAPDiagnostics.record("renderer disappeared")
            os_log("Purchase screen disappeared", log: AppLog.renderer, type: .debug)
        }
    }

    private var selectedOffer: IAPOffer? {
        model.offers.first(where: { $0.id == selectedPlanID })
    }

    private var currentPlanName: String {
        guard let membership = model.entitlements?.membership else { return "—" }
        if model.renewalCheck != nil { return L10n.text("iap.change.renewal_pending") }
        guard membership.active else { return L10n.text("iap.membership.free") }
        return membership.localizedPlanName ?? "—"
    }

    private var staleStatusBanner: some View {
        HStack(spacing: 10) {
            Text(L10n.text("iap.membership.status_stale"))
                .lobsterFont(.caption)
                .foregroundColor(muted)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Button(L10n.text(model.checkingMembershipStatus ? "iap.status.checking" : "iap.conflict.recheck")) {
                model.recheckMembershipStatus()
            }
            .lobsterFont(size: 13, weight: .semibold)
            .foregroundColor(accentText)
            .frame(minHeight: 44)
            .disabled(model.busy || model.refreshing || model.checkingMembershipStatus)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 4)
        .background(statusSurface)
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(LobsterTheme.Colors.purchaseBenefitsBorder, lineWidth: 0.5)
                .allowsHitTesting(false)
        )
    }

    private var membershipContent: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 5) {
                Text(L10n.text("purchase.membership.heading"))
                    .lobsterFont(size: 22, weight: .bold)
                    .foregroundColor(titleInk)
                Text(appleManagementNotice != nil ? L10n.text("purchase.membership.subtitle") : awaitsDowngradeSchedule
                     ? L10n.text(model.downgradeScheduleNeedsRecheck ? "iap.change.schedule_unavailable" : "iap.change.schedule_syncing")
                     : model.checkoutExplanation(for: selectedPlanID))
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 2)

            if model.offers.isEmpty || model.checkoutReadiness == .notReady {
                if model.refreshing {
                    loadingSkeleton
                } else {
                    Group {
                        if sizeCategory.isAccessibilityCategory {
                            VStack(alignment: .leading, spacing: 8) {
                                catalogFailureMessage
                                catalogRetryButton
                            }
                        } else {
                            HStack(spacing: 12) {
                                catalogFailureMessage
                                Spacer(minLength: 0)
                                catalogRetryButton
                            }
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(statusSurface)
                    .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 16, style: .continuous)
                            .strokeBorder(LobsterTheme.Colors.purchaseBenefitsBorder, lineWidth: 0.5)
                            .allowsHitTesting(false)
                    )
                }
            }

            if !plans.isEmpty {
                planSelector
                    .padding(.vertical, -4)
            }

            ZStack(alignment: .topLeading) {
                if let selectedPlan = plans.first(where: { $0.id == selectedPlanID }) {
                    benefitsCard(selectedPlan)
                        .id(selectedPlan.id)
                        .transition(.opacity)
                }
            }
        }
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.16), value: selectedPlanID)
    }

    private var loadingSkeleton: some View {
        VStack(spacing: 16) {
            HStack(spacing: 10) {
                ForEach(0..<3, id: \.self) { _ in
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .fill(LobsterTheme.Colors.purchaseCardUnselected)
                        .frame(height: planSelectorHeight)
                        .overlay(
                            RoundedRectangle(cornerRadius: 16, style: .continuous)
                                .strokeBorder(LobsterTheme.Colors.purchaseCardUnselectedBorder, lineWidth: 0.5)
                        )
                }
            }
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .fill(card)
                .frame(height: 220)
                .overlay(
                    RoundedRectangle(cornerRadius: 18, style: .continuous)
                        .strokeBorder(LobsterTheme.Colors.purchaseBenefitsBorder, lineWidth: 0.5)
                )
        }
        .accessibilityHidden(true)
    }

    private var planSelector: some View {
        GeometryReader { geometry in
            let items = plans
            let spacing: CGFloat = 10
            let count = max(items.count, 1)
            let availableWidth = max(0, geometry.size.width - 32)
            let itemWidth = max(planMinimumWidth,
                (availableWidth - spacing * CGFloat(count - 1)) / CGFloat(count))
            ScrollViewReader { proxy in
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: spacing) {
                        ForEach(items) { plan in
                            planCard(plan, width: itemWidth)
                                .id(plan.id)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                }
                .onAppear { proxy.scrollTo(selectedPlanID, anchor: .center) }
                .onChange(of: selectedPlanID) { selection in
                    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
                        proxy.scrollTo(selection, anchor: .center)
                    }
                }
                .onChange(of: items.map(\.id)) { _ in
                    proxy.scrollTo(selectedPlanID, anchor: .center)
                }
            }
        }
        .padding(.horizontal, -16)
        .frame(height: planSelectorHeight + 20)
    }

    private var billingPeriodText: String {
        L10n.text("purchase.price.per_month")
    }

    private func planCreditSummary(_ plan: IAPOffer) -> String? {
        if let main = plan.presentation?.credits.mainText, !main.isEmpty {
            return main
        }
        let trimmed = plan.credits.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        return L10n.text("purchase.points.monthly", trimmed)
    }

    private func planCard(_ plan: IAPOffer, width: CGFloat) -> some View {
        let selected = plan.id == selectedPlanID
        let isCurrent = model.isCurrentPlan(plan.id)
        let recommendedBadge: String? = {
            guard plan.presentation?.recommended == true,
                  let text = plan.presentation?.recommendationText?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !text.isEmpty else { return nil }
            return text
        }()
        let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
        return Button {
            if selectedPlanID != plan.id {
                LobsterHaptics.play(.selectionChanged)
                model.invalidateCheckoutPreparation()
                selectedPlanID = plan.id
                AppAnalytics.record(.purchase, [.operation: "select_plan", .productID: plan.store.id])
            }
            os_log("Purchase plan selected; plan_id=%{public}@", log: AppLog.renderer, type: .info, plan.id)
        } label: {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 4) {
                    Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                        .font(.system(size: 18, weight: selected ? .semibold : .regular))
                        .foregroundColor(selected ? selectedBorder : LobsterTheme.Colors.tertiaryText.opacity(0.55))
                        .accessibilityHidden(true)
                    Spacer(minLength: 4)
                    if isCurrent {
                        Text(L10n.text("pricing.current"))
                            .lobsterFont(size: 10, weight: .semibold)
                            .foregroundColor(selected ? titleInk : muted)
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)
                            .padding(.horizontal, 6.5)
                            .padding(.vertical, 2.5)
                            .background(Capsule().fill(neutralBadgeSurface))
                    } else if let badge = recommendedBadge {
                        Text(badge)
                            .lobsterFont(size: 10, weight: .semibold)
                            .foregroundColor(accentText)
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)
                            .padding(.horizontal, 6.5)
                            .padding(.vertical, 2.5)
                            .background(Capsule().fill(badgeSurface))
                    }
                }

                Spacer(minLength: 10)

                Text(plan.title)
                    .lobsterFont(size: 13.5, weight: selected ? .semibold : .medium)
                    .foregroundColor(selected ? titleInk : ink.opacity(0.84))
                    .lineLimit(1)
                    .truncationMode(.tail)

                (Text(plan.store.displayPrice)
                    .font(.system(size: priceFontSize, weight: .bold))
                 + Text(billingPeriodText)
                    .font(.system(size: billingPeriodFontSize, weight: .regular))
                    .foregroundColor(muted))
                    .foregroundColor(selected ? titleInk : titleInk.opacity(0.84))
                    .monospacedDigit()
                    .lineLimit(1)
                    .minimumScaleFactor(0.72)
                    .padding(.top, 3)

                if let summary = planCreditSummary(plan) {
                    Text(summary)
                        .lobsterFont(size: 11.5, weight: selected ? .medium : .regular)
                        .foregroundColor(selected ? ink.opacity(0.75) : muted)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .padding(.top, 4)
                }
            }
            .padding(.horizontal, 13)
            .padding(.vertical, 12)
            .frame(width: width, height: planSelectorHeight, alignment: .leading)
            .background(selected ? LobsterTheme.Colors.purchaseCardSelected : LobsterTheme.Colors.purchaseCardUnselected)
            .clipShape(shape)
            .overlay(
                shape.strokeBorder(
                    selected ? selectedBorder : LobsterTheme.Colors.purchaseCardUnselectedBorder,
                    lineWidth: selected ? 1.5 : 0.5
                )
            )
            .shadow(
                color: selected && colorScheme == .light ? Color.black.opacity(0.07) : .clear,
                radius: 8, x: 0, y: 3
            )
            .contentShape(shape)
        }
        .buttonStyle(LobsterScalePressStyle(scale: 0.98))
        .accessibility(label: Text("\(plan.title), \(plan.store.displayPrice), \(plan.presentation?.credits.mainText ?? "")"))
        .accessibility(addTraits: selected ? [.isSelected] : [])
    }

    private var catalogFailureMessage: some View {
        Text(L10n.text("iap.catalog.unavailable"))
            .lobsterFont(.secondaryBody).foregroundColor(ink)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var catalogRetryButton: some View {
        Button {
            os_log("Purchase catalog retry tapped", log: AppLog.renderer, type: .info)
            AppAnalytics.record(.purchase, [.operation: "recheck"])
            model.refresh(userInitiated: true)
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "arrow.clockwise")
                    .font(.system(size: 13, weight: .semibold))
                    .accessibilityHidden(true)
                Text(L10n.text("common.retry")).lobsterFont(size: 13.5, weight: .semibold)
            }
            .fixedSize(horizontal: true, vertical: false)
            .foregroundColor(model.busy || model.refreshing ? muted : accentText)
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .background(badgeSurface, in: Capsule())
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(SubscriptionCheckoutButtonStyle())
        .disabled(model.busy || model.refreshing)
    }

    private func benefitsCard(_ plan: IAPOffer) -> some View {
        let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)
        return VStack(alignment: .leading, spacing: 16) {
            if let presentation = plan.presentation {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 8) {
                        Text(plan.title)
                            .lobsterFont(size: 15, weight: .semibold)
                            .foregroundColor(titleInk)
                        if !presentation.displayValidityText.isEmpty {
                            Text(presentation.displayValidityText)
                                .lobsterFont(size: 11, weight: .medium)
                                .foregroundColor(muted)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(Capsule().fill(neutralBadgeSurface))
                        }
                        Spacer(minLength: 4)
                        if let badge = presentation.bonusBadgeText {
                            Text(badge)
                                .lobsterFont(size: 11.5, weight: .semibold)
                                .foregroundColor(accentText)
                                .padding(.horizontal, 9)
                                .padding(.vertical, 3.5)
                                .background(Capsule().fill(badgeSurface))
                        }
                    }

                    Text(presentation.credits.mainText)
                        .lobsterFont(size: 20, weight: .bold)
                        .foregroundColor(titleInk)
                        .monospacedDigit()
                        .fixedSize(horizontal: false, vertical: true)

                    if let bonus = presentation.credits.bonusText {
                        Text(bonus)
                            .lobsterFont(.secondaryBody)
                            .foregroundColor(muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    if let checkIn = presentation.displayCheckInText, !checkIn.isEmpty {
                        Text(checkIn)
                            .lobsterFont(.secondaryBody)
                            .foregroundColor(muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }

                Rectangle()
                    .fill(LobsterTheme.Colors.separator)
                    .frame(height: 0.5)

                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(presentation.displayBenefits.enumerated()), id: \.offset) { index, benefit in
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Image(systemName: "checkmark")
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundColor(titleInk.opacity(0.82))
                                .frame(width: 16)
                                .accessibilityHidden(true)
                            Text(benefit.text)
                                .lobsterFont(size: 14.5, weight: .regular)
                                .foregroundColor(ink)
                                .fixedSize(horizontal: false, vertical: true)
                            if let tooltip = benefit.tooltip, !tooltip.isEmpty {
                                Button {
                                    let id = "\(plan.id):\(index)"
                                    benefitExplanation = benefitExplanation?.id == id ? nil
                                        : BenefitExplanation(id: id, title: benefit.text, text: tooltip)
                                    os_log("Purchase benefit explanation opened", log: AppLog.renderer, type: .info)
                                } label: {
                                    Image(systemName: "info.circle")
                                        .font(.system(size: 14, weight: .regular))
                                        .foregroundColor(LobsterTheme.Colors.tertiaryText)
                                        .frame(width: 36, height: 32)
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(PlainButtonStyle())
                                .padding(.leading, -8)
                                .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 4 }
                                .accessibilityLabel(Text(L10n.text("iap.benefit.details") + ": " + benefit.text))
                                .popover(isPresented: Binding(
                                    get: { benefitExplanation?.id == "\(plan.id):\(index)" },
                                    set: { if !$0 { benefitExplanation = nil } }
                                )) {
                                    benefitPopover(title: benefit.text, text: tooltip)
                                }
                            }
                            Spacer(minLength: 0)
                        }
                        .frame(minHeight: 34, alignment: .center)
                    }
                }
            } else {
                Text(plan.title)
                    .lobsterFont(size: 16, weight: .semibold)
                    .foregroundColor(titleInk)
                Text(L10n.text("iap.benefit.unavailable"))
                    .lobsterFont(.secondaryBody).foregroundColor(muted)
                catalogRetryButton
            }
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(card)
        .clipShape(shape)
        .overlay(
            shape.strokeBorder(LobsterTheme.Colors.purchaseBenefitsBorder, lineWidth: 0.5)
                .allowsHitTesting(false)
        )
        .shadow(
            color: colorScheme == .light ? Color.black.opacity(0.03) : .clear,
            radius: 10, x: 0, y: 2
        )
    }

    @ViewBuilder private func benefitPopover(title: String, text: String) -> some View {
        if #available(iOS 16.4, *) {
            benefitExplanationContent(title: title, text: text)
                .presentationCompactAdaptation(.popover)
        } else {
            benefitExplanationContent(title: title, text: text)
        }
    }

    private func benefitExplanationContent(title: String, text: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title).lobsterFont(.emphasis).foregroundColor(titleInk)
            Text(text).lobsterFont(.secondaryBody).foregroundColor(muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(18)
        .frame(idealWidth: 280, maxWidth: 320, alignment: .leading)
        .lobsterPresentationSurface()
    }

    private var checkoutTitle: String {
        if appleManagementNotice != nil { return L10n.text("iap.conflict.manage_apple") }
        if checkoutChecksMembership && model.checkingMembershipStatus { return L10n.text("iap.status.checking") }
        return L10n.text(model.checkoutTitleKey(for: selectedPlanID))
    }

    private var checkoutDiagnosticState: String {
        "\(model.checkoutStage.rawValue)|\(model.busy)|\(model.refreshing)|\(model.checkoutReady)|\(model.restoreInProgress)|\(model.hasUnresolvedPurchase)|\(hasAcceptedAgreement)|\(selectedOffer?.purchasable == true)|\(model.isCurrentPlan(selectedPlanID))|\(canSubscribe)"
    }

    private var canSubscribe: Bool {
        hasAcceptedAgreement && model.canPurchase(selectedPlanID)
    }

    private var awaitsDowngradeSchedule: Bool { model.isDowngradeAwaitingSchedule(selectedPlanID) }
    private var checkoutChecksMembership: Bool { awaitsDowngradeSchedule || model.renewalCheck?.productID == selectedPlanID }

    private var checkoutUnavailableMessage: String? {
        guard !checkoutChecksMembership, !model.isCurrentPlan(selectedPlanID),
              model.scheduledSource(for: selectedPlanID) == nil else { return nil }
        return selectedOffer?.unavailableMessage
    }

    private var canManageConflictingSubscription: Bool {
        checkoutUnavailableMessage != nil && selectedOffer?.unavailableReason == "subscription_overlap"
            && selectedOffer?.subscriptionChannelConflict?.canManageApple == true
    }

    private var showsFooterManagement: Bool { awaitsDowngradeSchedule || canManageConflictingSubscription }

    private var canUseCheckoutAction: Bool {
        if appleManagementNotice != nil { return !model.busy }
        if model.needsCheckoutHistoryCheck(for: selectedPlanID) { return !model.busy && !model.refreshing }
        if checkoutChecksMembership {
            return model.checkoutStage == .idle && !model.busy && !model.refreshing && !model.checkingMembershipStatus
        }
        return canSubscribe
    }

    private var checkoutNoticeKey: String? {
        if model.needsCheckoutHistoryCheck(for: selectedPlanID) { return "iap.preflight.incomplete_notice" }
        if model.checkoutStage == .idle, model.purchaseHistorySyncProductID == selectedPlanID,
           model.canPurchase(selectedPlanID) { return "iap.preflight.sync_notice" }
        return model.checkoutNoticeKey
    }

    private var checkoutButtonLabel: String {
        guard appleManagementNotice == nil,
              !checkoutChecksMembership,
              !model.needsCheckoutHistoryCheck(for: selectedPlanID),
              !model.isCurrentPlan(selectedPlanID),
              model.checkoutStage == .idle,
              let offer = selectedOffer,
              offer.purchasable else {
            return checkoutTitle
        }
        return "\(checkoutTitle) · \(offer.store.displayPrice)\(billingPeriodText)"
    }

    private var checkoutBar: some View {
        VStack(spacing: 0) {
            if let noticeKey = checkoutNoticeKey {
                Text(L10n.text(noticeKey))
                    .lobsterFont(.caption)
                    .foregroundColor(ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.bottom, 10)
                    .accessibilityIdentifier("purchase.checkout.notice")
            }
            if let notice = appleManagementNotice {
                Text(notice)
                    .lobsterFont(.caption).foregroundColor(ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.bottom, 10)
            } else if let reason = checkoutUnavailableMessage {
                unavailableNotice(reason)
                    .padding(.bottom, 10)
            }
            Button {
                guard canUseCheckoutAction else { return }
                LobsterHaptics.play(.primaryAction)
                if appleManagementNotice != nil {
                    AppAnalytics.record(.purchase, [.operation: "manage_subscription"])
                    managingAppleSubscription = true
                    return
                }
                if model.needsCheckoutHistoryCheck(for: selectedPlanID) {
                    model.recheckCheckoutHistory(for: selectedPlanID)
                    return
                }
                if checkoutChecksMembership {
                    model.recheckMembershipStatus()
                    return
                }
                guard let offer = selectedOffer else { return }
                IAPDiagnostics.record("renderer subscribe_tapped")
                os_log("IAP subscribe tapped", log: AppLog.renderer, type: .info)
                if model.purchaseHistorySyncProductID == offer.id {
                    model.synchronizeHistoryAndBuy(offer.id)
                } else {
                    model.buy(offer.id)
                }
            } label: {
                HStack(spacing: 8) {
                    if !model.restoreInProgress && model.checkoutStage.showsProgress {
                        LobsterActivityIndicator(color: .label).accessibilityHidden(true)
                    }
                    Text(checkoutButtonLabel)
                        .multilineTextAlignment(.center)
                        .lineLimit(2)
                        .minimumScaleFactor(0.85)
                }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text(checkoutTitle))
                    .lobsterFont(size: 16, weight: .semibold)
                    .foregroundColor(canUseCheckoutAction
                        ? LobsterTheme.Colors.purchaseButtonForeground
                        : (model.checkoutStage != .idle || model.busy
                           ? ink : LobsterTheme.Colors.purchaseButtonDisabledText))
                    .frame(maxWidth: .infinity)
                    .frame(minHeight: 50)
                    .background(canUseCheckoutAction
                        ? primaryAction
                        : LobsterTheme.Colors.purchaseButtonDisabledSurface)
                    .clipShape(RoundedRectangle(cornerRadius: 15, style: .continuous))
                    .shadow(
                        color: canUseCheckoutAction && colorScheme == .light ? Color.black.opacity(0.10) : .clear,
                        radius: 8, x: 0, y: 3
                    )
            }
            .buttonStyle(SubscriptionCheckoutButtonStyle())
            .disabled(!canUseCheckoutAction)

            if appleManagementNotice == nil {
                agreementRow
                    .padding(.top, 6)
            }
            footerActions
        }
        .padding(.horizontal, 16)
        .padding(.top, 12)
        .padding(.bottom, 2)
        .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
        .frame(maxWidth: .infinity)
        .background(canvasBackground)
        .overlay(alignment: .top) {
            Rectangle()
                .fill(LobsterTheme.Colors.separator)
                .frame(height: 0.5)
                .allowsHitTesting(false)
                .accessibility(hidden: true)
        }
    }

    private func unavailableNotice(_ reason: String) -> some View {
        Group {
            if sizeCategory.isAccessibilityCategory {
                VStack(alignment: .leading, spacing: 4) {
                    unavailableReason(reason)
                    recheckButton
                }
            } else {
                HStack(alignment: .center, spacing: 10) {
                    unavailableReason(reason)
                    recheckButton
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(statusSurface)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(LobsterTheme.Colors.purchaseBenefitsBorder, lineWidth: 0.5)
                .allowsHitTesting(false)
        )
    }

    private func unavailableReason(_ reason: String) -> some View {
        Text(reason)
            .lobsterFont(.caption)
            .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var recheckButton: some View {
        Button {
            IAPDiagnostics.record("renderer catalog_recheck_tapped")
            AppAnalytics.record(.purchase, [.operation: "recheck"])
            model.refresh(userInitiated: true)
        } label: {
            Text(L10n.text("iap.conflict.recheck"))
                .lobsterFont(size: 12.5, weight: .semibold)
                .foregroundColor(model.busy || model.refreshing ? muted : accentText)
                .fixedSize(horizontal: true, vertical: false)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(SubscriptionCheckoutButtonStyle())
        .disabled(model.busy || model.refreshing)
    }

    private var statusCheckButton: some View {
        Button {
            AppAnalytics.record(.purchase, [.operation: "check_status"])
            model.checkStatusFromUserAction()
        } label: {
            HStack(spacing: 8) {
                if model.checkingStatus {
                    LobsterActivityIndicator(color: .label).accessibilityHidden(true)
                }
                Text(L10n.text(model.checkingStatus ? "iap.status.checking" : "iap.status.check"))
                    .multilineTextAlignment(.center)
            }
            .lobsterFont(.emphasis)
            .foregroundColor(model.busy && !model.checkingStatus ? muted : accentText)
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(SubscriptionCheckoutButtonStyle())
        .disabled(model.busy || model.refreshing)
    }

    @ViewBuilder private var footerActions: some View {
        if !showsFooterManagement {
            restoreButton
        } else if sizeCategory.isAccessibilityCategory {
            VStack(spacing: 4) {
                restoreButton
                manageSubscriptionButton
            }
        } else {
            HStack(spacing: 8) {
                restoreButton
                Rectangle()
                    .fill(LobsterTheme.Colors.separator)
                    .frame(width: 1, height: 11)
                    .accessibilityHidden(true)
                manageSubscriptionButton
            }
        }
    }

    private var manageSubscriptionButton: some View {
        footerButton(L10n.text("iap.conflict.manage_apple")) {
            if canManageConflictingSubscription {
                AppAnalytics.record(.purchase, [.operation: "manage_subscription"])
            }
            openURL(IAPSubscriptionConflict.appleManagementURL)
        }
    }

    private var restoreButton: some View {
        footerButton(L10n.text(model.restoreInProgress ? "iap.restore.loading" : "iap.restore"),
                     showsProgress: model.restoreInProgress, disabled: model.busy) {
            guard !model.busy else { return }
            IAPDiagnostics.record("renderer restore_tapped unresolved=\(model.hasUnresolvedPurchase)")
            os_log("IAP restore tapped; source=checkout_footer", log: AppLog.renderer, type: .info)
            model.restoreFromUserAction()
        }
    }

    private func footerButton(_ title: String, showsProgress: Bool = false, disabled: Bool = false,
                              action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if showsProgress {
                    LobsterActivityIndicator(color: .label).accessibilityHidden(true)
                }
                Text(title)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(title))
                .lobsterFont(.caption)
                .foregroundColor(disabled && !showsProgress ? LobsterTheme.Colors.tertiaryText : muted)
                .padding(.horizontal, 8)
                .frame(minWidth: 44, maxWidth: showsFooterManagement && !sizeCategory.isAccessibilityCategory ? nil : .infinity, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(SubscriptionCheckoutButtonStyle())
        .disabled(disabled)
    }

    private var agreementRow: some View {
        HStack(alignment: .center, spacing: 2) {
            Button {
                LobsterHaptics.play(.selectionChanged)
                hasAcceptedAgreement.toggle()
                if !hasAcceptedAgreement { model.invalidateCheckoutPreparation() }
                os_log("Purchase agreement selection changed; accepted=%{public}@", log: AppLog.renderer, type: .info, hasAcceptedAgreement ? "true" : "false")
            } label: {
                Image(systemName: hasAcceptedAgreement ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 18, weight: .medium))
                    .foregroundColor(hasAcceptedAgreement ? selectedBorder : LobsterTheme.Colors.tertiaryText)
                    .frame(width: 40, height: 40)
                    .contentShape(Rectangle())
            }
            .buttonStyle(PlainButtonStyle())
            .padding(.leading, -6)
            .accessibility(label: Text(L10n.text("purchase.agreement.accept")))
            .accessibility(value: Text(hasAcceptedAgreement
                ? L10n.text("purchase.agreement.accepted")
                : L10n.text("purchase.agreement.not_accepted")))

            Text(subscriptionAgreementText)
                .lobsterFont(.caption)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .environment(\.openURL, OpenURLAction { url in
                    let title = L10n.text(url == renewalURL
                        ? "purchase.agreement.renewal_note" : "purchase.agreement.title")
                    LobsterLegalDocumentPresenter.shared.present(url: url, title: title)
                    return .handled
                })
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var subscriptionAgreementText: AttributedString {
        var text = AttributedString(L10n.text("purchase.agreement.prefix") + " ")
        text.foregroundColor = muted
        for (key, url) in [("purchase.agreement.title", agreementURL),
                           ("purchase.agreement.renewal_note", renewalURL)] {
            if url == renewalURL {
                var separator = AttributedString(L10n.text("login.agreement.separator"))
                separator.foregroundColor = muted
                text += separator
            }
            var link = AttributedString(L10n.text(key))
            link.link = url
            link.foregroundColor = ink
            link.font = LobsterTypography.badge.font(at: agreementFontSize)
            link.underlineStyle = .single
            text += link
        }
        return text
    }

    private var plans: [IAPOffer] { model.offers }

    private var selectedDisplayPrice: String {
        selectedOffer?.store.displayPrice ?? "—"
    }

    private func reconcileSelection() {
        if !plans.contains(where: { $0.id == selectedPlanID }) {
            if !selectedPlanID.isEmpty { model.invalidateCheckoutPreparation() }
            selectedPlanID = plans.first?.id ?? ""
            hasAcceptedAgreement = false
            os_log("Purchase selection reconciled; offers=%{public}ld agreement_reset=true",
                   log: AppLog.renderer, type: .debug, model.offers.count)
        }
    }

    private var showsSupportNotice: Bool {
        model.checkoutStage == .support || model.supportReference != nil
    }

    private var supportReference: String? {
        guard let value = model.supportReference?.trimmingCharacters(in: .whitespacesAndNewlines),
              !value.isEmpty else { return nil }
        return value
    }

    private var purchaseStatus: some View {
        let previousPurchase = model.supportReference != nil && !model.supportBlocksPurchase && model.checkoutStage != .support
        return VStack(alignment: .leading, spacing: 4) {
            if previousPurchase {
                DisclosureGroup {
                    purchaseStatusDetails(previousPurchase: true)
                } label: {
                    Text(L10n.text("iap.support.previous_title"))
                        .lobsterFont(.cardTitle)
                        .foregroundColor(ink)
                        .frame(minHeight: 44)
                }
                .tint(accentText)
                .id(supportReference)
            } else {
                Text(L10n.text(showsSupportNotice ? "iap.purchase.review" : "iap.status.processing"))
                    .lobsterFont(.cardTitle)
                    .foregroundColor(titleInk)
                purchaseStatusDetails(previousPurchase: false)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(statusSurface)
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(LobsterTheme.Colors.purchaseBenefitsBorder, lineWidth: 0.5)
                .allowsHitTesting(false)
        )
        .onAppear { recordSupportPresentation() }
        .onChange(of: model.supportReference) { _ in
            copiedSupportReference = nil
            recordSupportPresentation()
        }
        .onDisappear {
            copiedSupportReference = nil
            IAPDiagnostics.record("renderer support_notice_disappeared")
        }
    }

    @ViewBuilder private func purchaseStatusDetails(previousPurchase: Bool) -> some View {
        if showsSupportNotice {
            Text(L10n.text(previousPurchase && model.supportReason == .accountConflict
                           ? "iap.support.previous_conflict" : model.supportReason?.messageKey ?? "iap.support.inline_reason"))
                .lobsterFont(.secondaryBody)
                .foregroundColor(muted)
                .fixedSize(horizontal: false, vertical: true)
            if let reference = supportReference {
                if sizeCategory.isAccessibilityCategory {
                    VStack(alignment: .leading, spacing: 4) {
                        supportReferenceLabel(reference)
                        copySupportButton(reference)
                    }
                } else {
                    HStack(alignment: .center, spacing: 12) {
                        supportReferenceLabel(reference)
                        copySupportButton(reference)
                    }
                }
            } else {
                Text(L10n.text("iap.support.reference_missing"))
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        if model.canCheckStatus { statusCheckButton }
    }

    private func recordSupportPresentation() {
        IAPDiagnostics.record("renderer support_notice_visible reference_present=\(supportReference != nil) accessibility_layout=\(sizeCategory.isAccessibilityCategory)")
    }

    private func supportReferenceLabel(_ reference: String) -> some View {
        Text(L10n.text("iap.support.reference_label") + reference)
            .lobsterFont(.secondaryBody)
            .foregroundColor(ink)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func copySupportButton(_ reference: String) -> some View {
        Button {
            UIPasteboard.general.string = reference
            LobsterHaptics.play(.copied)
            IAPDiagnostics.record("renderer support_reference_copied")
            copiedSupportReference = reference
            UIAccessibility.post(notification: .announcement, argument: L10n.text("iap.support.copied"))
        } label: {
            Text(L10n.text(copiedSupportReference == reference ? "iap.support.copied" : "iap.support.copy_short"))
                .lobsterFont(.emphasis)
                .foregroundColor(accentText)
                .fixedSize(horizontal: false, vertical: true)
                .frame(minWidth: 60, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(SubscriptionCheckoutButtonStyle())
        .accessibilityLabel(Text(L10n.text(copiedSupportReference == reference ? "iap.support.copied" : "iap.support.copy")))
        .task(id: copiedSupportReference) {
            guard copiedSupportReference != nil else { return }
            do { try await Task.sleep(nanoseconds: 2_000_000_000) }
            catch { return }
            copiedSupportReference = nil
        }
    }

    private func showStatusToastIfNeeded() {
        guard !model.busy, !model.purchaseInProgress, !model.restoreInProgress, model.feedback == nil,
              let message = model.message, message != lastToastMessage else { return }
        if showsSupportNotice && (
            message.hasPrefix(L10n.text("iap.support")) ||
            message == L10n.text("iap.support.retry")
        ) { return }
        lastToastMessage = message
        toastID = UUID()
        toastMessage = message
        UIAccessibility.post(notification: .announcement, argument: message)
        os_log("IAP transient feedback shown as toast", log: AppLog.renderer, type: .info)
    }

    private var selectedProductTitle: String {
        plans.first(where: { $0.id == selectedPlanID })?.title ?? ""
    }
}

/// Explicit checkout colors must not be dimmed again by PlainButtonStyle.
private struct SubscriptionCheckoutButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(isEnabled && configuration.isPressed ? 0.92 : 1)
    }
}
