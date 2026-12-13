// betaXiv for the Mac: one panel to read, pair your phone and run the server.
// The server may run on this Mac or on another machine (remote.conf; see README, "Run it on another machine").
// Everything goes through betaxiv.sh. Built by ./betaxiv.sh app, which records its path in Info.plist.
import AppKit
import CoreImage
import SwiftUI

enum ServerState: Equatable {
    case checking, running(String), stopped(String), unreachable, offline
    var isRunning: Bool { if case .running = self { return true }; return false }
    var canRead: Bool { isRunning || self == .offline }
}

@MainActor
final class Model: ObservableObject {
    let script: String
    let base: String
    @Published var host = ""          // the machine the server runs on; "" = this Mac
    @Published var state = ServerState.checking
    @Published var busy: String?      // an action in progress
    @Published var problem: String?   // what went wrong last
    @Published var phone: Phone?
    @Published var log = ""
    @Published var local = false       // local mode: betaXiv and its translation model run on this Mac
    @Published var localModel = ""     // the model's state then: loading, ready, failed, missing
    private var hostKnown = false

    struct Phone: Equatable { var tailscale: Bool; var sharing: Bool; var dns: String; var url: String }

    init() {
        let info = Bundle.main.infoDictionary ?? [:]
        let args = CommandLine.arguments
        script = info["BetaxivScript"] as? String ?? (args.count > 1 ? args[1] : "betaxiv.sh")
        base = info["BetaxivURL"] as? String ?? "http://localhost:8787"
    }

    var remote: Bool { !host.isEmpty }
    var place: String { remote ? host : "this Mac" }

    // run betaxiv.sh off the main thread; returns its exit code and output
    nonisolated func sh(_ args: [String]) async -> (Int32, String) {
        let script = self.script
        return await withCheckedContinuation { done in
            DispatchQueue.global().async {
                let p = Process()
                p.executableURL = URL(fileURLWithPath: "/bin/bash")
                p.arguments = [script] + args
                let out = Pipe()
                p.standardOutput = out
                p.standardError = out
                p.standardInput = FileHandle.nullDevice
                do { try p.run() } catch { done.resume(returning: (-1, "\(error)")); return }
                let data = out.fileHandleForReading.readDataToEndOfFile()
                p.waitUntilExit()
                done.resume(returning: (p.terminationStatus, String(decoding: data, as: UTF8.self)))
            }
        }
    }

    func loop() async {
        while !Task.isCancelled {
            if busy == nil { await refresh() }
            try? await Task.sleep(nanoseconds: 30_000_000_000)
        }
    }

    func refresh() async {
        if !hostKnown {
            host = await sh(["where"]).1.trimmingCharacters(in: .whitespacesAndNewlines)
            hostKnown = true
        }
        local = await sh(["local-status"]).1.hasPrefix("on")
        if local {
            let st = await status()
            state = st == nil ? .stopped("") : .offline
            localModel = st?["model"] as? String ?? ""
            phone = nil
            return
        }
        if remote {
            let (code, out) = await sh(["server-status"])
            let lines = out.split(separator: "\n").map(String.init)
            if code != 0 || lines.isEmpty {
                // out of reach: betaXiv may have taken over here, offline (README, "Offline")
                state = await offlineHere() ? .offline : .unreachable
            } else {
                let version = lines.count > 1 ? lines[1] : ""
                if lines[0] == "running" {
                    _ = await sh(["start"])  // the tunnel; nothing to do if it is open
                    state = .running(version)
                } else {
                    state = .stopped(version)
                }
            }
        } else {
            state = await sh(["status"]).1.hasPrefix("betaXiv is running") ? .running("") : .stopped("")
        }
        if state.isRunning { await loadPhone() } else { phone = nil }
    }

    func status() async -> [String: Any]? {
        guard let u = URL(string: base + "/api/status") else { return nil }
        var r = URLRequest(url: u)
        r.timeoutInterval = 3
        guard let (data, _) = try? await URLSession.shared.data(for: r) else { return nil }
        return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }

    func offlineHere() async -> Bool { await status()?["offline"] as? Bool ?? false }

    func setLocal(_ on: Bool) {
        act(on ? "Starting local mode and loading the translation model…" : "Leaving local mode…",
            [on ? "local-on" : "local-off"])
    }

    func loadPhone() async {
        guard let u = URL(string: base + "/api/mobile"),
              let (data, _) = try? await URLSession.shared.data(from: u),
              let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let token = j["token"] as? String else { phone = nil; return }
        let ts = j["tailscale"] as? [String: Any] ?? [:]
        let dns = ts["dns"] as? String ?? ""
        let k = token.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? token
        phone = Phone(tailscale: ts["running"] as? Bool ?? false, sharing: ts["serving"] as? Bool ?? false,
                      dns: dns, url: "https://\(dns)/m/?k=\(k)")
    }

    func act(_ label: String, _ args: [String]) {
        Task {
            busy = label
            problem = nil
            let (code, out) = await sh(args)
            if code != 0 {
                problem = out.split(separator: "\n").last.map(String.init) ?? "Something went wrong."
            }
            if !log.isEmpty { await loadLog() }
            await refresh()
            busy = nil
        }
    }

    func start() { act("Starting…", local ? ["start"] : remote ? ["server-start"] : ["start"]) }
    func stop() { act("Stopping…", remote ? ["server-stop"] : ["stop"]) }
    func restart() { act("Restarting…", remote ? ["server-restart"] : ["restart"]) }
    func update() { act("Updating to the latest version…", ["server-update"]) }
    func retry() { act("Connecting…", ["status"]) }

    func loadLog() async {
        let out = await sh(remote ? ["server-logs"] : ["logs"]).1
        // the pairing key appears in phone requests: keep it off the screen
        log = out.replacingOccurrences(of: #"k=[A-Za-z0-9_-]+"#, with: "k=…", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    func sharePhone() {
        Task {
            busy = "Turning on phone access…"
            if let u = URL(string: base + "/api/mobile/serve") {
                var r = URLRequest(url: u)
                r.httpMethod = "POST"
                r.setValue("application/json", forHTTPHeaderField: "Content-Type")
                r.httpBody = Data("{}".utf8)
                _ = try? await URLSession.shared.data(for: r)
            }
            await loadPhone()
            busy = nil
        }
    }

    func read() {
        if let u = URL(string: base) { NSWorkspace.shared.open(u) }
    }
}

func qrImage(_ text: String) -> NSImage? {
    guard let f = CIFilter(name: "CIQRCodeGenerator") else { return nil }
    f.setValue(Data(text.utf8), forKey: "inputMessage")
    f.setValue("M", forKey: "inputCorrectionLevel")
    guard let ci = f.outputImage?.transformed(by: CGAffineTransform(scaleX: 8, y: 8)) else { return nil }
    let rep = NSCIImageRep(ciImage: ci)
    let img = NSImage(size: rep.size)
    img.addRepresentation(rep)
    return img
}

struct Card<Content: View>: View {
    let title: String
    let icon: String
    var trailing: String = ""
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label(title, systemImage: icon).font(.headline)
                Spacer()
                Text(trailing).font(.caption).foregroundStyle(.secondary)
            }
            content
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 12).fill(Color(nsColor: .controlBackgroundColor)))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Color.primary.opacity(0.08)))
    }
}

struct Panel: View {
    @ObservedObject var m: Model
    @State private var confirmStop = false
    @State private var copied = false
    @State private var showLog = false

