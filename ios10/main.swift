import Foundation
import WebKit
import Darwin
#if os(iOS)
import UIKit
#else
import AppKit
#endif

// The default fixture runs in memory. An explicit local run allows one
// fixed loopback document per platform with a non-persistent data store.
@MainActor
final class Probe: NSObject, WKNavigationDelegate {
    let view: WKWebView
    private var done = false
    private var local: URL?
    private var started = false
    override init() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        view = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 760), configuration: config)
        super.init()
        view.navigationDelegate = self
    }
    func start(_ file: URL) {
        let env = ProcessInfo.processInfo.environment
        if env["BT_PROBE"] == "1" {
            #if os(iOS)
            let platform = "ios/"
            #else
            let platform = "mac/"
            #endif
            guard let raw = env["BT_BASE"],
                  raw.range(of: #"\Ahttp://127\.0\.0\.1:[1-9][0-9]{0,4}/[A-Za-z0-9_-]{1,128}/\z"#, options: .regularExpression) != nil,
                  let url = URL(string: raw + platform), let port = url.port,
                  (1024...65535).contains(port), url.absoluteString == raw + platform
            else { finish(false); return }
            local = url
            view.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30))
            DispatchQueue.main.asyncAfter(deadline: .now()+900) { self.finish(false) }
            return
        }
        guard let html = try? String(contentsOf: file, encoding: .utf8) else { finish(false); return }
        view.loadHTMLString(html, baseURL: nil)
        DispatchQueue.main.asyncAfter(deadline: .now()+45) { self.finish(false) }
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let address = action.request.url?.absoluteString ?? "about:blank"
        if let local = local {
            guard !started, action.targetFrame?.isMainFrame == true,
                  action.request.httpMethod == "GET", address == local.absoluteString
            else { decisionHandler(.cancel); finish(false); return }
            started = true
            decisionHandler(.allow)
        } else if address.isEmpty || address == "about:blank" { decisionHandler(.allow) }
        else { decisionHandler(.cancel); finish(false) }
    }
    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if let local = local {
            guard response.isForMainFrame, let http = response.response as? HTTPURLResponse,
                  http.url == local, http.statusCode == 200, http.mimeType == "text/html"
            else { decisionHandler(.cancel); finish(false); return }
        }
        decisionHandler(.allow)
    }
    func webView(_ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) {
        webView.stopLoading()
        finish(false)
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { poll() }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finish(false) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) { finish(false) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { finish(false) }
    private func poll() {
        if done { return }
        view.evaluateJavaScript("document.getElementById('result').textContent") { value,error in
            if error != nil { self.finish(false); return }
            if value as? String == "PENDING" {
                DispatchQueue.main.asyncAfter(deadline: .now()+0.2) { self.poll() }
                return
            }
            self.finish(value as? String == "PASS_WEBKIT")
        }
    }
    private func finish(_ ok: Bool) {
        if done { return }
        done = true
        #if os(iOS)
        let root = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let code = ok ? "PASS_IOS" : "FAIL_IOS"
        try? code.write(to: root.appendingPathComponent("probe.txt"), atomically: true, encoding: .utf8)
        #else
        print(ok ? "PASS_WEBKIT_MAC" : "FAIL_WEBKIT_MAC")
        exit(ok ? 0 : 1)
        #endif
    }
}

#if os(iOS)
@objc final class ProbeDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    private var probe: Probe?
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        let instance = Probe()
        probe = instance
        let host = UIViewController()
        host.view = instance.view
        let screen = UIWindow(frame: UIScreen.main.bounds)
        screen.rootViewController = host
        self.window = screen
        screen.makeKeyAndVisible()
        instance.start(Bundle.main.bundleURL.appendingPathComponent("index.html"))
        return true
    }
}
#endif

@main
enum Entry {
    @MainActor static func main() {
        #if os(iOS)
        _ = UIApplicationMain(CommandLine.argc, CommandLine.unsafeArgv, nil, NSStringFromClass(ProbeDelegate.self))
        #else
        let app = NSApplication.shared
        let visible = ProcessInfo.processInfo.environment["BT_PROBE"] == "1"
        app.setActivationPolicy(visible ? .accessory : .prohibited)
        let probe = Probe()
        let host = NSWindow(contentRect: probe.view.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        host.contentView = probe.view
        if visible {
            host.center()
            host.orderFrontRegardless()
            app.activate(ignoringOtherApps: true)
        }
        DispatchQueue.main.async { probe.start(URL(fileURLWithPath: CommandLine.arguments[1])) }
        withExtendedLifetime((host, probe)) { app.run() }
        exit(1)
        #endif
    }
}
