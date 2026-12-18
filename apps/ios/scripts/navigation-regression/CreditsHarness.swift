import SwiftUI
struct CreditsHarness: View {
    @State private var draft = ""
    var body: some View {
        VStack {
            HStack {
                Text("2026/11/04 20:41  MiniMax-M3").font(.caption)
                RemoteCreditsLabel(turn: RemoteTurnUsage(schemaVersion: 1, source: "desktop_ledger_snapshot", status: "settled", billingScope: "personal", displayCreditsUsed: "134.48", requestCount: 1, failedRequestCount: 0, mediaPending: false, updatedAt: "2026-11-06T00:00:00Z"))
            }
            Spacer()
            TextField("Message", text: $draft).accessibilityIdentifier("credits.composer")
        }.padding()
        .preferredColorScheme(ProcessInfo.processInfo.arguments.contains("--dark") ? .dark : .light)
        .environment(\.sizeCategory, ProcessInfo.processInfo.arguments.contains("--large") ? .accessibilityExtraExtraExtraLarge : .large)
    }
}
