import { type ChildProcess, spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { ProfileChannel } from "./cdp.ts";
import { embeddedVersion } from "./embedded.ts";
import { ENGINE } from "./engine.ts";

// Do not inherit provider credentials, Node preload flags or Hooty control variables in a website's environment.
function childEnvironment(headless: boolean) {
	const env: NodeJS.ProcessEnv = { CHROME_HEADLESS: headless ? "1" : "0" };
	for (const key of [
		"HOME",
		"USER",
		"LOGNAME",
		"SHELL",
		"PATH",
		"TMPDIR",
		"TEMP",
		"TMP",
		"LANG",
		"LC_ALL",
		"TZ",
		"DISPLAY",
		"WAYLAND_DISPLAY",
		"XAUTHORITY",
		"XDG_RUNTIME_DIR",
		"DBUS_SESSION_BUS_ADDRESS",
		"SystemRoot",
		"WINDIR",
		"USERPROFILE",
		"LOCALAPPDATA",
		"APPDATA",
		"ProgramFiles",
		"ProgramFiles(x86)",
	]) {
		if (process.env[key]) env[key] = process.env[key];
	}
	return env;
}

export async function supervise(
	executable: string,
	args: string[],
	headless: boolean,
	downloads: string,
	userDataDir: string,
	closed: () => void,
) {
	const child = spawn(
		process.execPath,
		["--input-type=commonjs", "-e", ENGINE],
		{
			stdio: ["ignore", "ignore", "ignore", "ipc"],
			serialization: "advanced",
			windowsHide: true,
			env: childEnvironment(headless),
		},
	);
	// With only IPC, waiting for stdio 'close' can leave a task SOCKS listener alive after disconnect.
	child.once("exit", closed);
	const channel = new ProfileChannel(child);
	try {
		const version = await new Promise<string>((resolve, reject) => {
			const fail = () => {
				clearTimeout(timer);
				reject(
					new Error("browser: engine startup or protocol negotiation failed"),
				);
			};
			const timer = setTimeout(fail, 24000);
			child.once("exit", fail);
			child.once("error", fail);
			child.once(
				"message",
				(hello: {
					hello?: number;
					version?: string;
					capabilities?: string[];
				}) => {
					if (
						hello?.hello !== 1 ||
						!hello.version ||
						(embeddedVersion !== undefined &&
							hello.version !== `HeadlessChrome/${embeddedVersion}` &&
							hello.version !== `Chrome/${embeddedVersion}`) ||
						!["jpeg", "text", "input", "files", "videoSink"].every((cap) =>
							hello.capabilities?.includes(cap),
						)
					)
						return fail();
					clearTimeout(timer);
					child.off("exit", fail);
					child.off("error", fail);
					resolve(hello.version);
				},
			);
			child.send(
				{
					protocol: 1,
					executable,
					args,
					downloads,
					uploads: join(dirname(userDataDir), "uploads"),
				},
				(error) => {
					if (error) fail();
				},
			);
		});
		return { process: child, cdp: channel, version };
	} catch (error) {
		channel.close();
		await stopChromium(child);
		throw error;
	}
}

/** Never delete a profile until the supervisor reports the browser is gone. */
export async function stopChromium(child: ChildProcess) {
	if (child.exitCode !== null || child.signalCode !== null || !child.pid)
		return;
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(
			() => reject(new Error("browser: stop timed out; retaining profile")),
			5000,
		);
		child.once("exit", () => {
			clearTimeout(timer);
			resolve();
		});
		if (child.connected) child.disconnect();
	});
}
