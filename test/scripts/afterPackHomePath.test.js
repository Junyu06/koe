const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { stripHomePathFromMacBinaries } = require("../../scripts/afterPack");

const skip = process.platform !== "darwin" && "needs the macOS toolchain";

function makeBuildDir(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "afterpack-home-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "Resources", "bin"), { recursive: true });
  return dir;
}

function compile(dir, name, source) {
  const sourceFile = path.join(dir, `${name}.c`);
  const objectFile = path.join(dir, `${name}.o`);
  const binary = path.join(dir, "Resources", "bin", name);
  fs.writeFileSync(sourceFile, source);
  execFileSync("xcrun", ["clang", "-g", "-c", sourceFile, "-o", objectFile]);
  execFileSync("xcrun", ["clang", objectFile, "-o", binary]);
  return binary;
}

test("strips the debug map that names object files under the home path", { skip }, (t) => {
  const dir = makeBuildDir(t);
  const binary = compile(dir, "helper", "int main(void) { return 0; }\n");
  assert.ok(fs.readFileSync(binary).includes(Buffer.from(dir)));

  const stripped = stripHomePathFromMacBinaries(path.join(dir, "Resources"), dir);

  assert.deepEqual(stripped, [binary]);
  assert.ok(!fs.readFileSync(binary).includes(Buffer.from(dir)));
  assert.equal(execFileSync(binary).length, 0);
});

test("leaves binaries without the home path untouched", { skip }, (t) => {
  const dir = makeBuildDir(t);
  const binary = compile(dir, "helper", "int main(void) { return 0; }\n");
  const before = fs.readFileSync(binary);

  const stripped = stripHomePathFromMacBinaries(path.join(dir, "Resources"), "/nonexistent-home");

  assert.deepEqual(stripped, []);
  assert.ok(fs.readFileSync(binary).equals(before));
});

test("fails when the home path is in the binary's own strings", { skip }, (t) => {
  const dir = makeBuildDir(t);
  compile(
    dir,
    "helper",
    `#include <stdio.h>\nint main(void) { puts("${dir}/config"); return 0; }\n`
  );

  assert.throws(
    () => stripHomePathFromMacBinaries(path.join(dir, "Resources"), dir),
    /still contain the build machine's home path after strip -S: bin\/helper/
  );
});
