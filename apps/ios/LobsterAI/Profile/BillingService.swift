import Foundation

struct BillingOrder: Decodable, Identifiable {
    let orderNo: String
    let amount: Decimal
    let paidAt: String?
    let createdAt: String?
    let planName: String?
    let invoiceNo: String?
    let invoiceStatus: String?

    var id: String { orderNo }
    var canApply: Bool { invoiceStatus == nil && invoiceNo == nil }
    var dateLabel: String? {
        (paidAt ?? createdAt).map { String($0.prefix(16)).replacingOccurrences(of: "T", with: " ") }
    }

    static func invoiceAmount(for orders: [BillingOrder]) -> Decimal {
        if orders.count == 1, let order = orders.first { return order.amount }
        return orders.reduce(0) { $0 + abs($1.amount) }
    }

    static func money(_ amount: Decimal) -> String {
        amount.formatted(.currency(code: "CNY").presentation(.narrow)
            .precision(.fractionLength(2)).locale(L10n.locale))
    }

    static func statusLabel(_ status: String?) -> String {
        switch status {
        case nil: return L10n.text("billing.unissued")
        case "pending", "issuing": return L10n.text("billing.processing")
        case "issued": return L10n.text("billing.issued")
        case "failed": return L10n.text("billing.failed")
        default: return L10n.text("billing.unknown")
        }
    }
}

struct InvoiceRequest: Encodable {
    let orderNos: [String]
    let invoiceType: String
    let headerType: String
    let headerName: String
    let taxNumber: String?
    let email: String
}

struct InvoiceDraft {
    static let batchLimit = 50
    var enterprise = false
    var special = false
    var name = ""
    var tax = ""
    var email = ""

    func validationMessage(for field: InvoiceField) -> String? {
        switch field {
        case .name:
            if name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                return L10n.text(enterprise ? "billing.companyHint" : "billing.nameHint")
            }
            if name.utf16.count > 200 { return L10n.text("billing.nameTooLong") }
        case .tax:
            guard enterprise else { return nil }
            let value = tax.trimmingCharacters(in: .whitespacesAndNewlines)
            if value.isEmpty { return L10n.text("billing.taxRequired") }
            if value.range(of: #"^[A-Za-z0-9]{15,20}$"#, options: .regularExpression) == nil {
                return L10n.text("billing.invalid.tax")
            }
        case .email:
            let value = email.trimmingCharacters(in: .whitespacesAndNewlines)
            if value.isEmpty { return L10n.text("billing.emailHint") }
            if value.range(of: #"^[A-Za-z0-9+_.-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$"#, options: .regularExpression) == nil {
                return L10n.text("billing.invalid.email")
            }
        }
        return nil
    }

    func request(orders: [BillingOrder]) throws -> InvoiceRequest {
        guard (1...Self.batchLimit).contains(orders.count), orders.allSatisfy(\.canApply),
              Set(orders.map(\.id)).count == orders.count else { throw InvoiceValidation.orders }
        var errors: [InvoiceField: String] = [:]
        for field in InvoiceField.allCases { errors[field] = validationMessage(for: field) }
        guard errors.isEmpty else { throw InvoiceValidation.fields(errors) }
        return InvoiceRequest(orderNos: orders.map(\.id), invoiceType: enterprise && special ? "special" : "ordinary",
                              headerType: enterprise ? "enterprise" : "personal",
                              headerName: name.trimmingCharacters(in: .whitespacesAndNewlines),
                              taxNumber: enterprise ? tax.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() : nil,
                              email: email.trimmingCharacters(in: .whitespacesAndNewlines))
    }
}

enum InvoiceField: CaseIterable {
    case name, tax, email
}

enum InvoiceValidation: Error {
    case orders
    case fields([InvoiceField: String])
}

struct InvoiceDetail: Decodable {
    let invoiceNo: String
    let status: String
    let amount: Decimal
    let invoiceType: String
    let headerType: String
    let headerName: String
    let taxNumber: String?
    let email: String
    let failedReason: String?
}

@MainActor
protocol BillingServing {
    func orders() async throws -> [BillingOrder]
    func detail(for order: BillingOrder) async throws -> InvoiceDetail
    func submit(_ request: InvoiceRequest) async throws
}

@MainActor
struct BillingService: BillingServing {
    let user: LoginUser
    let client: LoginClient
    private let revision = AppConfiguration.requestRevision
    private static let api: RemoteAPIClient = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        return RemoteAPIClient(session: URLSession(configuration: config))
    }()

    private func checkAccount() throws {
        try Task.checkCancellation()
        guard let current = client.currentUser,
              RemoteAuthService.ownerKey(for: current) == RemoteAuthService.ownerKey(for: user),
              revision == AppConfiguration.requestRevision else { throw CancellationError() }
    }

    private func authenticated<T>(refreshOn: (RemoteAPIError) -> Bool,
                                  perform: (String, @escaping (Result<T, RemoteAPIError>) -> Void) -> Void) async throws -> T {
        for refresh in [false, true] {
            try checkAccount()
            let token: String = try await withCheckedThrowingContinuation { continuation in
                let done: (Result<String, Error>) -> Void = { continuation.resume(with: $0) }
                if refresh { RemoteAuthService.shared.refreshAccessToken(for: user, completion: done) }
                else { RemoteAuthService.shared.accessToken(for: user, completion: done) }
            }
            try checkAccount()
            do {
                let value: T = try await withCheckedThrowingContinuation { continuation in
                    perform(token) { continuation.resume(with: $0) }
                }
                try checkAccount()
                return value
            } catch let error as RemoteAPIError where !refresh && refreshOn(error) {
                continue
            }
        }
        throw RemoteAPIError.invalidResponse
    }

    private func get<T: Decodable>(_ path: String) async throws -> T {
        try await authenticated(refreshOn: { $0.requiresProfileAuthentication }) { token, done in
            Self.api.get(path: path, accessToken: token, completion: done)
        }
    }

    func orders() async throws -> [BillingOrder] { try await get("/api/invoice/billing") }

    func detail(for order: BillingOrder) async throws -> InvoiceDetail {
        guard !order.id.isEmpty, let segment = order.id.addingPercentEncoding(withAllowedCharacters: .alphanumerics)
        else { throw RemoteAPIError.invalidResponse }
        return try await get("/api/invoice/order/" + segment)
    }

    func submit(_ request: InvoiceRequest) async throws {
        struct Receipt: Decodable { let invoiceNo: String }
        let _: Receipt = try await authenticated(refreshOn: { $0.requiresProfileAuthentication }) { token, done in
            Self.api.post(path: "/api/invoice/create", body: request, accessToken: token, completion: done)
        }
    }
}
