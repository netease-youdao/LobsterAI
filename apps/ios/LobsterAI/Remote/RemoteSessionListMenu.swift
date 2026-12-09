import SwiftUI
import UIKit

enum SessionListTarget {
    case computer(RemoteSessionSummary)
    case cloud(id: String, version: String, title: String)

    var selectionID: String {
        switch self {
        case .computer(let session): return session.sessionId
        case .cloud(let id, _, _): return "cloud/" + id
        }
    }

    var title: String {
        switch self {
        case .computer(let session): return session.title
        case .cloud(_, _, let title): return title
        }
    }
}

struct RemoteSessionListMenuRequest {
    let target: SessionListTarget
    let frame: CGRect
    let cornerRadius: CGFloat
    let preview: AnyView
    var menuLeadingOffset: CGFloat = 0
}

private struct RemoteSessionListMenuPresenterKey: EnvironmentKey {
    static let defaultValue: ((RemoteSessionListMenuRequest) -> Void)? = nil
}
private struct RemoteSessionListMenuSelectionKey: EnvironmentKey {
    static let defaultValue: String? = nil
}
private struct RemoteSessionListMenuDismissKey: EnvironmentKey {
    static let defaultValue: (String) -> Void = { _ in }
}
private struct RemoteSessionListMenuPreviewKey: EnvironmentKey {
    static let defaultValue = false
}
extension EnvironmentValues {
    var isSessionListMenuPreview: Bool {
        get { self[RemoteSessionListMenuPreviewKey.self] }
        set { self[RemoteSessionListMenuPreviewKey.self] = newValue }
    }
    var presentSessionListMenu: ((RemoteSessionListMenuRequest) -> Void)? {
        get { self[RemoteSessionListMenuPresenterKey.self] }
        set { self[RemoteSessionListMenuPresenterKey.self] = newValue }
    }
    var sessionListMenuSelection: String? {
        get { self[RemoteSessionListMenuSelectionKey.self] }
        set { self[RemoteSessionListMenuSelectionKey.self] = newValue }
    }
    var dismissSessionListMenu: (String) -> Void {
        get { self[RemoteSessionListMenuDismissKey.self] }
        set { self[RemoteSessionListMenuDismissKey.self] = newValue }
    }
}

struct RemoteSessionListSelectionSurface: ViewModifier {
    let selected: Bool
    @Environment(\.isSessionListMenuPreview) private var preview
    func body(content: Content) -> some View {
        content
            .background(preview ? LobsterTheme.Colors.listMenuPreviewSurface : selected ? LobsterTheme.Colors.drawerSelectedSurface : Color.clear)
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(selected && !preview ? LobsterTheme.Colors.subtleBorder : Color.clear, lineWidth: 0.5)
                .allowsHitTesting(false))
    }
}

/// Preserve the native Button/ScrollView gesture arbitration. Opening the menu
/// disables the source page before release; routing also rejects covered taps.
struct RemoteSessionListButtonStyle: ButtonStyle {
    var target: SessionListTarget? = nil
    var cornerRadius: CGFloat = 12
    var menuLeadingOffset: CGFloat = 0
    var preview: AnyView? = nil

    func makeBody(configuration: Configuration) -> some View {
        if let target, let preview {
            SessionListButton(configuration: configuration, target: target, cornerRadius: cornerRadius,
                              menuLeadingOffset: menuLeadingOffset, preview: preview)
        } else {
            configuration.label.opacity(configuration.isPressed ? 0.7 : 1)
        }
    }

    private struct SessionListButton: View {
        let configuration: ButtonStyle.Configuration
        let target: SessionListTarget
        let cornerRadius: CGFloat
        let menuLeadingOffset: CGFloat
        let preview: AnyView
        @Environment(\.presentSessionListMenu) private var present
        @Environment(\.dismissSessionListMenu) private var dismiss
        @Environment(\.sessionListMenuSelection) private var selection
        @Environment(\.isEnabled) private var enabled
        @State private var menuRequested = false
        @State private var wasMenuSource = false
        @AccessibilityFocusState private var focused: Bool

