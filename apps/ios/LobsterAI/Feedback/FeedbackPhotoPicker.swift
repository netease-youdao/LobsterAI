import SwiftUI
import PhotosUI
import UniformTypeIdentifiers
import ImageIO

// Present from a controller attached to this page, as the app's composer does.
// A local anchor avoids competing SwiftUI sheet presenters in the stacked profile pages.
struct FeedbackPhotoPicker: UIViewControllerRepresentable {
    @Binding var isPresented: Bool
    let limit: Int
    let select: ([NSItemProvider]) -> Void
    let failed: () -> Void

    func makeUIViewController(context: Context) -> Anchor {
        let anchor = Anchor()
        anchor.view.backgroundColor = .clear
        anchor.ready = { [weak coordinator = context.coordinator, weak anchor] in
            guard let anchor else { return }
            coordinator?.update(from: anchor)
        }
        return anchor
    }
    func updateUIViewController(_ anchor: Anchor, context: Context) {
        context.coordinator.parent = self
        // End the current SwiftUI update before presenting or writing to a binding.
        DispatchQueue.main.async { [weak anchor, weak coordinator = context.coordinator] in
            guard let anchor else { return }
            coordinator?.update(from: anchor)
        }
    }
    static func dismantleUIViewController(_ anchor: Anchor, coordinator: Coordinator) {
        anchor.ready = nil
        coordinator.invalidate()
    }
    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    final class Anchor: UIViewController {
        var ready: (() -> Void)?
        override func viewDidAppear(_ animated: Bool) { super.viewDidAppear(animated); ready?() }
    }
    final class Coordinator: NSObject, PHPickerViewControllerDelegate, UIAdaptivePresentationControllerDelegate {
        var parent: FeedbackPhotoPicker
        private var picker: PHPickerViewController?
        private var active = true
        private var finishing = false
        init(parent: FeedbackPhotoPicker) { self.parent = parent }
        func update(from anchor: Anchor) {
            guard active else { return }
            guard parent.isPresented else {
                if let picker, !finishing {
                    self.picker = nil
                    picker.dismiss(animated: true)
                }
                return
            }
            guard picker == nil, !finishing, anchor.viewIfLoaded?.window != nil else { return }
            var presenter: UIViewController = anchor
            while let ancestor = presenter.parent { presenter = ancestor }
            guard presenter.presentedViewController == nil, !presenter.isBeingDismissed else {
                parent.isPresented = false
                parent.failed()
                return
            }
            var configuration = PHPickerConfiguration()
            configuration.filter = .images
            configuration.selectionLimit = max(1, parent.limit)
            configuration.preferredAssetRepresentationMode = .current
            let controller = PHPickerViewController(configuration: configuration)
            controller.delegate = self
            controller.modalPresentationStyle = .pageSheet
            picker = controller
            presenter.view.endEditing(true)
            presenter.present(controller, animated: true)
            controller.presentationController?.delegate = self
        }
        func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
            guard active, self.picker === picker, !finishing else { return }
            finishing = true
            // Begin reading while the picker is dismissing, so local thumbnails are often
            // ready before the form reappears. Slow/iCloud reads still remain cancellable.
            parent.select(results.map(\.itemProvider))
            picker.dismiss(animated: true) { [weak self] in
                guard let self else { return }
                self.finishing = false
                self.picker = nil
                guard self.active, self.parent.isPresented else { return }
                self.parent.isPresented = false
            }
        }
        func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
            guard active, picker === presentationController.presentedViewController else { return }
            picker = nil
            parent.isPresented = false
        }
        func invalidate() {
            active = false
            picker?.dismiss(animated: false)
            picker = nil
        }
    }
}

enum FeedbackImageLoader {
    static func load(_ providers: [NSItemProvider]) async throws -> [FeedbackImage] {
        guard providers.count <= FeedbackLimits.images else { throw FeedbackFailure.imageCount }
        var images: [FeedbackImage] = []
        for provider in providers {
            try Task.checkCancellation()
            let image: FeedbackImage = try await withCheckedThrowingContinuation { continuation in
                provider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { url, _ in
                    // The provider's URL is temporary and must be consumed before this callback returns.
                    let result = Result { () throws -> FeedbackImage in
                        guard let url else { throw FeedbackFailure.imageRead }
                        return try prepare(url)
                    }
                    continuation.resume(with: result)
                }
            }
            try Task.checkCancellation()
            images.append(image)
            try FeedbackDraft.validateImages(images)
        }
        return images
    }

    static func prepare(_ url: URL) throws -> FeedbackImage {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
              let type = CGImageSourceGetType(source) as String? else { throw FeedbackFailure.imageRead }
        let mime: String?
        switch type {
        case UTType.jpeg.identifier: mime = "image/jpeg"
        case UTType.png.identifier: mime = "image/png"
        case UTType.gif.identifier: mime = "image/gif"
        case UTType.webP.identifier: mime = "image/webp"
        case UTType.heic.identifier, UTType.heif.identifier: mime = nil
        default: throw FeedbackFailure.imageType
        }
        let data: Data
        if mime != nil {
            let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
            guard size > 0 else { throw FeedbackFailure.imageRead }
            guard size <= FeedbackLimits.imageBytes else { throw FeedbackFailure.imageSize }
            data = try Data(contentsOf: url)
        } else {
            guard let image = thumbnail(source, size: 2048), let jpeg = image.jpegData(compressionQuality: 0.85) else { throw FeedbackFailure.imageRead }
            data = jpeg
        }
        guard data.count <= FeedbackLimits.imageBytes else { throw FeedbackFailure.imageSize }
        guard let thumbnail = thumbnail(source, size: 240)?.jpegData(compressionQuality: 0.75) else { throw FeedbackFailure.imageRead }
        let image = FeedbackImage(data: data, mimeType: mime ?? "image/jpeg", thumbnail: thumbnail)
        try FeedbackDraft.validateImages([image])
        return image
    }

    static func preview(_ data: Data) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        return thumbnail(source, size: 1600)
    }
    private static func thumbnail(_ source: CGImageSource, size: Int) -> UIImage? {
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: size,
            kCGImageSourceShouldCacheImmediately: true]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary).map { UIImage(cgImage: $0) }
    }
}
