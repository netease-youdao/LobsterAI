import SwiftUI
struct RemoteOwnerScope: Equatable {}
struct Agent { let name = "主 Agent"; var displayName: String { name } }
struct RemoteSessionSummary: Identifiable {
 let sessionId: String
 let title: String
 var id: String { sessionId }
 let deviceName = "我的 MacBook Pro"
 let agent: Agent? = Agent()
 let updatedAt = "2026-11-04T00:00:00Z"
}
enum RemoteISO8601 { static func date(from value: String) -> Date? { Date() } }
enum RemoteSessionTimeFormatter { static func string(from date: Date) -> String { "刚刚" } }
final class RemoteSessionsViewModel: ObservableObject { var localSearchScope: RemoteOwnerScope? = RemoteOwnerScope() }
final class RemoteStore {
 static let shared = RemoteStore()
 let items = (0..<70).map { RemoteSessionSummary(sessionId: "\($0)", title: $0 % 3 == 0 ? "北京未来一周天气及出行建议 \($0)" : "整理产品设计文档与本周工作总结 \($0)") }
 func searchLocalSessions(scope: RemoteOwnerScope, query: String, limit: Int, offset: Int, completion: @escaping (Result<[RemoteSessionSummary], NSError>) -> Void) {
  DispatchQueue.main.asyncAfter(deadline: .now()+0.1) {
   if query == "error" { completion(.failure(NSError(domain:"fixture",code:1))); return }
   completion(.success(Array(self.items.filter { query.isEmpty || $0.title.contains(query) }.dropFirst(offset).prefix(limit))))
  }
 }
 func loadSessionSummary(sessionId: String, scope: RemoteOwnerScope, completion: @escaping (Result<RemoteSessionSummary?, NSError>) -> Void) {
  let result = ProcessInfo.processInfo.arguments.contains("--removed") ? nil : items.first { $0.sessionId == sessionId }
  DispatchQueue.main.asyncAfter(deadline: .now() + (ProcessInfo.processInfo.arguments.contains("--slow-open") ? 2 : 0)) {
   completion(.success(result))
  }
 }
}
@main struct SearchHarness: App {
 @StateObject var model = RemoteSessionsViewModel()
 @State var opened = false
 @State var exited = false
 init() { L10n.configure(language: .simplifiedChinese) }
 var body: some Scene {
  WindowGroup {
   GeometryReader { geometry in
   ZStack {
    Color.blue.opacity(0.08).ignoresSafeArea()
    Text("搜索来源页").accessibilityIdentifier("search.source")
      .allowsHitTesting(false)
    RemoteTaskSearchView(viewModel:model,isActive:!opened && !exited,back:{exited=true},openSession:{ _,_ in opened=true })
      .lobsterRetainedPush(isPresented: !exited, isInteractive: !opened && !exited,
                           width: geometry.size.width, back: { exited=true })
      .opacity(opened ? 0 : 1)
      .allowsHitTesting(!opened && !exited)
    if exited { Text("已退出搜索") }
    if opened { Button("返回搜索") { opened=false } }
   }
   }
   .preferredColorScheme(ProcessInfo.processInfo.arguments.contains("--dark") ? .dark : .light)
   .environment(\.sizeCategory, ProcessInfo.processInfo.arguments.contains("--large") ? .accessibilityExtraExtraExtraLarge : .large)
  }
 }
}
