import CryptoKit
import ImageIO
import SwiftUI

struct MobileAd: Decodable, Identifiable, Equatable {
    struct Card: Decodable, Equatable {
        let platform: String
        let headline, highlight, theme, title, body, primary, secondary, secondaryLink: String?
    }
    let id, revision, offlineAtEpochMs: Int64
    let placement, displayFrequency, linkUrl: String
    let imageUrl: String?
    let weight: Int
    let card: Card
    var key: String { "\(id).\(revision)" }
    var isSheet: Bool { placement == "mobile_launch_modal" }
    var image: URL? { imageUrl.flatMap { Self.webURL($0, httpsOnly: true) } }
    var artwork: UIImage?
    private enum CodingKeys: String, CodingKey {
        case id, revision, offlineAtEpochMs, placement, displayFrequency, linkUrl, imageUrl, weight, card
    }
    static let trial = "lobsterai://view/appleTrial"
    static let purchase = "lobsterai://view/subscription"
    static let settings = "lobsterai://view/settings"
    static let usage = "lobsterai://settings/usage"

    static func webURL(_ text: String, httpsOnly: Bool = false) -> URL? {
        guard let url = URL(string: text), let scheme = url.scheme?.lowercased(),
              scheme == "https" || (!httpsOnly && scheme == "http"),
              url.host?.isEmpty == false, url.user == nil, url.password == nil,
              (url.port ?? 0) <= 65535 else { return nil }
        return url
    }

    func supported(loggedIn: Bool, trialEligible: Bool) -> Bool {
        func allowed(_ route: String) -> Bool {
            switch route {
            case Self.trial: return loggedIn && trialEligible
            case Self.purchase, Self.settings, Self.usage: return loggedIn
            default: return Self.webURL(route) != nil
            }
        }
        guard isSheet || placement == "mobile_home_banner", ["both", "ios"].contains(card.platform),
              image != nil || card.headline?.isEmpty == false, allowed(linkUrl) else { return false }
        if let second = card.secondaryLink, !second.isEmpty { return allowed(second) }
        return true
    }
}

@MainActor final class MobilePromotions: ObservableObject {
    private struct Snapshot: Decodable {
        let serverTimeEpochMs, nextRefreshAtEpochMs: Int64
        let banners: [MobileAd]
    }

    @Published private var header: MobileAd?
    @Published private var modal: MobileAd?
    private var syncTime = Date.distantPast
    private var serverTime: Int64 = 0
    private var estimatedTime: Int64 { serverTime + Int64(Date().timeIntervalSince(syncTime) * 1000) }
    private static let images = ExpertAvatarHTTPClient(cacheDirectory:
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("mobile-ad-images"))

    var top: MobileAd? { visible(header) }
    var sheet: MobileAd? { visible(modal) }

    private func visible(_ ad: MobileAd?) -> MobileAd? {
        guard let ad, ad.offlineAtEpochMs > estimatedTime, ad.image == nil || ad.artwork != nil else { return nil }
        return ad
    }