    var dot: Color {
        switch m.state {
        case .running: return .green
        case .stopped: return .secondary
        case .unreachable: return .orange
        case .offline: return .blue
        case .checking: return .yellow
        }
    }
    var status: String {
        switch m.state {
        case .checking: return m.hostKnownText("Connecting to")
        case .running: return "Running on \(m.place)"
        case .stopped: return "Stopped on \(m.place)"
        case .unreachable: return "Can't reach \(m.place)"
        case .offline: return m.local ? "Local mode · on this Mac" : "Offline · reading on this Mac"
        }
    }
    var detail: String {
        switch m.state {
        case .running(let v), .stopped(let v): return v
        case .unreachable: return "Check the campus network, VPN or Tailscale."
        case .offline:
            if !m.local { return "Can't reach \(m.place). Translate uses the model on this Mac." }
            switch m.localModel {
            case "ready": return "Translation model loaded"
            case "loading": return "Loading the translation model…"
            case "missing": return "Translation model not downloaded: run ./betaxiv.sh offline-setup"
            default: return "Translation model not loaded"
            }
        case .checking: return ""
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            header
            Button { m.read() } label: {
                Label("Read papers", systemImage: "book").font(.title3.weight(.semibold)).frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent).controlSize(.large)
            .keyboardShortcut(.defaultAction)
            .disabled(!m.state.canRead)
            if m.state.isRunning { phoneCard }
            if m.local { localCard } else { serverCard }
            if m.remote { localSwitch }
        }
        .padding(20)
        .frame(width: 460)
        .fixedSize(horizontal: false, vertical: true)
        .alert("Stop the server on \(m.place)?", isPresented: $confirmStop) {
            Button("Stop", role: .destructive) { m.stop() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Your phone, this Mac and the browser extension can't reach betaXiv until you start it again.")
        }
    }

    var header: some View {
        HStack(alignment: .center, spacing: 14) {
            Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 56, height: 56)
            VStack(alignment: .leading, spacing: 3) {
                Text("betaXiv").font(.title2.bold())
                HStack(spacing: 6) {
                    Circle().fill(dot).frame(width: 8, height: 8)
                    Text(status).font(.callout)
                }
                if !detail.isEmpty { Text(detail).font(.caption).foregroundStyle(.secondary) }
            }
            Spacer()
            if m.busy != nil {
                ProgressView().controlSize(.small)
            } else {
                Button { Task { await m.refresh() } } label: { Image(systemName: "arrow.clockwise") }
                    .buttonStyle(.borderless).help("Check again")
            }
        }
    }

