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

    func report(entry: String? = nil) {
        AppAnalytics.record(.ad, [.operation: entry == nil ? "impression" : "click",
                                  .placement: placement, .adID: String(id), .adRevision: String(revision),
                                  .creativeType: image == nil ? "card" : "image", .entry: entry ?? "creative"])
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

    #if DEBUG && LOBSTER_REQUIRE_ACCOUNT_LOGIN
    // A dismissal changes display frequency, not the account's campaign audience.
    @Published private var trialAudienceUntil: Int64 = 0

    func hasTrialCampaign(for user: LoginUser?) -> Bool {
        user != nil && account == Self.identity(user) && trialAudienceUntil > estimatedTime
    }
    #endif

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
            #if DEBUG && LOBSTER_REQUIRE_ACCOUNT_LOGIN
            trialAudienceUntil = 0
            #endif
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
                #if DEBUG && LOBSTER_REQUIRE_ACCOUNT_LOGIN
                trialAudienceUntil = items.filter { $0.linkUrl == MobileAd.trial }.map(\.offlineAtEpochMs).max() ?? 0
                #endif
                header = headers.contains { $0.key == closedTop } ? nil : select(headers, retaining: header)
                let modals = items.filter(\.isSheet)
                let candidates = Self.modalShownFor.contains(account) ? modals.filter { $0.key == modal?.key } : modals
                modal = select(candidates, retaining: modal)
                loadImage(for: header)
                loadImage(for: modal)
                interval = result.nextRefreshAtEpochMs - result.serverTimeEpochMs
            } else {
                #if DEBUG && LOBSTER_REQUIRE_ACCOUNT_LOGIN
                trialAudienceUntil = 0
                #endif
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
    var topVisible = false
    var canPreviewTrial = false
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

private enum TrialStyle {
    static let accent = Color(dynamicLight: 0x7039F5, dark: 0xB69BFF)
    static let ink = Color(dynamicLight: 0x19182D, dark: 0xFFFFFF)
    static let secondary = Color(dynamicLight: 0x565573, dark: 0xB5B4CC)
    static let purple = LinearGradient(colors: [0x6A50F4, 0x8651FB, 0xC27EFF].map { Color(dynamicLight: $0, dark: $0) },
                                       startPoint: .leading, endPoint: .trailing)

    static func headline(_ text: String, highlighting price: String) -> AttributedString {
        var title = AttributedString(text)
        if let highlight = title.range(of: price) {
            title[highlight].foregroundColor = accent
        }
        return title
    }
}

struct TrialEntryButton: View {
    enum Placement { case settings, usage }

    let placement: Placement
    @Environment(\.mobilePromotion) private var promotion
    @Environment(\.sizeCategory) private var sizeCategory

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
                    if sizeCategory < .extraExtraLarge {
                        Image("trial-crown").resizable().scaledToFit()
                            .frame(width: 36, height: 30)
                            .accessibilityHidden(true)
                    }
                    VStack(alignment: .leading, spacing: 3) {
                        Text(TrialStyle.headline(title, highlighting: L10n.text("trial.invitation_highlight")))
                            .lobsterFont(.cardTitle).foregroundColor(TrialStyle.ink)
                        Text(terms).lobsterFont(.caption).foregroundColor(TrialStyle.secondary)
                    }
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "arrow.right")
                        .font(.system(size: 14, weight: .bold))
                        .foregroundColor(.white)
                        .frame(width: 28, height: 28)
                        .background(Circle().fill(TrialStyle.purple))
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .background(TrialCampaignBackground(entry: true))
                .contentShape(Rectangle())
            case .usage:
                HStack(spacing: 5) {
                    Text(title).lobsterFont(.emphasis)
                        .fixedSize(horizontal: false, vertical: true)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 11, weight: .bold))
                }
                .foregroundColor(TrialStyle.accent)
                .padding(.leading, 14)
                .padding(.trailing, 11)
                .padding(.vertical, 9)
                .background(TrialCampaignBackground(entry: true)
                    .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous)))
                .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .strokeBorder(TrialStyle.accent.opacity(0.22), lineWidth: 0.5))
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
        }
        .buttonStyle(LobsterScalePressStyle())
        .accessibilityLabel(Text("\(title)\n\(terms)"))
        .accessibilityIdentifier(placement == .settings ? "trial.entry.settings" : "trial.entry.usage")
    }
}

struct TrialCampaignBackground: View {
    static let canvas = Color(dynamicLight: 0xFBFAFF, dark: 0x101019)
    var entry = false