    // Keep both the overlay and its hit target out of the view tree until the creative has decoded.
    private func loadImage(for ad: MobileAd?) {
        guard let ad, let url = ad.image, ad.artwork == nil else { return }
        Self.images.load(url, limit: 5 * 1024 * 1024, cachedImage: true) { [weak self] result in
            guard let data = try? result.get(), let source = CGImageSourceCreateWithData(data as CFData, nil),
                  let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: 1600,
                    kCGImageSourceShouldCacheImmediately: true
                  ] as CFDictionary) else { return }
            DispatchQueue.main.async {
                guard let self else { return }
                if self.header?.key == ad.key, self.header?.image == url { self.header?.artwork = UIImage(cgImage: image) }
                if self.modal?.key == ad.key, self.modal?.image == url { self.modal?.artwork = UIImage(cgImage: image) }
            }
        }
    }
    private var account = ""
    private var day: Int64 = 0
    private static var modalShownFor = Set<String>()
    private var closedTop: String?
    private static var closedThisLaunch = Set<String>()

    private func key(_ ad: MobileAd) -> String { "mobileAd.\(account).\(ad.key)" }

    private func available(_ ad: MobileAd) -> Bool {
        let id = key(ad)
        if Self.closedThisLaunch.contains(id) { return false }
        switch ad.displayFrequency {
        case "once": return UserDefaults.standard.object(forKey: id) == nil
        case "daily": return UserDefaults.standard.integer(forKey: id) != Int(day)
        default: return true
        }
    }

    private func select(_ items: [MobileAd], retaining current: MobileAd?) -> MobileAd? {
        if let current, var retained = items.first(where: { $0.key == current.key }) {
            if retained.image == current.image { retained.artwork = current.artwork }
            return retained
        }
        let options = items.filter(available)
        let total = options.reduce(0) { $0 + $1.weight }
        guard total > 0 else { return nil }
        var ticket = Int.random(in: 0..<total)
        return options.first { ticket -= $0.weight; return ticket < 0 }
    }

    func mark(_ ad: MobileAd, dismissed: Bool = false) {
        if ad.isSheet { Self.modalShownFor.insert(account) }
        if ad.displayFrequency == "once" && !dismissed { return }
        let id = key(ad)
        Self.closedThisLaunch.insert(id)
        if ad.displayFrequency != "every_launch" { UserDefaults.standard.set(Int(day), forKey: id) }
    }

    func dismiss(_ ad: MobileAd) {
        mark(ad, dismissed: true)
        if ad.isSheet { modal = nil }
        else { header = nil; closedTop = ad.key }
    }

    static func identity(_ user: LoginUser?) -> String {
        let owner = user.map { RemoteAuthService.ownerKey(for: $0) } ?? "guest"
        let data = Data((AppConfiguration.apiBaseURL.absoluteString + "|" + owner).utf8)
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private func fetch(user: LoginUser?) async throws -> Snapshot {
        let path = "/api/client-banners/mobile"
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        let query = [URLQueryItem(name: "platform", value: "ios"), URLQueryItem(name: "clientVersion", value: version)]
        if let user { return try await UsageService(user: user).get(path, query: query) }
        return try await withCheckedThrowingContinuation { continuation in
            RemoteAPIClient.shared.get(path: path, queryItems: query, accessToken: nil) { (result: Result<Snapshot, RemoteAPIError>) in
                continuation.resume(with: result.mapError { $0 as Error })
            }
        }
    }

    func monitor(user: LoginUser?, active: Bool, trialEligible: Bool) async {
        let identity = Self.identity(user)
        if identity != account {
            account = identity
            header = nil
            modal = nil
            closedTop = nil
        }
        if header?.supported(loggedIn: user != nil, trialEligible: trialEligible) == false { header = nil }
        if modal?.supported(loggedIn: user != nil, trialEligible: trialEligible) == false { modal = nil }
        guard active else { return }
        let revision = AppConfiguration.requestRevision
        while !Task.isCancelled {
            if let header, header.offlineAtEpochMs <= estimatedTime { self.header = nil }
            if let modal, modal.offlineAtEpochMs <= estimatedTime { self.modal = nil }
            let started = ProcessInfo.processInfo.systemUptime
            let result = try? await fetch(user: user)
            guard !Task.isCancelled, identity == account, revision == AppConfiguration.requestRevision else { return }
            var interval: Int64 = 60_000
            if let result {
                syncTime = Date()
                serverTime = result.serverTimeEpochMs + Int64((ProcessInfo.processInfo.systemUptime - started) * 1000)
                day = (serverTime + 28_800_000) / 86_400_000
                let items = result.banners.filter {
                    $0.offlineAtEpochMs > serverTime && (1...100).contains($0.weight) &&
                    $0.supported(loggedIn: user != nil, trialEligible: trialEligible)
                }
                let headers = items.filter { !$0.isSheet }
                header = headers.contains { $0.key == closedTop } ? nil : select(headers, retaining: header)
                let modals = items.filter(\.isSheet)
                let candidates = Self.modalShownFor.contains(account) ? modals.filter { $0.key == modal?.key } : modals
                modal = select(candidates, retaining: modal)
                loadImage(for: header)
                loadImage(for: modal)
                interval = result.nextRefreshAtEpochMs - result.serverTimeEpochMs
            } else {
                header = nil
                modal = nil
            }
            let elapsed = Int64((ProcessInfo.processInfo.systemUptime - started) * 1000)
            try? await Task.sleep(nanoseconds: UInt64(max(1000, min(300_000, interval - elapsed))) * 1_000_000)
        }
    }
}

