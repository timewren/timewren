// ASWebAuthenticationSession-broen til App Store-udgaven (featuren `mas`,
// macOS 13+): login, oprettelse og sletning af konto i systemets login-vindue
// (App Review 4 og 5.1.1(v)).
//
// build.rs oversætter filen sammen med `store/bridge.swift`. Rust-siden er
// `src/web_session.rs`. Broen kender kun én session ad gangen og afgør intet:
// udfaldet sendes som én JSON-linje med sessionens id:
//
//   {"result":"callback","url":…}      websiden sendte brugeren til appens skema
//   {"result":"cancelled"}             brugeren (eller appen) lukkede vinduet
//   {"result":"failed","message":…}    vinduet kunne ikke åbnes eller fejlede

import AppKit
import AuthenticationServices
import Foundation

public typealias TTWebAuthCallback = @convention(c) (UInt64, UnsafePointer<CChar>) -> Void

private func report(_ cb: TTWebAuthCallback, _ id: UInt64, _ fields: [String: String]) {
    guard let data = try? JSONSerialization.data(withJSONObject: fields),
          let line = String(data: data, encoding: .utf8)
    else { return }
    line.withCString { cb(id, $0) }
}

@MainActor
private final class Anchor: NSObject, ASWebAuthenticationPresentationContextProviding {
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        NSApplication.shared.keyWindow
            ?? NSApplication.shared.mainWindow
            ?? NSApplication.shared.windows.first { $0.isVisible }
            ?? ASPresentationAnchor()
    }
}

@MainActor
private enum WebAuth {
    // Sessionen holder kun svagt på sin anchor, så den skal leve her.
    static let anchor = Anchor()
    static var current: (id: UInt64, session: ASWebAuthenticationSession)?

    static func start(_ id: UInt64, _ address: String, _ scheme: String, _ cb: @escaping TTWebAuthCallback) {
        // Andre skemaer end http(s) får klassen til at kaste en undtagelse.
        guard let url = URL(string: address), ["https", "http"].contains(url.scheme?.lowercased() ?? "") else {
            report(cb, id, ["result": "failed", "message": ""])
            return
        }
        current?.session.cancel()
        let session = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme) { callback, error in
            if let callback {
                report(cb, id, ["result": "callback", "url": callback.absoluteString])
            } else if let e = error as? ASWebAuthenticationSessionError, e.code == .canceledLogin {
                report(cb, id, ["result": "cancelled"])
            } else {
                report(cb, id, ["result": "failed", "message": error?.localizedDescription ?? ""])
            }
            Task { @MainActor in finished(id) }
        }
        session.presentationContextProvider = anchor
        // Del cookies med browseren, så et login på nettet kan genbruges.
        session.prefersEphemeralWebBrowserSession = false
        current = (id, session)
        if !session.start() {
            finished(id)
            report(cb, id, ["result": "failed", "message": ""])
        }
    }

    static func cancel(_ id: UInt64) {
        guard let running = current, running.id == id else { return }
        current = nil
        running.session.cancel()
    }

    static func finished(_ id: UInt64) {
        if current?.id == id { current = nil }
    }
}

/// Kan kaldes fra en vilkårlig tråd; vinduet åbnes på hovedtråden.
@_cdecl("tt_web_auth_start")
public func ttWebAuthStart(
    _ id: UInt64, _ url: UnsafePointer<CChar>, _ scheme: UnsafePointer<CChar>, _ cb: @escaping TTWebAuthCallback
) {
    // Strengene gælder kun under kaldet.
    let address = String(cString: url)
    let callbackScheme = String(cString: scheme)
    Task { @MainActor in WebAuth.start(id, address, callbackScheme, cb) }
}

@_cdecl("tt_web_auth_cancel")
public func ttWebAuthCancel(_ id: UInt64) {
    Task { @MainActor in WebAuth.cancel(id) }
}
