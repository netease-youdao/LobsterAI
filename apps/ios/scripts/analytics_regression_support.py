"""Offline harness support using production rlog types; never creates an HTTP transport."""
from pathlib import Path

def prepare_core(repo: Path, root: Path):
    # Exercise production event validation, one-shot completion and bounded reporter.
    for filename in ['RLogEvent.swift', 'RLogReporter.swift']:
        (root/filename).write_text((repo/'LobsterAI/Analytics'/filename).read_text())
    operations = (repo/'LobsterAI/Analytics/AppAnalytics.swift').read_text().split('enum AppAnalytics {')[0]
    (root/'AnalyticsOperations.swift').write_text(operations.replace('import UIKit\n', ''))
    (root/'AnalyticsBridge.swift').write_text(r'''import Foundation
    final class ProbeTransport: RLogTransport {
        final class Token: RLogCancellable { func cancel() {} }
        func send(_ url: URL, completion: @escaping (RLogResponse) -> Void) -> RLogCancellable {
            completion(.init(status: CommandLine.arguments.contains("failure") ? 403 : 204))
            return Token()
        }
    }
    enum AppAnalytics {
        static let reporter: RLogReporter = {
            let reporter = RLogReporter(transport: ProbeTransport(), channel: "internal", installation: {
                if CommandLine.arguments.contains("storage-failure") { throw CocoaError(.fileWriteNoPermission) }
                return .init(id: "00000000-0000-4000-8000-000000000001", firstChannel: "internal")
            })
            reporter.configure(enabled: !CommandLine.arguments.contains("off"), revision: "probe", active: true)
            return reporter
        }()
        static func record(_ action: RLogAction, _ fields: [RLogField: String] = [:]) {
            if let event = RLogEvent(action: action, fields: fields, context: .init(revision: "probe", fields: [:])) { reporter.track(event) }
        }
        static func begin(_ action: RLogAction, _ fields: [RLogField: String] = [:]) -> AnalyticsOperation {
            AnalyticsOperation(action: action, fields: fields,
                context: .init(revision: "probe", fields: [:]), reporter: reporter)
        }
        static func beginUserAction(_ action: RLogAction, _ fields: [RLogField: String]) -> AnalyticsUserAction {
            let operation = AnalyticsOperation(action: action, fields: fields,
                context: .init(revision: "probe", fields: [:]), reporter: reporter)
            operation.record(stage: "start", outcome: "started")
            return AnalyticsUserAction(operation: operation)
        }
        static func reason(_ error: Error) -> String { "failed" }
    }
    ''')