struct MobilePromotionContext {
    var top: MobileAd?
    var open: (String) -> Void = { _ in }
    var close: (MobileAd) -> Void = { _ in }
}

private struct MobilePromotionKey: EnvironmentKey {
    static let defaultValue = MobilePromotionContext()
}

extension EnvironmentValues {
    var mobilePromotion: MobilePromotionContext {
        get { self[MobilePromotionKey.self] }
        set { self[MobilePromotionKey.self] = newValue }
    }
}

struct TrialEntryButton: View {
    enum Placement { case settings, usage }

    let placement: Placement
    @Environment(\.mobilePromotion) private var promotion

    private let ink = Color(dynamicLight: 0x532B08, dark: 0xFFE7BC)
    private let secondary = Color(dynamicLight: 0x724213, dark: 0xF4CD92)
    private let gold = LinearGradient(colors: [Color(dynamicLight: 0xFFF2D6, dark: 0x382A1D),
                                               Color(dynamicLight: 0xFFD995, dark: 0x543619)],
                                      startPoint: .leading, endPoint: .trailing)

    var body: some View {
        let title = L10n.text("trial.invitation")
        let terms = L10n.text("trial.invitation_terms")
        Button {
            LobsterHaptics.play(.primaryAction)
            promotion.open(MobileAd.trial)
        } label: {
            switch placement {
            case .settings:
                HStack(spacing: 10) {
                    Image(systemName: "gift.fill")
                        .font(.system(size: 22, weight: .medium))
                        .foregroundColor(secondary)
                        .frame(width: 24)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(title).lobsterFont(.cardTitle).foregroundColor(ink)
                        Text(terms).lobsterFont(.caption).foregroundColor(secondary)
                    }
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "arrow.right")
                        .font(.system(size: 14, weight: .bold))
                        .foregroundColor(Color(dynamicLight: 0xFFFFFF, dark: 0x382A1D))
                        .frame(width: 28, height: 28)
                        .background(Circle().fill(ink))
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .background(gold)
                .contentShape(Rectangle())
            case .usage:
                HStack(spacing: 5) {
                    Text(title).lobsterFont(.emphasis)
                        .fixedSize(horizontal: false, vertical: true)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 11, weight: .bold))
                }
                .foregroundColor(ink)
                .padding(.leading, 14)
                .padding(.trailing, 11)
                .padding(.vertical, 9)
                .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(gold))
                .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .strokeBorder(secondary.opacity(0.18), lineWidth: 0.5))
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
        }
        .buttonStyle(LobsterScalePressStyle())
        .accessibilityLabel(Text("\(title)\n\(terms)"))
        .accessibilityIdentifier(placement == .settings ? "trial.entry.settings" : "trial.entry.usage")
    }
}

struct TrialCampaignBanner: View {
    @Environment(\.sizeCategory) private var sizeCategory

    private var headline: AttributedString {
        var title = AttributedString(L10n.text("trial.hero.title"))
        if let credits = title.range(of: L10n.text("trial.hero.highlight")) {
            title[credits].foregroundColor = Color(dynamicLight: 0xE5FF57, dark: 0xE5FF57)
        }
        return title
    }

