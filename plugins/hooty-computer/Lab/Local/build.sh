#!/bin/bash
# 从当前工作区构建并签名「Hooty Local」，只供本机使用。它有独立的名称和 bundle ID，但与日常 Hooty 共用 default 实例的模型、会话和设置，两者不要同时运行。
# 发行版源码和信任策略不变：本机策略只写进 .artifacts/local 里的副本，由 HOOTY_LOCAL_DEV 编译。
# 再次运行会复用没有变化的运行时，只重新编译改动的部分。
set -eo pipefail
cd "$(dirname "$0")/../.."
plugin="$PWD"
source ../../scripts/env.sh
set -u
umask 022
[ $# = 0 ] || { echo "用法：./plugin.sh local-build" >&2; exit 2; }
[ ! -L .artifacts ] || exit 2
identity="$plugin/Lab/Local/identity.sh"
"$identity" create >&2
certificate="$("$identity" show | cut -d' ' -f1)"
[[ "$certificate" =~ ^[0-9A-F]{40}$ ]] || exit 1

work="$plugin/.artifacts/local"
stage="$work/source"
mkdir -p "$stage"
cd "$ROOT"
git ls-files -z --cached --others --exclude-standard -- apps/roam apps/roam-mac plugins/hooty-{browser,computer,ui} \
	scripts/fix-deps.mjs package.json package-lock.json tsconfig.base.json |
	perl -0 -ne 'chomp; print "$_\0" if -e $_' >"$work/files"
# 只清理副本里已从工作区消失的源文件；构建产物都在 build、dd-* 和 .artifacts 下，不在比对范围内。
rsync -a --checksum --from0 --files-from="$work/files" ./ "$stage/"
(cd "$stage" && find apps/roam-mac/PiKit/Sources apps/roam-mac/App plugins/hooty-computer/{Sources,host} -type f -print0) |
	perl -0 -e 'open F, "<", shift; my %k = map { chomp; $_ => 1 } <F>; while (<STDIN>) { chomp; print "$_\0" unless $k{$_} }' "$work/files" |
	(cd "$stage" && xargs -0 rm -f --)
for modules in node_modules apps/roam/node_modules; do
	[ -e "$stage/$modules" ] || cp -cR "$ROOT/$modules" "$stage/$modules"
done

mac="$stage/apps/roam-mac"
python3 -B - "$stage" "$certificate" "$identity" <<'PY'
import pathlib, shlex, sys
stage, certificate, identity = pathlib.Path(sys.argv[1]), sys.argv[2], sys.argv[3]
mac, plugin = stage / "apps/roam-mac", stage / "plugins/hooty-computer"
local = plugin / "Lab/Local"
def replace(path, old, new):
    text = path.read_text()
    if text.count(old) != 1:
        raise SystemExit(f"构建输入已变化，请更新 build.sh：{path.name}")
    path.write_text(text.replace(old, new))
config = mac / "Config/App.xcconfig"
replace(config, "PI_PRODUCT_NAME_dev = Hooty Dev", "PI_PRODUCT_NAME_dev = Hooty Local")
replace(config, "PI_BUNDLE_ID_dev = com.hooty.app.dev", "PI_BUNDLE_ID_dev = com.hooty.app.local")
kit = mac / "PiKit"
replace(kit / "Package.swift", "let swiftSettings: [SwiftSetting] = [", 'let swiftSettings: [SwiftSetting] = [\n\t.define("HOOTY_LOCAL_DEV"),')
# 自签名证书没有 Team ID，硬化运行时不会加载另行签名的更新框架；本机版也不需要更新源。
replace(kit / "Package.swift", 'dependencies: [.product(name: "Sparkle", package: "Sparkle")],', "dependencies: [],")
(kit / "Sources/Installation/Updater.swift").write_bytes((plugin / "Lab/Preview/NoUpdater.swift").read_bytes())
replace(plugin / "Package.swift", '.executableTarget(name: "ComputerBridge", dependencies: ["ComputerCore"])',
        '.executableTarget(name: "ComputerBridge", dependencies: ["ComputerCore"], swiftSettings: [.define("HOOTY_LOCAL_DEV")])')
for folder in (kit / "Sources/Pi", plugin / "Sources/ComputerBridge"):
    (folder / "LocalPin.swift").write_text(f'enum LocalPin {{ static let certificate = "{certificate}" }}\n')
(kit / "Sources/Pi/LocalAccept.swift").write_bytes((local / "LocalAccept.swift").read_bytes())
app = mac / "App/PiApp.swift"
text = app.read_text()
if text.count("PreviewSession.prepare()") != 1 or text.count("#if HOOTY_LOCAL_PREVIEW") != 1:
    raise SystemExit("构建输入已变化，请更新 build.sh：PiApp.swift")
app.write_text(text.replace("PreviewSession.prepare()", "LocalAccept.prepare()").replace("#if HOOTY_LOCAL_PREVIEW", "#if true"))
sign = mac / "scripts/sign-app.sh"
replace(sign, 'sign=(scripts/bounded 300 codesign --force --sign "$identity")',
        f'[[ "$identity" == - && "$bundle_id" == com.hooty.app.local ]] || exit 1\nsign=(scripts/bounded 300 {shlex.quote(identity)} sign)')
replace(sign, '''grep -v -e '^#' -e '^$' scripts/pins/sparkle-code.txt >"$work/sparkle"''',
        '[[ ! -e "$sparkle" && ! -L "$sparkle" ]] || exit 1\n: >"$work/sparkle"')
text = (local / "identity.ts").read_text()
assert text.count("@LOCAL_CERTIFICATE@") == 1
(plugin / "host/identity.ts").write_text(text.replace("@LOCAL_CERTIFICATE@", certificate))
PY

export PI_VARIANT=dev DEVELOPMENT_TEAM='' CODE_SIGN_IDENTITY='' HOOTY_COMPUTER_PROFILE='' PI_FEED_URL='' PI_SPARKLE_PUBLIC_KEY=''
unset HOOTY_BROWSER_QA
cd "$mac"
head="$(git rev-parse HEAD)"
key="$head $(cd "$stage" && find apps/roam package.json package-lock.json scripts apps/roam-mac/scripts \
	-name node_modules -prune -o -path apps/roam/dist -prune -o -type f -print0 | LC_ALL=C sort -z | xargs -0 shasum -a 256 | shasum -a 256 | cut -c1-64)"
# 原生宿主和运行时互不依赖，同时构建。
swift build -c release --product ComputerBridge --jobs 4 --arch arm64 --package-path "$stage/plugins/hooty-computer" \
	--scratch-path "$stage/plugins/hooty-computer/.artifacts/packaging/build" >"$work/helper.log" 2>&1 &
helper=$!
if [ ! -d build/runtime ] || [ "$(cat "$work/runtime.key" 2>/dev/null)" != "$key" ]; then
	rm -f "$work/runtime.key"
	pieces="$(mktemp -d /private/tmp/hooty-local-pieces.XXXXXX)"
	trap 'rm -rf -- "$pieces"' EXIT
	node scripts/pieces-hooty.ts --out "$pieces/out" >"$work/pieces.log" 2>&1 || { tail -30 "$work/pieces.log" >&2; exit 1; }
	./scripts/payload.sh "$pieces/out" >&2
	printf '%s' "$key" >"$work/runtime.key"
fi
wait "$helper" || { tail -30 "$work/helper.log" >&2; exit 1; }
# 插件改动最频繁，每次都从副本重新放入，不必重建整个运行时。
roam="build/runtime/pi-roam/node_modules/@earendil-works/pi-roam"
rm -rf "$roam"/plugins/hooty-{ui,browser,computer}
node --input-type=module - "$stage" "$mac/$roam" <<'JS'
const { bundleHootyPlugins } = await import(`${process.argv[2]}/apps/roam-mac/scripts/hooty-plugins.ts`);
const { CHROMIUM_VERSION } = await import(`${process.argv[2]}/apps/roam-mac/scripts/pins/chromium.ts`);
await bundleHootyPlugins(process.argv[2], process.argv[3], CHROMIUM_VERSION);
JS
install -m 644 "$stage/plugins/hooty-computer/Lab/Local/accept.mjs" "$roam/accept.mjs"

./scripts/build-app.sh >"$work/app.log" 2>&1 || { tail -40 "$work/app.log" >&2; exit 1; }
mkdir -p "build/Hooty Local.app/Contents/Frameworks"
./scripts/sign-app.sh "build/Hooty Local.app" >"$work/sign.log" 2>&1 || { tail -30 "$work/sign.log" >&2; exit 1; }
# 正在运行时不替换：换掉文件会让运行中的程序和签名对不上。
target="$work/Hooty Local.app"
if pgrep -qf "$target/Contents/MacOS/"; then
	echo "Hooty Local 正在运行，请先退出再构建。新构建留在 $mac/build" >&2
	exit 1
fi
rm -rf "$target"
ditto "build/Hooty Local.app" "$target"
codesign --verify --deep --strict "$target"
echo "$target"
