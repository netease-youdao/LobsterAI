import Foundation

/// Small files keep the rich reader. Large files use independent, seekable plain-text sections.
struct TextPreviewPage {
    static let fullLimit = 2 * 1024 * 1024
    static let pageBytes = 32 * 1024
    private static let lookback = 1024

    let text: String
    let index: Int
    let count: Int

    static func read(_ url: URL, index: Int) throws -> TextPreviewPage {
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        let size = Int(try file.seekToEnd())

        func bytes(at offset: Int, length: Int) throws -> Data {
            try file.seek(toOffset: UInt64(offset))
            let data = try file.read(upToCount: length) ?? Data()
            guard data.count == length else { throw CocoaError(.fileReadUnknown) }
            return data
        }

        if size <= fullLimit {
            let data = try bytes(at: 0, length: size)
            guard index == 0, let text = String(data: data, encoding: .utf8)
                ?? String(data: data, encoding: .utf16)
                ?? String(data: data, encoding: .isoLatin1) else { throw CocoaError(.fileReadCorruptFile) }
            return TextPreviewPage(text: text, index: 0, count: 1)
        }

        let count = (size - 1) / pageBytes + 1
        guard (0..<count).contains(index) else { throw CocoaError(.fileReadUnknown) }
        let encoding: String.Encoding
        switch Array(try bytes(at: 0, length: 2)) {
        case [0xff, 0xfe]: encoding = .utf16LittleEndian
        case [0xfe, 0xff]: encoding = .utf16BigEndian
        default: encoding = .utf8
        }
        let start = index * pageBytes
        let base = max(0, start - lookback)
        let end = min(size, start + pageBytes)
        let data = try bytes(at: base, length: min(size, end + 1) - base)

        // Derive both edges from the same preceding bytes so a page can be opened in any order.
        func boundary(_ offset: Int) -> Int {
            if encoding != .utf8 {
                let high = encoding == .utf16LittleEndian ? offset - 1 : offset - 2
                return data[high] & 0xfc == 0xd8 ? offset - 2 : offset
            }
            if let newline = data[(offset - lookback)..<offset].lastIndex(of: 0x0a) { return newline + 1 }
            var split = offset
            while split > offset - 3, data[split] & 0xc0 == 0x80 { split -= 1 }
            return split
        }

        let from = index == 0 ? (encoding == .utf8 ? 0 : 2) : boundary(lookback)
        let until = end == size ? data.count : boundary(end - base)
        let slice = data[from..<until]
        let text = String(data: slice, encoding: encoding) ?? String(decoding: slice, as: UTF8.self)
        return TextPreviewPage(text: text, index: index, count: count)
    }
}