    var body: some View {
        let showArt = sizeCategory < .extraExtraLarge
        VStack(alignment: .leading, spacing: 4) {
            Text(headline)
                .lobsterFont(.sectionTitle)
                .padding(.trailing, 20)
            HStack(alignment: .top, spacing: 6) {
                Text(L10n.text("trial.hero.subtitle"))
                    .lobsterFont(.cardTitle)
                    .padding(.top, 10)
                    .layoutPriority(1)
                if showArt {
                    Image("trial-benefits").resizable().scaledToFit()
                        .frame(maxWidth: 142, maxHeight: 88)
                        .frame(maxWidth: .infinity, minHeight: 88, alignment: .bottomTrailing)
                        .accessibilityHidden(true)
                }
            }
            .padding(.trailing, showArt ? 6 : 20)
        }
        .foregroundColor(.white)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.leading, 20)
        .padding(.top, 38)
        .padding(.bottom, showArt ? 12 : 32)
        .frame(maxWidth: .infinity, minHeight: 172, alignment: .topLeading)
        .background(campaignBackground)
        .accessibilityElement(children: .combine)
    }

    private var campaignBackground: some View {
        Canvas { context, size in
            let pink = Color(dynamicLight: 0xD414EB, dark: 0xD414EB)
            let blue = Color(dynamicLight: 0x52B9FF, dark: 0x52B9FF)
            func glow(x: CGFloat, y: CGFloat, rx: CGFloat, ry: CGFloat, stops: [Gradient.Stop]) {
                var layer = context
                layer.translateBy(x: size.width * x, y: size.height * y)
                layer.scaleBy(x: size.width * rx, y: size.height * ry)
                layer.fill(Path(ellipseIn: CGRect(x: -1, y: -1, width: 2, height: 2)),
                           with: .radialGradient(Gradient(stops: stops), center: .zero, startRadius: 0, endRadius: 1))
            }
            glow(x: 0.56, y: -0.04, rx: 0.64, ry: 1.08, stops: [
                .init(color: pink.opacity(0.86), location: 0.04),
                .init(color: pink.opacity(0.56), location: 0.43),
                .init(color: pink.opacity(0), location: 0.90)
            ])
            glow(x: 0.17, y: 1.14, rx: 0.66, ry: 0.88, stops: [
                .init(color: Color(dynamicLight: 0x31E1FF, dark: 0x31E1FF).opacity(0.78), location: 0),
                .init(color: blue.opacity(0.5), location: 0.47),
                .init(color: blue.opacity(0), location: 0.88)
            ])
        }
        .background(Color(dynamicLight: 0x5927F5, dark: 0x5927F5))
    }
}

private struct MobileArtwork: View {
    let ad: MobileAd
    private var colors: [Color] {
        let pair: [UInt]
        switch ad.card.theme {
        case "ocean": pair = [0x1663CC, 0x138EA8]
        case "ink": pair = [0x161922, 0x41435A]
        default: pair = [0x7045EF, 0x9159F6]
        }
        return pair.map { Color(dynamicLight: $0, dark: $0) }
    }
    var body: some View {
        let ratio: CGFloat = ad.isSheet ? 408 / 267 : 392 / 71
        if let image = ad.artwork {
            Color.clear.aspectRatio(ratio, contentMode: .fit)
                .overlay(Image(uiImage: image).resizable().scaledToFill()).clipped()
                .accessibilityLabel(Text(ad.card.title.flatMap { $0.isEmpty ? nil : $0 } ?? L10n.text("promotions.view")))
        } else {
            ZStack {
                Color.clear.aspectRatio(ratio, contentMode: .fit)
                (Text(ad.card.headline ?? "") + Text(ad.isSheet ? "\n" : " ") +
                 Text(ad.card.highlight ?? "").foregroundColor(Color(red: 0.92, green: 1, blue: 0.41)))
                    .lobsterFont(size: ad.isSheet ? 26 : 21, weight: .bold)
                    .foregroundColor(.white)
                    .multilineTextAlignment(.center)
                    .minimumScaleFactor(0.7)
                    .padding(.vertical, 12).padding(.leading, 20).padding(.trailing, ad.isSheet ? 20 : 34)
            }
            .background(LinearGradient(colors: colors, startPoint: .topLeading, endPoint: .bottomTrailing))
        }
    }
}

