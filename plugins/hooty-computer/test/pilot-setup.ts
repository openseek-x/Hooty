import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { plugin } from "./setup.ts";

export function installPilot(dir: string, mode: "rehearsal" | "ax" | "apps") {
	const root = realpathSync(join(plugin, ".artifacts"));
	const app = realpathSync(
		readFileSync(
			join(
				root,
				mode === "apps"
					? "current-apps.path"
					: process.env.HOOTY_COMPUTER_VISION === "1"
						? "current-vision.path"
						: process.env.HOOTY_COMPUTER_INTERACTION === "1"
							? "current-interaction.path"
							: process.env.HOOTY_COMPUTER_TREE === "1"
								? "current-tree.path"
								: "current-pilot.path",
			),
			"utf8",
		).trim(),
	);
	if (
		!app.startsWith(root + "/") ||
		!(
			mode === "apps"
				? /^apps\.[a-zA-Z0-9]+\/Hooty App Pilot\.app$/
				: /^pilot\.[a-zA-Z0-9]+\/Hooty Computer Pilot\.app$/
		).test(app.slice(root.length + 1))
	)
		throw new Error("Invalid pilot location");
	execFileSync("/usr/bin/codesign", ["--verify", "--strict", "--deep", app]);
	symlinkSync(app, join(dir, `pilot-${mode}.app`), "dir");
	return app;
}
