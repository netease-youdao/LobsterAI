import XCTest
import SwiftUI
import UIKit
import ImageIO
import UniformTypeIdentifiers

final class FeedbackTests: XCTestCase {
    private var root: URL!
    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws {
        RemoteURLProtocolStub.reset()
        try? FileManager.default.removeItem(at: root)
    }
    private func draft(logs: Bool = false) -> FeedbackDraft {
        var value = FeedbackDraft(); value.content = "  反馈\n内容  "; value.includeLogs = logs
        return value
    }
    private func image(bytes: Int = 32) -> FeedbackImage {
        var data = Data([137,80,78,71,13,10,26,10]); data.append(Data(count: max(0, bytes - 8)))
        return FeedbackImage(data: data, mimeType: "image/png")
    }
    private func assertFailure(_ failure: FeedbackFailure, _ work: () throws -> Void, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertThrowsError(try work(), file: file, line: line) { XCTAssertEqual($0 as? FeedbackFailure, failure, file: file, line: line) }
    }
    @MainActor func testPublishingFirstCharacterPreservesCaretDuringSynchronousRefresh() {
        let view = FeedbackInputTextView()
        var modelText = ""
        var refresh: (() -> Void)?
        let text = Binding<String>(get: { modelText }, set: { next in
            refresh?()
            modelText = next
        })
        let coordinator = FeedbackTextEditor(text: text, placeholder: "", enabled: true).makeCoordinator()
        refresh = { [weak coordinator] in coordinator?.updateText(in: view, from: modelText) }
        view.text = "A"
        view.selectedRange = NSRange(location: 1, length: 0)
        coordinator.textViewDidChange(view)

        XCTAssertEqual(modelText, "A")
        XCTAssertEqual(view.selectedRange, NSRange(location: 1, length: 0))
        view.insertText("n")
        XCTAssertEqual(view.text, "An")
    }