struct MobileTopBanner: View {
    @Environment(\.mobilePromotion) private var promotion
    var body: some View {
        if let ad = promotion.top {
            Button { promotion.open(ad.linkUrl) } label: {
                MobileArtwork(ad: ad)
                    .clipShape(RoundedRectangle(cornerRadius: 15, style: .continuous))
            }
            .buttonStyle(.plain)
            .overlay(alignment: .topTrailing) {
                Button { promotion.close(ad) } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 10, weight: .bold)).foregroundColor(.white)
                        .frame(width: 20, height: 20).background(Circle().fill(.black.opacity(0.28)))
                        .padding(6).frame(width: 44, height: 44, alignment: .topTrailing).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(L10n.text("promotions.close")))
            }
            .padding(.horizontal, 16).padding(.vertical, 6)
        }
    }
}

struct MobilePromotionSheet: View {
    let ad: MobileAd
    let mark: () -> Void
    let finish: (String?) -> Void

    var body: some View {
        GeometryReader { geometry in
            ZStack(alignment: .bottom) {
                Color.black.opacity(0.32).ignoresSafeArea().onTapGesture { finish(nil) }
                    .accessibilityHidden(true)
                ScrollView(showsIndicators: false) {
                    VStack(spacing: 0) {
                        MobileArtwork(ad: ad)
                        VStack(spacing: 14) {
                            Text(ad.card.title ?? "").lobsterFont(size: 18, weight: .semibold)
                                .foregroundColor(LobsterTheme.Colors.titleText)
                            if let body = ad.card.body, !body.isEmpty {
                                Text(body).lobsterFont(.secondaryBody).lineSpacing(6)
                                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                            }
                            action(ad.card.primary ?? L10n.text("promotions.view"), primary: true, target: ad.linkUrl)
                                .padding(.top, 16)
                            if let label = ad.card.secondary, !label.isEmpty {
                                action(label, primary: false, target: ad.card.secondaryLink)
                            }
                        }
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 24).padding(.vertical, 28)
                    }
                    .background(LobsterTheme.Colors.elevatedSurface)
                    .background(GeometryReader { proxy in
                        Color.clear.preference(key: SheetHeight.self, value: proxy.size.height)
                    })
                }
                .onPreferenceChange(SheetHeight.self) { height = $0 }
                .frame(width: min(geometry.size.width - 16, 540), height: min(height, geometry.size.height - 16))
                .clipShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
                .padding(.bottom, 8)
                .accessibilityAddTraits(.isModal)
                .accessibilityAction(.escape) { finish(nil) }
                .onAppear(perform: mark)
            }
        }
    }

    @State private var height: CGFloat = 560
    private struct SheetHeight: PreferenceKey {
        static var defaultValue: CGFloat = 560
        static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
    }

    private func action(_ label: String, primary: Bool, target: String?) -> some View {
        Button { finish(target) } label: {
            Text(label).lobsterFont(size: 16, weight: .semibold)
                .foregroundColor(primary ? LobsterTheme.Colors.purchaseButtonForeground : LobsterTheme.Colors.primaryText)
                .padding(.horizontal, 12).padding(.vertical, 10)
                .frame(maxWidth: .infinity, minHeight: 50)
                .background(primary ? LobsterTheme.Colors.purchasePrimary : LobsterTheme.Colors.primaryText.opacity(0.12))
                .clipShape(RoundedRectangle(cornerRadius: 15, style: .continuous))
        }.buttonStyle(.plain)
    }
}
