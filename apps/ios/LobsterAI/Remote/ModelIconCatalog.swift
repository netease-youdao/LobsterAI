import Foundation

/// Presentation identity only; modelRef is an opaque routing token, never a model ID.
struct ModelIconIdentity: Equatable {
    let name: String
    var provider: String? = nil
    var modelID: String? = nil
}

struct ModelIconVariant: Decodable {
    let displayName: String?
    let iconKey: String?
}

struct ModelIconEntry: Decodable {
    let modelId: String?
    let displayName: String?
    let iconKey: String?
    let providers: [String: ModelIconVariant]?
    let requiresProviderKey: Bool?
}

struct ModelIconCatalog: Decodable {
    struct Payload: Decodable { let value: [String: ModelIconEntry] }
    let data: Payload

    static func normalized(_ value: String) -> String {
        value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    // Exact provider keys from desktop providers/constants.ts and providers/uiRegistry.tsx.
    static func providerIcon(_ provider: String?) -> String? {
        guard let provider = provider else { return nil }
        return ["openai": "OpenAI", "anthropic": "Anthropic", "deepseek": "DeepSeek",
                "qwen": "Qwen", "zhipu": "Zhipu", "qianfan": "Qianfan", "volcengine": "Volcengine",
                "moonshot": "Moonshot", "minimax": "MiniMax", "gemini": "Gemini", "ollama": "Ollama",
                "openrouter": "OpenRouter", "github-copilot": "GitHubCopilot", "youdaozhiyun": "YouDaoZhiYun",
                "happyhorse": "HappyHorse", "xai": "Xai", "stepfun": "Stepfun", "xiaomi": "Xiaomi",
                "doubao": "Doubao", "lm-studio": "LmStudio", "custom": "Custom"][normalized(provider)]
    }

    func iconKey(for identity: ModelIconIdentity) -> String? {
        // The exact public ID is authoritative, including its case and channel suffix.
        // A known but ambiguous entry must not borrow a different model's icon.
        if let id = identity.modelID, let entry = data.value[id] {
            if entry.requiresProviderKey != true, let icon = entry.iconKey { return icon }
            guard let provider = identity.provider?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
                  !provider.isEmpty else { return nil }
            return entry.providers?[provider]?.iconKey
        }
        // Old desktops and newly introduced models may have no mapped public ID yet.
        // Preserve the existing icon-only compatibility; never infer an execution ID.
        return legacyIconKey(for: identity)
    }

    private func legacyIconKey(for identity: ModelIconIdentity) -> String? {
        let name = Self.normalized(identity.name)
        let matches: [ModelIconEntry]
        guard !name.isEmpty else { return Self.desktopFallback(for: identity) }
        matches = data.value.filter { id, entry in
            Self.normalized(id) == name || entry.displayName.map(Self.normalized) == name ||
                entry.providers?.values.contains { $0.displayName.map(Self.normalized) == name } == true
        }.map(\.value)
        guard !matches.isEmpty else { return Self.desktopFallback(for: identity) }
        let presetKeys = Set(matches.compactMap(\.iconKey).filter { ["BalancedModel", "UltimateModel"].contains($0) })
        if presetKeys.count == 1 { return presetKeys.first }
        if let provider = Self.providerIcon(identity.provider) { return provider }
        let keys = Set(matches.flatMap { entry -> [String] in
            if entry.requiresProviderKey != true, let icon = entry.iconKey { return [icon] }
            return (entry.providers ?? [:]).values.compactMap(\.iconKey)
        })
        // A same-name model may be hosted by different providers. Never pick by dictionary order.
        return keys.count == 1 ? keys.first : Self.desktopFallback(for: identity)
    }

    static func desktopFallback(for identity: ModelIconIdentity) -> String? {
        let name = normalized(identity.name)
        if ["快速", "fast"].contains(name) { return "BalancedModel" }
        if ["旗舰", "flagship"].contains(name) { return "UltimateModel" }
        if let provider = providerIcon(identity.provider) { return provider }
        let hints: [(String, [String])] = [
            ("Doubao", ["doubao", "豆包"]), ("DeepSeek", ["deepseek"]), ("MiniMax", ["minimax"]),
            ("Moonshot", ["kimi", "moonshot"]), ("Zhipu", ["glm", "zhipu"]),
            ("Qwen", ["qwen", "qwq", "qvq"]), ("Anthropic", ["claude", "anthropic"]),
            ("Gemini", ["gemini"]), ("OpenAI", ["gpt", "openai"]), ("YouDaoZhiYun", ["hy3", "youdao"])
        ]
        return hints.first { $0.1.contains(where: name.contains) }?.0
    }
}
