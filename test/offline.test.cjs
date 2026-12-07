"use strict";
// Portability/safety tests use a labelled mock RPC, NEVER a real Fiber Node.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const crypto = require("node:crypto");
const { spawn, spawnSync } = require("node:child_process");
const { IMAGE, LABEL, owned, cleanup, plan } = require("../run.cjs");
const { blake2b } = require("../vendor/noble-hashes/blake2b.js");
const root = path.resolve(__dirname, "..");

test("default CLI prints a plan without Docker or network operations", () => {
  const result = spawnSync(process.execPath, [path.join(root, "run.cjs")], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).image, IMAGE);
  assert.equal(plan().signature, null);
});

test("owned-resource guard rejects a foreign label before mutation", () => {
  const calls = [];
  assert.throws(
    () =>
      owned("container", "candidate", { runId: "our-run" }, (args) => {
        calls.push(args);
        return JSON.stringify([
          { Id: "other-id", Config: { Labels: { [LABEL]: "another-run" } } },
        ]);
      }),
    /another owner/,
  );
  assert.deepEqual(calls, [["container", "inspect", "candidate"]]);
});

function fixtureDirectory() {
  const runId = crypto.randomBytes(16).toString("hex");
  const runs = path.join(root, ".runs");
  fs.mkdirSync(runs, { recursive: true });
  const directory = path.join(runs, runId);
  fs.mkdirSync(directory);
  return {
    directory,
    state: {
      runId,
      container: `h01-${runId}`,
      network: `h01-${runId}-net`,
      volume: `h01-${runId}-store`,
      containerId: "owned-container-id",
    },
  };
}

function removeFixture(directory) {
  assert.equal(path.dirname(directory), path.join(root, ".runs"));
  assert.match(path.basename(directory), /^[a-f0-9]{32}$/);
  fs.rmSync(directory, { recursive: true, force: true });
}

test("cleanup refuses a shared network", () => {
  const { directory, state } = fixtureDirectory();
  const calls = [];
  try {
    assert.throws(
      () =>
        cleanup(state, directory, (args) => {
          calls.push(args);
          if (args[0] === "container") return null;
          return JSON.stringify([
            { Labels: { [LABEL]: state.runId }, Containers: { unrelated: {} } },
          ]);
        }),
      /shared network/,
    );
    assert.ok(calls.every((args) => args[1] === "inspect"));
  } finally {
    removeFixture(directory);
  }
});

test("cleanup removes only exact owned resources; no image removal or prune", () => {
  const { directory, state } = fixtureDirectory();
  const calls = [];
  try {
    cleanup(state, directory, (args) => {
      calls.push(args);
      if (args[1] !== "inspect") return "";
      if (args[0] === "container")
        return JSON.stringify([
          {
            Id: state.containerId,
            Config: { Labels: { [LABEL]: state.runId } },
          },
        ]);
      return JSON.stringify([
        { Labels: { [LABEL]: state.runId }, Containers: {} },
      ]);
    });
    assert.deepEqual(
      calls.filter((args) => args[1] !== "inspect"),
      [
        ["container", "stop", "--timeout", "10", state.containerId],
        ["container", "rm", state.containerId],
        ["network", "rm", state.network],
        ["volume", "rm", state.volume],
      ],
    );
  } finally {
    removeFixture(directory);
  }
});

for (const selected of ["loss", "delayed"]) {
  test(`adapted ${selected} client/proxy lifecycle against MOCK RPC only`, async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "h01-offline-"));
    const records = new Map();
    let creates = 0;
    const server = http.createServer(async (request, response) => {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw);
      const input = body.params[0];
      let result;
      let error;
      if (body.method === "new_invoice") {
        creates++;
        const hash =
          "0x" +
          Buffer.from(
            blake2b(Buffer.from(input.payment_preimage.slice(2), "hex"), {
              dkLen: 32,
              personalization: Buffer.from("ckb-default-hash"),
            }),
          ).toString("hex");
        result = {
          invoice_address: `mock-unsigned-${hash}`,
          invoice: {
            amount: input.amount,
            currency: input.currency,
            signature: null,
            data: {
              payment_hash: hash,
              attrs: [
                { description: input.description },
                { expiry_time: input.expiry },
              ],
            },
          },
        };
        records.set(hash, { ...result, status: "Open" });
      } else {
        result = records.get(input.payment_hash);
        if (!result) error = { code: -32000, message: "invoice not found" };
      }
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          ...(error ? { error } : { result }),
        }),
      );
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const output = await new Promise((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [path.join(root, "scripts/experiments.cjs")],
          {
            env: {
              ...process.env,
              H01_OUTPUT: directory,
              H01_ENDPOINT: `http://127.0.0.1:${server.address().port}`,
              H01_CASE: selected,
              H01_OFFLINE_MOCK: "1",
              H01_CONTAINER: "",
              H01_CONTAINER_ID: "",
              H01_RUN_ID: "",
            },
            windowsHide: true,
            timeout: 20_000,
          },
        );
        let stdout = "",
          stderr = "";
        child.stdout.on("data", (chunk) => (stdout += chunk));
        child.stderr.on("data", (chunk) => (stderr += chunk));
        child.on("error", reject);
        child.on("close", (code) =>
          code === 0 ? resolve(stdout) : reject(new Error(stderr)),
        );
      });
      assert.match(output, /COMPLETED/);
      const summary = JSON.parse(
        fs.readFileSync(path.join(directory, "results.json"), "utf8"),
      );
      const result =
        summary.experiments[selected === "loss" ? "C" : "C_delayed"];
      assert.equal(
        summary.executionEnvironment,
        "OFFLINE MOCK RPC, not Fiber Node",
      );
      assert.equal(result.proxyNewInvoiceForwardCount, 1);
      assert.equal(creates, 1);
      assert.equal(summary.creationInvocations, 1);
      assert.equal(
        result.callerError,
        selected === "loss" ? "ECONNRESET" : "DIAGNOSTIC_TIMEOUT",
      );
      if (selected === "delayed")
        assert.equal(result.earlyObservation, "invoice not found");
      assert.equal(
        fs.existsSync(
          path.join(directory, "disposable-preimages.private.json"),
        ),
        false,
      );
      const trace = fs.readFileSync(
        path.join(directory, "rpc-trace.jsonl"),
        "utf8",
      );
      assert.ok(!/"payment_preimage":"0x[a-f0-9]{64}"/.test(trace));
      assert.ok(!/"event":"docker"/.test(trace));
    } finally {
      await new Promise((resolve) => server.close(resolve));
      assert.equal(path.dirname(directory), os.tmpdir());
      assert.ok(path.basename(directory).startsWith("h01-offline-"));
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}
