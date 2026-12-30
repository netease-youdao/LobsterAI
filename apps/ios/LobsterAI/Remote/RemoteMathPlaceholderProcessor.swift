import Foundation

enum RemoteMathPlaceholderProcessor {
    struct Formula: Equatable {
        let latex: String
        let isDisplay: Bool
    }

    struct Result: Equatable {
        let markdown: String
        let formulas: [Formula]
    }

    private static let formulaPattern = try! NSRegularExpression(
        pattern: #"(?s)\$\$(.+?)\$\$|\\\[(.+?)\\\]|\\\((.+?)\\\)|(?<!\\)\$(?!\$|\s)([^$\n]*?\S)(?<!\\)\$"#
    )
    private static let codePattern = try! NSRegularExpression(
        pattern: #"(?s)```.*?```|~~~.*?~~~|`[^`\n]*`"#
    )

    static func token(_ index: Int) -> String {
        "LOBSTERMATHTOKEN\(index)END"
    }

    static func protect(_ source: String) -> Result {
        let protectedCode = replaceMatches(in: source, expression: codePattern) { index, _ in
            "LOBSTERCODETOKEN\(index)END"
        }
        var formulas = [Formula]()
        let protectedMath = replaceMatches(in: protectedCode.value, expression: formulaPattern) { _, match in
            let nsValue = protectedCode.value as NSString
            let full = nsValue.substring(with: match.range(at: 0))
            let isDisplay = full.hasPrefix("$$") || full.hasPrefix("\\[")
            let captureIndexes = isDisplay ? [1, 2] : [3, 4]
            let latex = captureIndexes.compactMap { captureIndex -> String? in
                let range = match.range(at: captureIndex)
                return range.location == NSNotFound ? nil : nsValue.substring(with: range)
            }.first ?? full
            let placeholder = token(formulas.count)
            formulas.append(Formula(latex: latex, isDisplay: isDisplay))
            return placeholder
        }
        var markdown = protectedMath.value
        protectedCode.matches.enumerated().forEach { index, value in
            markdown = markdown.replacingOccurrences(of: "LOBSTERCODETOKEN\(index)END", with: value)
        }
        return Result(markdown: markdown, formulas: formulas)
    }

    private static func replaceMatches(
        in value: String,
        expression: NSRegularExpression,
        replacement: (Int, NSTextCheckingResult) -> String
    ) -> (value: String, matches: [String]) {
        let nsValue = value as NSString
        let matches = expression.matches(in: value, range: NSRange(location: 0, length: nsValue.length))
        var output = value
        var originals = [String]()
        matches.enumerated().reversed().forEach { index, match in
            let original = nsValue.substring(with: match.range(at: 0))
            originals.insert(original, at: 0)
            guard let range = Range(match.range(at: 0), in: output) else { return }
            output.replaceSubrange(range, with: replacement(index, match))
        }
        return (output, originals)
    }
}

enum RemoteMarkdownQuotedStrong {
    // Give CommonMark a word character inside the delimiters of 字**“词”**字.
    // Match complete pairs so a streaming fragment cannot consume a later span.
    private static let quoted = try! NSRegularExpression(
        // In **“猫”**粗体** the middle delimiter already opens a complete word.
        pattern: #"(?<![\\*])\*\*(“[^*\r\n]*”|‘[^*\r\n]*’|「[^*\r\n]*」|『[^*\r\n]*』)\*\*(?!\*|[^\s*]+\*\*(?=\s|$))"#
    )

    static func render(_ source: String, using parse: (String) throws -> String) rethrows -> String {
        guard source.contains("**") else { return try parse(source) }
        let range = NSRange(source.startIndex..., in: source)
        guard quoted.firstMatch(in: source, range: range) != nil else { return try parse(source) }

        let marker = "Q" + UUID().uuidString
        let markdown = quoted.stringByReplacingMatches(in: source, range: range, withTemplate: "**\(marker)$1\(marker)**")
        return try parse(markdown).replacingOccurrences(of: marker, with: "")
    }
}

/// Extracts GitHub-flavored pipe tables before Down parses the remaining
/// CommonMark. Down intentionally ships without the GFM table extension.
enum RemoteMarkdownTableProcessor {
    enum Alignment: Equatable {
        case leading
        case center
        case trailing
    }

    struct Table: Equatable {
        let headers: [String]
        let alignments: [Alignment]
        let rows: [[String]]
    }