        var body: some View {
            configuration.label
                .contentShape(Rectangle())
                .background {
                    // Only a menu presentation needs window coordinates. Tracking them while
                    // scrolling or sliding the drawer invalidates every moving row.
                    if menuRequested {
                        GeometryReader { geometry in
                            Color.clear.onAppear {
                                menuRequested = false
                                showMenu(at: geometry.frame(in: .global))
                            }
                        }
                    }
                }
                .opacity(selection == target.selectionID ? 0 : configuration.isPressed ? 0.7 : 1)
                .simultaneousGesture(
                    LongPressGesture(minimumDuration: 0.45, maximumDistance: 10)
                        .onEnded { _ in menuRequested = true }
                )
                .accessibilityFocused($focused)
                .accessibilityAction(named: Text(L10n.source("删除"))) { menuRequested = true }
                .onChange(of: selection) { if $0 == target.selectionID { wasMenuSource = true } }
                .onChange(of: enabled) { enabled in
                    if enabled && wasMenuSource && selection != target.selectionID {
                        wasMenuSource = false
                        focused = true
                    }
                }
                .onDisappear { dismiss(target.selectionID) }
        }

        private func showMenu(at frame: CGRect) {
            guard enabled, let present, frame.width > 0, frame.height > 0 else { return }
            LobsterHaptics.play(.primaryAction)
            present(RemoteSessionListMenuRequest(target: target, frame: frame,
                cornerRadius: cornerRadius, preview: preview, menuLeadingOffset: menuLeadingOffset))
        }
    }
}

/// Pure geometry: prefer below, then above, otherwise move the pair just enough
/// to fit. Keep the menu inside the row's horizontal region (including drawers).
struct RemoteSessionListMenuLayout {
    let row: CGRect
    let menu: CGRect
    let isAbove: Bool

    static func resolve(anchor: CGRect, bounds: CGRect, menuSize: CGSize, leadingOffset: CGFloat = 0) -> Self {
        let gap: CGFloat = 8
        let area = bounds.insetBy(dx: min(16, bounds.width / 4), dy: min(8, bounds.height / 4))
        // A long disabled reason can scroll; keep at least one line of the
        // selected row visible even with accessibility text in landscape.
        let reservedRowHeight = min(anchor.height, min(44, max(0, area.height - gap)))
        let menuHeight = min(max(0, menuSize.height), max(0, area.height - gap - reservedRowHeight))
        let rowHeight = min(anchor.height, max(0, area.height - menuHeight - gap))
        let rowWidth = min(anchor.width, area.width)
        let rowX = min(max(anchor.minX, area.minX), area.maxX - rowWidth)
        let width = min(menuSize.width, rowWidth)
        let menuX = min(max(rowX + leadingOffset, rowX), rowX + rowWidth - width)
        var rowY = min(max(anchor.minY, area.minY), area.maxY - rowHeight)
        let below = area.maxY - (rowY + rowHeight)
        let above = rowY - area.minY
        let isAbove = below < menuHeight + gap && above > below
        if isAbove {
            rowY = max(rowY, area.minY + menuHeight + gap)
        } else {
            rowY = min(rowY, area.maxY - rowHeight - gap - menuHeight)
        }
        return Self(
            row: CGRect(x: rowX, y: rowY, width: rowWidth, height: rowHeight),
            menu: CGRect(x: menuX, y: isAbove ? rowY - gap - menuHeight : rowY + rowHeight + gap,
                         width: width, height: menuHeight),
            isAbove: isAbove)
    }
}

