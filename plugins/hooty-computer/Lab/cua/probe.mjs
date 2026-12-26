// Development only. The manifest contains no application, observation or input capability.
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

assert.equal(process.platform + '-' + process.arch, 'darwin-arm64');
const native = new URL('./node_modules/@trycua/cua-driver-darwin-arm64/', import.meta.url);
assert.equal(JSON.parse(readFileSync(new URL('package.json', native))).version, '0.86.0');
for (const file of ['libcua_driver_sdk.dylib', 'cua_driver_node_runtime.node']) {
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', '-R=anchor apple generic and certificate leaf[subject.OU] = "YCK386LBJ7"', fileURLToPath(new URL(file, native))]);
}
const sdk = await import('@trycua/cua-driver');
assert.ok(sdk.defaultCursorMotionParams()); // real native call, no access to UI
const bounded = sdk.SessionPermissionMode.Bounded;
const options = path => sdk.ConfiguredDriverOptions.new({authorization: sdk.RuntimeAuthorizationOptions.new({
  allowedModes: [bounded], compatibilityMode: bounded, compatibilityCapabilityManifestPath: path,
  unrestrictedAcknowledged: false, maxSessionTtlSeconds: 120n, maxIdleTtlSeconds: 60n,
})});
assert.throws(() => sdk.CuaDriver.createConfigured(options(undefined)), 'missing manifest must fail');
const driver = sdk.CuaDriver.createConfigured(options(fileURLToPath(new URL('./lifecycle.yaml', import.meta.url))));
try {
  const session = 'hooty-lab';
  const start = await driver.startSession(sdk.StartSessionInput.new({session}));
  assert.equal(start.active, true);
  const end = await driver.endSession(sdk.EndSessionInput.new({session}));
  assert.equal(end.active, false);
} finally {
  await driver.shutdown();
}
console.log('Cua 0.86.0: signatures, native ABI, bounded-only startup, session open/close OK');