    struct Result: Equatable {
        let markdown: String
        let tables: [Table]
    }

    static func token(_ index: Int) -> String {
        "LOBSTERTABLETOKEN\(index)END"
    }

    static func extract(from source: String) -> Result {
        let lines = source.components(separatedBy: .newlines)
        var output = [String]()
        var tables = [Table]()
        var index = 0
        var fenceMarker: String?

        while index < lines.count {
            let line = lines[index]
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if let marker = fenceMarker {
                output.append(line)
                if trimmed.hasPrefix(marker) { fenceMarker = nil }
                index += 1
                continue
            }
            if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
                fenceMarker = String(trimmed.prefix(3))
                output.append(line)
                index += 1
                continue
            }

            guard index + 1 < lines.count,
                  containsDivider(in: line),
                  let headers = cells(in: line), headers.count >= 2,
                  let separators = cells(in: lines[index + 1]),
                  separators.count == headers.count,
                  separators.allSatisfy(isSeparator) else {
                output.append(line)
                index += 1
                continue
            }

            var rows = [[String]]()
            var rowIndex = index + 2
            while rowIndex < lines.count,
                  containsDivider(in: lines[rowIndex]),
                  let values = cells(in: lines[rowIndex]) {
                var normalized = Array(values.prefix(headers.count))
                if normalized.count < headers.count {
                    normalized.append(contentsOf: repeatElement("", count: headers.count - normalized.count))
                }
                rows.append(normalized)
                rowIndex += 1
            }
            let table = Table(
                headers: headers,
                alignments: separators.map(alignment),
                rows: rows
            )
            let placeholder = token(tables.count)
            tables.append(table)
            if output.last?.isEmpty == false { output.append("") }
            output.append(placeholder)
            output.append("")
            index = rowIndex
        }

        return Result(markdown: output.joined(separator: "\n"), tables: tables)
    }

    private static func containsDivider(in line: String) -> Bool {
        var escaped = false
        var codeTicks = 0
        for character in line {
            if escaped { escaped = false; continue }
            if character == "\\" { escaped = true; continue }
            if character == "`" { codeTicks ^= 1; continue }
            if character == "|", codeTicks == 0 { return true }
        }
        return false
    }

    private static func cells(in line: String) -> [String]? {
        var values = [String]()
        var value = ""
        var escaped = false
        var codeTicks = 0
        for character in line.trimmingCharacters(in: .whitespaces) {
            if escaped {
                value.append("\\")
                value.append(character)
                escaped = false
            } else if character == "\\" {
                escaped = true
            } else if character == "`" {
                codeTicks ^= 1
                value.append(character)
            } else if character == "|", codeTicks == 0 {
                values.append(value.trimmingCharacters(in: .whitespaces))
                value = ""
            } else {
                value.append(character)
            }
        }
        if escaped { value.append("\\") }
        values.append(value.trimmingCharacters(in: .whitespaces))
        if values.first?.isEmpty == true { values.removeFirst() }
        if values.last?.isEmpty == true { values.removeLast() }
        return values.isEmpty ? nil : values
    }

    private static func isSeparator(_ value: String) -> Bool {
        var candidate = value.trimmingCharacters(in: .whitespaces)
        if candidate.hasPrefix(":") { candidate.removeFirst() }
        if candidate.hasSuffix(":") { candidate.removeLast() }
        return candidate.count >= 3 && candidate.allSatisfy { $0 == "-" }
    }

    private static func alignment(_ value: String) -> Alignment {
        let candidate = value.trimmingCharacters(in: .whitespaces)
        if candidate.hasPrefix(":"), candidate.hasSuffix(":") { return .center }
        if candidate.hasSuffix(":") { return .trailing }
        return .leading
    }
}

enum RemoteDocumentGenerationInjector {
    static func inject(generation: String, marker: String, into document: String) -> String? {
        guard let markerRange = document.range(of: marker, options: .backwards) else { return nil }
        var output = document
        output.replaceSubrange(markerRange, with: generation)
        return output
    }
}

/// Allows disclosure structure through the safe Markdown renderer without allowing
/// arbitrary HTML or attributes. Blank lines keep Markdown inside HTML blocks parseable.
enum RemoteMarkdownDisclosureProcessor {
    struct Result {
        let markdown: String
        let replacements: [(token: String, html: String)]

        func restore(in html: String) -> String {
            replacements.reduce(html) { result, replacement in
                result
                    .replacingOccurrences(of: "<p>\(replacement.token)</p>", with: replacement.html)
            }
        }
    }

