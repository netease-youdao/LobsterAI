import SwiftUI
import UIKit

struct UsageShareImage: Identifiable {
    let id = UUID()
    let image: UIImage
}
struct UsageSharePreview: View {
    let image: UIImage
    @Environment(\.dismiss) private var dismiss
    @State private var showingShare = false
    var body: some View {
        NavigationView {
            VStack(spacing: 20) {
                ScrollView {
                    Image(uiImage: image).resizable().scaledToFit().cornerRadius(18).padding(20)
                        .accessibilityLabel(L10n.text("usage.share_preview"))
                }
                Button {
                    AppAnalytics.record(.usage, [.operation: "open_share_sheet"])
                    showingShare = true
                } label: {
                    Label(L10n.text("usage.share_image"), systemImage: "square.and.arrow.up")
                        .lobsterFont(.buttonLabel).frame(maxWidth: .infinity, minHeight: 50)
                        .foregroundColor(LobsterTheme.Colors.primaryActionText)
                        .background(LobsterTheme.Colors.primaryActionSurface).cornerRadius(12)
                }.padding(.horizontal, 20).padding(.bottom, 16)
            }
            .lobsterDuoLayoutScope()
            .background(LobsterTheme.Colors.modalSurface)
            .lobsterNavigationTitle(L10n.text("usage.share_preview"))
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L10n.text("usage.done")) { dismiss() }.lobsterFont(.buttonLabel) } }
            .sheet(isPresented: $showingShare) { UsageActivitySheet(image: image) }
        }.navigationViewStyle(.stack)
        .lobsterPresentationSurface()
    }
}
private struct UsageActivitySheet: UIViewControllerRepresentable {
    let image: UIImage
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [image], applicationActivities: nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

// Matches the Portal download canvas (1068 × 560 points, exported at 2×).
// Only the heatmap changes with mode; metrics always describe the full year.
enum UsageImageRenderer {
    static func render(days: [TokenActivity.Day], mode: ActivityMode, name: String) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        format.opaque = false
        return UIGraphicsImageRenderer(size: CGSize(width: 1068, height: 560), format: format).image { context in
            UIColor.white.setFill()
            UIBezierPath(roundedRect: CGRect(x: 0, y: 0, width: 1068, height: 560), cornerRadius: 56).fill()
            let primary = UIColor(red: 52 / 255, green: 49 / 255, blue: 44 / 255, alpha: 1)
            let secondary = UIColor(red: 135 / 255, green: 134 / 255, blue: 127 / 255, alpha: 1)
            func text(_ value: String, x: CGFloat, baseline: CGFloat, width: CGFloat,
                      size: CGFloat, typography: LobsterTypography = .body, centered: Bool = false, muted: Bool = false) {
                let font = typography.uiFont(at: size)
                let paragraph = NSMutableParagraphStyle()
                paragraph.lineBreakMode = .byTruncatingTail
                paragraph.alignment = centered ? .center : .left
                (value as NSString).draw(in: CGRect(x: x, y: baseline - font.ascender, width: width, height: font.lineHeight),
                    withAttributes: [.font: font, .foregroundColor: muted ? secondary : primary, .paragraphStyle: paragraph])
            }
            let cells = ActivityCell.make(days: days, mode: mode)
            let maxValue = cells.map(\.value).max() ?? 0
            let lastColumn = cells.last?.column ?? 25
            let columnCount = min(26, lastColumn + 1)
            let startColumn = lastColumn - columnCount + 1
            let gridWidth = CGFloat(columnCount * 25 + (columnCount - 1) * 6)
            let gridX = (1068 - gridWidth) / 2
            let palette = [0xEBEDF0, 0xC6DBEF, 0x6BAED6, 0x2171B5, 0x08519C].map { hex in
                UIColor(red: CGFloat((hex >> 16) & 255) / 255,
                        green: CGFloat((hex >> 8) & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1)
            }
            UIImage(named: "LaunchLogo")?.draw(in: CGRect(x: gridX, y: 57, width: 60, height: 60))
            text(L10n.text("usage.share_brand"), x: gridX + 76, baseline: 90,
                 width: gridWidth - 76, size: 36, typography: .pageTitle)
            text("@" + name, x: gridX + 76, baseline: 120, width: gridWidth - 76, size: 24, muted: true)
            for cell in cells where cell.column >= startColumn {
                let level = cell.colorValue <= 0 || maxValue <= 0 ? 0
                    : min(4, max(1, Int(ceil(Double(cell.colorValue) / Double(maxValue) * 4))))
                palette[level].setFill()
                let rect = CGRect(x: gridX + CGFloat(cell.column - startColumn) * 31,
                                  y: 148 + CGFloat(cell.row) * 31, width: 25, height: 25)
                UIBezierPath(roundedRect: rect, cornerRadius: 7).fill()
            }
            let metrics = ActivityMetrics(days: days)
            let items = [(UsageFormat.compact(metrics.total), L10n.text("usage.share_total")),
                         (UsageFormat.compact(metrics.peak), L10n.text("usage.share_peak")),
                         (L10n.text("usage.days", metrics.current), L10n.text("usage.current_streak")),
                         (L10n.text("usage.days", metrics.longest), L10n.text("usage.longest_streak"))]
            let metricWidth = gridWidth / 4
            for (index, item) in items.enumerated() {
                let x = gridX + CGFloat(index) * metricWidth
                if index > 0 {
                    UIColor(red: 236 / 255, green: 234 / 255, blue: 226 / 255, alpha: 1).setFill()
                    context.fill(CGRect(x: x, y: 415, width: 1, height: 62))
                }
                text(item.0, x: x + 8, baseline: 437, width: metricWidth - 16, size: 30, typography: .cardTitle, centered: true)
                text(item.1, x: x + 8, baseline: 473, width: metricWidth - 16, size: 18, centered: true, muted: true)
            }
        }
    }
}
