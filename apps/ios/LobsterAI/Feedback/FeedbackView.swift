import SwiftUI
import UIKit

@MainActor struct FeedbackView: View {
    @Environment(\.lobsterDuoEnabled) private var duo
    @State private var isEditing = false
    @ObservedObject var loginClient: LoginClient
    @StateObject private var model: FeedbackViewModel
    let close: () -> Void
    let backRequest: Int
    @State private var sheet: FeedbackSheet?
    @State private var showingPhotos = false
    @State private var showDocumentError = false
    @State private var confirmDiscard = false
    @State private var toast: FeedbackNotice?
    @State private var importTask: Task<Void, Never>?
    @State private var showImportProgress = false
    @ScaledMetric(relativeTo: .body) private var editorHeight: CGFloat = 180
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(loginClient: LoginClient, model: FeedbackViewModel? = nil, backRequest: Int = 0, close: @escaping () -> Void) {
        self.loginClient = loginClient; self.close = close
        self.backRequest = backRequest
        _model = StateObject(wrappedValue: model ?? FeedbackViewModel(service: FeedbackService()))
    }
    var body: some View {
        VStack(spacing: 0) {
            LobsterPageBody {
                if duo {
                    ScrollViewReader { scroll in
                        GeometryReader { viewport in
                            feedbackScroll
                                .onChange(of: viewport.size) { _ in
                                    if isEditing { scroll.scrollTo("feedback.editor", anchor: .top) }
                                }
                                .onChange(of: isEditing) { editing in
                                    if editing { scroll.scrollTo("feedback.editor", anchor: .top) }
                                }
                        }
                    }
                } else {
                    feedbackScroll
                }
            }
            .contentShape(Rectangle())
            .overlay(alignment: .bottom) {
                if let toast {
                    Text(toast.message).lobsterFont(.body).multilineTextAlignment(.center)
                        .foregroundColor(LobsterTheme.Colors.primaryActionText)
                        .padding(.horizontal, 18).padding(.vertical, 12)
                        .background(LobsterTheme.Colors.primaryActionSurface).cornerRadius(12)
                        .padding(.horizontal, 24).padding(.bottom, 16)
                        .allowsHitTesting(false)
                        .accessibilityIdentifier("feedback.toast")
                        .transition(.opacity)
                }
            }
            if model.submittedID == nil {
                submitButton
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
                    .frame(maxWidth: .infinity)
                    .background(LobsterTheme.Colors.groupedCanvas)
                    .overlay(alignment: .top) {
                        Rectangle()
                            .fill(LobsterTheme.Colors.separator)
                            .frame(height: 0.5)
                    }
            }
        }
        .lobsterTopBar { navigationBar }
        .background(LobsterTheme.Colors.groupedCanvas.ignoresSafeArea())
        .background {
            FeedbackPhotoPicker(isPresented: $showingPhotos, limit: FeedbackLimits.images - model.draft.images.count,
                                select: importImages, failed: { model.report(.pickerUnavailable) })
                .frame(width: 0, height: 0)
        }
        // Let the enclosing page move its background and content together.
        // Buttons and the parent's gesture still share the same draft guard.
        .preference(key: LobsterBackGuardKey.self, value: LobsterBackGuard(
            isEnabled: !model.isSubmitting && !confirmDiscard && !showingPhotos && sheet == nil,
            requiresConfirmation: model.submittedID == nil && (model.draft.hasContent || model.importID != nil)))
        .onChange(of: backRequest) { _ in requestClose() }
        .sheet(item: $sheet) { item in
            switch item {
            case .preview(let image): FeedbackImagePreview(image: image)
            }
        }
        .lobsterAlert(isPresented: $confirmDiscard) {
            LobsterAlert(title: Text(L10n.text("feedback.discard.title")),
                message: Text(L10n.text("feedback.discard.message")),
                primaryButton: .destructive(Text(L10n.text("feedback.discard.confirm"))) { cancelAndClose() },
                secondaryButton: .cancel(Text(L10n.text("feedback.discard.keep"))))
        }
        .onChange(of: model.notice?.id) { _ in
            guard let notice = model.notice else { return }
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.15)) { toast = notice }
            UIAccessibility.post(notification: .announcement, argument: notice.message)
            DispatchQueue.main.asyncAfter(deadline: .now() + 3.5) {
                if toast?.id == notice.id { withAnimation(reduceMotion ? nil : .easeOut(duration: 0.15)) { toast = nil } }
            }
        }
        .onChange(of: model.submittedID) { id in
            if id != nil { UIAccessibility.post(notification: .announcement, argument: L10n.text("feedback.success.title")) }
        }
        .onChange(of: loginClient.currentUser.map(RemoteAuthService.ownerKey)) { _ in
            importTask?.cancel(); showingPhotos = false; sheet = nil; model.accountChanged()
        }
        .onDisappear { importTask?.cancel(); model.cancel() }
        .task(id: model.importID) {
            showImportProgress = false
            guard model.importID != nil else { return }
            do { try await Task.sleep(nanoseconds: 250_000_000) } catch { return }
            guard !Task.isCancelled, model.importID != nil else { return }
            showImportProgress = true
        }
    }
    private var feedbackScroll: some View {
        ScrollView(showsIndicators: false) {
            VStack(alignment: .leading, spacing: 18) {
                if let id = model.submittedID { success(id) }
                else { form }
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 24)
            .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
            .frame(maxWidth: .infinity)
        }
    }

    private var navigationBar: some View {
        ZStack {
            Text(L10n.text("feedback.title")).lobsterFont(.navigationTitle)
                .foregroundColor(LobsterTheme.Colors.titleText)
                .lineLimit(1).minimumScaleFactor(0.5).padding(.horizontal, 52)
            HStack {
                LobsterNavigationBackButton(action: requestClose).disabled(model.isSubmitting)
                Spacer()
                if duo && isEditing {
                    Button(action: dismissKeyboard) {
                        Image(systemName: "keyboard.chevron.compact.down")
                            .frame(width: 44, height: 44)
                    }
                    .accessibilityLabel(Text(L10n.source("收起键盘")))
                }
            }
        }.frame(height: 56).padding(.horizontal, 14)
    }
    @ViewBuilder private var form: some View {
        VStack(alignment: .leading, spacing: 8) {
            fieldTitle("feedback.type")
            let segmentShape = RoundedRectangle(cornerRadius: 14, style: .continuous)
            Group {
                if sizeCategory.isAccessibilityCategory {
                    VStack(alignment: .leading, spacing: 4) { categoryButtons }
                } else { HStack(spacing: 4) { categoryButtons } }
            }
            .padding(4)
            .background(LobsterTheme.Colors.elevatedSurface)
            .clipShape(segmentShape)
            .overlay(segmentShape.strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5).allowsHitTesting(false))
            .accessibilityElement(children: .contain).accessibilityLabel(L10n.text("feedback.type"))
        }
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                fieldTitle("feedback.description")
                Spacer(minLength: 8)
                Text("\(model.draft.content.utf16.count) / 10,000").lobsterFont(.caption)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .monospacedDigit()
                    .accessibilityLabel(L10n.text("feedback.character_count", model.draft.content.utf16.count))
            }
            inputCard
            Text(L10n.text("feedback.images.hint")).lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.tertiaryText)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 6)
        }
        let logsCardShape = RoundedRectangle(cornerRadius: 18, style: .continuous)
        VStack(alignment: .leading, spacing: 8) {
            Toggle(isOn: Binding(get: { model.draft.includeLogs }, set: { model.setIncludeLogs($0) })) {
                Text(L10n.text("feedback.logs.title"))
                    .lobsterFont(size: 15, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
            }
            .lobsterSwitch()
            .disabled(model.isSubmitting)
            .frame(minHeight: 44)
            Text(logsNotice).lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .tint(LobsterTheme.Colors.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
                .allowsHitTesting(!model.isSubmitting)
                .environment(\.openURL, OpenURLAction { _ in
                    guard !model.isSubmitting else { return .discarded }
                    dismissKeyboard()
                    if let url = ProfileDocument.privacyPolicy.url {
                        LobsterLegalDocumentPresenter.shared.present(url: url, title: ProfileDocument.privacyPolicy.title)
                    } else { showDocumentError = true }
                    return .handled
                })
                .lobsterAlert(isPresented: $showDocumentError) {
                    LobsterAlert(title: Text(ProfileDocument.privacyPolicy.title),
                        message: Text(L10n.text("profile.document.unconfigured")),
                        dismissButton: .cancel(Text(L10n.text("common.confirm"))))
                }
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 14)
        .background(LobsterTheme.Colors.elevatedSurface)
        .clipShape(logsCardShape)
        .overlay(logsCardShape.strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5).allowsHitTesting(false))
        if model.notice?.failure == .login {
            Button(L10n.text("feedback.login")) { loginClient.login { _ in } }
                .frame(minHeight: 44).disabled(loginClient.isLoginInProgress)
        }
    }
    private func fieldTitle(_ key: String) -> some View {
        Text(L10n.text(key))
            .lobsterFont(size: 13, weight: .medium)
            .foregroundColor(LobsterTheme.Colors.secondaryText)
            .accessibilityAddTraits(.isHeader)
            .padding(.horizontal, 6)
    }
    private var inputCard: some View {
        let cardShape = RoundedRectangle(cornerRadius: 18, style: .continuous)
        return VStack(alignment: .leading, spacing: 0) {
            FeedbackTextEditor(text: Binding(get: { model.draft.content }, set: { model.setContent($0) }),
                               placeholder: L10n.text(model.draft.category == .aiReport ? "feedback.placeholder.report" : "feedback.placeholder"),
                               enabled: !model.isSubmitting,
                               showsDoneAccessory: !duo,
                               editingChanged: { if duo { isEditing = $0 } })
                .frame(height: editorHeight)
                .id("feedback.editor")
            if !model.draft.images.isEmpty {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 94), spacing: 12)], spacing: 8) {
                    ForEach(Array(model.draft.images.enumerated()), id: \.element.id) { index, image in
                        ZStack(alignment: .topTrailing) {
                            Button { dismissKeyboard(); sheet = .preview(image) } label: {
                                Image(uiImage: UIImage(data: image.thumbnail) ?? UIImage())
                                    .resizable().scaledToFill().frame(width: 88, height: 88).clipped()
                                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                            }.buttonStyle(FeedbackButtonStyle())
                                .accessibilityLabel(L10n.text("feedback.preview", index + 1))
                                .padding(.top, 6)
                                .padding(.trailing, 6)
                            Button { model.removeImage(image.id) } label: {
                                LobsterIcon(.closeCircleFilled, size: 18)
                                    .foregroundColor(Color.gray)
                                    .background(Color.white.clipShape(Circle()))
                                    .frame(width: 44, height: 44, alignment: .topTrailing)
                                    .contentShape(Rectangle())
                            }.buttonStyle(FeedbackButtonStyle()).accessibilityLabel(L10n.text("feedback.remove_image", index + 1))
                        }.disabled(model.isSubmitting)
                    }
                }.padding(.horizontal, 16).padding(.vertical, 8)
            }
            Rectangle().fill(LobsterTheme.Colors.separator).frame(height: 0.5).padding(.horizontal, 18)
            HStack(spacing: 8) {
                Button {
                    dismissKeyboard()
                    showingPhotos = true
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "photo")
                            .font(.system(size: 16, weight: .regular))
                            .accessibilityHidden(true)
                        Text(L10n.text("feedback.images.add"))
                    }.lobsterFont(size: 14.5, weight: .medium).padding(.horizontal, 18).frame(minHeight: 48)
                        .contentShape(Rectangle())
                }.buttonStyle(FeedbackButtonStyle())
                    .disabled(model.isBusy || showingPhotos || model.draft.images.count >= FeedbackLimits.images)
                    .opacity(model.isSubmitting || (showImportProgress && model.importID != nil) || model.draft.images.count >= FeedbackLimits.images ? 0.45 : 1)
                Spacer(minLength: 0)
                if showImportProgress && model.importID != nil {
                    LobsterActivityIndicator().accessibilityLabel(L10n.text("feedback.images.loading"))
                    Button(L10n.text("common.cancel")) { importTask?.cancel(); model.cancelImport() }
                        .frame(minWidth: 44, minHeight: 44)
                } else {
                    Text("\(model.draft.images.count)/10").lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .monospacedDigit()
                }
            }.foregroundColor(LobsterTheme.Colors.primaryText).padding(.trailing, 18)
        }
        .background(LobsterTheme.Colors.elevatedSurface)
        .clipShape(cardShape)
        .overlay(cardShape.strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5).allowsHitTesting(false))
    }
    private var logsNotice: AttributedString {
        var value = AttributedString(L10n.text("feedback.logs.notice") + " ")
        var link = AttributedString(L10n.text("feedback.logs.privacy_link", ProfileDocument.privacyPolicy.title))
        link.link = URL(string: "lobster-feedback://privacy")
        link.underlineStyle = .single
        value.append(link)
        return value
    }
    private var submitButton: some View {
        Button {
            dismissKeyboard(); model.submit(user: loginClient.currentUser)
        } label: {
            HStack(spacing: 10) {
                if model.isSubmitting { LobsterActivityIndicator(color: UIColor(LobsterTheme.Colors.primaryActionText)) }
                Text(L10n.text(model.isSubmitting ? "feedback.stage.\(model.stage.rawValue)" : "feedback.submit"))
                    .lobsterFont(.buttonLabel).multilineTextAlignment(.center)
            }.foregroundColor(submitHasContent ? LobsterTheme.Colors.primaryActionText : LobsterTheme.Colors.primaryActionDisabledText)
                .frame(maxWidth: .infinity, minHeight: 48).padding(.vertical, 4)
                .background(submitHasContent ? LobsterTheme.Colors.primaryActionSurface : LobsterTheme.Colors.primaryActionDisabledSurface)
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .contentShape(Rectangle())
        }.buttonStyle(FeedbackButtonStyle()).disabled(!model.canSubmit)
    }
    private var submitHasContent: Bool {
        model.isSubmitting || (!(showImportProgress && model.importID != nil) &&
            !model.draft.content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }
    private var categoryButtons: some View {
        ForEach(FeedbackCategory.allCases, id: \.self) { category in
            let selected = model.draft.category == category
            Button { model.setCategory(category) } label: {
                Text(category.title)
                    .lobsterFont(size: 14, weight: selected ? .semibold : .regular)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                    .frame(maxWidth: .infinity, minHeight: 40)
                    .foregroundColor(selected ? LobsterTheme.Colors.primaryActionText : LobsterTheme.Colors.secondaryText)
                    .background(selected ? LobsterTheme.Colors.primaryActionSurface : Color.clear)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .contentShape(Rectangle())
            }.buttonStyle(FeedbackButtonStyle()).disabled(model.isSubmitting)
                .accessibilityAddTraits(selected ? [.isSelected] : [])
        }
    }
    private func importImages(_ providers: [NSItemProvider]) {
        guard !providers.isEmpty, let id = model.beginImport() else { return }
        importTask = Task {
            do { model.finishImport(id, result: .success(try await FeedbackImageLoader.load(providers))) }
            catch { if !Task.isCancelled { model.finishImport(id, result: .failure(error)) } }
        }
    }
    private func success(_ id: Int64) -> some View {
        VStack(spacing: 18) {
            LobsterIcon(.checkCircleFilled, size: 52).foregroundColor(LobsterTheme.Colors.catalogSuccess)
            Text(L10n.text("feedback.success.title")).lobsterFont(.sectionTitle)
            Text(L10n.text("feedback.success.message")).lobsterFont(.body).foregroundColor(LobsterTheme.Colors.secondaryText)
            Text(L10n.text("feedback.reference", String(id))).lobsterFont(.secondaryBody).foregroundColor(LobsterTheme.Colors.secondaryText)
            Button(action: close) {
                Text(L10n.text("common.done")).lobsterFont(.buttonLabel)
                    .foregroundColor(LobsterTheme.Colors.primaryActionText)
                    .padding(.horizontal, 32).frame(minHeight: 48)
                    .background(LobsterTheme.Colors.primaryActionSurface).cornerRadius(12)
            }.buttonStyle(FeedbackButtonStyle())
        }.multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.vertical, 48)
    }
    private func requestClose() {
        guard !model.isSubmitting else { return }
        dismissKeyboard()
        if model.submittedID == nil && (model.draft.hasContent || model.importID != nil) { confirmDiscard = true }
        else { cancelAndClose() }
    }
    private func cancelAndClose() { importTask?.cancel(); model.cancel(); close() }
    private func dismissKeyboard() { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
}

private enum FeedbackSheet: Identifiable {
    case preview(FeedbackImage)
    var id: String { switch self { case .preview(let image): return image.id.uuidString } }
}

private struct FeedbackImagePreview: View {
    let image: FeedbackImage
    @Environment(\.dismiss) private var dismiss
    @State private var preview: UIImage?
    @State private var loaded = false
    var body: some View {
        NavigationView {
            Group {
                if let preview { Image(uiImage: preview).resizable().scaledToFit().padding() }
                else if loaded { Text(L10n.text("feedback.error.imageRead")).lobsterFont(.body).padding().multilineTextAlignment(.center) }
                else { LobsterActivityIndicator() }
            }.frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(LobsterTheme.Colors.groupedCanvas)
                .lobsterNavigationTitle(L10n.text("feedback.images.preview"))
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L10n.text("common.done")) { dismiss() }.lobsterFont(.buttonLabel) } }
        }.navigationViewStyle(.stack)
            .task {
                let data = image.data
                preview = await Task.detached(priority: .userInitiated) { FeedbackImageLoader.preview(data) }.value
                loaded = true
            }
    }
}

private struct FeedbackButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.65 : 1)
    }
}