    static func protect(_ source: String) -> Result {
        // Consume code before looking for tags, including unfinished streaming fences.
        let container = #"(?: {0,3}>[ \t]?)*(?: {0,3}(?:[-+*]|\d+[.)])[ \t]+)?"#
        let fence = #"(?m)^"# + container + #" {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^(?: {0,3}>[ \t]?)* {0,3}\1[`~]*[ \t]*(?:\n|$)|\z)"#
        let code = #"(`+)(?!`)[\s\S]*?(?<!`)\2(?!`)|(?m)^(?: {4}|\t)[^\n]*"#
        let comment = #"<!--[\s\S]*?(?:-->|\z)"#
        let tag = #"(?<!\\)</?(?:details|summary)(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>"#
        let expression = try! NSRegularExpression(
            pattern: [fence, code, comment, tag].joined(separator: "|"),
            options: [.caseInsensitive]
        )
        let nsSource = source as NSString
        let matches = expression.matches(in: source, range: NSRange(location: 0, length: nsSource.length))
        let prefix = "LOBSTERDISCLOSURE" + UUID().uuidString.replacingOccurrences(of: "-", with: "")
        var markdown = source
        var replacements = [(token: String, html: String)]()
        for match in matches.reversed() {
            let tag = nsSource.substring(with: match.range)
            guard tag.hasPrefix("<"), !tag.hasPrefix("<!--"),
                  let range = Range(match.range, in: markdown) else { continue }
            let lower = tag.lowercased()
            let isDetails = lower.hasPrefix("<details") || lower.hasPrefix("</details")
            let name = isDetails ? "details" : "summary"
            // Only the boolean open attribute is retained; event handlers, styles,
            // URLs and other source attributes never reach the generated document.
            let hasOpen = isDetails && tag.range(
                of: #"^<details\s+(?:[^\s=/>]+(?:\s*=\s*(?:\"[^\"]*\"|'[^']*'|[^\s>]+))?\s+)*open(?:\s|=|/?>)"#,
                options: [.regularExpression, .caseInsensitive]
            ) != nil
            let html = lower.hasPrefix("</") ? "</\(name)>" : "<\(name)\(hasOpen ? " open" : "")>"
            let token = "\(prefix)TOKEN\(replacements.count)END"
            replacements.append((token, html))
            markdown.replaceSubrange(range, with: "\n\n\(token)\n\n")
        }
        return Result(markdown: markdown, replacements: replacements)
    }
}

/// Artifact metadata exposed to the Markdown link preprocessor so local file links
/// in model output can bind directly to synced deliverables instead of turning into
/// dead blue `<a href="">` tags.
struct RemoteMarkdownArtifactLinkContext: Equatable {
    enum Availability: String, Equatable {
        case ready
        case desktopOnly = "desktop_only"
        case syncing
        case notSynced = "not_synced"
        case unavailable
        case deliveryLimit = "delivery_limit"
        case transferBusy = "transfer_busy"
        case sourceChanged = "source_changed"
        case syncUnavailable = "sync_unavailable"

        // The same reason drives the card subtitle and Markdown link feedback.
        static func deliveryIssue(_ reason: String?) -> Self? {
            switch reason?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
            case "file_too_large", "size_limit_exceeded", "quota_exceeded", "artifact_count_limit",
                 "task_file_quota_exceeded", "account_file_quota_exceeded", "account_file_count_limit",
                 "upload_daily_quota_exceeded", "unbound_file_quota_exceeded": return .deliveryLimit
            case "file_transfer_busy": return .transferBusy
            case "file_source_changed": return .sourceChanged
            case "file_inspection_unavailable", "file_limit_service_unavailable", "nos_private_storage_unavailable":
                return .syncUnavailable
            default: return nil
            }
        }

        static func remoteFile(_ availability: String?, reason: String?, syncState: String? = nil) -> Self {
            let normalizedAvailability = availability?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if normalizedAvailability == "ready" { return .ready }
            if normalizedAvailability == "missing" || normalizedAvailability == "deleted" { return .unavailable }
            if let issue = deliveryIssue(reason) { return issue }
            let normalizedReason = reason?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let hasReason = normalizedReason?.isEmpty == false
            if normalizedReason == "upload_pending" || normalizedReason == "sync_pending" { return .syncing }
            let normalizedSyncState = syncState?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let hasSyncState = normalizedSyncState?.isEmpty == false
            if !hasReason {
                switch normalizedSyncState {
                case "pending", "uploading", "validating": return .syncing
                default: break
                }
            }
            if normalizedAvailability == "desktop_only" {
                // The desktop can project a local file before its publication job is visible.
                return !hasReason && !hasSyncState ? .notSynced : .desktopOnly
            }
            return .unavailable
        }

