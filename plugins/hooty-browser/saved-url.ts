// Use the same conservative rule for bookmarking, storing and reopening. Never turn a sensitive link into a
// different URL by stripping its parameters: skip that link entirely.
const AUTH_PATH =
	/(?:^|\/)(?:oauth2?|sso|saml|callback|signin|sign-in|login|logout|reset-password|verify|magic-link|authorize|auth|checkout|payment|token|password|session|reset|activate)(?:[/.;_-]|$)/i;
const SECRET_KEY =
	/(?:token|secret|passw|session|signature|credential|auth|nonce|(?:^|[-_])(?:sig|code|state|key|jwt|ticket|otp|samlresponse|expires|policy|assertion|pwd|sid)(?:$|[-_])|apikey|x-amz-|x-goog-)/i;
const OPAQUE = /[a-zA-Z0-9_-]{48,}|eyJ[\w-]+\.[\w-]+\./;

export function canSaveAddress(value: string): boolean {
	if (!value || value.length > 2048) return false;
	try {
		const url = new URL(value);
		if (
			!/^https?:$/.test(url.protocol) ||
			url.username ||
			url.password ||
			url.href !== value
		)
			return false;
		const path = decodeURIComponent(url.pathname);
		const hash = decodeURIComponent(url.hash.slice(1));
		if (
			AUTH_PATH.test(path) ||
			AUTH_PATH.test(hash) ||
			OPAQUE.test(path) ||
			/[;?&=]/.test(path) ||
			OPAQUE.test(hash) ||
			/[?=&]/.test(hash)
		)
			return false;
		for (const [key, content] of url.searchParams) {
			if (
				SECRET_KEY.test(key) ||
				OPAQUE.test(content) ||
				/https?:\/\/|[?&][^=]+=/.test(content)
			)
				return false;
		}
		return true;
	} catch {
		return false;
	}
}
