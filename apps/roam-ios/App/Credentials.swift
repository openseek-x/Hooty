import Foundation
import Security

struct Credentials {
	struct KeychainError: Error { let status: OSStatus }

	let account: String

	private var query: [String: Any] {
		[
			kSecClass as String: kSecClassGenericPassword,
			kSecAttrService as String: "com.hooty.app.ios.refresh",
			kSecAttrAccount as String: account,
		]
	}

	func read() throws -> String? {
		var search = query
		search[kSecReturnData as String] = true
		var value: CFTypeRef?
		let status = SecItemCopyMatching(search as CFDictionary, &value)
		if status == errSecItemNotFound { return nil }
		guard status == errSecSuccess else { throw KeychainError(status: status) }
		guard let data = value as? Data, let token = String(data: data, encoding: .utf8), !token.isEmpty
		else { throw KeychainError(status: errSecDecode) }
		return token
	}

	func save(_ token: String) throws {
		let attributes: [String: Any] = [
			kSecValueData as String: Data(token.utf8),
			kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
		]
		let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
		if status == errSecItemNotFound {
			let added = SecItemAdd(query.merging(attributes) { _, new in new } as CFDictionary, nil)
			guard added == errSecSuccess else { throw KeychainError(status: added) }
		} else if status != errSecSuccess {
			throw KeychainError(status: status)
		}
	}

	func clear() throws {
		let status = SecItemDelete(query as CFDictionary)
		guard status == errSecSuccess || status == errSecItemNotFound else { throw KeychainError(status: status) }
	}
}
