import SwiftUI

private extension View {
    func invoiceBackgroundTap(_ action: (() -> Void)?) -> some View {
        background {
            if let action {
                Color.clear.contentShape(Rectangle())
                    .onTapGesture(perform: action)
                    .accessibilityHidden(true)
            }
        }
    }
}

private struct InvoiceSheetLayout<Content: View>: View {
    let title: String
    var busy = false
    var onBackgroundTap: (() -> Void)? = nil
    @ViewBuilder let content: () -> Content
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(title).lobsterFont(.sectionTitle)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button { dismiss() } label: {
                    Image(systemName: "xmark")
                        .lobsterFont(size: 18, weight: .medium)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L10n.text("common.close"))
                .disabled(busy)
            }
            .padding(.leading, 20).padding(.trailing, 12)
            .padding(.top, 12).padding(.bottom, 8)
            .invoiceBackgroundTap(onBackgroundTap)
            GeometryReader { viewport in
                ScrollView {
                    VStack(alignment: .leading, spacing: 20, content: content)
                        .padding(20).frame(maxWidth: 600)
                        .frame(maxWidth: .infinity, minHeight: viewport.size.height, alignment: .top)
                        .invoiceBackgroundTap(onBackgroundTap)
                }
            }
        }
        .foregroundColor(LobsterTheme.Colors.primaryText)
        .background(LobsterTheme.Colors.groupedCanvas.ignoresSafeArea())
        .tint(LobsterTheme.Colors.primaryActionSurface)
        .interactiveDismissDisabled(busy)
    }
}

