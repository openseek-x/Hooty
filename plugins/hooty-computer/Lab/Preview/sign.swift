// A single statement per isolated build. No Apple identity, keychain, key file
// or network service. Closing the input before signing abandons this build.
import CryptoKit
import Foundation

let key = Curve25519.Signing.PrivateKey()
try FileHandle.standardOutput.write(
    contentsOf: Data((key.publicKey.rawRepresentation.base64EncodedString() + "\n").utf8))
guard let frame = readLine(),
    frame.wholeMatch(of: /HootyPreview-v1:[0-9a-f]{40}:[0-9a-f]{40}:[0-9a-f]{40}/) != nil, readLine() == nil
else { exit(1) }
try FileHandle.standardOutput.write(contentsOf: key.signature(for: Data(frame.utf8)))
