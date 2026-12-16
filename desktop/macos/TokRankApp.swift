import AppKit
import Combine
import Foundation
import Security
import SwiftUI

struct LocalConfig: Codable {
    var serverUrl: String?
    var username: String?
    var displayName: String?
    var deviceId: String?
}

struct DiscoveryResponse: Codable {
    struct AuthEndpoints: Codable {
        var deviceStartUrl: String
        var devicePollUrl: String
        var authorizeBaseUrl: String
        var submitUrl: String
    }
    var service: String
    var origin: String
    var auth: AuthEndpoints
}

struct DeviceStartResponse: Codable {
    var linkId: String
    var userCode: String
    var pollToken: String
    var authorizeUrl: String
}

struct DevicePollResponse: Codable {
    struct UserInfo: Codable {
        var username: String
        var displayName: String
    }
    var status: String
    var deviceToken: String?
    var deviceId: String?
    var user: UserInfo?
}

/// Encrypted macOS Keychain wrapper so the device API token is never stored in plaintext on disk.
enum KeychainStore {
    private static let service = "me.valox.tokrank"
    private static let account = "device_api_token"

    static func save(_ token: String) {
        guard let data = token.data(using: .utf8) else { return }
        delete()
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        SecItemAdd(query as CFDictionary, nil)
    }

    static func load() -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func delete() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
    }
}

@MainActor
final class TokRankModel: ObservableObject {
    @Published var dnsInput: String = "tokrank.valox.dev"
    @Published var config: LocalConfig = LocalConfig()
    @Published var deviceToken: String? = nil
    @Published var isLinking: Bool = false
    @Published var pendingCode: String? = nil
    @Published var statusMessage: String = ""
    @Published var errorMessage: String? = nil
    @Published var isSyncing: Bool = false
    @Published var lastSyncSummary: String = ""

    private var pollTimer: Timer?
    private var autoSyncTimer: Timer?
    private var activeLinkId: String?
    private var activePollToken: String?
    private var activePollUrl: String?
    private var activeServerOrigin: String?

    private let configDir: URL
    private let configFile: URL

    var isConnected: Bool {
        guard let token = deviceToken, !token.isEmpty,
              let url = config.serverUrl, !url.isEmpty else { return false }
        return true
    }

    init() {
        let home = FileManager.default.homeDirectoryForCurrentUser
        self.configDir = home.appendingPathComponent(".tokrank", isDirectory: true)
        self.configFile = configDir.appendingPathComponent("config.json")
        loadConfig()
        if let url = config.serverUrl, !url.isEmpty {
            dnsInput = url.replacingOccurrences(of: "https://", with: "").replacingOccurrences(of: "http://", with: "")
        }
        startAutoSyncTimer()
    }

    func loadConfig() {
        deviceToken = KeychainStore.load()
        guard let data = try? Data(contentsOf: configFile) else {
            config = LocalConfig()
            return
        }
        if let decoded = try? JSONDecoder().decode(LocalConfig.self, from: data) {
            config = decoded
        }
        // Migrate any legacy plaintext apiToken from config.json into macOS Keychain
        if deviceToken == nil,
           let raw = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let legacyToken = raw["apiToken"] as? String, !legacyToken.isEmpty {
            KeychainStore.save(legacyToken)
            deviceToken = legacyToken
            saveConfig() // rewrites config.json without plaintext apiToken
        }
    }

    func saveConfig() {
        try? FileManager.default.createDirectory(at: configDir, withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        if let data = try? encoder.encode(config) {
            try? data.write(to: configFile)
            try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: configFile.path)
        }
    }

    /// Strict HTTPS enforcement: only allows plain HTTP for local development hosts.
    func normalizeServerUrl(_ raw: String) throws -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !trimmed.isEmpty else {
            throw NSError(domain: "TokRank", code: 10, userInfo: [NSLocalizedDescriptionKey: "Veuillez saisir un domaine."])
        }
        let isLocalHost: (String) -> Bool = { host in
            let l = host.lowercased()
            return l == "localhost" || l == "127.0.0.1" || l.hasSuffix(".local")
        }