struct InvoiceFormSheet: View {
    let orders: [BillingOrder]
    let service: BillingServing
    let onNeedsBillRefresh: () -> Void
    let onSuccess: () -> Void
    let onConflict: () -> Void
    @State private var draft = InvoiceDraft()
    @State private var submitting = false
    @State private var notice: Notice?
    @State private var errors: [InvoiceField: String] = [:]
    @State private var action = FormAction.submit
    @FocusState private var focus: InvoiceField?

    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.sizeCategory) private var sizeCategory

    private struct Notice {
        let message: String
        let isError: Bool
    }

    private var usesStickyFooter: Bool {
        verticalSizeClass != .compact && !sizeCategory.isAccessibilityCategory
    }

    private enum FormAction: String {
        case submit = "billing.submit"
        case verify = "billing.verify"
        case refresh = "billing.refresh"
    }

    var body: some View {
        InvoiceSheetLayout(title: L10n.text("billing.form"), busy: submitting, onBackgroundTap: dismissKeyboard) {
            amountSummary

            VStack(alignment: .leading, spacing: 16) {
                choice("billing.headerType", flag: $draft.enterprise, keys: ("billing.personal", "billing.enterprise"))
                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(L10n.text("billing.invoiceType")).lobsterFont(.emphasis)
                        Spacer(minLength: 0)
                        Text(L10n.text("billing.ordinary")).lobsterFont(.secondaryBody)
                            .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                            .multilineTextAlignment(.trailing)
                    }
                    .frame(minHeight: 44)
                    .overlay(alignment: .bottom) { Divider() }
                    .accessibilityElement(children: .combine)
                    Text(L10n.text("billing.specialInvoiceHint"))
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                        .fixedSize(horizontal: false, vertical: true)
                }
                field("billing.header", hint: draft.enterprise ? "billing.companyHint" : "billing.nameHint",
                      text: $draft.name, id: .name)
                if draft.enterprise {
                    field("billing.tax", hint: "billing.taxHint", text: $draft.tax, id: .tax)
                }
                field("billing.email", hint: "billing.emailHint", text: $draft.email, id: .email)
            }
            .padding(18).invoiceBackgroundTap(dismissKeyboard)
            .background(LobsterTheme.Colors.elevatedSurface)
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                    .allowsHitTesting(false)
            )
            .disabled(submitting || action != .submit)
            if !usesStickyFooter { submitControls }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if usesStickyFooter {
                submitControls
                    .padding(.horizontal, 20).padding(.vertical, 10)
                    .frame(maxWidth: 600).frame(maxWidth: .infinity)
                    .invoiceBackgroundTap(dismissKeyboard)
                    .background(LobsterTheme.Colors.elevatedSurface)
                    .overlay(alignment: .top) { Divider() }
            }
        }
        .onChange(of: draft.enterprise) { enterprise in
            if !enterprise {
                draft.tax = ""
                errors[.tax] = nil
                if focus == .tax { focus = nil }
            }
            if errors[.name] != nil { errors[.name] = draft.validationMessage(for: .name) }
            notice = nil
        }
    }

    private func dismissKeyboard() { focus = nil }

    private var amountSummary: some View {
        let total = BillingOrder.money(BillingOrder.invoiceAmount(for: orders))
        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                Text(L10n.text("billing.amount"))
                Spacer()
                Text(L10n.text("billing.orderCount", orders.count))
            }
            .lobsterFont(.secondaryBody).foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
            Text(total).lobsterFont(.displayTitle).monospacedDigit()
                .foregroundColor(LobsterTheme.Colors.titleText)
            Divider()
            amountLine("billing.originalPrice", value: total)
            amountLine("billing.discountPrice", value: "-")
            amountLine("billing.totalInvoiceable", value: total)
        }
        .padding(18).invoiceBackgroundTap(dismissKeyboard)
        .background(LobsterTheme.Colors.elevatedSurface)
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                .allowsHitTesting(false)
        )
    }

    private func amountLine(_ key: String, value: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(L10n.text(key)).foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
            Spacer(minLength: 0)
            Text(value).monospacedDigit().multilineTextAlignment(.trailing)
        }
        .lobsterFont(.secondaryBody)
        .accessibilityElement(children: .combine)
    }

    private var submitControls: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let notice {
                Label {
                    Text(notice.message).lobsterFont(.secondaryBody)
                } icon: {
                    Image(systemName: notice.isError ? "exclamationmark.circle" : "info.circle").accessibilityHidden(true)
                }
                .foregroundColor(notice.isError ? LobsterTheme.Colors.shareError : LobsterTheme.Colors.catalogSecondaryText)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityElement(children: .combine)
            }
            Button {
                switch action {
                case .submit: Task { await submit() }
                case .verify: Task { await verifyOrders() }
                case .refresh: onConflict()
                }
            } label: {
                if submitting {
                    HStack(spacing: 8) {
                        ProgressView().tint(LobsterTheme.Colors.primaryActionDisabledText)
                        Text(L10n.text(action == .verify ? "billing.verifying" : "billing.submitting"))
                    }
                } else { Text(L10n.text(action.rawValue)) }
            }.buttonStyle(InvoicePrimaryButton()).disabled(submitting)
        }
    }

    private func choice(_ label: String, flag: Binding<Bool>, keys: (String, String)) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(L10n.text(label)).lobsterFont(.emphasis)
            HStack(spacing: 4) {
                option(keys.0, selected: !flag.wrappedValue) { flag.wrappedValue = false }
                option(keys.1, selected: flag.wrappedValue) { flag.wrappedValue = true }
            }
            .padding(3).background(LobsterTheme.Colors.secondarySurface).cornerRadius(10)
        }
    }

    private func option(_ key: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(L10n.text(key)).lobsterFont(.emphasis)
                .padding(.horizontal, 4).frame(maxWidth: .infinity, minHeight: 44)
                .foregroundColor(selected ? LobsterTheme.Colors.primaryText : LobsterTheme.Colors.catalogSecondaryText)
                .background(selected ? LobsterTheme.Colors.pricingTabSelected : .clear)
                .cornerRadius(8).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func field(_ key: String, hint: String, text: Binding<String>, id: InvoiceField) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(L10n.text(key)).lobsterFont(.emphasis)
            TextField(L10n.text(hint), text: text)
                .lobsterFont(.body).keyboardType(id == .email ? .emailAddress : id == .tax ? .asciiCapable : .default)
                .textInputAutocapitalization(id == .tax ? .characters : .never)
                .disableAutocorrection(true)
                .padding(.horizontal, 12).frame(minHeight: 46)
                .background(LobsterTheme.Colors.secondarySurface)
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(
                            errors[id] != nil ? LobsterTheme.Colors.shareError
                                : (focus == id ? LobsterTheme.Colors.supportingIcon : LobsterTheme.Colors.subtleBorder),
                            lineWidth: errors[id] != nil || focus == id ? 1 : 0.5
                        )
                        .allowsHitTesting(false)
                }
                .focused($focus, equals: id)
                .submitLabel(id == .email ? .done : .next)
                .onSubmit {
                    if let message = draft.validationMessage(for: id) {
                        showFieldErrors([id: message], retainingOthers: true)
                        return
                    }
                    switch id {
                    case .name: focus = draft.enterprise ? .tax : .email
                    case .tax: focus = .email
                    default: focus = nil
                    }
                }
                .accessibilityLabel(L10n.text(key))
                .accessibilityHint(errors[id] ?? "")
                .onChange(of: text.wrappedValue) { _ in
                    if errors[id] != nil { errors[id] = draft.validationMessage(for: id) }
                    if action == .submit { notice = nil }
                }
            if let message = errors[id] {
                Text(message).lobsterFont(.caption).foregroundColor(LobsterTheme.Colors.shareError)
            }
        }
    }

    private func showFieldErrors(_ messages: [InvoiceField: String], retainingOthers: Bool = false) {
        if retainingOthers { errors.merge(messages) { _, new in new } }
        else { errors = messages }
        guard let first = InvoiceField.allCases.first(where: { messages[$0] != nil }) else { return }
        focus = first
        UIAccessibility.post(notification: .announcement, argument: messages[first])
    }

    private func showNotice(_ message: String, action: FormAction, isError: Bool = true) {
        focus = nil
        self.action = action
        if action != .submit { onNeedsBillRefresh() }
        notice = Notice(message: message, isError: isError)
        UIAccessibility.post(notification: .announcement, argument: message)
    }

    @MainActor private func submit() async {
        guard !submitting, action == .submit else { return }
        notice = nil
        do {
            let request = try draft.request(orders: orders)
            guard errors.isEmpty else {
                showFieldErrors(errors)
                return
            }
            focus = nil
            submitting = true
            defer { submitting = false }
            try await service.submit(request)
            onSuccess()
        } catch InvoiceValidation.fields(let messages) {
            showFieldErrors(errors.merging(messages) { _, new in new })
        } catch InvoiceValidation.orders {
            showNotice(L10n.text("billing.invalid.orders"), action: .refresh)
        } catch is CancellationError {
        } catch {
            handleSubmitError(error)
        }
    }

    private func handleSubmitError(_ error: Error) {
        if UsageService.requiresLogin(error) {
            showNotice(L10n.text("billing.loginExpired"), action: .refresh)
            return
        }
        guard let api = error as? RemoteAPIError else {
            showNotice(error.localizedDescription, action: .submit)
            return
        }
        switch api {
        case .server(_, 40705, _, _) where draft.enterprise:
            showFieldErrors([.tax: L10n.text("billing.invalid.tax")])
        case .server(_, 40706, _, _):
            showFieldErrors([.email: L10n.text("billing.invalid.email")])
        case .server(_, 40707, _, _):
            showFieldErrors([.name: L10n.text("billing.invalid.name")])
        case .server(_, let code, _, _) where [40700, 40701, 40702, 40709, 40710].contains(code):
            showNotice(api.localizedDescription, action: .refresh)
        case .transport(let cause) where cause.code == .notConnectedToInternet:
            showNotice(api.localizedDescription, action: .submit)
        case .transport, .invalidResponse, .decoding, .responseTooLarge:
            showNotice(L10n.text("billing.resultUnknown"), action: .verify)
        case .server(let status, _, _, _) where status >= 500:
            showNotice(L10n.text("billing.resultUnknown"), action: .verify)
        default:
            showNotice(api.localizedDescription, action: .submit)
        }
    }

    @MainActor private func verifyOrders() async {
        guard !submitting, action == .verify else { return }
        submitting = true
        defer { submitting = false }
        do {
            let current = try await service.orders()
            let stillEligible = orders.allSatisfy { original in
                current.contains { $0.id == original.id && $0.canApply && $0.amount == original.amount }
            }
            guard stillEligible else {
                showNotice(L10n.text("billing.invalid.orders"), action: .refresh)
                return
            }
            showNotice(L10n.text("billing.canResubmit"), action: .submit, isError: false)
        } catch is CancellationError {
        } catch {
            if UsageService.requiresLogin(error) {
                showNotice(L10n.text("billing.loginExpired"), action: .refresh)
            } else {
                showNotice(error.localizedDescription, action: .verify)
            }
        }
    }
}

