import XCTest
import UIKit
import UniformTypeIdentifiers
import PhotosUI

final class MovieProvider: NSItemProvider {
    var reply: ((URL?, Error?) -> Void)?
    let loadingProgress = Progress(totalUnitCount: 1)
    override func hasItemConformingToTypeIdentifier(_ typeIdentifier: String) -> Bool {
        typeIdentifier == UTType.movie.identifier
    }
    override func loadFileRepresentation(forTypeIdentifier typeIdentifier: String,
        completionHandler: @escaping (URL?, Error?) -> Void) -> Progress {
        reply = completionHandler
        return loadingProgress
    }
}

final class MediaImportTests: XCTestCase {
    func testPickerKeepsImageLimitAndAllowsOnlyVideoWhenImagesAreFull() {
        let mixed = PhotoLibraryImport.configuration(imageSlots: 3)
        XCTAssertEqual(mixed.selectionLimit, 3)
        XCTAssertEqual(mixed.filter, .any(of: [.images, .videos]))
        XCTAssertEqual(mixed.preferredAssetRepresentationMode, .current)
        let full = PhotoLibraryImport.configuration(imageSlots: 0)
        XCTAssertEqual(full.selectionLimit, HomeAttachmentPolicy.maximumImageCount)
        XCTAssertEqual(full.filter, .videos)
    }

