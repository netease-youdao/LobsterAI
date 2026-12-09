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
        var owner: PhotoVideoFile? = try PhotoVideoFile(copying: source)
        let copied = owner!.url
        var attachment: HomeAttachment? = .file(id: UUID(), url: copied, ownedFile: owner)
        var snapshot = attachment
        owner = nil
        attachment = nil
        try FileManager.default.removeItem(at: source)
        XCTAssertEqual(try Data(contentsOf: copied).count, 32)
        XCTAssertEqual(try snapshot?.remoteUpload().mimeType, "video/quicktime")
        snapshot = nil
        XCTAssertFalse(FileManager.default.fileExists(atPath: copied.path))
    }

    func testEmptyMissingAndDirectoryFilesAreRejected() throws {
        let empty = try fixture(bytes: 0)
        XCTAssertThrowsError(try PhotoVideoFile(copying: empty))
        XCTAssertThrowsError(try PhotoVideoFile(copying: empty.deletingLastPathComponent()))
        XCTAssertThrowsError(try PhotoVideoFile(copying: empty.appendingPathExtension("missing")))
    }

    func testDuplicateNamesDoNotOverwriteAndLargeCopyRetainsBytes() throws {
        let source = try fixture(bytes: 20 * 1024 * 1024)
        let first = try PhotoVideoFile(copying: source)
        let second = try PhotoVideoFile(copying: source)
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
    override var presentedViewController: UIViewController? { shown }
    override func present(_ controller: UIViewController, animated: Bool, completion: (() -> Void)? = nil) {
        shown = controller
        completion?()
    }
    override func dismiss(animated: Bool, completion: (() -> Void)? = nil) {
        shown = nil
        dismissals.append(completion)
    }
}

@MainActor final class MediaPresentationTests: XCTestCase {
    private var selection: HomeAttachmentPicker?
    private var files: [URL] = []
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
            addFile: { self.files.append($0) }, addVideo: { _ in },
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

    func testNormalFileSelectionAddsOnceAndClosesOnlyOnce() throws {
        let picker = try openFilePicker()
        let url = URL(fileURLWithPath: "/selected.pdf")
        coordinator.documentPicker(picker, didPickDocumentsAt: [url])
        coordinator.documentPicker(picker, didPickDocumentsAt: [url])
        XCTAssertEqual(files, [url])
        XCTAssertEqual(host.dismissals.count, 1)
        host.dismissals[0]?()
        XCTAssertNil(selection)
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
