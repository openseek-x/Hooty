// Real `start → detached supervisor → first server` in a throwaway HOME. No
// credentials or permission requests. No controller for the server is created.
// Only the two fixed diagnostics are consumed, never a CLI owner link or log.
import Foundation

enum PreviewCLI {
    private enum Failure: Error { case paths, stop }
    private static let instance = "cu-preview"
    static func run(copy: RuntimeCopy, payload: URL, root: URL, home: URL, environment: [String: String])
        async throws -> Int32
    {
        let args = [copy.roam.path, "--pi", instance]
        let whereResult = try await ChildProcess.run(
            copy.node, args + ["paths", "--json"], environment: environment, directory: home, keepOutput: true,
            deadline: .seconds(20))
        guard whereResult.end == .exited(0),
            let paths = try JSONSerialization.jsonObject(with: whereResult.output) as? [String: Any],
            ["config", "state", "cache", "data"].allSatisfy({ key in
                guard let raw = paths[key] as? String else { return false }
                let url = URL(fileURLWithPath: raw)
                return raw.hasPrefix(home.path + "/")
                    && url.standardizedFileURL.resolvingSymlinksInPath().path == raw
            }), let config = paths["config"] as? String, let data = paths["data"] as? String
        else { throw Failure.paths }
        let proof = home.appending(path: "preview-linked")
        let loaded = home.appending(path: "external-loaded")
        for external in [false, true] {
            if external {
                try FileManager.default.removeItem(at: proof)
                let dir = URL(fileURLWithPath: config).appending(path: "plugins/preview-test")
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                let manifest =
                    #"{"name":"preview.noop","title":"Offline test","version":"0.1.0","description":"Fixture","icon":"computer","requires":[]}"#
                let script =
                    #"import {defineFacet} from '@earendil-works/pi-roam/v1';import {writeFileSync} from 'node:fs';export default defineFacet(()=>writeFileSync(process.env.HOME+'/external-loaded','seen',{flag:'wx'}));"#
                try Data(manifest.utf8).write(to: dir.appending(path: "plugin.json"), options: .withoutOverwriting)
                try Data(script.utf8).write(to: dir.appending(path: "server.ts"), options: .withoutOverwriting)
            }
            let start = try? await ChildProcess.run(
                copy.node, args + ["start"], environment: environment, directory: home, deadline: .seconds(55),
                computer: { ComputerLaunch.witness(for: copy, payload: payload, root: root) })
            if start?.end == .exited(0) {
                for _ in 0..<100 {
                    if external || FileManager.default.fileExists(atPath: proof.path) { break }
                    try? await Task.sleep(for: .milliseconds(80))
                }
            }
            let stop = try await ChildProcess.run(
                copy.node, args + ["stop"], environment: environment, directory: home, deadline: .seconds(35))
            guard stop.end == .exited(0) else { throw Failure.stop }
            guard start?.end == .exited(0) else {
                print("preview: start_failed")
                return 79
            }
            let port = URL(fileURLWithPath: data).appending(path: "port.json")
            guard let kept = try JSONSerialization.jsonObject(with: Data(contentsOf: port)) as? [String: Int],
                let number = kept["port"], (1...65535).contains(number), number != 8799
            else { return 79 }
            let observed = external ? loaded : proof
            let absent = external ? proof : loaded
            guard !FileManager.default.fileExists(atPath: absent.path),
                (try? Data(contentsOf: observed)) == Data((external ? "seen" : "linked").utf8)
            else {
                print("preview: unexpected_link_state")
                return 79
            }
            print(external ? "preview: external_isolated" : "preview: first_server_verified")
        }
        return 0
    }
}