    private func fixture(_ name: String = "clip.mov", bytes: Int = 32) throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appendingPathComponent(name)
        try Data(repeating: 7, count: bytes).write(to: url)
        return url
    }

    func testCopySurvivesProviderDeletionAndCleansUpAfterLastAttachmentSnapshot() throws {
        let source = try fixture()
        var owner: ComposerFileCopy? = try ComposerFileCopy(copying: source)
        let copied = owner!.url
        var attachment: HomeAttachment? = .file(id: UUID(), url: copied, ownedFile: owner)
        var snapshot = attachment
        owner = nil
        attachment = nil
        try FileManager.default.removeItem(at: source)
        XCTAssertEqual(try Data(contentsOf: copied).count, 32)
        let upload = try XCTUnwrap(snapshot?.remoteUpload())
        defer { upload.cleanup() }
        XCTAssertEqual(upload.mimeType, "video/quicktime")
        snapshot = nil
        XCTAssertFalse(FileManager.default.fileExists(atPath: copied.path))
    }

    func testSameNameDocumentsSurvivePartialFailureAndIndependentRemoval() async throws {
        let source = try fixture("报告.docx")
        var first: HomeAttachment? = try await .importedDocument(from: source, keepCopy: true)
        try Data("second".utf8).write(to: source)
        let second = try await HomeAttachment.importedDocument(from: source, keepCopy: true)
        try FileManager.default.removeItem(at: source)
        guard case .file(_, let firstURL, _, _, _) = first else { return XCTFail("Missing document") }
        let attempt = try XCTUnwrap(first?.remoteUpload())
        defer { attempt.cleanup() }
        XCTAssertEqual(try attempt.read(offset: 0, count: 32), Data(repeating: 7, count: 32))
        attempt.cleanup()
        first = nil
        XCTAssertFalse(FileManager.default.fileExists(atPath: firstURL.path))
        let retry = try second.remoteUpload()
        defer { retry.cleanup() }
        XCTAssertEqual(retry.fileName, "报告.docx")
        XCTAssertEqual(retry.mimeType, "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
        XCTAssertEqual(try retry.read(offset: 0, count: 6), Data("second".utf8))
    }

    func testEmptyMissingAndDirectoryFilesAreRejected() throws {
        let empty = try fixture(bytes: 0)
        XCTAssertThrowsError(try ComposerFileCopy(copying: empty))
        XCTAssertThrowsError(try ComposerFileCopy(copying: empty.deletingLastPathComponent()))
        XCTAssertThrowsError(try ComposerFileCopy(copying: empty.appendingPathExtension("missing")))
    }

    func testUnverifiedVideoNameStillRetriesAsText() async throws {
        let source = try fixture("notes.mov.download.txt")
        let attachment = try await HomeAttachment.importedDocument(from: source, keepCopy: true)
        try FileManager.default.removeItem(at: source)
        let upload = try attachment.remoteUpload()
        defer { upload.cleanup() }
        XCTAssertEqual(upload.fileName, source.lastPathComponent)
        XCTAssertEqual(upload.mimeType, "text/plain")
        XCTAssertEqual(upload.intent, .file)
        XCTAssertEqual(try upload.read(offset: 0, count: 32), Data(repeating: 7, count: 32))
    }

    func testDuplicateNamesDoNotOverwriteAndLargeCopyRetainsBytes() throws {
        let source = try fixture(bytes: 20 * 1024 * 1024)
        let first = try ComposerFileCopy(copying: source)
        let second = try ComposerFileCopy(copying: source)
        XCTAssertNotEqual(first.url, second.url)
        XCTAssertEqual(try first.url.resourceValues(forKeys: [.fileSizeKey]).fileSize, 20 * 1024 * 1024)
    }

    @MainActor func testMixedSelectionPreservesOrderAndReportsPartialFailure() throws {
        let source = try fixture()
        let movie = MovieProvider()
        let image = UIGraphicsImageRenderer(size: CGSize(width: 2, height: 2)).image { _ in UIColor.red.setFill(); UIRectFill(CGRect(x: 0, y: 0, width: 2, height: 2)) }
        let loader = PhotoLibraryImport()
        let done = expectation(description: "mixed completion")
        loader.load([NSItemProvider(object: image), movie, NSItemProvider()], prepareImage: { $0 }) { items, failed in
            XCTAssertTrue(Thread.isMainThread)
            XCTAssertEqual(items.count, 2)
            XCTAssertEqual(failed, 1)
            if items.count == 2 {
                if case .image = items[0] {} else { XCTFail("Image order changed") }
                if case .video(let file) = items[1] { XCTAssertTrue(FileManager.default.fileExists(atPath: file.url.path)) }
                else { XCTFail("Video missing") }
            }
            done.fulfill()
        }
        // Image decoding finishes asynchronously before the next provider starts.
        let poll = Timer.scheduledTimer(withTimeInterval: 0.01, repeats: true) { timer in
            if let reply = movie.reply { timer.invalidate(); reply(source, nil) }
        }
        wait(for: [done], timeout: 5)
        poll.invalidate()
    }

    @MainActor func testCancellationIgnoresLateCallbackAndDoesNotComplete() throws {
        let source = try fixture()
        let movie = MovieProvider()
        let loader = PhotoLibraryImport()
        let done = expectation(description: "no stale completion"); done.isInverted = true
        loader.load([movie], prepareImage: { $0 }) { _, _ in done.fulfill() }
        loader.cancel()
        XCTAssertTrue(movie.loadingProgress.isCancelled)
        movie.reply?(source, nil)
        wait(for: [done], timeout: 0.2)
    }

    @MainActor func testTimeoutContinuesAndLateSuccessCannotCompleteTwice() throws {
        let movie = MovieProvider()
        let loader = PhotoLibraryImport(timeout: 0.02)
        let done = expectation(description: "timeout")
        var completions = 0
        loader.load([movie, NSItemProvider()], prepareImage: { $0 }) { items, failed in
            completions += 1
            XCTAssertTrue(items.isEmpty)
            XCTAssertEqual(failed, 2)
            done.fulfill()
        }
        wait(for: [done], timeout: 2)
        XCTAssertTrue(movie.loadingProgress.isCancelled)
        movie.reply?(try fixture(), nil)
        let drained = expectation(description: "drain")
        DispatchQueue.main.async { drained.fulfill() }
        wait(for: [drained], timeout: 1)
        XCTAssertEqual(completions, 1)
    }

    @MainActor func testReadFailureAndFailedImagePreparationAreReported() {
        let movie = MovieProvider()
        let loader = PhotoLibraryImport()
        let done = expectation(description: "failed")
        loader.load([movie, NSItemProvider(object: UIImage())], prepareImage: { _ in nil }) { items, failed in
            XCTAssertTrue(items.isEmpty)
            XCTAssertEqual(failed, 2)
            done.fulfill()
        }
        movie.reply?(nil, CocoaError(.fileReadNoPermission))
        wait(for: [done], timeout: 5)
    }
}

/// Models UIKit's asynchronous dismissal without requiring a system document UI.
final class MediaPresentationHost: UIViewController {
    var shown: UIViewController?
    var dismissals: [(() -> Void)?] = []
    var onDismiss: (() -> Void)?
    override var presentedViewController: UIViewController? { shown }
    override func present(_ controller: UIViewController, animated: Bool, completion: (() -> Void)? = nil) {
        shown = controller
        completion?()
    }
    override func dismiss(animated: Bool, completion: (() -> Void)? = nil) {
        shown = nil
        dismissals.append(completion)
        onDismiss?()
    }
}

