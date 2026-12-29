#!/bin/bash
# 使用仓库的 Hooty 图标生成 MSIX 和窗口所需的尺寸。正式版用圆角，开发版用方角。
# 在 macOS 执行，生成的资源也随源码提供给 Windows 构建机。
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
BRAND=$HERE/../../../branding
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
# shellcheck source=variant.sh
. "$HERE/variant.sh"

windows_logos() {
	local name=$1 source=$2 logos icon out size scale
	logos=$(variant_value LOGOS "$name")
	icon=$(variant_value ICON "$name")
	[[ $logos =~ ^Assets/[A-Za-z0-9_-]+$ && $icon =~ ^[A-Za-z0-9_-]+\.ico$ ]]
	out=$HERE/$logos
	mkdir -p "$out"
	# 独立 PNG 用于开始菜单、任务栏和应用列表。同一尺寸的亮色和暗色版本共用原图。
	for size in 16 20 24 30 32 36 40 44 48 50 60 64 72 80 88 96 100 150 176 200 256 300 600; do
		sips -z "$size" "$size" "$source" --out "$WORK/$size.png" >/dev/null
	done
	for scale in 100 200 400; do
		cp "$WORK/$((44 * scale / 100)).png" "$out/Square44x44Logo.scale-$scale.png"
		cp "$WORK/$((150 * scale / 100)).png" "$out/Square150x150Logo.scale-$scale.png"
		cp "$WORK/$((50 * scale / 100)).png" "$out/StoreLogo.scale-$scale.png"
	done
	for size in 16 20 24 30 32 36 40 48 60 64 72 80 96 256; do
		for suffix in '' _altform-unplated _altform-lightunplated; do
			cp "$WORK/$size.png" "$out/Square44x44Logo.targetsize-$size$suffix.png"
		done
	done
	# ICO 目录的宽高字节用 0 表示 256。各尺寸直接封装 PNG，无需额外图像依赖。
	node - "$WORK" "$HERE/../Pi/Assets/$icon" <<'NODE'
const fs = require("node:fs");
const sizes = [256, 64, 48, 40, 32, 24, 20, 16];
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
const images = sizes.map((size, i) => {
	const png = fs.readFileSync(process.argv[2] + "/" + size + ".png");
	const at = 6 + i * 16;
	header[at] = header[at + 1] = size % 256;
	header.writeUInt16LE(1, at + 4);
	header.writeUInt16LE(32, at + 6);
	header.writeUInt32LE(png.length, at + 8);
	header.writeUInt32LE(offset, at + 12);
	offset += png.length;
	return png;
});
fs.writeFileSync(process.argv[3], Buffer.concat([header, ...images]));
NODE
}

windows_logos public "$BRAND/Hooty-App.png"
windows_logos dev "$BRAND/Hooty-App-Square.png"
