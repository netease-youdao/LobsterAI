import SwiftUI
import UIKit

struct FeedbackTextEditor: UIViewRepresentable {
    @Binding var text: String
    let placeholder: String
    let enabled: Bool
    var showsDoneAccessory = true
    var editingChanged: (Bool) -> Void = { _ in }
    @ScaledMetric(relativeTo: .body) private var fontSize: CGFloat = 16
    @ScaledMetric(relativeTo: .body) private var lineHeight: CGFloat = 24

    func makeUIView(context: Context) -> FeedbackInputTextView {
        let view = FeedbackInputTextView()
        view.delegate = context.coordinator
        view.backgroundColor = .clear
        view.textContainerInset = UIEdgeInsets(top: 16, left: 16, bottom: 16, right: 16)
        view.textContainer.lineFragmentPadding = 0
        view.accessibilityLabel = L10n.text("feedback.description")
        view.keyboardDismissMode = .interactive
        if showsDoneAccessory {
            let toolbar = UIToolbar()
            toolbar.sizeToFit()
            toolbar.items = [UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil),
                             UIBarButtonItem(barButtonSystemItem: .done, target: view, action: #selector(UIResponder.resignFirstResponder))]
            view.inputAccessoryView = toolbar
        }
        return view
    }
    func updateUIView(_ view: FeedbackInputTextView, context: Context) {
        context.coordinator.parent = self
        // Duo capability may arrive after the UIKit view is first created.
        if !showsDoneAccessory && view.inputAccessoryView != nil {
            view.inputAccessoryView = nil
            if view.isFirstResponder { view.reloadInputViews() }
        }
        if view.isEditable != enabled { view.isEditable = enabled }
        view.placeholder = placeholder
        view.configureTypography(fontSize: fontSize, lineHeight: lineHeight)
        context.coordinator.updateText(in: view, from: text)
        view.refreshPlaceholder()
    }
    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }
    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: FeedbackTextEditor
        private var isPublishingEdit = false
        init(parent: FeedbackTextEditor) { self.parent = parent }

        func updateText(in view: FeedbackInputTextView, from modelText: String) {
            // A published draft can synchronously render its previous value
            // while the binding setter is still on the stack.
            guard !isPublishingEdit else { return }
            view.applyModelText(modelText)
        }
        func textViewDidChange(_ textView: UITextView) {
            (textView as? FeedbackInputTextView)?.refreshPlaceholder()
            guard textView.markedTextRange == nil, !isPublishingEdit else { return }
            isPublishingEdit = true
            defer { isPublishingEdit = false }
            parent.text = textView.text
            // UIKit has already styled the edit and is still updating the caret.
            // Reconcile only if the model changed the input, for example at its limit.
            (textView as? FeedbackInputTextView)?.applyModelText(parent.text)
        }
        func textViewDidBeginEditing(_ textView: UITextView) { parent.editingChanged(true) }
        func textViewDidEndEditing(_ textView: UITextView) {
            textViewDidChange(textView)
            parent.editingChanged(false)
        }
    }
}

/// Placeholder visibility follows UIKit's actual text, including uncommitted IME text.
final class FeedbackInputTextView: UITextView {
    private let placeholderLabel = UILabel()
    var placeholder: String = "" {
        didSet { if oldValue != placeholder { updatePlaceholderTypography() } }
    }
    private var paragraphLineHeight: CGFloat = 24
    var isPlaceholderVisible: Bool { !placeholderLabel.isHidden }
    override var text: String! { didSet { refreshPlaceholder() } }
    override var attributedText: NSAttributedString! { didSet { refreshPlaceholder() } }
    override var font: UIFont? { didSet { updatePlaceholderTypography() } }

    override init(frame: CGRect, textContainer: NSTextContainer?) {
        super.init(frame: frame, textContainer: textContainer)
        placeholderLabel.numberOfLines = 0
        placeholderLabel.textColor = .secondaryLabel
        placeholderLabel.isUserInteractionEnabled = false
        placeholderLabel.isAccessibilityElement = false
        addSubview(placeholderLabel)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    override func layoutSubviews() {
        super.layoutSubviews()
        let inset = textContainerInset
        let padding = textContainer.lineFragmentPadding
        let width = max(0, bounds.width - inset.left - inset.right - padding * 2)
        placeholderLabel.frame = CGRect(x: inset.left + padding, y: inset.top, width: width,
                                       height: placeholderLabel.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height)
        refreshPlaceholder()
    }
    override func setMarkedText(_ markedText: String?, selectedRange: NSRange) {
        super.setMarkedText(markedText, selectedRange: selectedRange)
        refreshPlaceholder()
    }
    override func unmarkText() {
        super.unmarkText()
        refreshPlaceholder()
        // Some input methods commit by unmarking without another text-change callback.
        delegate?.textViewDidChange?(self)
    }
    override func insertText(_ text: String) {
        super.insertText(text)
        refreshPlaceholder()
    }
    override func deleteBackward() {
        super.deleteBackward()
        refreshPlaceholder()
    }
    func configureTypography(fontSize: CGFloat, lineHeight: CGFloat) {
        guard markedTextRange == nil, font?.pointSize != fontSize || paragraphLineHeight != lineHeight else { return }
        paragraphLineHeight = lineHeight
        if font?.pointSize != fontSize {
            font = .systemFont(ofSize: fontSize)
        } else {
            updatePlaceholderTypography()
        }
        refreshTextStyle()
    }
    func applyModelText(_ value: String) {
        // Composing IMEs own the provisional text until the composition is committed.
        guard markedTextRange == nil, text != value else { return }
        let selection = selectedRange
        text = value
        refreshTextStyle()
        let location = min(selection.location, textStorage.length)
        selectedRange = NSRange(location: location, length: min(selection.length, textStorage.length - location))
    }
    private var paragraphStyle: NSParagraphStyle {
        let style = NSMutableParagraphStyle()
        style.minimumLineHeight = paragraphLineHeight
        style.maximumLineHeight = paragraphLineHeight
        return style
    }
    private func updatePlaceholderTypography() {
        placeholderLabel.attributedText = NSAttributedString(string: placeholder, attributes: [
            .font: font ?? UIFont.systemFont(ofSize: 16),
            .foregroundColor: UIColor.secondaryLabel,
            .paragraphStyle: paragraphStyle
        ])
        setNeedsLayout()
    }
    func refreshTextStyle() {
        // Applying paragraph attributes during composition can disrupt Chinese/Japanese input.
        guard markedTextRange == nil else { return }
        let attributes: [NSAttributedString.Key: Any] = [
            .font: font ?? UIFont.systemFont(ofSize: 16),
            .foregroundColor: UIColor.label,
            .paragraphStyle: paragraphStyle
        ]
        let selection = selectedRange
        textStorage.addAttributes(attributes, range: NSRange(location: 0, length: textStorage.length))
        typingAttributes = attributes
        if selectedRange != selection { selectedRange = selection }
    }
    func refreshPlaceholder() { placeholderLabel.isHidden = !(text ?? "").isEmpty }
}
