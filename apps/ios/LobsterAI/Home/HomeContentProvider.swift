import Foundation

protocol HomeContentProviding {
    func fetchHomeContent(completion: @escaping (Result<HomeContent, Error>) -> Void)
}

struct MockHomeContentProvider: HomeContentProviding {
    func fetchHomeContent(completion: @escaping (Result<HomeContent, Error>) -> Void) {
        let dataAnalysisCases = [
            HomeRecommendationCase(
                id: "data-analysis.1",
                title: L10n.text("home.case.data.1.title"),
                outputTag: L10n.text("home.case.tag.chart_report"),
                summary: L10n.text("home.case.data.1.summary"),
                prompt: L10n.text("home.case.data.1.prompt"),
                recommendedSkillIDs: ["data-analysis", "xlsx"]
            ),
            HomeRecommendationCase(
                id: "data-analysis.2",
                title: L10n.text("home.case.data.2.title"),
                outputTag: L10n.text("home.case.tag.insight"),
                summary: L10n.text("home.case.data.2.summary"),
                prompt: L10n.text("home.case.data.2.prompt"),
                recommendedSkillIDs: ["data-analysis", "xlsx"]
            ),
            HomeRecommendationCase(
                id: "data-analysis.3",
                title: L10n.text("home.case.data.3.title"),
                outputTag: L10n.text("home.case.tag.summary"),
                summary: L10n.text("home.case.data.3.summary"),
                prompt: L10n.text("home.case.data.3.prompt"),
                recommendedSkillIDs: ["data-analysis", "xlsx"]
            )
        ]

        let deepResearchCases = [
            HomeRecommendationCase(
                id: "deep-research.1",
                title: L10n.text("home.case.research.1.title"),
                outputTag: L10n.text("home.case.tag.comparison"),
                summary: L10n.text("home.case.research.1.summary"),
                prompt: L10n.text("home.case.research.1.prompt"),
                recommendedSkillIDs: ["deep-research"]
            ),
            HomeRecommendationCase(
                id: "deep-research.2",
                title: L10n.text("home.case.research.2.title"),
                outputTag: L10n.text("home.case.tag.research_report"),
                summary: L10n.text("home.case.research.2.summary"),
                prompt: L10n.text("home.case.research.2.prompt"),
                recommendedSkillIDs: ["deep-research"]
            ),
            HomeRecommendationCase(
                id: "deep-research.3",
                title: L10n.text("home.case.research.3.title"),
                outputTag: L10n.text("home.case.tag.briefing"),
                summary: L10n.text("home.case.research.3.summary"),
                prompt: L10n.text("home.case.research.3.prompt"),
                recommendedSkillIDs: ["deep-research"]
            )
        ]

        let createWebsiteCases = [
            HomeRecommendationCase(
                id: "create-website.1",
                title: L10n.text("home.case.web.1.title"),
                outputTag: L10n.text("home.case.tag.web_page"),
                summary: L10n.text("home.case.web.1.summary"),
                prompt: L10n.text("home.case.web.1.prompt"),
                recommendedSkillIDs: ["web-builder", "frontend-design"]
            ),
            HomeRecommendationCase(
                id: "create-website.2",
                title: L10n.text("home.case.web.2.title"),
                outputTag: L10n.text("home.case.tag.landing_page"),
                summary: L10n.text("home.case.web.2.summary"),
                prompt: L10n.text("home.case.web.2.prompt"),
                recommendedSkillIDs: ["web-builder", "frontend-design"]
            ),
            HomeRecommendationCase(
                id: "create-website.3",
                title: L10n.text("home.case.web.3.title"),
                outputTag: L10n.text("home.case.tag.prototype"),
                summary: L10n.text("home.case.web.3.summary"),
                prompt: L10n.text("home.case.web.3.prompt"),
                recommendedSkillIDs: ["web-builder", "frontend-design"]
            )
        ]

        let imageCreationCases = [
            HomeRecommendationCase(
                id: "image-creation.1",
                title: L10n.text("home.case.image.1.title"),
                outputTag: L10n.text("home.case.tag.poster"),
                summary: L10n.text("home.case.image.1.summary"),
                prompt: L10n.text("home.case.image.1.prompt"),
                recommendedSkillIDs: ["image-gen"]
            ),
            HomeRecommendationCase(
                id: "image-creation.2",
                title: L10n.text("home.case.image.2.title"),
                outputTag: L10n.text("home.case.tag.visuals"),
                summary: L10n.text("home.case.image.2.summary"),
                prompt: L10n.text("home.case.image.2.prompt"),
                recommendedSkillIDs: ["image-gen"]
            ),
            HomeRecommendationCase(
                id: "image-creation.3",
                title: L10n.text("home.case.image.3.title"),
                outputTag: L10n.text("home.case.tag.storyboard"),
                summary: L10n.text("home.case.image.3.summary"),
                prompt: L10n.text("home.case.image.3.prompt"),
                recommendedSkillIDs: ["image-gen"]
            )
        ]

        let dailyWorkCases = [
            HomeRecommendationCase(
                id: "daily-work.1",
                title: L10n.text("home.case.daily.1.title"),
                outputTag: L10n.text("home.case.tag.local_files"),
                summary: L10n.text("home.case.daily.1.summary"),
                prompt: L10n.text("home.case.daily.1.prompt")
            ),
            HomeRecommendationCase(
                id: "daily-work.2",
                title: L10n.text("home.case.daily.2.title"),
                outputTag: L10n.text("home.case.tag.work_plan"),
                summary: L10n.text("home.case.daily.2.summary"),
                prompt: L10n.text("home.case.daily.2.prompt")
            ),
            HomeRecommendationCase(
                id: "daily-work.3",
                title: L10n.text("home.case.daily.3.title"),
                outputTag: L10n.text("home.case.tag.action_items"),
                summary: L10n.text("home.case.daily.3.summary"),
                prompt: L10n.text("home.case.daily.3.prompt")
            )
        ]

        let featuredCases: [HomeFeaturedCase] = [
            // Desktop-first curated showcase (2 shuffle pages x 3 cards)
            Self.featured(from: dailyWorkCases[0], recommendationID: "daily-work", appearance: .pink, scope: .desktop),
            Self.featured(from: deepResearchCases[0], recommendationID: "deep-research", appearance: .violet, scope: .desktop),
            Self.featured(from: dailyWorkCases[2], recommendationID: "daily-work", appearance: .pink, scope: .desktop),
            Self.featured(from: dataAnalysisCases[0], recommendationID: "data-analysis", appearance: .green, scope: .desktop),
            Self.featured(from: createWebsiteCases[0], recommendationID: "create-website", appearance: .blue, scope: .desktop),
            Self.featured(from: imageCreationCases[0], recommendationID: "image-creation", appearance: .amber, scope: .desktop),
            // Cloud-first curated showcase (2 shuffle pages x 3 cards)
            Self.featured(from: deepResearchCases[0], recommendationID: "deep-research", appearance: .violet, scope: .cloud),
            Self.featured(from: createWebsiteCases[2], recommendationID: "create-website", appearance: .blue, scope: .cloud),
            Self.featured(from: dataAnalysisCases[0], recommendationID: "data-analysis", appearance: .green, scope: .cloud),
            Self.featured(from: imageCreationCases[1], recommendationID: "image-creation", appearance: .amber, scope: .cloud),
            Self.featured(from: deepResearchCases[1], recommendationID: "deep-research", appearance: .violet, scope: .cloud),
            Self.featured(from: createWebsiteCases[1], recommendationID: "create-website", appearance: .blue, scope: .cloud)
        ]

        completion(.success(HomeContent(
            navigationTitle: "",
            headline: L10n.text("home.headline"),
            inputPlaceholder: L10n.text("home.input.placeholder"),
            generationNotice: L10n.text("home.generation_notice"),
            recommendations: [
                HomeRecommendation(
                    id: "data-analysis",
                    title: L10n.text("home.capability.data_analysis"),
                    subtitle: L10n.text("home.capability.data_analysis.subtitle"),
                    icon: .finance,
                    appearance: .green,
                    isPrimaryCapability: true,
                    cases: dataAnalysisCases
                ),
                HomeRecommendation(
                    id: "deep-research",
                    title: L10n.text("home.capability.deep_research"),
                    subtitle: L10n.text("home.capability.deep_research.subtitle"),
                    icon: .research,
                    appearance: .violet,
                    isPrimaryCapability: true,
                    cases: deepResearchCases
                ),
                HomeRecommendation(
                    id: "create-website",
                    title: L10n.text("home.capability.create_website"),
                    subtitle: L10n.text("home.capability.create_website.subtitle"),
                    icon: .globe,
                    appearance: .blue,
                    isPrimaryCapability: true,
                    cases: createWebsiteCases
                ),
                HomeRecommendation(
                    id: "image-creation",
                    title: L10n.text("home.capability.image_creation"),
                    subtitle: L10n.text("home.capability.image_creation.subtitle"),
                    icon: .photo,
                    appearance: .amber,
                    isPrimaryCapability: true,
                    cases: imageCreationCases
                ),
                HomeRecommendation(
                    id: "daily-work",
                    title: L10n.text("home.capability.daily_work"),
                    subtitle: L10n.text("home.capability.daily_work.subtitle"),
                    icon: .dailyWork,
                    appearance: .pink,
                    isPrimaryCapability: false,
                    cases: dailyWorkCases
                )
            ],
            featuredCases: featuredCases,
            quickActions: [
                HomeQuickAction(id: "connect-computer", title: L10n.text("home.quick_action.connect_computer"), icon: .computer, showsNotification: true)
            ],
            menuItems: [
                HomeMenuItem(id: "new-task", title: L10n.text("home.menu.new_task"), icon: .newTask, showsNotification: false),
                HomeMenuItem(id: "search-task", title: L10n.text("home.menu.search_task"), icon: .search, showsNotification: false),
                HomeMenuItem(id: "devices", title: L10n.text("home.menu.devices"), icon: .devices, showsNotification: false)
            ],
            recentTasks: [],
            profile: HomeProfile(displayName: "充寅尧", planName: L10n.text("home.plan.free"), avatarText: "充")
        )))
    }

    private static func featured(
        from item: HomeRecommendationCase,
        recommendationID: String,
        appearance: HomeRecommendationAppearance,
        scope: HomeCaseScope
    ) -> HomeFeaturedCase {
        HomeFeaturedCase(
            id: "\(scope.rawValue).\(item.id)",
            recommendationID: recommendationID,
            title: item.title,
            outputTag: item.outputTag,
            summary: item.summary,
            prompt: item.prompt,
            appearance: appearance,
            scope: scope,
            recommendedSkillIDs: item.recommendedSkillIDs
        )
    }
}
