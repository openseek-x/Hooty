// The macOS app is arm64-only. No runtime download, channel lookup or per-user version selection.
export const CHROMIUM_VERSION = "159.0.8154.112";
export const CHROMIUM_BYTES = 105866992;
export const CHROMIUM_SHA256 =
	"8f64b835cbc04ab0a6f6cf014fcf5b1acd97bc386045e96d5e3d8fddc9714a54";
export const CHROMIUM_URL = `https://storage.googleapis.com/chrome-for-testing-public/${CHROMIUM_VERSION}/mac-arm64/chrome-headless-shell-mac-arm64.zip`;