@MainActor final class MediaPresentationTests: XCTestCase {
    private var selection: HomeAttachmentPicker?
    private var files: [HomeAttachment] = []
    private var onFileAdded: (() -> Void)?
    private var images: [UIImage] = []
    private var errors = 0
    private var host: MediaPresentationHost!
    private var window: UIWindow!
    private var coordinator: AttachmentPickerPresenter.Coordinator!

    override func setUp() {
        super.setUp()
        host = MediaPresentationHost()
        window = UIWindow(frame: CGRect(x: 0, y: 0, width: 375, height: 667))
        window.addSubview(host.view)
        let parent = AttachmentPickerPresenter(
            picker: .init(get: { self.selection }, set: { self.selection = $0 }),
            photoSelectionLimit: 10,
            addImages: { self.images.append(contentsOf: $0) },
            addFile: { self.files.append($0); self.onFileAdded?() },
            reportError: { _, _ in self.errors += 1 }
        )
        coordinator = parent.makeCoordinator()
    }

    override func tearDown() {
        coordinator.cancelPresentation(from: host)
        coordinator = nil
        host = nil
        window = nil
        super.tearDown()
    }

    private func openFilePicker() throws -> UIDocumentPickerViewController {
        selection = .file
        coordinator.present(.file, from: host)
        return try XCTUnwrap(host.shown as? UIDocumentPickerViewController)
    }

    func testIdleUpdateDoesNotDismissAnUnrelatedModal() {
        let unrelated = UIViewController()
        host.shown = unrelated
        coordinator.cancelPresentation(from: host)
        XCTAssertTrue(host.shown === unrelated)
        XCTAssertTrue(host.dismissals.isEmpty)
    }

    func testOldDismissalDoesNotClearNewPickerAndLateFileIsIgnored() throws {
        let old = try openFilePicker()
        coordinator.documentPickerWasCancelled(old)
        let oldCompletion = try XCTUnwrap(host.dismissals.first!)
        coordinator.cancelPresentation(from: host)
        let current = try openFilePicker()
        oldCompletion()
        coordinator.documentPicker(old, didPickDocumentsAt: [URL(fileURLWithPath: "/stale.pdf")])
        XCTAssertEqual(selection, .file)
        XCTAssertTrue(host.shown === current)
        XCTAssertTrue(files.isEmpty)
    }

    func testCloudFileSelectionStillPassesThroughPickerURL() throws {
        coordinator.parent.keepsDocumentCopy = false
        let picker = try openFilePicker()
        let url = URL(fileURLWithPath: "/selected.pdf")
        coordinator.documentPicker(picker, didPickDocumentsAt: [url])
        coordinator.documentPicker(picker, didPickDocumentsAt: [url])
        XCTAssertEqual(files.count, 1)
        guard case .file(_, let selected, _, _, nil) = files.first else { return XCTFail("Expected original URL") }
        XCTAssertEqual(selected, url)
        XCTAssertEqual(host.dismissals.count, 1)
        host.dismissals[0]?()
        XCTAssertNil(selection)
        XCTAssertEqual(errors, 0)
    }

    func testChangingDestinationWhilePickerIsOpenDiscardsSelectionEvenAfterSwitchingBack() throws {
        let picker = try openFilePicker()
        coordinator.parent.keepsDocumentCopy = false
        coordinator.parent.keepsDocumentCopy = true
        coordinator.documentPicker(picker, didPickDocumentsAt: [URL(fileURLWithPath: "/old.pdf")])
        let complete = try XCTUnwrap(host.dismissals.first ?? nil)
        complete()
        XCTAssertNil(selection)
        XCTAssertTrue(files.isEmpty)
        XCTAssertEqual(errors, 0)
    }

