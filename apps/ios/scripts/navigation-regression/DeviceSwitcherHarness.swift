import SwiftUI
import Combine

final class RemoteConnectivity: ObservableObject {
    static let shared = RemoteConnectivity()
    @Published var isAvailable = true
}
enum RemoteDesktopPresentationState: Equatable {
    case available, offline, needsAccess
    var title: String { self == .offline ? "电脑离线" : self == .needsAccess ? "未连接" : "已连接" }
}
final class RemoteDevicesViewModel: ObservableObject {
    @Published var devices = [
        RemoteDesktopDevice(deviceId: "online", displayName: "liuzhq-超长设备名称用于验证中间截断-2026", connectionStatus: "online"),
        RemoteDesktopDevice(deviceId: "offline", displayName: "离线电脑", connectionStatus: "offline"),
        RemoteDesktopDevice(deviceId: "locked", displayName: "未授权电脑", hasReadAccess: false)
    ]
    @Published var isLoading = false
    @Published var isRefreshThrottled = false
    @Published var errorMessage: String?
    func presentationState(for device: RemoteDesktopDevice) -> RemoteDesktopPresentationState {
        !device.hasReadAccess ? .needsAccess : device.connectionStatus == "online" ? .available : .offline
    }
    func refreshManually(entry: String = "devices") { devices[0].connectionStatus = "offline" }
    func refresh() {}
}
struct DeviceSwitcherHarness: View {
    @StateObject private var model = RemoteDevicesViewModel()
    @State private var selected = "online"
    @State private var presented = false
    var body: some View {
        VStack(spacing: 24) {
            Text("selected:\(selected)").accessibilityIdentifier("switcher.selected")
            Spacer()
            HStack(spacing: 16) {
                HomeDeviceButton(device: model.devices.first { $0.id == selected }, typography: .emphasis,
                                 color: LobsterTheme.Colors.secondaryText) { presented = true }
                    .frame(minWidth: 0, maxWidth: .infinity)
                ComposerConfigurationLabel(title: "Claude-Sonnet-4.5-超长模型名称", icon: .brain)
                    .frame(minWidth: 0, maxWidth: .infinity)
                    .accessibilityIdentifier("switcher.model")
            }.padding(.horizontal, 16)
            TextField("输入内容", text: .constant("")).padding().background(LobsterTheme.Colors.elevatedSurface)
        }
        .frame(maxWidth: UIDevice.current.userInterfaceIdiom == .phone ? 375 : .infinity)
        .frame(maxWidth: .infinity)
        .background(LobsterTheme.Colors.surface)
        .environment(\.sizeCategory, ProcessInfo.processInfo.arguments.contains("--large-font") ? .accessibilityExtraExtraLarge : .large)
        .preferredColorScheme(ProcessInfo.processInfo.arguments.contains("--dark") ? .dark : .light)
        .sheet(isPresented: $presented) {
            if #available(iOS 16.0, *) {
                RemoteDeviceSwitcher(viewModel: model, selectedDeviceID: selected) { device in selected = device.id; return true }
                    .environment(\.sizeCategory, ProcessInfo.processInfo.arguments.contains("--large-font") ? .accessibilityExtraExtraLarge : .large)
                    .presentationDetents([.medium, .large])
            } else {
                RemoteDeviceSwitcher(viewModel: model, selectedDeviceID: selected) { device in selected = device.id; return true }
            }
        }
    }
}


struct CustomModelBadgeHarness: View {
    @State private var custom = true
    @State private var taps = 0
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack(spacing: 16) {
                    Text("Device").frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
                    Button {
                        taps += 1
                        custom.toggle()
                    } label: {
                        ComposerConfigurationLabel(title: "Kimi K2.6 long model name", icon: .waveform,
                            isCustomModel: custom)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .trailing)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(PlainButtonStyle())
                    .frame(minWidth: 0, maxWidth: .infinity, alignment: .trailing)
                    .accessibilityIdentifier("customModel.button")
                }
                Text("Taps: \(taps)").accessibilityIdentifier("customModel.taps")
            }.padding(16).frame(width: 375)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(LobsterTheme.Colors.surface)
        .environment(\.sizeCategory, ProcessInfo.processInfo.arguments.contains("--large-font")
            ? .accessibilityExtraExtraExtraLarge : .large)
        .preferredColorScheme(ProcessInfo.processInfo.arguments.contains("--dark") ? .dark : .light)
    }
}

struct ModelIconsHarness: View {
    private let identities = [ModelIconIdentity(name: "快速", modelID: "yd-fast"),
                              ModelIconIdentity(name: "旗舰", modelID: "yd-ultra"),
                              ModelIconIdentity(name: "DeepSeek-V4-Pro", modelID: "deepseek-v4-pro"),
                              ModelIconIdentity(name: "Qwen4.0-Preview", modelID: "qwen4.0-preview"),
                              ModelIconIdentity(name: "Unknown", modelID: "unknown"),
                              ModelIconIdentity(name: "快速（旧目录无 ID）")]

