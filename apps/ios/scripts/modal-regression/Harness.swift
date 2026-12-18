import SwiftUI
import os.log

struct DialogItem: Identifiable { let id = UUID() }
struct ModalHarness: View {
    @State private var first = false
    @State private var second = false
    @State private var item: DialogItem?
    @State private var sheet = false
    @State private var count = 0
    @State private var draft = "保留输入"
    private var large: Bool { ProcessInfo.processInfo.arguments.contains("--large") }
    var body: some View {
        VStack(spacing: 24) {
            Text("弹窗验证").font(.title)
            Text("执行次数：\(count)")
            TextField("草稿", text: $draft).textFieldStyle(.roundedBorder)
            Button("连续确认") { first = true }
            Button("条目提示") { item = DialogItem() }
            Button("Sheet 内提示") { sheet = true }
            NativeLoginLaunchButton().frame(height: 48)
            ModalLifetimeProbe().frame(height: 88)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(LobsterTheme.Colors.surface)
        .lobsterAlert(isPresented: $first) {
            LobsterAlert(title: Text("第一次确认"), message: Text(large
                ? String(repeating: "这是需要完整阅读的确认内容。", count: 18) : "取消应保留草稿，继续将打开第二次确认。"),
                primaryButton: .default(Text("继续")) { second = true }, secondaryButton: .cancel())
        }
        .overlay {
            Color.clear.frame(width: 0, height: 0).lobsterAlert(isPresented: $second) {
                LobsterAlert(title: Text("第二次确认"), message: Text("只有点击执行才增加次数。"),
                    primaryButton: .destructive(Text("执行")) { count += 1 }, secondaryButton: .cancel())
            }
        }
        .lobsterAlert(item: $item) { _ in
            LobsterAlert(title: Text("条目提示"), message: Text("关闭后可再次打开。"), dismissButton: .default(Text("知道了")))
        }
        .sheet(isPresented: $sheet) { SheetContent() }
    }
}
struct ModalLifetimeProbe: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> LifetimeProbeController { LifetimeProbeController() }
    func updateUIViewController(_ controller: LifetimeProbeController, context: Context) {}
}
final class LifetimeProbeController: UIViewController {
    private weak var lastDialog: LobsterAlertController?
    private let status = UILabel()
    private var releases = 0
    override func viewDidLoad() {
        super.viewDidLoad()
        let button = UIButton(type: .system)
        button.setTitle("释放检查", for: .normal)
        button.addTarget(self, action: #selector(open), for: .touchUpInside)
        button.frame = CGRect(x: 0, y: 0, width: 240, height: 44)
        status.frame = CGRect(x: 0, y: 44, width: 240, height: 44)
        view.addSubview(button)
        view.addSubview(status)
    }
    @objc private func open() {
        let alert = LobsterAlert(title: Text("生命周期检查"), dismissButton: .default(Text("完成检查")) { [weak self] in
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
                guard let self = self else { return }
                if self.lastDialog == nil {
                    self.releases += 1
                    self.status.text = "释放次数：\(self.releases)"
                } else { self.status.text = "控制器仍被持有" }
            }
        })
        let controller = LobsterAlertController(alert: alert)
        lastDialog = controller
        present(controller, animated: false)
    }
}
struct SheetContent: View {
    @State private var alert = false
    @Environment(\.presentationMode) var presentation
    var body: some View {
        VStack(spacing: 24) {
            Button("打开 Sheet 提示") { alert = true }
            Button("关闭 Sheet") { presentation.wrappedValue.dismiss() }
        }
        .lobsterAlert(isPresented: $alert) {
            LobsterAlert(title: Text("Sheet 提示"), dismissButton: .default(Text("知道了")))
        }
    }
}
struct NativeLoginLaunchButton: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> NativeLauncher { NativeLauncher() }
    func updateUIViewController(_ controller: NativeLauncher, context: Context) {}
}
final class NativeLauncher: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        let button = UIButton(type: .system)
        button.setTitle("登录提示", for: .normal)
        button.addTarget(self, action: #selector(openLogin), for: .touchUpInside)
        button.frame = CGRect(x: 0, y: 0, width: 240, height: 48)
        view.addSubview(button)
    }
    @objc func openLogin() {
        let login = NativeLoginViewController(service: FakeLoginService(),
            initialConsent: ProcessInfo.processInfo.arguments.contains("--accepted-at-launch"),
            openLegalDocument: { LobsterLegalDocumentPresenter.shared.present(url: $0, title: $1) },
            presentDialog: nativeDialogBridge, completion: { _ in })
        let navigation = UINavigationController(rootViewController: login)
        navigation.modalPresentationStyle = .fullScreen
        present(navigation, animated: false)
    }
}
final class FakeLoginService: NativeLoginServicing {
    func loginEmployee(completion: @escaping (Result<LoginUser, Error>) -> Void) {
        if ProcessInfo.processInfo.arguments.contains("--employee-success") {
            completion(.success(LoginUser(userID: "fixture", ydUserID: nil, phone: nil, nickname: nil, avatarURL: nil)))
        } else {
            completion(.failure(NativeLoginFailure.cancelled))
        }
    }
    private var verificationCount = 0
    func sendCode(to phone: String, presentingIn view: UIView, completion: @escaping (Result<Void, Error>) -> Void) {
        completion(ProcessInfo.processInfo.arguments.contains("--sms")
            ? .failure(NativeLoginFailure.smsRequired(number: "12345", body: "VERIFY")) : .success(()))
    }
    func login(phone: String, code: String, completion: @escaping (Result<LoginUser, Error>) -> Void) {
        guard ProcessInfo.processInfo.arguments.contains("--sms") else { return }
        verificationCount += 1
        completion(.failure(NativeLoginFailure.rejected("验证次数：\(verificationCount)，空验证码：\(code.isEmpty)")))
    }
}
@main struct ModalReviewApp: App {
    var body: some Scene {
        WindowGroup {
            ModalHarness()
                .environment(\.sizeCategory, ProcessInfo.processInfo.arguments.contains("--large") ? .accessibilityExtraExtraExtraLarge : .large)
                .onAppear {
                    let dark = ProcessInfo.processInfo.arguments.contains("--dark")
                    for scene in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }) {
                        for window in scene.windows { window.overrideUserInterfaceStyle = dark ? .dark : .light }
                    }
                }
        }
    }
}
