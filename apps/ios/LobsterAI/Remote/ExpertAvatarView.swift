import SwiftUI

struct ExpertAvatarView: View {
    @Environment(\.colorScheme) private var colorScheme
    let icon: String
    let size: CGFloat
    @ObservedObject private var store: ExpertAvatarStore
    @State private var displayed: DisplayedImage?

    private struct DisplayedImage {
        let icon: String
        let scope: UUID
        let image: UIImage
    }

    private var currentImage: UIImage? {
        guard store.imageURL(for: icon) != nil else { return nil }
        if let displayed = displayed, displayed.icon == icon, displayed.scope == store.scopeID { return displayed.image }
        return store.image(for: icon)
    }

    init(icon: String, size: CGFloat, store: ExpertAvatarStore = .shared) {
        self.icon = icon
        self.size = size
        self.store = store
    }

    var body: some View {
        Group {
            if let image = currentImage {
                Image(uiImage: image).resizable()
            } else {
                Image("agent-expert-default").resizable()
            }
        }
        .scaledToFill()
        .frame(width: size, height: size)
        .clipShape(Circle())
        .overlay(
            Circle().strokeBorder(
                LinearGradient(
                    colors: colorScheme == .dark
                        ? [.white.opacity(0.18), .white.opacity(0.05)]
                        : [.white.opacity(0.65), .black.opacity(0.08)],
                    startPoint: .top,
                    endPoint: .bottom
                ),
                lineWidth: 0.5
            )
        )
        .shadow(
            color: .black.opacity(colorScheme == .dark ? 0.14 : 0.06),
            radius: size * 0.04,
            x: 0,
            y: size * 0.025
        )
        .accessibilityHidden(true)
        .onAppear { load() }
        .onChange(of: icon) { _ in load() }
        .onChange(of: store.catalogRevision) { _ in load() }
        // A different image finishing must never restart requests for evicted cache entries.
        .onChange(of: store.revision) { _ in retainImage() }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in load() }
    }

    private func load() {
        retainImage()
        store.load(icon)
    }

    private func retainImage() {
        if let image = store.image(for: icon) {
            displayed = DisplayedImage(icon: icon, scope: store.scopeID, image: image)
        } else if currentImage == nil {
            displayed = nil
        }
    }
}