    @ViewBuilder var phoneCard: some View {
        Card(title: "Phone", icon: "iphone", trailing: m.phone?.dns ?? "") {
            if let p = m.phone {
                if !p.tailscale {
                    Text("Tailscale isn't connected on \(m.place). Phone access goes through Tailscale: see the README, “On your phone”.")
                        .font(.callout).foregroundStyle(.secondary)
                } else if !p.sharing {
                    HStack {
                        Text("Phone access is off.").font(.callout)
                        Spacer()
                        Button("Turn on") { m.sharePhone() }
                    }
                } else {
                    HStack(alignment: .top, spacing: 16) {
                        if let img = qrImage(p.url) {
                            Image(nsImage: img).interpolation(.none).resizable()
                                .frame(width: 136, height: 136)
                                .padding(6).background(Color.white).clipShape(RoundedRectangle(cornerRadius: 8))
                        }
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Scan with the iPhone Camera").font(.callout.weight(.semibold))
                            Text("Open it in Safari, then Share → Add to Home Screen. Scan once; the icon keeps working. The phone needs Tailscale on.")
                                .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                            Button(copied ? "Copied" : "Copy link") {
                                NSPasteboard.general.clearContents()
                                NSPasteboard.general.setString(p.url, forType: .string)
                                copied = true
                                DispatchQueue.main.asyncAfter(deadline: .now() + 2) { copied = false }
                            }
                            Text("The link pairs a device: keep it private.").font(.caption2).foregroundStyle(.tertiary)
                        }
                    }
                }
            } else {
                Text("Loading…").font(.callout).foregroundStyle(.secondary)
            }
        }
    }

    // local mode: for a plane or anywhere without the network; off by default
    var localSwitch: some View {
        VStack(alignment: .leading, spacing: 4) {
            Toggle(isOn: Binding(get: { m.local }, set: { m.setLocal($0) })) {
                Text("Local mode").font(.callout.weight(.semibold))
            }
            .toggleStyle(.switch)
            .disabled(m.busy != nil)
            Text(m.local
                 ? "betaXiv and the translation model run on this Mac. Turn it off to go back to \(m.host)."
                 : "For no network: betaXiv runs on this Mac with the translation model loaded (about 4 GB of memory). You read PDFs from this Mac; chat and Overview need the network.")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 4)
    }

    var localCard: some View {
        Card(title: "This Mac", icon: "laptopcomputer", trailing: "local mode") {
            Text("Your library stays on \(m.host). Here you open PDFs from this Mac with Upload PDF, and Translate works without the network. What you read or note here stays on this Mac.")
                .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            if case .stopped = m.state {
                Button { m.start() } label: { Label("Start", systemImage: "play.fill") }.buttonStyle(.borderedProminent)
            }
            if let b = m.busy {
                HStack(spacing: 6) { ProgressView().controlSize(.small); Text(b).font(.caption).foregroundStyle(.secondary) }
            }
            if let e = m.problem { Text(e).font(.caption).foregroundStyle(.red).textSelection(.enabled) }
        }
    }

    var serverCard: some View {
        Card(title: "Server", icon: "server.rack", trailing: m.remote ? m.host : "this Mac") {
            HStack(spacing: 8) {
                switch m.state {
                case .running:
                    Button { m.restart() } label: { Label("Restart", systemImage: "arrow.triangle.2.circlepath") }
                    if m.remote {
                        Button { m.update() } label: { Label("Update", systemImage: "arrow.down.circle") }
                            .help("Get the latest version of betaXiv, then restart")
                    }
                    Spacer()
                    Button(role: .destructive) { confirmStop = true } label: { Label("Stop", systemImage: "stop.fill") }
                case .stopped:
                    Button { m.start() } label: { Label("Start", systemImage: "play.fill") }.buttonStyle(.borderedProminent)
                    Spacer()
                case .unreachable:
                    Button { m.retry() } label: { Label("Try again", systemImage: "arrow.clockwise") }
                    Spacer()
                case .offline:
                    Text("Your library is on \(m.place). betaXiv switches back to it by itself when the network returns; until then you read PDFs on this Mac (Upload PDF).")
                        .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                case .checking:
                    Spacer()
                }
            }
            .disabled(m.busy != nil)
            if let b = m.busy {
                HStack(spacing: 6) { ProgressView().controlSize(.small); Text(b).font(.caption).foregroundStyle(.secondary) }
            }
            if let e = m.problem { Text(e).font(.caption).foregroundStyle(.red).textSelection(.enabled) }
            DisclosureGroup(isExpanded: $showLog) {
                ScrollViewReader { proxy in
                    ScrollView {
                        Text(m.log.isEmpty ? "Loading…" : m.log)
                            .font(.system(size: 10.5, design: .monospaced))
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .id("log")
                    }
                    .frame(height: 190)
                    .padding(8)
                    .background(RoundedRectangle(cornerRadius: 8).fill(Color(nsColor: .textBackgroundColor)))
                    .onChange(of: m.log) { _ in proxy.scrollTo("log", anchor: .bottom) }
                }
                Button("Refresh log") { Task { await m.loadLog() } }.buttonStyle(.link).font(.caption)
            } label: {
                Text("Log").font(.callout)
            }
            .onChange(of: showLog) { open in if open { Task { await m.loadLog() } } }
        }
    }
}

extension Model {
    func hostKnownText(_ verb: String) -> String { "\(verb) \(remote ? host : "betaXiv")…" }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

@main
struct BetaXivApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) var delegate
    @StateObject private var model = Model()
    var body: some Scene {
        Window("betaXiv", id: "main") {
            Panel(m: model).task { await model.loop() }
        }
        .windowResizability(.contentSize)
    }
}
