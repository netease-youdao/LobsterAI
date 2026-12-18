import SwiftUI
import UIKit

/// Samples the white test backdrop while XCTest holds the actual settings page partway through a swipe.
struct ProfileReturnEdgeProbe: View {
    let report: (Bool) -> Void
    @State private var pending: DispatchWorkItem?

    var body: some View {
        GeometryReader { geometry in
            Color.clear.onChange(of: geometry.frame(in: .global).minX) { edge in
                pending?.cancel()
                guard edge > geometry.size.width * 0.25, edge < geometry.size.width * 0.6 else { return }
                let sample = DispatchWorkItem { report(backdropIsWhite(at: edge)) }
                pending = sample
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.15, execute: sample)
            }
        }
        .allowsHitTesting(false)
        .onDisappear { pending?.cancel() }
    }

    private func backdropIsWhite(at edge: CGFloat) -> Bool {
        guard let window = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
            .flatMap(\.windows).first(where: \.isKeyWindow) else { return false }
        // Include the last 24 points of the revealed page, stopping two points before the moving edge.
        var pixels = [UInt8](repeating: 0, count: 24)
        let rendered = pixels.withUnsafeMutableBytes { bytes -> Bool in
            guard let context = CGContext(data: bytes.baseAddress, width: 24, height: 1,
                                          bitsPerComponent: 8, bytesPerRow: 24,
                                          space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
            else { return false }
            UIGraphicsPushContext(context)
            defer { UIGraphicsPopContext() }
            let bounds = window.bounds.offsetBy(dx: 26 - edge.rounded(), dy: -window.bounds.midY.rounded())
            return window.drawHierarchy(in: bounds, afterScreenUpdates: true)
        }
        return rendered && pixels.allSatisfy { $0 >= 250 }
    }
}

/// A paused return for inspecting the production surface at screen edges.
struct BackPagePreviewHarness: View {
    var body: some View {
        GeometryReader { geometry in
            ZStack {
                page("我的", detail: false)
                page("通用设置", detail: true)
                    .lobsterBackPage(translation: geometry.size.width * 0.40)
            }
        }
        .preferredColorScheme(CommandLine.arguments.contains("--dark") ? .dark : .light)
    }

    private func page(_ title: String, detail: Bool) -> some View {
        VStack(spacing: 24) {
            HStack {
                LobsterNavigationBackButton {}
                Spacer()
                Text(title).lobsterFont(.navigationTitle)
                Spacer()
                Color.clear.frame(width: 44, height: 44)
            }.frame(height: 56)
            ForEach(detail ? ["语言", "字体大小", "存储空间"] : ["账户与订阅", "隐私与权限", "帮助与反馈", "关于我们"], id: \.self) { title in
                HStack {
                    Text(title).lobsterFont(.body)
                    Spacer()
                    LobsterIcon(.chevronRight, size: 20)
                }.padding(20).background(LobsterTheme.Colors.elevatedSurface).cornerRadius(16)
            }
            .padding(.horizontal, 20)
            Spacer()
        }
        .foregroundColor(LobsterTheme.Colors.primaryText)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(LobsterTheme.Colors.surface.ignoresSafeArea())
    }
}
