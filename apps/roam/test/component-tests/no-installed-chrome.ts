// Used only by the no-browser child in component-runner.test.ts. Simulate an empty Applications folder.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const original = fs.accessSync;
fs.accessSync = (path, mode) => {
	if (String(path).startsWith("/Applications/") && mode === fs.constants.X_OK) throw new Error("No installed browser");
	return original(path, mode);
};
syncBuiltinESMExports();