        var linkFeedback: String {
            switch self {
            case .deliveryLimit: return L10n.text("remote.delivery.limit")
            case .transferBusy: return L10n.text("remote.delivery.transferBusy")
            case .sourceChanged: return L10n.text("remote.delivery.sourceChanged")
            case .syncUnavailable: return L10n.text("artifact.status.syncUnavailable")
            case .desktopOnly: return L10n.text("artifact.link.desktopOnly")
            case .syncing: return L10n.text("artifact.link.syncing")
            case .notSynced: return L10n.text("artifact.link.notSynced")
            case .unavailable, .ready: return L10n.text("artifact.link.unavailable")
            }
        }
    }

    struct Entry: Equatable {
        let id: String
        let fileName: String
        let availability: Availability
        let canOpen: Bool
    }

    static let empty = RemoteMarkdownArtifactLinkContext(entries: [])

    let entries: [Entry]

    var cacheFingerprint: String {
        guard !entries.isEmpty else { return "" }
        return entries.map { "\($0.id):\($0.fileName):\($0.availability.rawValue):\($0.canOpen ? "1" : "0")" }
            .joined(separator: "|")
    }

    func match(fileName candidateName: String, label: String) -> Entry? {
        let targets = [candidateName, label]
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
            .filter { !$0.isEmpty }
        guard !targets.isEmpty else { return nil }
        var fallback: Entry?
        for target in targets {
            for entry in entries {
                let entryName = (entry.fileName as NSString).lastPathComponent
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                    .lowercased()
                guard !entryName.isEmpty, entryName == target else { continue }
                if entry.canOpen { return entry }
                if fallback == nil { fallback = entry }
            }
        }
        return fallback
    }
}

/// Rewrites non-web Markdown links before `Down(.safe)` runs so `file://`, relative paths,
/// localhost URLs, `kit://`, `#artifact-*`, and invalid schemes never render as unclickable
/// blue links. Matched deliverables become interactive chips bound to the native previewer.
enum RemoteMarkdownLinkProcessor {
    struct Replacement: Equatable {
        let token: String
        let html: String
    }

    struct Result: Equatable {
        let markdown: String
        let replacements: [Replacement]

        func restore(in html: String) -> String {
            var output = html
            for replacement in replacements {
                output = output.replacingOccurrences(of: replacement.token, with: replacement.html)
            }
            return output
        }
    }

    private static let commonWebTLDs: Set<String> = [
        "com", "net", "org", "io", "cn", "co", "ai", "app", "dev", "gov", "edu", "me", "tv", "cc", "xyz", "info"
    ]

    private static let miniFileSVG = #"<svg class="md-chip-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z"/></svg>"#

    private static let miniComputerSVG = #"<svg class="md-chip-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M7 20h10"/><path d="M12 16v4"/></svg>"#

    static func protect(
        _ source: String,
        context: RemoteMarkdownArtifactLinkContext = .empty,
        suppressStandaloneMatchedLines: Bool = true
    ) -> Result {
        guard source.contains("](") || source.contains("<") || source.contains("MEDIA:") else {
            return Result(markdown: source, replacements: [])
        }
        let cleaned = suppressStandaloneMatchedLines && !context.entries.isEmpty
            ? stripStandaloneMatchedArtifactLines(in: source, context: context)
            : source

        let tokenPrefix = "LOBSTERLINK" + UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(10)
        var replacements: [Replacement] = []
        let lines = cleaned.components(separatedBy: "\n")
        var outputLines: [String] = []
        outputLines.reserveCapacity(lines.count)
        var fence: (character: Character, count: Int)?

        for line in lines {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if let active = fence {
                outputLines.append(line)
                if trimmed.first == active.character {
                    let count = trimmed.prefix(while: { $0 == active.character }).count
                    if count >= active.count,
                       trimmed.dropFirst(count).trimmingCharacters(in: .whitespaces).isEmpty {
                        fence = nil
                    }
                }
                continue
            }
            if let first = trimmed.first, first == "`" || first == "~" {
                let count = trimmed.prefix(while: { $0 == first }).count
                if count >= 3 {
                    fence = (first, count)
                    outputLines.append(line)
                    continue
                }
            }
            if line.hasPrefix("    ") || line.hasPrefix("\t") {
                outputLines.append(line)
                continue
            }
            outputLines.append(processLine(line, context: context, tokenPrefix: tokenPrefix, replacements: &replacements))
        }

        return Result(markdown: outputLines.joined(separator: "\n"), replacements: replacements)
    }