    @MainActor func testIMEPlaceholderAndCommitDoNotOverwriteComposition() {
        let model = FeedbackViewModel(service: EditorUnusedService())
        let editor = FeedbackTextEditor(text: Binding(get: { model.draft.content }, set: { model.setContent($0) }),
                                        placeholder: "请输入反馈", enabled: true)
        let coordinator = editor.makeCoordinator()
        let view = FeedbackInputTextView(frame: CGRect(x: 0, y: 0, width: 300, height: 180))
        view.delegate = coordinator
        view.placeholder = "请输入反馈"
        view.text = ""
        XCTAssertTrue(view.isPlaceholderVisible)
        view.setMarkedText("nihao", selectedRange: NSRange(location: 5, length: 0))
        coordinator.textViewDidChange(view)
        XCTAssertNotNil(view.markedTextRange)
        XCTAssertFalse(view.isPlaceholderVisible)
        XCTAssertEqual(model.draft.content, "", "Provisional input must not update or truncate the draft")
        view.setMarkedText("你好", selectedRange: NSRange(location: 2, length: 0))
        view.unmarkText()
        XCTAssertEqual(model.draft.content, "你好")
        XCTAssertFalse(view.isPlaceholderVisible)
        view.text = ""
        coordinator.textViewDidChange(view)
        XCTAssertTrue(view.isPlaceholderVisible)
        XCTAssertEqual(model.draft.content, "")
    }
    @MainActor func testIMEOnlyAppliesLimitAfterCommitAndKeepsValidSelection() {
        let model = FeedbackViewModel(service: EditorUnusedService())
        model.setContent(String(repeating: "a", count: FeedbackLimits.content - 1))
        let editor = FeedbackTextEditor(text: Binding(get: { model.draft.content }, set: { model.setContent($0) }),
                                        placeholder: "请输入反馈", enabled: true)
        let coordinator = editor.makeCoordinator()
        let view = FeedbackInputTextView()
        view.delegate = coordinator
        view.text = model.draft.content
        view.selectedRange = NSRange(location: view.text.utf16.count, length: 0)
        view.setMarkedText("nihao", selectedRange: NSRange(location: 5, length: 0))
        coordinator.textViewDidChange(view)
        XCTAssertTrue(view.text.hasSuffix("nihao"))
        XCTAssertNil(model.notice)
        view.setMarkedText("你好", selectedRange: NSRange(location: 2, length: 0))
        view.unmarkText()
        XCTAssertEqual(model.draft.content.utf16.count, FeedbackLimits.content)
        XCTAssertTrue(model.draft.content.hasSuffix("你"))
        XCTAssertEqual(view.text, model.draft.content)
        XCTAssertEqual(model.notice?.failure, .textLimit)
        XCTAssertLessThanOrEqual(view.selectedRange.location, view.text.utf16.count)
    }
    func testValidationUsesRawUTF16AndRejectsWhitespace() throws {
        var value = draft(); value.content = " \n "
        assertFailure(.invalid) { try value.validate() }
        value.content = String(repeating: "😀", count: 5000)
        try value.validate()
        value.content += " "
        assertFailure(.textLimit) { try value.validate() }
    }
    func testImageCountSizeTotalAndMagic() throws {
        try FeedbackDraft.validateImages(Array(repeating: image(), count: 10))
        assertFailure(.imageCount) { try FeedbackDraft.validateImages(Array(repeating: image(), count: 11)) }
        try FeedbackDraft.validateImages([image(bytes: FeedbackLimits.imageBytes)])
        assertFailure(.imageSize) { try FeedbackDraft.validateImages([image(bytes: FeedbackLimits.imageBytes + 1)]) }
        try FeedbackDraft.validateImages(Array(repeating: image(bytes: FeedbackLimits.imageBytes), count: 4))
        assertFailure(.imageTotal) { try FeedbackDraft.validateImages(Array(repeating: image(bytes: FeedbackLimits.imageBytes), count: 5)) }
        assertFailure(.imageType) { try FeedbackDraft.validateImages([FeedbackImage(data: Data("pretend.png".utf8), mimeType: "image/png")]) }
        assertFailure(.imageRead) { try FeedbackDraft.validateImages([FeedbackImage(data: Data(), mimeType: "image/png")]) }
    }
    func testMultipartMatchesDesktopWithRepeatedImagesAndTrimmedContent() throws {
        var value = draft(); value.category = .aiReport; value.images = [image(), image()]
        let file = try FeedbackMultipart.write(value, version: "1.2.3", logs: nil, boundary: "test-boundary", directory: root)
        let data = try Data(contentsOf: file), text = String(decoding: data, as: UTF8.self)
        for (field, content) in [("requestId",value.requestID),("category","ai_report"),("content","反馈\n内容"),("clientVersion","1.2.3"),("platform","ios"),("includeLogs","false")] {
            XCTAssertTrue(text.contains("name=\"\(field)\"\r\n\r\n\(content)\r\n"))
        }
        XCTAssertEqual(text.components(separatedBy: "name=\"images\"").count - 1, 2)
        XCTAssertFalse(text.contains("name=\"logs\""))
        XCTAssertTrue(text.hasSuffix("--test-boundary--\r\n"))
    }
    func testLogsMustMatchConsentBeZIPAndNotExceedLimit() throws {
        let log = root.appendingPathComponent("log.zip")
        try Data([80,75,3,4,5]).write(to: log)
        let body = try FeedbackMultipart.write(draft(logs: true), version: "1", logs: log, boundary: "b", directory: root)
        XCTAssertTrue(String(decoding: try Data(contentsOf: body), as: UTF8.self).contains("name=\"logs\"; filename=\"diagnostics.zip\""))
        assertFailure(.invalid) { _ = try FeedbackMultipart.write(draft(), version: "1", logs: log, boundary: "b", directory: root) }
        assertFailure(.invalid) { _ = try FeedbackMultipart.write(draft(logs: true), version: "1", logs: nil, boundary: "b", directory: root) }
        let handle = try FileHandle(forWritingTo: log)
        try handle.truncate(atOffset: UInt64(FeedbackLimits.logBytes + 1)); try handle.close()
        assertFailure(.logsSize) { _ = try FeedbackMultipart.write(draft(logs: true), version: "1", logs: log, boundary: "b", directory: root) }
        try Data("not a ZIP".utf8).write(to: log)
        assertFailure(.logsFailed) { _ = try FeedbackMultipart.write(draft(logs: true), version: "1", logs: log, boundary: "b", directory: root) }
        try FileManager.default.removeItem(at: log)
        assertFailure(.logsFailed) { _ = try FeedbackMultipart.write(draft(logs: true), version: "1", logs: log, boundary: "b", directory: root) }
    }
    func testImageLoaderDecodesThumbnailAndRejectsCorruptFiles() throws {
        let data = UIGraphicsImageRenderer(size: CGSize(width: 20, height: 20)).pngData { context in
            UIColor.red.setFill(); context.fill(CGRect(x: 0,y: 0,width: 20,height: 20))
        }
        let url = root.appendingPathComponent("photo.png"); try data.write(to: url)
        let loaded = try FeedbackImageLoader.prepare(url)
        XCTAssertEqual(loaded.data, data); XCTAssertEqual(loaded.mimeType,"image/png")
        XCTAssertNotNil(UIImage(data: loaded.thumbnail)); XCTAssertNotNil(FeedbackImageLoader.preview(loaded.data))
        try Data([137,80,78,71,13,10,26,10,1]).write(to: url)
        assertFailure(.imageRead) { _ = try FeedbackImageLoader.prepare(url) }
    }
    func testImageLoaderRejectsOversizeAndUnsupportedTIFF() throws {
        var data = UIGraphicsImageRenderer(size: CGSize(width: 20,height: 20)).pngData { _ in }
        data.append(Data(count: FeedbackLimits.imageBytes))
        let url = root.appendingPathComponent("photo"); try data.write(to: url)
        assertFailure(.imageSize) { _ = try FeedbackImageLoader.prepare(url) }
        let output = NSMutableData()
        let destination = try XCTUnwrap(CGImageDestinationCreateWithData(output, UTType.tiff.identifier as CFString, 1, nil))
        let picture = UIGraphicsImageRenderer(size: CGSize(width: 20,height: 20)).image { _ in }
        CGImageDestinationAddImage(destination, try XCTUnwrap(picture.cgImage), nil)
        XCTAssertTrue(CGImageDestinationFinalize(destination)); try (output as Data).write(to: url)
        assertFailure(.imageType) { _ = try FeedbackImageLoader.prepare(url) }
    }
    func testPhotoProviderLoadsRegisteredPNGRepresentation() async throws {
        let data = UIGraphicsImageRenderer(size: CGSize(width: 20, height: 20)).pngData { _ in }
        let url = root.appendingPathComponent("provider.png"); try data.write(to: url)
        let provider = NSItemProvider()
        provider.registerFileRepresentation(forTypeIdentifier: UTType.png.identifier, fileOptions: [], visibility: .all) { completion in
            completion(url, false, nil); return nil
        }
        let images = try await FeedbackImageLoader.load([provider])
        XCTAssertEqual(images.count, 1); XCTAssertEqual(images.first?.data, data)
    }
    func testHEICConvertsToAcceptedJPEG() throws {
        guard (CGImageDestinationCopyTypeIdentifiers() as! [String]).contains(UTType.heic.identifier) else {
            throw XCTSkip("HEIC encoder is unavailable on this simulator")
        }
        let output = NSMutableData()
        let destination = try XCTUnwrap(CGImageDestinationCreateWithData(output, UTType.heic.identifier as CFString, 1, nil))
        let picture = UIGraphicsImageRenderer(size: CGSize(width: 100, height: 100)).image { context in
            UIColor.blue.setFill(); context.fill(CGRect(x: 0, y: 0, width: 100, height: 100))
        }
        CGImageDestinationAddImage(destination, try XCTUnwrap(picture.cgImage), nil)
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        let url = root.appendingPathComponent("photo.heic"); try (output as Data).write(to: url)
        let result = try FeedbackImageLoader.prepare(url)
        XCTAssertEqual(result.mimeType, "image/jpeg")
        XCTAssertEqual(FeedbackImage.mimeType(for: result.data), "image/jpeg")
        XCTAssertNotNil(UIImage(data: result.thumbnail))
    }
    func testAbandonedUploadCleanupPreservesRecentAndUnrelatedFolders() throws {
        let stale = root.appendingPathComponent("feedback-" + UUID().uuidString)
        let recent = root.appendingPathComponent("feedback-" + UUID().uuidString)
        let unrelated = root.appendingPathComponent("feedback-other")
        for folder in [stale, recent, unrelated] { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) }
        let old = Date().addingTimeInterval(-25 * 3600)
        for folder in [stale, unrelated] { try FileManager.default.setAttributes([.modificationDate: old], ofItemAtPath: folder.path) }
        FeedbackMultipart.removeAbandonedUploads(in: root)
        XCTAssertFalse(FileManager.default.fileExists(atPath: stale.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: recent.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: unrelated.path))
    }
    @MainActor func testAuthenticationOfflineIsNotReportedAsExpiredLogin() async {
        let auth = RemoteAuthStub()
        auth.accessTokens = [.failure(RemoteAPIError.transport(URLError(.notConnectedToInternet)))]
        do { _ = try await service(auth: auth).submit(draft(), user: RemoteTestFixture.user) { _ in }; XCTFail() }
        catch { XCTAssertEqual(error as? FeedbackFailure, .offline) }
    }
    @MainActor func testLogExportFailureDoesNotUpload() async {
        RemoteURLProtocolStub.install { _ in XCTFail("No upload on export failure"); return .init(statusCode: 500, data: Data()) }
        let client = service(export: { $0(.failure(DiagnosticExportError.unavailable)) })
        do { _ = try await client.submit(draft(logs: true), user: RemoteTestFixture.user) { _ in }; XCTFail() }
        catch { XCTAssertEqual(error as? FeedbackFailure, .logsFailed) }
    }
    @MainActor private func service(auth: RemoteAuthStub = RemoteAuthStub(), owner: (() -> String?)? = nil,
                                    export: FeedbackService.ExportLogs? = nil) -> FeedbackService {
        FeedbackService(auth: auth, exportLogs: export ?? { _ in XCTFail("Logs must not be read without consent") },
            currentOwner: owner ?? { RemoteAuthService.ownerKey(for: RemoteTestFixture.user) },
            baseURL: URL(string:"https://feedback.example.test")!, version: "1.0", session: RemoteURLProtocolStub.session(), temporaryRoot: root)
    }
    @MainActor func testSubmitWithoutLogsAndCleanup() async throws {
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.url?.path,"/api/feedback"); XCTAssertEqual(request.httpMethod,"POST")
            XCTAssertEqual(request.value(forHTTPHeaderField:"Authorization"),"Bearer access-token")
            XCTAssertTrue(request.value(forHTTPHeaderField:"Content-Type")?.hasPrefix("multipart/form-data;") == true)
            return .init(statusCode:200,data:Data("{\"code\":0,\"data\":{\"id\":42}}".utf8))
        }
        let result = try await service().submit(draft(), user:RemoteTestFixture.user) { _ in }
        XCTAssertEqual(result,42); XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath:root.path).isEmpty)
    }
    @MainActor func testRefreshOncePreservesMultipartAndRequestID() async throws {
        let auth = RemoteAuthStub(), value = draft(); var bodies: [Data] = []
        let directory = root!
        RemoteURLProtocolStub.install { request in
            let folders = try FileManager.default.contentsOfDirectory(at:directory,includingPropertiesForKeys:nil)
            bodies.append(try Data(contentsOf: XCTUnwrap(folders.first).appendingPathComponent("body.multipart")))
            if bodies.count == 1 { return .init(statusCode:200,data:Data("{\"code\":40101,\"data\":\"expired\"}".utf8)) }
            XCTAssertEqual(request.value(forHTTPHeaderField:"Authorization"),"Bearer refreshed-token")
            return .init(statusCode:200,data:Data("{\"code\":0,\"data\":{\"id\":43}}".utf8))
        }
        let result = try await service(auth:auth).submit(value,user:RemoteTestFixture.user) { _ in }
        XCTAssertEqual(result,43); XCTAssertEqual(auth.refreshCallCount,1); XCTAssertEqual(bodies.count,2)
        XCTAssertEqual(bodies.first,bodies.last)
        XCTAssertTrue(String(decoding:try XCTUnwrap(bodies.first),as:UTF8.self).contains(value.requestID))
    }
    @MainActor func testRepeatedUnauthorizedStopsAfterOneRefresh() async {
        let auth = RemoteAuthStub(); var calls = 0
        RemoteURLProtocolStub.install { _ in calls += 1; return .init(statusCode:401,data:Data()) }
        do { _ = try await service(auth:auth).submit(draft(),user:RemoteTestFixture.user) { _ in }; XCTFail() }
        catch { XCTAssertEqual(error as? FeedbackFailure,.login) }
        XCTAssertEqual(calls,2); XCTAssertEqual(auth.refreshCallCount,1)
    }
    @MainActor func testBusinessRateLimitAndMalformedSuccess() async {
        for (body,expected) in [("{\"code\":50301,\"data\":\"limit\"}",FeedbackFailure.rateLimited), ("{\"code\":0,\"data\":{}}",.failed), ("{\"code\":0,\"data\":{\"id\":0}}",.failed)] {
            RemoteURLProtocolStub.install { _ in .init(statusCode:200,data:Data(body.utf8)) }
            do { _ = try await service().submit(draft(),user:RemoteTestFixture.user) { _ in }; XCTFail() }
            catch { XCTAssertEqual(error as? FeedbackFailure,expected) }
        }
    }
    @MainActor func testNetworkErrorsAreActionableAndCleanFiles() async throws {
        for (code,expected) in [(URLError.notConnectedToInternet,FeedbackFailure.offline),(.timedOut,.timeout)] {
            RemoteURLProtocolStub.install { _ in throw URLError(code) }
            do { _ = try await service().submit(draft(),user:RemoteTestFixture.user) { _ in }; XCTFail() }
            catch { XCTAssertEqual(error as? FeedbackFailure,expected) }
            XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath:root.path).isEmpty)
        }
    }
    @MainActor func testLogsCleanupOnUploadFailure() async throws {
        let log = root.appendingPathComponent("export.zip"); try Data([80,75,3,4]).write(to:log)
        var cleaned = false
        RemoteURLProtocolStub.install { _ in .init(statusCode:500,data:Data()) }
        let client = service(export:{ completion in completion(.success(FeedbackLogFile(url:log,cleanup:{ cleaned = true; try? FileManager.default.removeItem(at:log) }))) })
        do { _ = try await client.submit(draft(logs:true),user:RemoteTestFixture.user) { _ in }; XCTFail() }
        catch { XCTAssertEqual(error as? FeedbackFailure,.failed) }
        XCTAssertTrue(cleaned); XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath:root.path).isEmpty)
    }
    @MainActor func testAccountChangesDuringLogExportCannotUploadAndCleansLog() async throws {
        var owner: String? = RemoteAuthService.ownerKey(for: RemoteTestFixture.user), cleaned = false
        let log = root.appendingPathComponent("export.zip")
        RemoteURLProtocolStub.install { _ in XCTFail("Wrong account must not upload"); return .init(statusCode:500,data:Data()) }
        let client = service(owner:{ owner },export:{ completion in
            owner = "another-user"; completion(.success(FeedbackLogFile(url:log,cleanup:{ cleaned = true })))
        })
        do { _ = try await client.submit(draft(logs:true),user:RemoteTestFixture.user) { _ in }; XCTFail() }
        catch { XCTAssertEqual(error as? FeedbackFailure,.accountChanged) }
        XCTAssertTrue(cleaned)
    }
    @MainActor func testScopeInvalidationDuringExportReportsAccountChangeInsteadOfPackagingFailure() async {
        var owner: String? = RemoteAuthService.ownerKey(for: RemoteTestFixture.user)
        RemoteURLProtocolStub.install { _ in XCTFail("Wrong account must not upload"); return .init(statusCode: 500, data: Data()) }
        let client = service(owner: { owner }, export: { completion in
            owner = "another-user"
            completion(.failure(DiagnosticExportError.unavailable))
        })
        do { _ = try await client.submit(draft(logs: true), user: RemoteTestFixture.user) { _ in }; XCTFail() }
        catch { XCTAssertEqual(error as? FeedbackFailure, .accountChanged) }
    }
    @MainActor func testCancellationDuringExportCleansLateArchiveAndDoesNotUpload() async throws {
        let started = expectation(description:"export started")
        var complete: ((Result<FeedbackLogFile,Error>) -> Void)?, cleaned = false
        let client = service(export:{ complete = $0; started.fulfill() }), value = draft(logs:true)
        let task = Task { try await client.submit(value,user:RemoteTestFixture.user) { _ in } }
        await fulfillment(of:[started],timeout:2)
        task.cancel()
        complete?(.success(FeedbackLogFile(url:root.appendingPathComponent("export.zip"),cleanup:{ cleaned = true })))
        do { _ = try await task.value; XCTFail() } catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertTrue(cleaned)
    }
    @MainActor func testCancelUploadCleansBodyAndArchive() async throws {
        let started = expectation(description: "upload started")
        let log = root.appendingPathComponent("export.zip")
        try Data([80,75,3,4]).write(to: log)
        var cleaned = false
        RemoteURLProtocolStub.install { _ in
            started.fulfill()
            return .init(statusCode: 200, data: Data("{\"code\":0,\"data\":{\"id\":1}}".utf8), delay: 5)
        }
        let client = service(export: { $0(.success(FeedbackLogFile(url: log, cleanup: {
            cleaned = true; try? FileManager.default.removeItem(at: log)
        }))) }), value = draft(logs: true)
        let task = Task { try await client.submit(value, user: RemoteTestFixture.user) { _ in } }
        await fulfillment(of: [started], timeout: 2)
        task.cancel()
        do { _ = try await task.value; XCTFail() } catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertTrue(cleaned)
        XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: root.path).isEmpty)
    }
    @MainActor func testModelDraftRetriesAndDuplicateSubmissionGuard() async throws {
        let service = FeedbackSubmitStub(), model = FeedbackViewModel(service:service)
        model.setContent("problem"); let requestID = model.draft.requestID
        service.failure = .offline
        model.submit(user:RemoteTestFixture.user); model.submit(user:RemoteTestFixture.user)
        await settle(model)
        XCTAssertEqual(service.drafts.count,1); XCTAssertEqual(model.notice?.failure,.offline)
        XCTAssertEqual(model.draft.content,"problem"); XCTAssertEqual(model.draft.requestID,requestID)
        service.failure = nil
        model.submit(user:RemoteTestFixture.user); await settle(model)
        XCTAssertEqual(service.drafts.map(\.requestID),[requestID,requestID]); XCTAssertEqual(model.submittedID,99)
    }
    @MainActor func testModelEditsRenewIDAndLimitEmojiWithoutSplitting() {
        let model = FeedbackViewModel(service:FeedbackSubmitStub())
        var id = model.draft.requestID
        model.setCategory(.suggestion); XCTAssertNotEqual(id,model.draft.requestID); id = model.draft.requestID
        model.setIncludeLogs(false); XCTAssertNotEqual(id,model.draft.requestID); id = model.draft.requestID
        model.setIncludeLogs(false); XCTAssertEqual(id,model.draft.requestID)
        model.setContent(String(repeating:"😀",count:5001))
        XCTAssertEqual(model.draft.content.count,5000); XCTAssertEqual(model.notice?.failure,.textLimit)
    }
    @MainActor func testImageImportFailureIsAtomicAndCancelledImportCannotReturn() throws {
        let model = FeedbackViewModel(service:FeedbackSubmitStub())
        let id = try XCTUnwrap(model.beginImport())
        model.finishImport(id,result:.success(Array(repeating:image(bytes:FeedbackLimits.imageBytes),count:5)))
        XCTAssertTrue(model.draft.images.isEmpty); XCTAssertEqual(model.notice?.failure,.imageTotal)
        let second = try XCTUnwrap(model.beginImport()); model.cancelImport()
        model.finishImport(second,result:.success([image()]))
        XCTAssertTrue(model.draft.images.isEmpty); XCTAssertFalse(model.isBusy)
    }
    @MainActor func testFormRemainsEditableDuringImportAndLatestDraftIsPreserved() throws {
        let model = FeedbackViewModel(service: FeedbackSubmitStub())
        let token = try XCTUnwrap(model.beginImport())
        model.setContent("Edited while reading photos")
        model.setCategory(.suggestion)
        model.setIncludeLogs(false)
        XCTAssertFalse(model.canSubmit)
        XCTAssertNil(model.beginImport())
        model.finishImport(token, result: .success([image()]))
        XCTAssertEqual(model.draft.content, "Edited while reading photos")
        XCTAssertEqual(model.draft.category, .suggestion)
        XCTAssertFalse(model.draft.includeLogs)
        XCTAssertEqual(model.draft.images.count, 1)
        XCTAssertTrue(model.canSubmit)
    }
    @MainActor func testServiceAccountChangeAlsoClearsDraftBeforeViewObservesIt() async {
        let service = FeedbackSubmitStub(), model = FeedbackViewModel(service: service)
        model.setContent("private draft")
        service.failure = .accountChanged
        model.submit(user: RemoteTestFixture.user)
        await settle(model)
        XCTAssertTrue(model.draft.content.isEmpty)
        XCTAssertFalse(model.isSubmitting)
        XCTAssertEqual(model.notice?.failure, .accountChanged)
    }
    @MainActor func testAccountChangeClearsAttachmentsAndStaleResult() async throws {
        let service = FeedbackSubmitStub(), model = FeedbackViewModel(service:service)
        model.setContent("private draft")
        let id = try XCTUnwrap(model.beginImport()); model.finishImport(id,result:.success([image()]))
        model.submit(user:RemoteTestFixture.user); model.accountChanged()
        await Task.yield()
        XCTAssertEqual(model.draft.content,""); XCTAssertTrue(model.draft.images.isEmpty)
        XCTAssertNil(model.submittedID); XCTAssertEqual(model.notice?.failure,.accountChanged)
    }
    @MainActor private func settle(_ model: FeedbackViewModel) async {
        for _ in 0..<100 where model.isSubmitting { await Task.yield() }
        XCTAssertFalse(model.isSubmitting)
    }
}