    init() {
        let fixture = #"{"data":{"value":{"yd-fast":{"iconKey":"BalancedModel"},"yd-ultra":{"iconKey":"UltimateModel"},"deepseek-v4-pro":{"iconKey":"DeepSeek"},"qwen4.0-preview":{"iconKey":"Qwen"}}}}"#
        UserDefaults.standard.set(Data(fixture.utf8), forKey: "lobster.model-icons.v1.\(AppConfiguration.environment.rawValue)")
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 24) {
            ForEach(identities, id: \.name) { identity in
                HStack(spacing: 10) {
                    ModelBrandIcon(identity: identity)
                    Text(identity.name).lobsterFont(.cardTitle)
                }
            }
            ComposerConfigurationLabel(title: "旗舰", icon: .waveform,
                modelIconIdentity: ModelIconIdentity(name: "旗舰", modelID: "yd-ultra"))
        }.padding(24).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(LobsterTheme.Colors.surface)
            .preferredColorScheme(ProcessInfo.processInfo.arguments.contains("--dark") ? .dark : .light)
    }
}


struct ModelPickerHarness: View {
    @State private var source: RemoteModelSource = .subscription
    @State private var selected = ProcessInfo.processInfo.arguments.contains("--locked-models") ? "glm-5.3@1" : ""
    @State private var thinking = "off"
    @State private var finished = false
    @State private var pickerPresented = !ProcessInfo.processInfo.arguments.contains("--sheet-model-picker")
    @State private var purchaseOpened = false
    private var models: [RemoteModelCatalogItem] {
        let entries = ProcessInfo.processInfo.arguments.contains("--presets") ? [("yd-fast", "快速"), ("yd-ultra", "旗舰")] : [("glm-5.3", "GLM-5.3"), ("kimi-k3", "Kimi-K3"), ("kimi-k3.1-pro", "kimi-k3.1-pro"), ("MiniMax-M3", "MiniMax-M3")]
        let arguments = ProcessInfo.processInfo.arguments
        let levels: [String]
        if arguments.contains("--two-thinking-levels") {
            levels = ["off", "high", "max"]
        } else if arguments.contains("--many-thinking-levels") {
            levels = ["off", "minimal", "low", "medium", "high", "xhigh"]
        } else {
            levels = ["off", "low", "medium", "high"]
        }
        return entries.map { id, name in
            RemoteModelCatalogItem(modelRef: id, version: "1", source: .subscription, displayName: name, providerLabel: "LobsterAI",
                available: !(arguments.contains("--locked-models") && id == "kimi-k3"),
                unavailableReason: arguments.contains("--locked-models") && id == "kimi-k3" ? "PERMISSION_DENIED" : nil,
                inputCapabilities: .init(text: true, image: true, toolCalling: true),
                thinking: .init(options: levels, default: "off"), modelId: id)
        } + [RemoteModelCatalogItem(modelRef: "custom-ref", version: "1", source: .custom, displayName: "同名自定义模型", providerLabel: "custom",
                available: true, unavailableReason: nil, inputCapabilities: .init(text: true, image: false, toolCalling: true),
                thinking: .init(options: [], default: nil), modelId: ProcessInfo.processInfo.arguments.contains("--presets") ? "yd-fast" : "kimi-k3.1-pro")]
    }
    var body: some View {
        Group {
            if ProcessInfo.processInfo.arguments.contains("--sheet-model-picker") {
                Button("模型") { pickerPresented = true }
                    .sheet(isPresented: $pickerPresented) { picker }
            } else if ProcessInfo.processInfo.arguments.contains("--locked-models") {
                VStack {
                    Text(purchaseOpened ? "订阅页已打开" : "首页")
                    Text(finished ? "草稿已提交" : "草稿未提交")
                    Text(selected).accessibilityIdentifier("fixture.selectedModel")
                    Button("重新选择") { pickerPresented = true }
                }
                .sheet(isPresented: $pickerPresented) { picker }
            }
            else if finished { Text("已完成模型选择") }
            else {
                picker
            }
        }
        .environment(\.openPurchasePage, { purchaseOpened = true })
        .environment(\.modelPricingUser, LoginUser())
        .environment(\.sizeCategory, textSize)
        .frame(maxWidth: ProcessInfo.processInfo.arguments.contains("--compact") ? 375 : .infinity)
        .preferredColorScheme(ProcessInfo.processInfo.arguments.contains("--dark") ? .dark : .light)
    }

    private var picker: some View {
        RemoteModelPickerView(context: .create, models: models, selectedSource: $source, defaultChoice: nil,
                    isSelected: { selected == $0 }, selectModel: { selected = $0 },
                    thinkingEnabledBinding: { _ in Binding(
                        get: { thinking != "off" },
                        set: { thinking = $0 ? "high" : "off" }
                    ) },
                    effectiveThinkingLevel: { _ in thinking },
                    selectThinking: { level, _ in thinking = level }, done: { finished = true; pickerPresented = false })
            .frame(maxWidth: ProcessInfo.processInfo.arguments.contains("--compact") ? 375 : .infinity)
    }

    private var textSize: ContentSizeCategory {
        let arguments = ProcessInfo.processInfo.arguments
        if arguments.contains("--large-font") { return .accessibilityExtraExtraLarge }
        if arguments.contains("--two-thinking-levels") { return .extraLarge }
        return .large
    }
}
