"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const manifest = JSON.parse(
  fs.readFileSync(path.join(__dirname, "SHA256SUMS.json"), "utf8"),
);
for (const [name, expected] of Object.entries(manifest)) {
  assert.ok(
    !name.includes("\\") &&
      !name.startsWith("/") &&
      !name.split("/").includes(".."),
  );
  const file = path.join(__dirname, name);
  assert.equal(fs.lstatSync(file).isSymbolicLink(), false);
  const actual = crypto
    .createHash("sha256")
    .update(fs.readFileSync(file))
    .digest("hex");
  assert.equal(actual, expected, name);
}
console.log(
  `PASS: ${Object.keys(manifest).length} packaged file hashes match. This is file integrity, not a new Fiber test.`,
);