        if trimmed.hasPrefix("http://") || trimmed.hasPrefix("https://") {
            guard let parsed = URL(string: trimmed), let host = parsed.host else {
                throw NSError(domain: "TokRank", code: 11, userInfo: [NSLocalizedDescriptionKey: "URL invalide."])
            }
            if parsed.scheme == "http" && !isLocalHost(host) {
                throw NSError(domain: "TokRank", code: 12, userInfo: [NSLocalizedDescriptionKey: "HTTPS est obligatoire pour les serveurs distants."])
            }
            return trimmed
        }

        let hostPart = trimmed.components(separatedBy: ":").first ?? trimmed
        return isLocalHost(hostPart) ? "http://\(trimmed)" : "https://\(trimmed)"
    }

    func startBrowserLink() {
        errorMessage = nil
        statusMessage = "Découverte du serveur…"
        isLinking = true
        pendingCode = nil

        let baseUrl: String
        do {
            baseUrl = try normalizeServerUrl(dnsInput)
        } catch {
            errorMessage = error.localizedDescription
            statusMessage = ""
            isLinking = false
            return
        }

        guard let discoveryUrl = URL(string: "\(baseUrl)/.well-known/tokrank.json") else {
            errorMessage = "Domaine invalide."
            isLinking = false
            return
        }

        Task {
            do {
                let (discData, discResp) = try await URLSession.shared.data(from: discoveryUrl)
                guard let http = discResp as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
                    throw NSError(domain: "TokRank", code: 1, userInfo: [NSLocalizedDescriptionKey: "Aucun serveur TokRank trouvé sur \(dnsInput)."])
                }
                let disc = try JSONDecoder().decode(DiscoveryResponse.self, from: discData)
                guard disc.service == "tokrank" else {
                    throw NSError(domain: "TokRank", code: 2, userInfo: [NSLocalizedDescriptionKey: "Ce domaine n'est pas un serveur TokRank."])
                }

                // Always keep the user-verified baseUrl origin so a misconfigured proxy can't redirect elsewhere
                guard let startUrl = URL(string: "\(baseUrl)/api/device/start") else {
                    throw NSError(domain: "TokRank", code: 3, userInfo: [NSLocalizedDescriptionKey: "URL d'authentification invalide."])
                }

                var req = URLRequest(url: startUrl)
                req.httpMethod = "POST"
                req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                let deviceName = Host.current().localizedName ?? "Mac"
                let body: [String: String] = ["deviceName": deviceName, "os": "macOS"]
                req.httpBody = try JSONSerialization.data(withJSONObject: body)

                let (startData, startResp) = try await URLSession.shared.data(for: req)
                guard let sHttp = startResp as? HTTPURLResponse, (200...299).contains(sHttp.statusCode) else {
                    throw NSError(domain: "TokRank", code: 4, userInfo: [NSLocalizedDescriptionKey: "Impossible d'initier la connexion."])
                }
                let started = try JSONDecoder().decode(DeviceStartResponse.self, from: startData)

                self.pendingCode = started.userCode
                self.activeLinkId = started.linkId
                self.activePollToken = started.pollToken
                self.activePollUrl = "\(baseUrl)/api/device/poll"
                self.activeServerOrigin = baseUrl
                self.statusMessage = "Confirmez dans votre navigateur…"

                if let authUrl = URL(string: "\(baseUrl)/link?code=\(started.userCode)") {
                    NSWorkspace.shared.open(authUrl)
                }

                self.beginPolling()
            } catch {
                self.errorMessage = error.localizedDescription
                self.statusMessage = ""
                self.isLinking = false
            }
        }
    }

    func cancelLinking() {
        pollTimer?.invalidate()
        pollTimer = nil
        isLinking = false
        pendingCode = nil
        statusMessage = ""
    }

    private func beginPolling() {
        pollTimer?.invalidate()
        pollTimer = Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { [weak self] _ in
            Task { @MainActor in
                await self?.pollOnce()
            }
        }
    }

    private func pollOnce() async {
        guard let pollUrlStr = activePollUrl,
              let url = URL(string: pollUrlStr),
              let linkId = activeLinkId,
              let pollToken = activePollToken else { return }

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["linkId": linkId, "pollToken": pollToken])

        guard let (data, resp) = try? await URLSession.shared.data(for: req),
              let http = resp as? HTTPURLResponse, (200...299).contains(http.statusCode),
              let decoded = try? JSONDecoder().decode(DevicePollResponse.self, from: data) else {
            return
        }

        if decoded.status == "approved", let token = decoded.deviceToken, let user = decoded.user {
            pollTimer?.invalidate()
            pollTimer = nil
            KeychainStore.save(token)
            deviceToken = token
            config.serverUrl = activeServerOrigin
            config.username = user.username
            config.displayName = user.displayName
            config.deviceId = decoded.deviceId
            saveConfig()
            isLinking = false
            pendingCode = nil
            statusMessage = "Connecté !"
            syncNow()
        } else if decoded.status == "expired" {
            cancelLinking()
            errorMessage = "La demande de liaison a expiré. Réessayez."
        }
    }

    /// Runs the local cached scanner at lowest CPU priority (nice -n 15, utility QoS) and exits immediately (~0.1s).
    func syncNow() {
        guard isConnected, !isSyncing, let token = deviceToken, let serverUrl = config.serverUrl else { return }
        isSyncing = true
        errorMessage = nil
        statusMessage = "Synchronisation…"

        let cliPath = resolveCliPath()
        let nodePath = resolveNodePath()

        Task.detached(priority: .utility) {
            let proc = Process()
            proc.qualityOfService = .utility
            proc.executableURL = URL(fileURLWithPath: "/usr/bin/nice")
            proc.arguments = ["-n", "15", nodePath, cliPath, "submit", "--offline"]
            var env = ProcessInfo.processInfo.environment
            env["TOKRANK_API_TOKEN"] = token
            env["TOKRANK_SERVER_URL"] = serverUrl
            proc.environment = env

            let outPipe = Pipe()
            let errPipe = Pipe()
            proc.standardOutput = outPipe
            proc.standardError = errPipe

            do {
                try proc.run()
                proc.waitUntilExit()
                let outStr = String(data: outPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
                let errStr = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
                let cleanOut = outStr.replacingOccurrences(of: "\\u{001B}\\[[0-9;]*m", with: "", options: .regularExpression)
                    .trimmingCharacters(in: .whitespacesAndNewlines)

                await MainActor.run {
                    self.isSyncing = false
                    if proc.terminationStatus == 0 {
                        let formatter = DateFormatter()
                        formatter.timeStyle = .short
                        self.lastSyncSummary = "Synchronisé à \(formatter.string(from: Date()))"
                        self.statusMessage = cleanOut.components(separatedBy: "\n").first ?? "Synchronisé"
                    } else {
                        self.errorMessage = errStr.isEmpty ? "Échec de la synchronisation." : errStr.trimmingCharacters(in: .whitespacesAndNewlines)
                        self.statusMessage = ""
                    }
                }
            } catch {
                await MainActor.run {
                    self.isSyncing = false
                    self.errorMessage = "Node.js introuvable : \(error.localizedDescription)"
                    self.statusMessage = ""
                }
            }
        }
    }

    func openDashboard() {
        guard let raw = config.serverUrl, let url = URL(string: raw) else { return }
        NSWorkspace.shared.open(url)
    }

    func disconnect() {
        KeychainStore.delete()
        deviceToken = nil
        config.username = nil
        config.displayName = nil
        config.deviceId = nil
        saveConfig()
        statusMessage = ""
        lastSyncSummary = ""
        errorMessage = nil
    }

    private func startAutoSyncTimer() {
        autoSyncTimer?.invalidate()
        autoSyncTimer = Timer.scheduledTimer(withTimeInterval: 1800, repeats: true) { [weak self] _ in
            Task { @MainActor in
                if self?.isConnected == true {
                    self?.syncNow()
                }
            }
        }
        autoSyncTimer?.tolerance = 120 // macOS timer coalescing for optimal battery & CPU efficiency
    }

    private func resolveCliPath() -> String {
        if let res = Bundle.main.resourceURL {
            let bundled = res.appendingPathComponent("tokrank-cli/dist/cli/index.js").path
            if FileManager.default.fileExists(atPath: bundled) { return bundled }
        }
        return FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".gemini/antigravity/scratch/tokrank/dist/cli/index.js").path
    }

    private func resolveNodePath() -> String {
        for candidate in ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"] {
            if FileManager.default.fileExists(atPath: candidate) { return candidate }
        }
        return "/opt/homebrew/bin/node"
    }
}

