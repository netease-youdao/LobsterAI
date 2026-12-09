import Foundation
import Combine
import os.log

enum L10n {
    static func source(_ value: String) -> String { value }
    static func text(_ value: String, _ args: CVarArg...) -> String { value }
}
enum AppLog { static let renderer = OSLog(subsystem: "local.analytics.probe", category: "renderer") }
enum DiagnosticExportError: Error { case busy }
final class DiagnosticLogStore {
    var busy = false
    var removes = 0
    func maintain(remove: Bool, completion: (Result<Int64, Error>) -> Void) {
        if remove { removes += 1 }
        completion(remove && busy ? .failure(DiagnosticExportError.busy) : .success(100))
    }
}
enum DiagnosticLog { static let store = DiagnosticLogStore() }
final class StorageMaintenance {
    enum Kind { case files, temporary, caches }
    struct Report { let bytes: Int64; let failures: Int }
    static let shared = StorageMaintenance()
    var failures = 0
    var removes = 0
    func perform(_ kind: Kind, remove: Bool) -> Report {
        if remove { removes += 1 }
        return Report(bytes: 100, failures: remove ? failures : 0)
    }
}
final class RemoteStore {
    struct Report { let bytes: Int64; let compacted: Bool }
    static let shared = RemoteStore()
    var fails = false
    var compacted = true
    var removes = 0
    func maintainConversationCache(remove: Bool, completion: (Result<Report, Error>) -> Void) {
        if remove { removes += 1 }
        completion(remove && fails ? .failure(CocoaError(.fileReadUnknown)) : .success(Report(bytes: 100, compacted: compacted)))
    }
}

func spin(_ condition: () -> Bool, file: StaticString = #file, line: UInt = #line) {
    let deadline = Date().addingTimeInterval(5)
    while !condition(), Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.005)) }
    precondition(condition(), "Timed out", file: file, line: line)
}
func decode<T: Decodable>(_ text: String) -> T { try! JSONDecoder().decode(T.self, from: Data(text.utf8)) }

@main struct Probe {
    static func main() {
        storage()
        settings()
        // Drain the production reporter so failure paths are exercised before process exit.
        var drained = false
        AppAnalytics.reporter.inspect { _ in DispatchQueue.main.async { drained = true } }
        spin { drained }
        print("PASS: business actions and callbacks unaffected by analytics mode")
    }
    static func storage() {
        let model = StorageSpaceModel()
        model.clear(.caches)
        model.clear(.caches) // busy guard must still reject a second user action.
        spin { !model.busy }
        precondition(RemoteStore.shared.removes == 1 && StorageMaintenance.shared.removes == 1)
        StorageMaintenance.shared.failures = 1
        model.clear(.files); spin { !model.busy }
        precondition(model.message?.contains("storage.clear.partial") == true)
        RemoteStore.shared.fails = true
        let before = StorageMaintenance.shared.removes
        model.clear(.caches); spin { !model.busy }
        precondition(model.message == "storage.conversations.failed" && StorageMaintenance.shared.removes == before)
        DiagnosticLog.store.busy = true
        model.clear(.logs); spin { !model.busy }
        precondition(model.message == "storage.logs.busy" && DiagnosticLog.store.removes == 1)
        RemoteStore.shared.fails = false; RemoteStore.shared.compacted = false
        model.clear(.conversations); spin { !model.busy }
        precondition(model.message?.contains("storage.conversations.compaction") == true)
        weak var released: StorageSpaceModel?
        do { let transient = StorageSpaceModel(); released = transient; transient.refresh(); spin { !transient.busy } }
        precondition(released == nil)
        print("PASS: clear guard, composite request count, partial/error/busy results, scan and release")
    }
    static func settings() {
        let now = ISO8601DateFormatter().string(from: Date())
        let caps: RemoteAgentSettingsCapabilities = decode("""
        {"deviceId":"device","agentId":"agent","schemaVersion":1,"supported":true,"online":true,"sharedOnDevice":false,"binding":{"id":"binding","version":"1","accountEpoch":"epoch"},"sections":{"model":{"readable":true,"directEditable":true}},"serverTime":"\(now)"}
        """)
        var updates = 0
        var callback: ((Result<RemoteAgentSettingsOperation, Error>) -> Void)?
        var requestID = ""
        var readCount = 0
        let reader = RemoteAgentSettingsReader(capabilities: { $0(.success(caps)) }, read: { request, reply in
            readCount += 1
            reply(.success(decode("""
            {"operationId":"\(request.operationId)","type":"read","section":"model","status":"succeeded","result":{"revision":"1","value":{"modelRef":"old","modelVersion":"1","selectionState":"available"}}}
            """)))
        }, operation: { _, _ in }, update: { request, reply in
            updates += 1; requestID = request.operationId; callback = reply
            precondition(request.expectedRevision == "1" && request.bindingId == "binding" && request.accountEpoch == "epoch")
        })
        var store: RemoteAgentSettingsStore? = RemoteAgentSettingsStore(deviceID: "device", agentID: "agent", reader: reader)
        weak var released = store
        store!.load(.model); spin { store!.canSave(.model) }
        store!.save(.model(ref: "new", version: "1", thinkingLevel: nil))
        store!.save(.model(ref: "duplicate", version: "1", thinkingLevel: nil))
        spin { updates == 1 }
        precondition(store!.isSaving)
        let applied: RemoteAgentSettingsOperation = decode("""
        {"operationId":"\(requestID)","type":"update","section":"model","status":"applied","result":{"revision":"2","effect":"future_safe_boundary"}}
        """)
        callback?(.success(applied)); callback?(.success(applied))
        spin { store!.canSave(.model) }
        precondition(updates == 1 && readCount == 2)
        store!.save(.model(ref: "newer", version: "1", thinkingLevel: nil)); spin { updates == 2 }
        let stale = callback
        store!.clear()
        stale?(.success(applied))
        RunLoop.current.run(until: Date().addingTimeInterval(0.03))
        precondition(store!.content == nil && !store!.isSaving && readCount == 2)
        store = nil
        precondition(released == nil)
        store = RemoteAgentSettingsStore(deviceID: "device", agentID: "agent", reader: reader)
        store!.load(.model); spin { store!.canSave(.model) }
        store!.save(.model(ref: "rejected", version: "1", thinkingLevel: nil)); spin { updates == 3 }
        callback?(.failure(RemoteAgentSettingsFailure(reason: "SETTINGS_REVISION_CONFLICT", httpStatus: 409)))
        spin { !store!.isSaving }
        precondition(store!.saveNeedsCheck && !store!.canSave(.model))
        store!.clear(); store = nil
        precondition(released == nil)
        print("PASS: save guard, unchanged request contract, duplicate/late callbacks, conflict and lifecycle release")
    }
}
