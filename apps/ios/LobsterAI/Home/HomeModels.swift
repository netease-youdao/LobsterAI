import Foundation

struct HomeContent {
    var navigationTitle: String
    var headline: String
    var inputPlaceholder: String
    var generationNotice: String
    var recommendations: [HomeRecommendation]
    var featuredCases: [HomeFeaturedCase] = []
    var quickActions: [HomeQuickAction]
    var menuItems: [HomeMenuItem]
    var recentTasks: [HomeRecentTask]
    var profile: HomeProfile

    static let empty = HomeContent(
        navigationTitle: "",
        headline: "",
        inputPlaceholder: "",
        generationNotice: "",
        recommendations: [],
        featuredCases: [],
        quickActions: [],
        menuItems: [],
        recentTasks: [],
        profile: HomeProfile(displayName: "", planName: "", avatarText: "")
    )
}

struct HomeRecommendationCase: Identifiable, Hashable {
    let id: String
    let title: String
    let outputTag: String
    let summary: String
    let prompt: String
    var recommendedSkillIDs: [String] = []
}

enum HomeCaseScope: String, Hashable {
    case desktop
    case cloud
    case all
}

struct HomeFeaturedCase: Identifiable, Hashable {
    let id: String
    let recommendationID: String
    let title: String
    let outputTag: String
    let summary: String
    let prompt: String
    let appearance: HomeRecommendationAppearance
    let scope: HomeCaseScope
    var recommendedSkillIDs: [String] = []
}

struct HomeRecommendation: Identifiable {
    let id: String
    let title: String
    let subtitle: String
    let icon: HomeIcon
    let sfSymbol: String?
    let appearance: HomeRecommendationAppearance
    let isPrimaryCapability: Bool
    let cases: [HomeRecommendationCase]
    var examples: [String] { cases.map(\.prompt) }

    init(
        id: String,
        title: String,
        subtitle: String = "",
        icon: HomeIcon,
        sfSymbol: String? = nil,
        appearance: HomeRecommendationAppearance,
        isPrimaryCapability: Bool = true,
        cases: [HomeRecommendationCase]
    ) {
        self.id = id
        self.title = title
        self.subtitle = subtitle
        self.icon = icon
        self.sfSymbol = sfSymbol
        self.appearance = appearance
        self.isPrimaryCapability = isPrimaryCapability
        self.cases = cases
    }

    init(
        id: String,
        title: String,
        icon: HomeIcon,
        appearance: HomeRecommendationAppearance,
        examples: [String]
    ) {
        self.id = id
        self.title = title
        self.subtitle = ""
        self.icon = icon
        self.sfSymbol = nil
        self.appearance = appearance
        self.isPrimaryCapability = true
        self.cases = examples.enumerated().map { index, prompt in
            HomeRecommendationCase(
                id: "\(id).\(index + 1)",
                title: title,
                outputTag: "",
                summary: prompt,
                prompt: prompt
            )
        }
    }
}

struct HomeQuickAction: Identifiable {
    var modelIconIdentity: ModelIconIdentity? = nil
    var isCustomModel = false
    let id: String
    let title: String
    let icon: HomeIcon
    let showsNotification: Bool
}

struct HomeMenuItem: Identifiable {
    let id: String
    let title: String
    let icon: HomeIcon
    let showsNotification: Bool
}

struct HomeRecentTask: Identifiable {
    let id: String
    let title: String
}

struct HomeProfile {
    let displayName: String
    let planName: String
    let avatarText: String
}

enum HomeIcon: String {
    case document
    case folder
    case search
    case computer
    case media
    case finance
    case palette
    case newTask
    case history
    case skills
    case devices
    case recentTask
    case dailyWork
    case research
    case agent
    case deepSeek
    case globe
    case photo

    var iconName: LobsterIconName {
        switch self {
        case .document: return .documentFilled
        case .folder: return .folderFilled
        case .search: return .search
        case .computer: return .computer
        case .media: return .video
        case .finance: return .homeCapabilityData
        case .palette: return .palette
        case .newTask: return .compose
        case .history: return .history
        case .skills: return .grid
        case .devices: return .devices
        case .recentTask: return .computer
        case .dailyWork: return .briefcase
        case .research: return .homeCapabilityResearch
        case .agent: return .cpu
        case .deepSeek: return .waveform
        case .globe: return .homeCapabilityWebsite
        case .photo: return .homeCapabilityImage
        }
    }
}

enum HomeRecommendationAppearance: Hashable {
    case blue
    case green
    case violet
    case pink
    case amber
}

enum HomeDrawerBadgeState: Equatable {
    case none
    case failedUnread
    case needsAttention
    case running
    case completedUnread
}