struct PopoverContentView: View {
    @ObservedObject var model: TokRankModel

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 8) {
                ZStack {
                    RoundedRectangle(cornerRadius: 7)
                        .fill(Color(NSColor.labelColor))
                        .frame(width: 24, height: 24)
                    Image(systemName: "bolt.fill")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundColor(.white)
                }
                Text("TokRank")
                    .font(.system(size: 15, weight: .semibold))
                Spacer()
                if model.isConnected {
                    Circle()
                        .fill(Color.green)
                        .frame(width: 7, height: 7)
                    Text("Connecté")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundColor(.secondary)
                }
            }

            Divider()

            if !model.isConnected {
                VStack(alignment: .leading, spacing: 10) {
                    Text("Connectez cet appareil à votre serveur TokRank.")
                        .font(.system(size: 12))
                        .foregroundColor(.secondary)

                    VStack(alignment: .leading, spacing: 4) {
                        Text("Domaine du site")
                            .font(.system(size: 11, weight: .medium))
                            .foregroundColor(.secondary)
                        TextField("tokrank.valox.me", text: $model.dnsInput)
                            .textFieldStyle(.roundedBorder)
                            .disabled(model.isLinking)
                    }

                    if let code = model.pendingCode {
                        VStack(spacing: 6) {
                            Text("Code de vérification")
                                .font(.system(size: 11))
                                .foregroundColor(.secondary)
                            Text(code)
                                .font(.system(size: 20, weight: .bold, design: .monospaced))
                                .padding(.vertical, 6)
                                .frame(maxWidth: .infinity)
                                .background(Color(NSColor.controlBackgroundColor))
                                .cornerRadius(8)
                        }
                    }

                    if let err = model.errorMessage {
                        Text(err)
                            .font(.system(size: 11.5))
                            .foregroundColor(.red)
                    } else if !model.statusMessage.isEmpty {
                        Text(model.statusMessage)
                            .font(.system(size: 11.5))
                            .foregroundColor(.secondary)
                    }

                    if model.isLinking {
                        Button("Annuler") {
                            model.cancelLinking()
                        }
                        .frame(maxWidth: .infinity)
                    } else {
                        Button(action: { model.startBrowserLink() }) {
                            Text("Se connecter sur le site")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent)
                    }
                }
            } else {
                VStack(alignment: .leading, spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(model.config.displayName ?? model.config.username ?? "Compte")
                            .font(.system(size: 14, weight: .semibold))
                        Text("@\(model.config.username ?? "") · \(model.config.serverUrl ?? "")")
                            .font(.system(size: 11.5))
                            .foregroundColor(.secondary)
                    }

                    if !model.lastSyncSummary.isEmpty {
                        Text(model.lastSyncSummary)
                            .font(.system(size: 11.5))
                            .foregroundColor(.secondary)
                    }
                    if let err = model.errorMessage {
                        Text(err)
                            .font(.system(size: 11.5))
                            .foregroundColor(.red)
                    }

                    HStack(spacing: 8) {
                        Button(action: { model.syncNow() }) {
                            Text(model.isSyncing ? "Synchro…" : "Synchroniser")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(model.isSyncing)

                        Button(action: { model.openDashboard() }) {
                            Text("Classement")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.bordered)
                    }

                    Divider()

                    HStack {
                        Button("Déconnecter") {
                            model.disconnect()
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 12))
                        .foregroundColor(.red)

                        Spacer()

                        Button("Quitter") {
                            NSApplication.shared.terminate(nil)
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 12))
                        .foregroundColor(.secondary)
                    }
                }
            }
        }
        .padding(16)
        .frame(width: 296)
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var statusItem: NSStatusItem!
    private var popover: NSPopover!
    private var model: TokRankModel!

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        model = TokRankModel()

        popover = NSPopover()
        popover.contentSize = NSSize(width: 296, height: 280)
        popover.behavior = .transient
        popover.contentViewController = NSHostingController(rootView: PopoverContentView(model: model))

        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let button = statusItem.button {
            button.image = NSImage(systemSymbolName: "bolt.circle.fill", accessibilityDescription: "TokRank")
            button.action = #selector(togglePopover)
            button.target = self
        }

        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
            self.togglePopover()
        }
    }

    @objc private func togglePopover() {
        guard let button = statusItem.button else { return }
        if popover.isShown {
            popover.performClose(nil)
        } else {
            NSApp.activate(ignoringOtherApps: true)
            popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        }
    }
}

@main
struct TokRankMenuBarApp {
    static func main() {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.delegate = delegate
        app.run()
    }
}
