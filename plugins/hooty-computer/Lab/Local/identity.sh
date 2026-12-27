#!/bin/bash
# 本机开发版的固定签名身份。证书不变，macOS 就把重新构建的宿主当作同一个程序，不必每次重新授权。
# 只用于本机开发：它不是 Developer ID，不能用来分发，发行版的信任策略也不接受它。
#
#   identity.sh create   首次创建；已存在时只核对，不覆盖
#   identity.sh show     输出 `<证书 SHA-1> <钥匙串路径>`
#   identity.sh sign <codesign 参数…>   解锁专用钥匙串后签名
set -euo pipefail
unset CDPATH
umask 077
fail() {
	echo "identity: $*" >&2
	exit 1
}
[ "$(id -u)" != 0 ] || fail "不要用 root 运行"
# 放在仓库外：换工作区或清理构建目录都不会丢失身份。
store="$HOME/Library/Application Support/Hooty Local Signing"
keychain="$store/signing.keychain-db"
secret="$store/keychain-password"
common_name="Hooty Local Development"

verify_store() {
	[ -d "$store" ] && [ ! -L "$store" ] && [ "$(stat -f '%u %Lp' "$store")" = "$(id -u) 700" ] ||
		fail "签名目录不存在或权限不对，先运行 identity.sh create"
	for file in "$keychain" "$secret"; do
		[ -f "$file" ] && [ ! -L "$file" ] && [ "$(stat -f '%u %Lp' "$file")" = "$(id -u) 600" ] ||
			fail "签名文件缺失或权限不对：$file"
	done
}
unlock() { security unlock-keychain -p "$(cat "$secret")" "$keychain"; }
fingerprint() {
	local found
	found="$(security find-identity -p codesigning "$keychain" |
		sed -n "s/^ *[0-9]*) \([0-9A-F]\{40\}\) \"$common_name\".*/\1/p" | sort -u)"
	[[ "$found" =~ ^[0-9A-F]{40}$ ]] || fail "专用钥匙串里应当恰好有一个签名身份"
	echo "$found"
}

case "${1:-}" in
create)
	[ $# = 1 ] || fail "create 不接受其他参数"
	if [ -e "$store" ] || [ -L "$store" ]; then
		verify_store
		echo "已存在：$(fingerprint)"
		exit 0
	fi
	mkdir -p "$(dirname "$store")"
	work="$(mktemp -d "$(dirname "$store")/.hooty-signing.XXXXXX")"
	# 中途失败时只清理本次新建的临时目录，私钥不会留在磁盘上。
	trap 'security delete-keychain "$work/signing.keychain-db" 2>/dev/null || true; rm -rf -- "$work"' EXIT
	/usr/bin/openssl rand -hex 32 >"$work/keychain-password"
	cat >"$work/request.cnf" <<-EOF
		[req]
		distinguished_name = name
		x509_extensions = usage
		prompt = no
		[name]
		CN = $common_name
		[usage]
		basicConstraints = critical,CA:false
		keyUsage = critical,digitalSignature
		extendedKeyUsage = critical,codeSigning
	EOF
	/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -config "$work/request.cnf" \
		-keyout "$work/key.pem" -out "$work/cert.pem" 2>/dev/null
	/usr/bin/openssl pkcs12 -export -inkey "$work/key.pem" -in "$work/cert.pem" -name "$common_name" \
		-out "$work/identity.p12" -passout "file:$work/keychain-password"
	password="$(cat "$work/keychain-password")"
	security create-keychain -p "$password" "$work/signing.keychain-db"
	security unlock-keychain -p "$password" "$work/signing.keychain-db"
	security import "$work/identity.p12" -k "$work/signing.keychain-db" -P "$password" -T /usr/bin/codesign >/dev/null
	# 只允许 Apple 自带的签名工具使用私钥，避免每次弹出钥匙串询问。
	security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$work/signing.keychain-db" >/dev/null 2>&1
	security lock-keychain "$work/signing.keychain-db"
	mkdir "$store"
	mv "$work/signing.keychain-db" "$keychain"
	mv "$work/keychain-password" "$secret"
	chmod 600 "$keychain" "$secret"
	verify_store
	echo "已创建：$(fingerprint)"
	;;
show)
	[ $# = 1 ] || fail "show 不接受其他参数"
	verify_store
	echo "$(fingerprint) $keychain"
	;;
sign)
	shift
	[ $# -gt 0 ] || fail "缺少 codesign 参数"
	verify_store
	unlock
	trap 'security lock-keychain "$keychain"' EXIT
	/usr/bin/codesign --force --sign "$(fingerprint)" --keychain "$keychain" --options runtime --timestamp=none "$@"
	;;
*) fail "用法：identity.sh create|show|sign <codesign 参数…>" ;;
esac
