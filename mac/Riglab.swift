import CoreImage.CIFilterBuiltins
import SwiftUI
import SystemConfiguration

func wifiAddress() -> String? {
  guard let interfaces = SCNetworkInterfaceCopyAll() as? [SCNetworkInterface] else { return nil }
  let wifi = interfaces.filter {
    SCNetworkInterfaceGetInterfaceType($0) as String? == kSCNetworkInterfaceTypeIEEE80211 as String
  }.compactMap { SCNetworkInterfaceGetBSDName($0) as String? }
  var head: UnsafeMutablePointer<ifaddrs>?
  guard getifaddrs(&head) == 0, let head else { return nil }
  defer { freeifaddrs(head) }
  for item in sequence(first: head, next: { $0.pointee.ifa_next }) {
    let entry = item.pointee
    guard wifi.contains(String(cString: entry.ifa_name)), let addr = entry.ifa_addr,
      addr.pointee.sa_family == AF_INET, let mask = entry.ifa_netmask
    else { continue }
    func ipv4(_ p: UnsafeMutablePointer<sockaddr>) -> UInt32 {
      p.withMemoryRebound(to: sockaddr_in.self, capacity: 1) {
        $0.pointee.sin_addr.s_addr.bigEndian
      }
    }
    let ip = ipv4(addr)
    if ip >> 24 == 10 || ip >> 20 == 0xac1 || ip >> 16 == 0xc0a8 {
      let parts = [24, 16, 8, 0].map { String((ip >> $0) & 255) }
      return parts.joined(separator: ".") + "/" + String(ipv4(mask).nonzeroBitCount)
    }
  }
  return nil
}

// Pack the three private IPv4 ranges consecutively. See web/src/mac-code.ts.
func macCode(_ ip: Substring) -> String {
  let octets = ip.split(separator: ".").compactMap { Int($0) }
  guard octets.count == 4 else { return "" }
  let tail = octets[2] * 256 + octets[3]
  let index: Int
  switch octets[0] {
  case 192: index = tail
  case 172: index = (1 + octets[1] - 16) * 65536 + tail
  case 10: index = (17 + octets[1]) * 65536 + tail
  default: return ""
  }
  let code = String(index, radix: 36)
  return String(repeating: "0", count: max(0, 3 - code.count)) + code
}

final class Helper {
  let process = Process(), input = Pipe()
  init(_ name: String, _ args: [String], _ home: URL, event: @escaping (Helper, String) -> Void)
    throws
  {
    let output = Pipe()
    process.executableURL = Bundle.main.executableURL!.deletingLastPathComponent()
      .appendingPathComponent(name)
    process.arguments = args
    process.currentDirectoryURL = home
    var env = ProcessInfo.processInfo.environment
    env["PATH"] =
      NSHomeDirectory()
      + "/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    for key in [
      "RIG_OWNER_TOKEN", "RIG_SPRITE", "RIG_DATA", "RIG_ADDR", "RIG_INPUT_PORT", "RIG_OUTPUT_PORT",
      "RIG_LOCAL_PORT",
    ] {
      env.removeValue(forKey: key)
    }
    env["RIG_DATA"] = home.appendingPathComponent("data").path
    process.environment = env
    process.standardInput = input
    process.standardOutput = output
    process.standardError = output
    try process.run()
    DispatchQueue.global().async {
      var pending = Data()
      while true {
        let chunk = output.fileHandleForReading.availableData
        if chunk.isEmpty { break }
        pending.append(chunk)
        while let i = pending.firstIndex(of: 10) {
          let line = String(decoding: pending[..<i], as: UTF8.self)
          pending.removeSubrange(...i)
          DispatchQueue.main.async { event(self, line) }
        }
      }
      DispatchQueue.main.async { event(self, "exit") }
    }
  }
  func send(_ line: String) {
    try? input.fileHandleForWriting.write(contentsOf: Data((line + "\n").utf8))
  }
  func stop() {
    try? input.fileHandleForWriting.close()
    process.waitUntilExit()
  }
}