    var body: some View {
        GeometryReader { geometry in
            let blue = Color(dynamicLight: 0xDEE4FF, dark: 0x29255A)
            let pink = Color(dynamicLight: 0xFFE3F4, dark: 0x402141)
            let radius = entry ? geometry.size.width * 0.8 : geometry.size.height * 0.65
            ZStack {
                Self.canvas
                RadialGradient(colors: [blue, blue.opacity(0)], center: .topLeading, startRadius: 0, endRadius: radius)
                RadialGradient(colors: [pink, pink.opacity(0)], center: .topTrailing, startRadius: 0, endRadius: radius)
            }
        }
        .accessibilityHidden(true)
    }
}

struct TrialCampaignBanner: View {
    let compact: Bool
    @Environment(\.sizeCategory) private var sizeCategory
    @ScaledMetric(relativeTo: .body) private var numberSize: CGFloat = 21
    private let divider = Color(dynamicLight: 0xEAE7F8, dark: 0x39374B)

    var body: some View {
        VStack(spacing: 0) {
            Text(TrialStyle.headline(L10n.text("trial.hero.title"), highlighting: L10n.text("trial.hero.highlight")))
                .lobsterFont(size: 32, weight: .bold)
                .foregroundColor(TrialStyle.ink)
                .lineLimit(sizeCategory < .extraExtraLarge ? 1 : nil)
                .minimumScaleFactor(0.76)
                .padding(.horizontal, sizeCategory < .extraExtraLarge ? 24 : 0)
                .frame(maxWidth: .infinity, minHeight: 42)
                .overlay(alignment: .top) {
                    if sizeCategory < .extraExtraLarge {
                        HStack(alignment: .top, spacing: 0) {
                            star(8, color: 0xAD86FF).offset(y: 8)
                            star(14, color: 0xAD86FF).offset(x: 2, y: -6)
                            Spacer()
                            star(13, color: 0xF184ED)
                        }
                        .padding(.horizontal, 6)
                    }
                }
                .accessibilityAddTraits(.isHeader)
            HStack(alignment: .firstTextBaseline, spacing: 5) {
                Text(L10n.text("trial.hero.subtitle")).lobsterFont(size: 18, weight: .medium).foregroundColor(TrialStyle.secondary)
                Text(L10n.text("trial.hero.credits")).lobsterFont(size: 24, weight: .bold).foregroundColor(TrialStyle.accent)
            }
            .frame(minHeight: 30)
            .padding(.top, compact ? 6 : 10)
            .accessibilityElement(children: .combine)
            benefits
                .padding(.top, compact ? 20 : 32)
            HStack(spacing: 5) {
                Image(systemName: "desktopcomputer").font(.system(size: 13)).accessibilityHidden(true)
                Text(L10n.text("trial.benefits.desktop")).lobsterFont(size: 11.5)
            }
            .foregroundColor(LobsterTheme.Colors.secondaryText)
            .padding(.top, compact ? 16 : 24)
        }
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
    }

    private func star(_ size: CGFloat, color: UInt) -> some View {
        Image("trial-star").renderingMode(.template).resizable()
            .foregroundColor(Color(dynamicLight: color, dark: color))
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }

    private var benefits: some View {
        VStack(spacing: 0) {
            benefitsHeader
            let columns = sizeCategory.isAccessibilityCategory ? 2 : 3
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: columns),
                      spacing: compact ? 12 : 18) {
                feature("trial-ppt", L10n.text("trial.benefits.ppt"))
                feature("trial-excel", L10n.text("trial.benefits.excel"))
                feature("trial-data", L10n.text("trial.benefits.data"))
                feature("trial-image", L10n.text("trial.benefits.image"))
                feature("trial-video", L10n.text("trial.benefits.video"))
                feature("trial-code", L10n.text("trial.benefits.code"))
            }
            .padding(.horizontal, 8)
            .padding(.vertical, compact ? 14 : 20)
            divider.frame(height: 1).padding(.horizontal, 9)
            if sizeCategory.isAccessibilityCategory {
                VStack(spacing: 14) { quotas }
                    .padding(.vertical, 18)
            } else {
                HStack(spacing: 0) { quotas }
                    .padding(.horizontal, 8)
                    .padding(.vertical, compact ? 14 : 18)
            }
        }
        .background(Color(dynamicLight: 0xFFFFFF, dark: 0x1C1B2A))
        .clipShape(RoundedRectangle(cornerRadius: 26))
    }

    private var benefitsHeader: some View {
        HStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 4) {
                Text(L10n.text("trial.benefits.title"))
                    .lobsterFont(size: 18, weight: .semibold)
                    .accessibilityAddTraits(.isHeader)
                Text(L10n.text("trial.benefits.subtitle"))
                    .lobsterFont(.caption)
                    .minimumScaleFactor(0.9)
            }
            .multilineTextAlignment(.leading)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, alignment: .leading)
            if sizeCategory < .extraExtraLarge {
                Image("trial-crown").resizable().scaledToFit().frame(width: compact ? 68 : 84, height: 68)
                    .accessibilityHidden(true)
            }
        }
        .foregroundColor(.white)
        .padding(.leading, 22)
        .padding(.trailing, 10)
        .frame(maxWidth: .infinity, minHeight: 72)
        .background {
            TrialStyle.purple
                .overlay(alignment: .topTrailing) {
                    ForEach([110.0, 132.0], id: \.self) { radius in
                        Circle().strokeBorder(Color.white.opacity(0.12), lineWidth: 1)
                            .frame(width: 2 * radius, height: 2 * radius)
                            .offset(x: radius, y: -radius)
                    }
                }
                .clipped()
        }
    }

    private func feature(_ image: String, _ label: String) -> some View {
        VStack(spacing: 5) {
            Image(image).resizable().scaledToFit().frame(width: 60, height: 54).accessibilityHidden(true)
            Text(label).lobsterFont(size: 14.5, weight: .semibold).foregroundColor(TrialStyle.ink)
                .frame(minHeight: 20)
        }
    }

    @ViewBuilder private var quotas: some View {
        quota(L10n.text("trial.benefits.voice_quota"), L10n.text("trial.benefits.voice"))
        if !sizeCategory.isAccessibilityCategory { divider.frame(width: 1, height: 30) }
        quota(L10n.text("trial.benefits.share_quota"), L10n.text("trial.benefits.share"))
        if !sizeCategory.isAccessibilityCategory { divider.frame(width: 1, height: 30) }
        quota(L10n.text("trial.benefits.deploy_quota"), L10n.text("trial.benefits.deploy"))
    }

    private func quota(_ value: String, _ label: String) -> some View {
        var amount = AttributedString(value)
        if let digits = amount.range(of: String(value.prefix(while: \.isNumber))) {
            amount[digits].font = .system(size: numberSize, weight: .bold)
        }
        return VStack(spacing: 4) {
            Text(amount).lobsterFont(size: 12, weight: .bold).foregroundColor(TrialStyle.accent).frame(minHeight: 27)
            Text(label).lobsterFont(size: 12.5, weight: .medium).foregroundColor(TrialStyle.secondary).frame(minHeight: 18)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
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
            Button {
                ad.report(entry: "creative")
                promotion.open(ad.linkUrl)
            } label: {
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
            .task(id: promotion.topVisible ? ad.key : nil) { @MainActor in
                if promotion.topVisible && !Task.isCancelled { ad.report() }
            }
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
                    .background(GeometryReader { proxy in
                        Color.clear
                            .onAppear { height = proxy.size.height }
                            .onChange(of: proxy.size.height) { height = $0 }
                    })
                }
                .frame(width: min(geometry.size.width, 540), height: min(height, max(0, geometry.size.height - 16)))
                .padding(.bottom, geometry.safeAreaInsets.bottom)
                .background(LobsterTheme.Colors.elevatedSurface)
                .clipShape(SheetShape())
                .accessibilityAddTraits(.isModal)
                .accessibilityAction(.escape) { finish(nil) }
                .onAppear {
                    mark()
                    ad.report()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
            .ignoresSafeArea(.container, edges: .bottom)
        }
    }

    private struct SheetShape: Shape {
        func path(in rect: CGRect) -> Path {
            Path(UIBezierPath(roundedRect: rect, byRoundingCorners: [.topLeft, .topRight],
                              cornerRadii: CGSize(width: 26, height: 26)).cgPath)
        }
    }

    @State private var height: CGFloat = 560

    private func action(_ label: String, primary: Bool, target: String?) -> some View {
        Button {
            if let target, !target.isEmpty { ad.report(entry: primary ? "primary" : "secondary") }
            finish(target)
        } label: {
            Text(label).lobsterFont(size: 16, weight: .semibold)
                .foregroundColor(primary ? LobsterTheme.Colors.purchaseButtonForeground : LobsterTheme.Colors.primaryText)
                .padding(.horizontal, 12).padding(.vertical, 10)
                .frame(maxWidth: .infinity, minHeight: 50)
                .background(primary ? LobsterTheme.Colors.purchasePrimary : LobsterTheme.Colors.primaryText.opacity(0.12))
                .clipShape(RoundedRectangle(cornerRadius: 15, style: .continuous))
        }.buttonStyle(.plain)
    }
}