@MainActor private final class FeedbackSubmitStub: FeedbackSubmitting {
    var drafts: [FeedbackDraft] = []
    var failure: FeedbackFailure?
    func submit(_ draft: FeedbackDraft,user:LoginUser,stage:@escaping (FeedbackStage)->Void) async throws -> Int64 {
        drafts.append(draft); stage(.uploading)
        if let failure { throw failure }
        return 99
    }
}

@MainActor private final class EditorUnusedService: FeedbackSubmitting {
    func submit(_ draft: FeedbackDraft, user: LoginUser, stage: @escaping (FeedbackStage) -> Void) async throws -> Int64 {
        XCTFail("Editing must not submit feedback")
        throw FeedbackFailure.failed
    }
}

final class FeedbackEditorTypographyTests: XCTestCase {
    @MainActor func testLineHeightPreservesTextAndSelection() {
        let editor = FeedbackInputTextView(frame: CGRect(x: 0, y: 0, width: 335, height: 180))
        editor.configureTypography(fontSize: 16, lineHeight: 24)
        editor.text = "First line\nSecond line"
        editor.selectedRange = NSRange(location: 5, length: 0)
        editor.refreshTextStyle()
        editor.layoutIfNeeded()
        XCTAssertEqual(editor.text, "First line\nSecond line")
        XCTAssertEqual(editor.selectedRange.location, 5)
        let first = editor.caretRect(for: editor.beginningOfDocument)
        let second = editor.caretRect(for: editor.position(from: editor.beginningOfDocument, offset: 11)!)
        XCTAssertEqual(second.minY - first.minY, 24, accuracy: 1)
        editor.insertText(" inserted")
        editor.refreshTextStyle()
        XCTAssertEqual(editor.text, "First inserted line\nSecond line")
        XCTAssertEqual(editor.selectedRange.location, 14)
    }
    @MainActor func testTypographyDoesNotInterruptMarkedText() {
        let editor = FeedbackInputTextView(frame: CGRect(x: 0, y: 0, width: 335, height: 180))
        editor.configureTypography(fontSize: 16, lineHeight: 24)
        editor.placeholder = "请输入反馈"
        editor.setMarkedText("nihao", selectedRange: NSRange(location: 5, length: 0))
        editor.configureTypography(fontSize: 18, lineHeight: 27)
        editor.refreshTextStyle()
        XCTAssertNotNil(editor.markedTextRange)
        XCTAssertEqual(editor.text, "nihao")
        XCTAssertFalse(editor.isPlaceholderVisible)
        editor.setMarkedText("你好", selectedRange: NSRange(location: 2, length: 0))
        editor.unmarkText()
        editor.configureTypography(fontSize: 18, lineHeight: 27)
        editor.refreshTextStyle()
        XCTAssertEqual(editor.text, "你好")
        XCTAssertEqual(editor.font?.pointSize, 18)
        editor.text = ""
        XCTAssertTrue(editor.isPlaceholderVisible)
    }
}