struct InvoiceDetailSheet: View {
    let order: BillingOrder
    let service: BillingServing
    @State private var detail: InvoiceDetail?
    @State private var failure: String?

    var body: some View {
        InvoiceSheetLayout(title: L10n.text("billing.detail")) {
            if let detail {
                VStack(alignment: .leading, spacing: 8) {
                    Text(BillingOrder.statusLabel(detail.status)).lobsterFont(.emphasis)
                    Text(BillingOrder.money(detail.amount)).lobsterFont(.displayTitle)
                    if detail.status == "failed", let reason = detail.failedReason {
                        Text(reason).lobsterFont(.secondaryBody)
                    }
                    Divider().padding(.vertical, 6)
                    line("billing.invoiceNo", detail.invoiceNo)
                    line("billing.headerType", L10n.text(detail.headerType == "enterprise" ? "billing.enterprise" : "billing.personal"))
                    line("billing.invoiceType", L10n.text(detail.invoiceType == "special" ? "billing.special" : "billing.ordinary"))
                    line("billing.header", detail.headerName)
                    if let tax = detail.taxNumber, !tax.isEmpty { line("billing.tax", tax) }
                    line("billing.email", detail.email)
                }.padding(18).frame(maxWidth: .infinity, alignment: .leading)
                    .background(LobsterTheme.Colors.elevatedSurface)
                    .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                            .allowsHitTesting(false)
                    )
            } else if let failure {
                Text(failure).lobsterFont(.secondaryBody)
                Button(L10n.text("common.retry")) { Task { await load() } }.frame(minHeight: 44)
            } else { LobsterActivityIndicator().frame(maxWidth: .infinity) }
        }.task { await load() }
    }

    private func line(_ key: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(L10n.text(key)).lobsterFont(.caption).foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
            Text(value).lobsterFont(.body).textSelection(.enabled)
        }.padding(.vertical, 4).accessibilityElement(children: .combine)
    }

    @MainActor private func load() async {
        failure = nil
        do { detail = try await service.detail(for: order) }
        catch is CancellationError {}
        catch { failure = error.localizedDescription }
    }
}
