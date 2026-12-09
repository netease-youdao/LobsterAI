import Foundation
import CoreGraphics

enum ConversationShareError: LocalizedError {
    case unavailable, changed, timeout, rendering, tooLarge, image
    var errorDescription: String? {
        switch self {
        case .unavailable: return L10n.text("conversation.share.unavailable")
        case .changed: return L10n.text("conversation.share.changed")
        case .timeout: return L10n.text("conversation.share.timeout")
        case .rendering: return L10n.text("conversation.share.failed")
        case .tooLarge: return L10n.text("conversation.share.too_large")
        case .image: return L10n.text("conversation.share.image_failed")
        }
    }
}

/// A visible question or complete response, never an individual tool/thinking fragment.
struct ConversationShareSelection: Identifiable {
    let id: String
    let messages: [RemoteMessage]
    let isUser: Bool
    let eligible: Bool

    private static func isProcessOnly(_ message: RemoteMessage) -> Bool {
        !message.blocks.isEmpty && message.blocks.allSatisfy {
            ["thinking", "tool_input", "tool_output", "tool"].contains($0.type)
        }
    }

    static func blocks(_ message: RemoteMessage) -> [RemoteContentBlock] {
        message.blocks.filter {
            ["text", "markdown", "attachment", "artifact", "error", "notice"].contains($0.type)
                && $0.text?.trimmingCharacters(in: .whitespacesAndNewlines) != "请升级 App 查看完整内容"
        }
    }

    static func make(messages: [RemoteMessageItem], run: RemoteSessionRun?, hasEarlierMessages: Bool = false, isPartial: Bool = false) -> [Self] {
        let latestUser = RemoteActivityPresentation.latestUserMessage(in: messages)
        let groups = RemoteActivityTimingStore.groups(messages)
        return groups.enumerated().compactMap { index, group in
            let values = group.compactMap { item -> RemoteMessage? in
                if case .message(let message) = item { return message }; return nil
            }
            guard let first = values.first,
                  values.contains(where: { !blocks($0).isEmpty || !$0.preview.isEmpty }) else { return nil }
            let active = RemoteActivityPresentation.isActive(
                messages: values, run: run, latestUser: latestUser, continuation: nil)
            // A history page may start halfway through a response, or retain an older
            // window with a gap. Never label that visible fragment a complete response.
            let boundary = index > 0 ? groups[index - 1].last : nil
            let ordinals = ([boundary].compactMap { $0 } + group).map(\.displayOrdinal)
            let hasGap = zip(ordinals, ordinals.dropFirst()).contains {
                RemoteDecimalString.successor(of: $0) != RemoteDecimalString.normalized($1)
            }
            let incompleteHistory = hasEarlierMessages && first.role != "user" && (index == 0 || hasGap)
            let eligible = !isPartial && !incompleteHistory && values.count == group.count && !active && values.allSatisfy {
                // Finished runs can retain a streaming status on process fragments.
                // They are never exported; the active-response check above still
                // blocks live/unknown runs, and exported content must be complete.
                $0.contentState == "complete" && ($0.status != "streaming" || isProcessOnly($0))
                    && $0.blocks.allSatisfy { ["text", "markdown", "attachment", "artifact", "error", "notice", "thinking", "tool_input", "tool_output", "tool"].contains($0.type) }
                    && ($0.preview.isEmpty || !blocks($0).isEmpty || isProcessOnly($0))
                    && !$0.blocks.contains { $0.text == "请升级 App 查看完整内容" }
            }
            return Self(id: first.id, messages: values, isUser: first.role == "user", eligible: eligible)
        }
    }

    static func defaults(in rows: [Self], messageID: String) -> Set<String> {
        guard let index = rows.firstIndex(where: { $0.messages.contains { $0.id == messageID } }),
              rows[index].eligible else { return [] }
        var result: Set<String> = [rows[index].id]
        if !rows[index].isUser, index > 0, rows[index - 1].isUser, rows[index - 1].eligible {
            let questionRun = rows[index - 1].messages.first?.runId
            let responseRun = rows[index].messages.first?.runId
            if questionRun == nil || responseRun == nil || questionRun == responseRun {
                result.insert(rows[index - 1].id)
            }
        }
        return result
    }
}

struct ConversationShareBlock {
    enum Content { case text(String, markdown: Bool), image(URL), file(String) }
    let id: String
    let content: Content
}

struct ConversationShareMessage {
    let isUser: Bool
    let blocks: [ConversationShareBlock]
}

/// Budget applies to the final bitmap too, not just the temporary capture strips.
struct ConversationShareGeometry {
    static let width: CGFloat = 540
    static let stripHeight: CGFloat = 600
    let height: Int
    let pixelWidth: Int
    let pixelHeight: Int
    var scale: CGFloat { CGFloat(pixelWidth) / Self.width }

    init(height: Double) throws {
        guard height.isFinite, height > 0, height <= 100_000 else { throw ConversationShareError.tooLarge }
        self.height = Int(ceil(height))
        // Whole-number scale avoids seams from fractional source-pixel boundaries.
        let width = Double(Self.width)
        if width * Double(self.height) * 4 <= 24_000_000 && self.height * 2 <= 32_000 {
            pixelWidth = 1080; pixelHeight = self.height * 2
        } else if width * Double(self.height) <= 24_000_000 && self.height <= 32_000 {
            pixelWidth = 540; pixelHeight = self.height
        } else { throw ConversationShareError.tooLarge }
    }

    /// All capture ranges cover [0, height) exactly once, including a short last strip.
    var strips: [Range<Int>] {
        stride(from: 0, to: height, by: Int(Self.stripHeight)).map {
            $0..<min($0 + Int(Self.stripHeight), height)
        }
    }
}