struct RemoteSessionListMenuOverlay: View {
    let request: RemoteSessionListMenuRequest
    let canDelete: Bool
    let unavailableMessage: String?
    let cancel: () -> Void
    let delete: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .body) private var compactMenuWidth: CGFloat = 152
    @ScaledMetric(relativeTo: .body) private var expandedMenuWidth: CGFloat = 204
    @ScaledMetric(relativeTo: .body) private var minimumRowHeight: CGFloat = 44
    @State private var menuHeight: CGFloat = 44
    @State private var visible = false
    @AccessibilityFocusState private var deleteFocused: Bool

    private var showsUnavailableMessage: Bool {
        unavailableMessage != nil && !canDelete
    }

    private var resolvedMenuWidth: CGFloat {
        showsUnavailableMessage ? expandedMenuWidth : compactMenuWidth
    }

    var body: some View {
        GeometryReader { geometry in
            let origin = geometry.frame(in: .global).origin
            let anchor = request.frame.offsetBy(dx: -origin.x, dy: -origin.y)
            let bounds = CGRect(origin: .zero, size: geometry.size)
            let layout = RemoteSessionListMenuLayout.resolve(anchor: anchor, bounds: bounds,
                menuSize: CGSize(width: resolvedMenuWidth, height: menuHeight),
                leadingOffset: request.menuLeadingOffset)
            ZStack(alignment: .topLeading) {
                LobsterTheme.Colors.listMenuOverlay
                    .ignoresSafeArea()
                    .contentShape(Rectangle())
                    .onTapGesture(perform: cancel)
                    .accessibilityLabel(Text(L10n.source("取消")))
                    .accessibilityAddTraits(.isButton)
                    .accessibilityAction { cancel() }
                    .accessibilityIdentifier("session-list-menu.dismiss")

                request.preview
                    .environment(\.isSessionListMenuPreview, true)
                    .frame(width: layout.row.width, height: layout.row.height)
                    .background(LobsterTheme.Colors.listMenuPreviewSurface)
                    .clipShape(RoundedRectangle(cornerRadius: request.cornerRadius, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: request.cornerRadius, style: .continuous)
                        .strokeBorder(LobsterTheme.Colors.listMenuPreviewBorder, lineWidth: 0.5)
                        .allowsHitTesting(false))
                    .shadow(color: LobsterTheme.Colors.listMenuPreviewShadow, radius: 12, y: 4)
                    .scaleEffect(visible || reduceMotion ? 1.012 : 1.0)
                    .position(x: layout.row.midX, y: layout.row.midY)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)

                ScrollView {
                    menuContent
                        .background {
                            GeometryReader { measured in
                                Color.clear.onAppear { menuHeight = measured.size.height }
                                    .onChange(of: measured.size.height) { menuHeight = $0 }
                            }
                        }
                }
                .frame(width: layout.menu.width, height: layout.menu.height)
                .background(LobsterTheme.Colors.listMenuSurface)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(LobsterTheme.Colors.listMenuBorder, lineWidth: 0.5)
                    .allowsHitTesting(false))
                .shadow(color: LobsterTheme.Colors.listMenuShadow, radius: 14, y: 6)
                .scaleEffect(visible || reduceMotion ? 1 : 0.94,
                             anchor: layout.isAbove ? .bottom : .top)
                .position(x: layout.menu.midX, y: layout.menu.midY)
                .accessibilityIdentifier(layout.isAbove ? "session-list-menu.above" : "session-list-menu.below")
            }
            .onChange(of: geometry.size) { _ in cancel() }
        }
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityLabel(Text(request.target.title.isEmpty ? L10n.source("未命名会话") : request.target.title))
        .accessibilityAction(.escape, cancel)
        .opacity(visible ? 1 : 0)
        .onAppear {
            withAnimation(reduceMotion ? nil : .spring(response: 0.24, dampingFraction: 0.86)) { visible = true }
            deleteFocused = true
        }
    }

    private var menuContent: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button(action: delete) {
                HStack(spacing: 10) {
                    LobsterIcon(.trash, size: 17).frame(width: 20).accessibilityHidden(true)
                    Text(L10n.source("删除")).lobsterFont(.emphasis)
                    Spacer(minLength: 0)
                }
                .foregroundColor(canDelete ? LobsterTheme.Colors.accountDeletionDanger : LobsterTheme.Colors.secondaryText)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .frame(minHeight: minimumRowHeight)
                .contentShape(Rectangle())
            }
            .buttonStyle(RemoteSessionListMenuActionButtonStyle())
            .disabled(!canDelete)
            .accessibilityFocused($deleteFocused)
            .accessibilityIdentifier("session-list-menu.delete")
            if let unavailableMessage, !canDelete {
                Text(unavailableMessage)
                    .lobsterFont(.caption)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 14)
                    .padding(.bottom, 10)
            }
        }
    }
}

private struct RemoteSessionListMenuActionButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed ? LobsterTheme.Colors.listMenuPressedSurface : Color.clear)
    }
}