final class Service: NSObject, ObservableObject, NSApplicationDelegate {
  let resources = Bundle.main.resourceURL!
  let home = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("Riglab")
  var folder: URL { home.appendingPathComponent("extension") }
  var rig: Helper?, bridge: Helper?, address: String?
  @Published var online = false
  @Published var link = ""
  @Published var addressCode = ""
  @Published var quest = "Waiting"
  @Published var code = ""
  @Published var chrome = false
  @Published var problem = ""
  @Published var stopped = false
  @Published var restarting = false
  @Published var startedAt: Date?
  func restart() {
    guard !restarting else { return }
    restarting = true
    startedAt = nil
    DispatchQueue.main.async { self.start() }
  }
  func applicationDidFinishLaunching(_ notification: Notification) {
    signal(SIGPIPE, SIG_IGN)
    start()
    Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in self?.network() }
  }
  func applicationWillTerminate(_ notification: Notification) { stop() }
  func stopLAN() {
    let old = bridge
    bridge = nil
    old?.stop()
    link = ""
    addressCode = ""
    code = ""
    chrome = false
    quest = "Waiting"
    address = nil
  }
  func stop() {
    online = false
    stopLAN()
    let old = rig
    rig = nil
    old?.stop()
  }
  func start() {
    stop()
    problem = ""
    stopped = false
    do {
      let fm = FileManager.default
      try fm.createDirectory(
        at: home, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
      let source = resources.appendingPathComponent("extension")
      try fm.createDirectory(at: folder, withIntermediateDirectories: true)
      for file in try fm.contentsOfDirectory(at: source, includingPropertiesForKeys: nil) {
        let target = folder.appendingPathComponent(file.lastPathComponent)
        if !fm.contentsEqual(atPath: file.path, andPath: target.path) {
          try Data(contentsOf: file).write(to: target, options: .atomic)
        }
      }
      rig = try Helper(
        "rig", ["-managed-seed", resources.appendingPathComponent("seed.json").path], home,
        event: receive)
    } catch {
      problem = error.localizedDescription
      stopped = true
      restarting = false
    }
  }
  func network() {
    guard online else { return }
    let current = wifiAddress()
    if current == address { return }
    stopLAN()
    problem = ""
    guard let current else { return }
    address = current
    do { bridge = try Helper("bridge", ["-managed", current], home, event: receive) } catch {
      problem = error.localizedDescription
    }
  }
  func receive(_ child: Helper, _ line: String) {
    guard child === rig || child === bridge else { return }
    if child === rig && !online && problem.isEmpty && !line.isEmpty && line != "ready"
      && line != "exit"
    {
      problem = "Server startup failed. " + line
    }
    if line.contains("address already in use") {
      let port = line.contains(":8787") ? "8787" : line.contains(":8443") ? "8443" : "8080"
      problem = "Port " + port + " is in use. Stop the other service and restart."
    }
    if line.contains("certificate:") {
      problem = "Cannot create Wi-Fi certificate. Check folder permissions."
    }
    if child === rig {
      if line == "ready" {
        online = true
        restarting = false
        startedAt = Date()
        network()
      }
      if line == "exit" {
        online = false
        stopped = true
        restarting = false
        stopLAN()
        if problem.isEmpty { problem = "Server stopped. Check saved data and restart." }
      }
      return
    }
    switch line {
    case "ready":
      if let ip = address?.split(separator: "/").first {
        link = "https://" + ip + ":8443/mac/"
        addressCode = macCode(ip)
      }
    case "extension": chrome = true
    case "no-extension": chrome = false
    case "connected":
      code = ""
      quest = "Connected"
    case "waiting":
      code = ""
      quest = "Waiting"
    case "exit":
      let previous = address
      stopLAN()
      address = previous
      if problem.isEmpty {
        problem = "Wi-Fi service stopped. Check local network access and restart."
      }
    default:
      if line.hasPrefix("pending ") {
        code = String(line.dropFirst(8))
        quest = "Approve input"
      }
    }
  }
}

func qr(_ link: String) -> NSImage {
  let filter = CIFilter.qrCodeGenerator()
  filter.message = Data(link.utf8)
  let output = filter.outputImage!.transformed(by: CGAffineTransform(scaleX: 8, y: 8))
  return NSImage(cgImage: CIContext().createCGImage(output, from: output.extent)!, size: .zero)
}

