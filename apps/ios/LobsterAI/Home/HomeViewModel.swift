import Combine
import Foundation
import os.log

final class HomeViewModel: ObservableObject {
    @Published private(set) var content = HomeContent.empty
    @Published private(set) var isLoading = false
    @Published private(set) var errorMessage: String?
    @Published var draft = ""

    private let provider: HomeContentProviding
    let voiceInput: VoiceInputController

    init(provider: HomeContentProviding, voiceInput: VoiceInputController = VoiceInputController()) {
        self.provider = provider
        self.voiceInput = voiceInput
        load()
    }

    func load() {
        var completedSynchronously = false
        provider.fetchHomeContent { [weak self] result in
            let apply = {
                guard let self = self else { return }
                self.isLoading = false
                switch result {
                case .success(let content):
                    self.content = content
                    self.errorMessage = nil
                    os_log(
                        "Home content load succeeded; recommendation_count=%{public}ld",
                        log: AppLog.home,
                        type: .info,
                        content.recommendations.count
                    )
                case .failure(let error):
                    self.errorMessage = error.localizedDescription
                    os_log("Home content load failed", log: AppLog.home, type: .error)
                }
            }
            if Thread.isMainThread {
                completedSynchronously = true
                apply()
            } else {
                DispatchQueue.main.async(execute: apply)
            }
        }
        if !completedSynchronously {
            isLoading = true
            os_log("Home content load started", log: AppLog.home, type: .info)
        }
    }

    func selectRecommendationExample(_ example: String) {
        // Selecting a text example is an explicit return to text input, even
        // when it matches the existing draft. Ignore any pending voice result.
        voiceInput.cancel()
        ComposerInputModeStore.shared.select(.text)
        draft = example
    }

    func selectQuickAction(_ action: HomeQuickAction) {
        draft = action.title
    }

}