    static func isLocalServiceURL(_ raw: String) -> Bool {
        guard let components = URLComponents(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
              let scheme = components.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = components.host?.lowercased(),
              !host.isEmpty else { return false }
        return host == "localhost"
            || host == "127.0.0.1"
            || host == "0.0.0.0"
            || host == "::1"
            || host.hasSuffix(".local")
            || host.hasSuffix(".localhost")
    }

    static func normalizedLocalFilePath(_ rawDestination: String) -> String {
        var value = rawDestination.trimmingCharacters(in: .whitespacesAndNewlines)
        if value.hasPrefix("<"), value.hasSuffix(">"), value.count >= 2 {
            value = String(value.dropFirst().dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        // Strip optional query/hash fragment.
        if let hashIndex = value.firstIndex(of: "#") { value = String(value[..<hashIndex]) }
        if let queryIndex = value.firstIndex(of: "?") { value = String(value[..<queryIndex]) }
        let lower = value.lowercased()
        if lower.hasPrefix("file://") {
            value = String(value.dropFirst(7))
            if value.lowercased().hasPrefix("localhost/") {
                value = String(value.dropFirst("localhost".count))
            }
        } else if lower.hasPrefix("localfile://") {
            value = String(value.dropFirst(12))
        } else if lower.hasPrefix("sandbox:") {
            value = String(value.dropFirst(8))
        }
        value = value.removingPercentEncoding ?? value
        value = value.replacingOccurrences(of: "\\", with: "/")
        if value.range(of: #"^/[A-Za-z]:"#, options: .regularExpression) != nil {
            value.removeFirst()
        }
        return value
    }

    static func isLikelyLocalPath(_ rawDestination: String) -> Bool {
        let trimmed = rawDestination.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        let lower = trimmed.lowercased()
        if lower.hasPrefix("file://") || lower.hasPrefix("localfile://") || lower.hasPrefix("sandbox:") {
            return true
        }
        if trimmed.range(of: #"^[A-Za-z]:(?:[\\/]|%5[cC]|%2[fF])"#, options: .regularExpression) != nil {
            return true
        }
        if trimmed.hasPrefix("/") || trimmed.hasPrefix("./") || trimmed.hasPrefix("../") || trimmed.hasPrefix("~/") {
            return true
        }
        if trimmed.range(of: #"^[A-Za-z][A-Za-z0-9+.-]*:"#, options: .regularExpression) != nil {
            return false
        }
        if trimmed.hasPrefix("#") { return false }
        var base = trimmed
        if let hashIndex = base.firstIndex(of: "#") { base = String(base[..<hashIndex]) }
        if let queryIndex = base.firstIndex(of: "?") { base = String(base[..<queryIndex]) }
        if base.contains("/") || base.contains("\\") { return true }
        if let dotIndex = base.lastIndex(of: "."), dotIndex != base.startIndex {
            let ext = String(base[base.index(after: dotIndex)...]).lowercased()
            if (1...8).contains(ext.count), ext.allSatisfy({ $0.isLetter || $0.isNumber }) {
                return !commonWebTLDs.contains(ext)
            }
        }
        return false
    }

    /// Remove standalone lines that only repeat a bare `[name](file:///...)` link or
    /// `MEDIA:<path>` line already surfaced as a deliverable card below the message.
    /// Never empties a message that contains no other visible prose.
    private static func stripStandaloneMatchedArtifactLines(
        in source: String,
        context: RemoteMarkdownArtifactLinkContext
    ) -> String {
        let lines = source.components(separatedBy: "\n")
        var fence: (character: Character, count: Int)?
        var kept: [String] = []
        var removedAny = false

        for line in lines {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if let active = fence {
                kept.append(line)
                if trimmed.first == active.character {
                    let count = trimmed.prefix(while: { $0 == active.character }).count
                    if count >= active.count,
                       trimmed.dropFirst(count).trimmingCharacters(in: .whitespaces).isEmpty {
                        fence = nil
                    }
                }
                continue
            }
            if let first = trimmed.first, first == "`" || first == "~" {
                let count = trimmed.prefix(while: { $0 == first }).count
                if count >= 3 {
                    fence = (first, count)
                    kept.append(line)
                    continue
                }
            }
            if !line.hasPrefix("    "), !line.hasPrefix("\t"),
               isRedundantStandaloneArtifactLine(trimmed, context: context) {
                removedAny = true
                continue
            }
            kept.append(line)
        }

        guard removedAny else { return source }
        let joined = kept.joined(separator: "\n")
            .replacingOccurrences(of: #"\n{3,}"#, with: "\n\n", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return joined.isEmpty ? source : joined
    }

    private static func isRedundantStandaloneArtifactLine(
        _ trimmed: String,
        context: RemoteMarkdownArtifactLinkContext
    ) -> Bool {
        if trimmed.hasPrefix("MEDIA:") {
            var raw = String(trimmed.dropFirst(6)).trimmingCharacters(in: .whitespaces)
            if raw.hasPrefix("`"), raw.hasSuffix("`"), raw.count >= 2 {
                raw = String(raw.dropFirst().dropLast())
            }
            guard isLikelyLocalPath(raw) else { return false }
            let path = normalizedLocalFilePath(raw)
            let name = (path as NSString).lastPathComponent
            return context.match(fileName: name, label: "") != nil
        }

        // Only strip a bare single-link line (no surrounding prose or bullet text).
        guard trimmed.hasPrefix("["), trimmed.hasSuffix(")") else { return false }
        guard let parsed = parseInlineLink(in: trimmed, from: trimmed.startIndex),
              parsed.endIndex == trimmed.endIndex,
              isLikelyLocalPath(parsed.destination) else { return false }
        let path = normalizedLocalFilePath(parsed.destination)
        let name = (path as NSString).lastPathComponent
        let cleanLabel = stripSimpleMarkdownFormatting(parsed.label)
        guard let matched = context.match(fileName: name, label: cleanLabel) else { return false }
        return matched.canOpen
    }

    private static func processLine(
        _ line: String,
        context: RemoteMarkdownArtifactLinkContext,
        tokenPrefix: String,
        replacements: inout [Replacement]
    ) -> String {
        var result = ""
        result.reserveCapacity(line.count)
        var index = line.startIndex

        while index < line.endIndex {
            let char = line[index]
            // Skip inline code spans untouched.
            if char == "`" {
                let tickStart = index
                var tickCount = 0
                while index < line.endIndex, line[index] == "`" {
                    tickCount += 1
                    index = line.index(after: index)
                }
                let closing = String(repeating: "`", count: tickCount)
                if let closeRange = line.range(of: closing, range: index..<line.endIndex) {
                    result.append(contentsOf: line[tickStart..<closeRange.upperBound])
                    index = closeRange.upperBound
                } else {
                    result.append(contentsOf: line[tickStart..<index])
                }
                continue
            }
            // Skip escaped characters.
            if char == "\\" {
                let next = line.index(after: index)
                if next < line.endIndex {
                    result.append(contentsOf: line[index...next])
                    index = line.index(after: next)
                } else {
                    result.append(char)
                    index = next
                }
                continue
            }
            // Skip Markdown image syntax ![alt](src) so inline links never consume images.
            if char == "!" {
                let next = line.index(after: index)
                if next < line.endIndex, line[next] == "[" {
                    result.append(contentsOf: line[index...next])
                    index = line.index(after: next)
                    continue
                }
            }
            // Angle-bracket autolinks like <file:///path/to/file.xlsx> or <http://localhost:3000>.
            if char == "<", let autolink = parseAutolink(in: line, from: index) {
                if let html = replacementHTML(label: autolink.displayLabel, destination: autolink.url, context: context) {
                    let token = "\(tokenPrefix)T\(replacements.count)E"
                    replacements.append(Replacement(token: token, html: html))
                    result.append(token)
                    index = autolink.endIndex
                    continue
                }
            }
            // Inline Markdown links [label](destination).
            if char == "[", let link = parseInlineLink(in: line, from: index) {
                if let html = replacementHTML(label: link.label, destination: link.destination, context: context) {
                    let token = "\(tokenPrefix)T\(replacements.count)E"
                    replacements.append(Replacement(token: token, html: html))
                    result.append(token)
                    index = link.endIndex
                    continue
                } else {
                    // Keep valid external links intact so Down renders them normally.
                    result.append(contentsOf: line[index..<link.endIndex])
                    index = link.endIndex
                    continue
                }
            }
            result.append(char)
            index = line.index(after: index)
        }
        return result
    }

    private struct ParsedLink {
        let label: String
        let destination: String
        let endIndex: String.Index
    }

    private static func parseInlineLink(in text: String, from start: String.Index) -> ParsedLink? {
        guard start < text.endIndex, text[start] == "[" else { return nil }
        var cursor = text.index(after: start)
        var bracketDepth = 1
        while cursor < text.endIndex {
            let ch = text[cursor]
            if ch == "\\" {
                let next = text.index(after: cursor)
                cursor = next < text.endIndex ? text.index(after: next) : next
                continue
            }
            if ch == "[" { bracketDepth += 1 }
            else if ch == "]" {
                bracketDepth -= 1
                if bracketDepth == 0 { break }
            }
            cursor = text.index(after: cursor)
        }
        guard bracketDepth == 0, cursor < text.endIndex else { return nil }
        let label = String(text[text.index(after: start)..<cursor])
        let openParen = text.index(after: cursor)
        guard openParen < text.endIndex, text[openParen] == "(" else { return nil }

        var destCursor = text.index(after: openParen)
        // Skip leading spaces inside parentheses.
        while destCursor < text.endIndex, text[destCursor] == " " || text[destCursor] == "\t" {
            destCursor = text.index(after: destCursor)
        }
        let destStart = destCursor
        var destination = ""
        var closeParen: String.Index?

        if destCursor < text.endIndex, text[destCursor] == "<" {
            var angleCursor = text.index(after: destCursor)
            while angleCursor < text.endIndex, text[angleCursor] != ">" {
                if text[angleCursor] == "\\" {
                    let next = text.index(after: angleCursor)
                    angleCursor = next < text.endIndex ? text.index(after: next) : next
                    continue
                }
                angleCursor = text.index(after: angleCursor)
            }
            guard angleCursor < text.endIndex else { return nil }
            destination = String(text[text.index(after: destCursor)..<angleCursor])
            var rest = text.index(after: angleCursor)
            while rest < text.endIndex, text[rest] != ")" {
                rest = text.index(after: rest)
            }
            guard rest < text.endIndex else { return nil }
            closeParen = rest
        } else {
            var parenDepth = 1
            var inQuote: Character?
            var rawEnd = destStart
            var titleStarted = false
            while destCursor < text.endIndex {
                let ch = text[destCursor]
                if ch == "\\" {
                    let next = text.index(after: destCursor)
                    destCursor = next < text.endIndex ? text.index(after: next) : next
                    if !titleStarted { rawEnd = destCursor }
                    continue
                }
                if let q = inQuote {
                    if ch == q { inQuote = nil }
                    destCursor = text.index(after: destCursor)
                    continue
                }
                if ch == "(" {
                    parenDepth += 1
                } else if ch == ")" {
                    parenDepth -= 1
                    if parenDepth == 0 {
                        closeParen = destCursor
                        break
                    }
                } else if (ch == "\"" || ch == "'") && destCursor > destStart {
                    let prev = text.index(before: destCursor)
                    if text[prev] == " " || text[prev] == "\t" {
                        inQuote = ch
                        titleStarted = true
                    }
                }
                destCursor = text.index(after: destCursor)
                if !titleStarted { rawEnd = destCursor }
            }
            guard closeParen != nil else { return nil }
            destination = String(text[destStart..<rawEnd]).trimmingCharacters(in: .whitespaces)
        }

        guard let end = closeParen else { return nil }
        return ParsedLink(label: label, destination: destination, endIndex: text.index(after: end))
    }

    private struct ParsedAutolink {
        let url: String
        let displayLabel: String
        let endIndex: String.Index
    }

    private static func parseAutolink(in text: String, from start: String.Index) -> ParsedAutolink? {
        guard start < text.endIndex, text[start] == "<" else { return nil }
        let contentStart = text.index(after: start)
        guard let close = text[contentStart...].firstIndex(of: ">") else { return nil }
        let raw = String(text[contentStart..<close])
        guard !raw.isEmpty,
              !raw.contains(" "),
              !raw.contains("\t"),
              !raw.contains("<"),
              raw.range(of: #"^[A-Za-z][A-Za-z0-9+.-]*:"#, options: .regularExpression) != nil else {
            return nil
        }
        let lower = raw.lowercased()
        let shouldRewrite = lower.hasPrefix("file://")
            || lower.hasPrefix("localfile://")
            || lower.hasPrefix("sandbox:")
            || lower.hasPrefix("kit://")
            || isLocalServiceURL(raw)
        guard shouldRewrite else { return nil }
        let label: String
        if lower.hasPrefix("file://") || lower.hasPrefix("localfile://") || lower.hasPrefix("sandbox:") {
            let path = normalizedLocalFilePath(raw)
            let base = (path as NSString).lastPathComponent
            label = base.isEmpty ? raw : base
        } else {
            label = raw
        }
        return ParsedAutolink(url: raw, displayLabel: label, endIndex: text.index(after: close))
    }

    /// Returns replacement HTML for links that should NOT become standard external `<a>` tags.
    /// Returns `nil` to keep valid external links (`http`, `https`, `mailto`, `tel`) untouched.
    private static func replacementHTML(
        label rawLabel: String,
        destination rawDestination: String,
        context: RemoteMarkdownArtifactLinkContext
    ) -> String? {
        let destination = rawDestination.trimmingCharacters(in: .whitespacesAndNewlines)
        let displayLabel = stripSimpleMarkdownFormatting(rawLabel)
        let escapedLabel = escapeHTML(displayLabel.isEmpty ? destination : displayLabel)

        // 1. Internal artifact anchor marker (matches desktop MarkdownContent.tsx).
        if destination.lowercased().hasPrefix("#artifact-") {
            return ""
        }

        // 2. Empty destination — never emit a dead blue <a href="">.
        if destination.isEmpty {
            return escapedLabel
        }

        // 3. Internal kit:// protocol — neutral pill matching desktop.
        if destination.lowercased().hasPrefix("kit:") {
            return "<span class=\"md-internal-pill\">\(escapedLabel)</span>"
        }

        // 4. Local development servers (localhost / 127.0.0.1 / *.local) — neutral chip with copy action.
        if isLocalServiceURL(destination) {
            return "<button type=\"button\" class=\"md-local-service-chip\" data-local-url=\"\(escapeHTML(destination))\">\(miniComputerSVG)<span class=\"md-chip-label\">\(escapedLabel)</span></button>"
        }

        // 5. Standard external web & contact links — keep for Down.
        let lower = destination.lowercased()
        if lower.hasPrefix("http://") || lower.hasPrefix("https://")
            || lower.hasPrefix("mailto:") || lower.hasPrefix("tel:") {
            return nil
        }

        // 6. Local file / workspace path — bind to artifact or render neutral non-blue chip.
        if isLikelyLocalPath(destination) {
            let normalizedPath = normalizedLocalFilePath(destination)
            let fileName = (normalizedPath as NSString).lastPathComponent
            if let matched = context.match(fileName: fileName, label: displayLabel) {
                if matched.canOpen {
                    return "<button type=\"button\" class=\"md-artifact-chip\" data-artifact-id=\"\(escapeHTML(matched.id))\" data-file-name=\"\(escapeHTML(matched.fileName))\">\(miniFileSVG)<span class=\"md-chip-label\">\(escapedLabel)</span></button>"
                }
                return "<button type=\"button\" class=\"md-local-path-chip\" data-reason=\"\(escapeHTML(matched.availability.rawValue))\" data-file-name=\"\(escapeHTML(matched.fileName))\">\(miniFileSVG)<span class=\"md-chip-label\">\(escapedLabel)</span></button>"
            }
            return "<span class=\"md-local-path-ref\">\(escapedLabel)</span>"
        }

        // 7. In-page fragment (#section) or unknown/unsafe scheme — render as neutral plain text.
        return escapedLabel
    }

    private static func stripSimpleMarkdownFormatting(_ value: String) -> String {
        var text = value.trimmingCharacters(in: .whitespacesAndNewlines)
        while text.count >= 4,
              (text.hasPrefix("**") && text.hasSuffix("**")) || (text.hasPrefix("__") && text.hasSuffix("__")) {
            text = String(text.dropFirst(2).dropLast(2)).trimmingCharacters(in: .whitespaces)
        }
        while text.count >= 2, text.hasPrefix("`") && text.hasSuffix("`") {
            text = String(text.dropFirst().dropLast()).trimmingCharacters(in: .whitespaces)
        }
        return text
    }

    private static func escapeHTML(_ value: String) -> String {
        value
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;")
            .replacingOccurrences(of: "'", with: "&#39;")
    }
}