struct Panel: View {
  @ObservedObject var s: Service
  @State var help = false
  func copy(_ value: String) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(value, forType: .string)
  }
  func row(_ title: String, _ detail: String, _ ok: Bool) -> some View {
    HStack {
      Text(title)
      Spacer()
      Circle().fill(ok ? Color.green : Color.secondary).frame(width: 8, height: 8)
      Text(detail).foregroundStyle(.secondary)
    }
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Image(systemName: "steeringwheel")
        Text("Riglab").bold()
      }.font(.title2)
      row(
        "Server",
        s.restarting ? "Restarting…" : s.online ? "Running" : s.stopped ? "Stopped" : "Starting",
        s.online)
      if s.online, let time = s.startedAt {
        Text("Started at " + time.formatted(date: .omitted, time: .standard)).font(.caption)
          .foregroundStyle(.secondary)
      }
      row("Quest input", s.quest, s.quest == "Connected")
      row("Chrome extension", s.chrome ? "Online" : "Offline", s.chrome)
      Divider()
      if !s.problem.isEmpty { Text(s.problem).foregroundStyle(.orange) }
      if !s.code.isEmpty {
        Text("Match this code on Quest").bold()
        HStack {
          Text(s.code).font(.title.monospacedDigit())
          Spacer()
          Button("Reject") { s.bridge?.send("reject " + s.code) }
          Button("Approve") { s.bridge?.send("approve " + s.code) }.buttonStyle(.borderedProminent)
        }
      } else if s.quest == "Connected" {
        Button("Disconnect Quest") { s.bridge?.send("disconnect") }
      } else if !s.link.isEmpty {
        VStack(spacing: 8) {
          if !help {
            Image(nsImage: qr(s.link)).interpolation(.none).resizable().frame(
              width: 162, height: 162
            )
            .padding(22).background(.white, in: RoundedRectangle(cornerRadius: 12))
          }
          Text("Mac code for Riglab on Quest").font(.caption).foregroundStyle(.secondary)
          Text(s.addressCode).font(.system(.largeTitle, design: .monospaced)).bold()
            .textSelection(.enabled)
          DisclosureGroup("Full HTTPS link") {
            HStack {
              Text(s.link).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
              Button {
                copy(s.link)
              } label: {
                Image(systemName: "doc.on.doc")
              }.help("Copy link")
            }
          }
          Text("Use the same Wi-Fi. Verify the full link if a certificate warning appears.")
            .font(.callout).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }.frame(maxWidth: .infinity)
      } else if s.online && s.problem.isEmpty {
        Text("Connect Mac and Quest to the same Wi-Fi. Waiting for a private IPv4 address.")
      }
      HStack {
        Link("Open Riglab", destination: URL(string: "http://localhost:8080/")!)
        Spacer()
        Link("Open Game Tester", destination: URL(string: "http://localhost:8080/tester.html")!)
      }.disabled(!s.online)
      Divider()
      DisclosureGroup("Install Chrome Extension", isExpanded: $help) {
        VStack(alignment: .leading, spacing: 8) {
          Text("1. Open chrome://extensions in Chrome. Enable Developer mode.")
          Button("Copy extensions address") { copy("chrome://extensions") }
          Text("2. Select Load unpacked and choose the extension folder below.")
          Button("Show Extension Folder") {
            NSWorkspace.shared.activateFileViewerSelecting([s.folder])
          }
          Text(
            "3. Pin Riglab Gamepad. Choose Enable on this tab for each game or preview. Repeat after reloading."
          )
        }.font(.callout).padding(.top, 6)
      }
      Divider()
      HStack {
        Button("Restart Server") { s.restart() }.disabled(s.restarting)
        Spacer()
        Button("Quit Riglab") { NSApp.terminate(nil) }.keyboardShortcut("q")
      }
    }.padding(18).frame(width: 342).fixedSize(horizontal: false, vertical: true)
  }
}
@main struct Riglab: App {
  @NSApplicationDelegateAdaptor(Service.self) var service
  var body: some Scene {
    MenuBarExtra(
      "Riglab", systemImage: service.code.isEmpty ? "steeringwheel" : "exclamationmark.circle.fill"
    ) {
      Panel(s: service)
    }.menuBarExtraStyle(.window)
  }
}