    func testImportCannotAddDesktopDocumentToCloudDraft() async throws {
        let picker = try openFilePicker()
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".pdf")
        defer { try? FileManager.default.removeItem(at: url) }
        try Data("test".utf8).write(to: url)
        let dismissed = expectation(description: "Import completed after switching destination")
        host.onDismiss = { dismissed.fulfill() }
        coordinator.documentPicker(picker, didPickDocumentsAt: [url])
        coordinator.parent.keepsDocumentCopy = false
        await fulfillment(of: [dismissed], timeout: 5)
        let complete = try XCTUnwrap(host.dismissals.first ?? nil)
        complete()
        XCTAssertNil(selection)
        XCTAssertTrue(files.isEmpty)
        XCTAssertEqual(errors, 0)
        XCTAssertEqual(try Data(contentsOf: url), Data("test".utf8))
    }

    private func selectDocument(_ url: URL, twice: Bool = false) async throws {
        let picker = try openFilePicker()
        let dismissed = expectation(description: "Document picker closed")
        host.onDismiss = { dismissed.fulfill() }
        coordinator.documentPicker(picker, didPickDocumentsAt: [url])
        if twice { coordinator.documentPicker(picker, didPickDocumentsAt: [url]) }
        await fulfillment(of: [dismissed], timeout: 5)
        XCTAssertEqual(host.dismissals.count, 1)
        let completion = try XCTUnwrap(host.dismissals.first ?? nil)
        completion()
        XCTAssertNil(selection)
    }

    func testDocumentRetryAfterPickerFileAndFailedUploadAreRemoved() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".PDF")
        defer { try? FileManager.default.removeItem(at: url) }
        let bytes = Data("test document".utf8)
        try bytes.write(to: url)
        try await selectDocument(url, twice: true)
        XCTAssertEqual(errors, 0)
        XCTAssertEqual(files.count, 1)
        guard case .file(_, let draftURL, _, _, _) = files.first else { return XCTFail("Missing document") }
        XCTAssertNotEqual(draftURL, url)
        XCTAssertEqual(files[0].displayName, url.lastPathComponent)
        let first = try files[0].remoteUpload()
        defer { first.cleanup() }
        try FileManager.default.removeItem(at: url)
        first.cleanup()
        let retry = try files[0].remoteUpload()
        defer { retry.cleanup() }
        XCTAssertNotEqual(first.stagedFilePath, retry.stagedFilePath)
        XCTAssertEqual(first.sha256, retry.sha256)
        XCTAssertEqual(retry.mimeType, "application/pdf")
        XCTAssertEqual(retry.intent, .file)
        XCTAssertEqual(retry.fileName, url.lastPathComponent)
        files.removeAll()
        XCTAssertFalse(FileManager.default.fileExists(atPath: draftURL.path))
        XCTAssertEqual(try retry.read(offset: 0, count: bytes.count), bytes)
    }

    func testUnreadableDocumentDoesNotLeaveABrokenDraft() async throws {
        try await selectDocument(URL(fileURLWithPath: "/missing.pdf"))
        XCTAssertTrue(files.isEmpty)
        XCTAssertEqual(errors, 1)
    }

    func testAutoDismissedDocumentPickerDoesNotDismissAnotherModal() async throws {
        let picker = try openFilePicker()
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".png")
        defer { try? FileManager.default.removeItem(at: url) }
        try Data([1, 2, 3]).write(to: url)
        let added = expectation(description: "Image file added")
        onFileAdded = { added.fulfill() }
        let unrelated = UIViewController()
        coordinator.documentPicker(picker, didPickDocumentsAt: [url])
        host.shown = unrelated
        await fulfillment(of: [added], timeout: 5)
        XCTAssertNil(selection)
        XCTAssertTrue(host.shown === unrelated)
        XCTAssertTrue(host.dismissals.isEmpty)
        let upload = try XCTUnwrap(files.first?.remoteUpload())
        defer { upload.cleanup() }
        XCTAssertEqual(upload.intent, .image)
        XCTAssertEqual(upload.mimeType, "image/png")
    }

    func testCancelledDocumentImportCannotWriteIntoNextPicker() async throws {
        let old = try openFilePicker()
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".txt")
        defer { try? FileManager.default.removeItem(at: url) }
        try Data("test".utf8).write(to: url)
        coordinator.documentPicker(old, didPickDocumentsAt: [url])
        coordinator.cancelPresentation(from: host)
        let current = try openFilePicker()
        await Task.yield()
        XCTAssertTrue(host.shown === current)
        XCTAssertTrue(files.isEmpty)
        XCTAssertEqual(errors, 0)
    }

    func testCancelledPickerCannotAddCameraImage() throws {
        _ = try openFilePicker()
        coordinator.cancelPresentation(from: host)
        coordinator.imagePickerController(UIImagePickerController(),
            didFinishPickingMediaWithInfo: [.originalImage: UIImage()])
        XCTAssertTrue(images.isEmpty)
        XCTAssertEqual(errors, 0)
    }
}
