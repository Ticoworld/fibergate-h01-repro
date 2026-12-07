"use strict";
// Diagnostic resource owner. Does not import or modify FiberGate.
const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");

const IMAGE =
  "nervos/fiber@sha256:be56111fffeb520b17f7d0e745bde290c17e502245a5416cdca76f5f779d1c32";
const REVISION = "002cda52bab101526093195f24546582d0758f00";
const LABEL = "org.fibergate.h01.repro";
const CASES = [
  "delayed",
  "loss",
  "restart",
  "duplicate",
  "matching",
  "terms",
  "all",
];

function docker(args, allowMissing = false) {
  const result = cp.spawnSync("docker", args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 45_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    if (
      allowMissing &&
      /(?:no such (?:container|network|volume|object)|(?:container|network|volume) .+ not found)/i.test(
        result.stderr,
      )
    )
      return null;
    throw new Error(`docker ${args[0]} failed: ${result.stderr.trim()}`);
  }
  return result.stdout.trim();
}

function checkState(state, directory) {
  assert.match(state.runId, /^[a-f0-9]{32}$/);
  assert.equal(path.basename(directory), state.runId);
  assert.equal(
    fs.realpathSync(path.dirname(directory)),
    fs.realpathSync(path.join(__dirname, ".runs")),
  );
  assert.equal(state.container, `h01-${state.runId}`);
  assert.equal(state.network, `${state.container}-net`);
  assert.equal(state.volume, `${state.container}-store`);
}

function owned(kind, name, state, execute = docker) {
  const output = execute([kind, "inspect", name], true);
  if (output === null) return null;
  const object = JSON.parse(output)[0];
  const labels = kind === "container" ? object.Config.Labels : object.Labels;
  assert.equal(
    labels?.[LABEL],
    state.runId,
    `Refuse ${kind} with another owner`,
  );
  if (kind === "container" && state.containerId)
    assert.equal(object.Id, state.containerId);
  return object;
}

function cleanup(state, directory, execute = docker) {
  checkState(state, directory);
  const container = owned("container", state.container, state, execute);
  if (container) {
    execute(["container", "stop", "--timeout", "10", container.Id]);
    execute(["container", "rm", container.Id]);
  }
  const network = owned("network", state.network, state, execute);
  if (network) {
    assert.equal(
      Object.keys(network.Containers ?? {}).length,
      0,
      "Refuse shared network cleanup",
    );
    execute(["network", "rm", state.network]);
  }
  if (owned("volume", state.volume, state, execute))
    execute(["volume", "rm", state.volume]);
  // Delete only this run's diagnostic plaintext preimage file, never a directory.
  const privateFile = path.join(directory, "disposable-preimages.private.json");
  if (fs.existsSync(privateFile)) {
    assert.equal(fs.lstatSync(privateFile).isSymbolicLink(), false);
    fs.unlinkSync(privateFile);
  }
  fs.writeFileSync(
    path.join(directory, "cleanup.json"),
    JSON.stringify(
      {
        ownedContainerNetworkAndVolumeRemoved: true,
        imageRemoved: false,
      },
      null,
      2,
    ) + "\n",
  );
}

function assertLocalDocker() {
  const endpoint =
    process.env.DOCKER_HOST ||
    JSON.parse(
      docker([
        "context",
        "inspect",
        "--format",
        "{{json .Endpoints.docker.Host}}",
      ]),
    );
  assert.ok(
    endpoint.startsWith("unix://") ||
      endpoint.startsWith("npipe://") ||
      /^tcp:\/\/(127\.0\.0\.1|localhost):[0-9]+$/.test(endpoint),
    "Use a local Docker context; remote Docker endpoints are not supported",
  );
}

async function ready(endpoint) {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "get_invoice",
          params: [{ payment_hash: "0x" + "00".repeat(32) }],
        }),
        signal: AbortSignal.timeout(1000),
      });
      const body = await response.json();
      if (body.error?.message === "invoice not found") return;
    } catch {
      /* Only readiness reads are retried; no creation is sent here. */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("Fresh invoice-only node did not become ready");
}

async function run(selection) {
  assert.ok(CASES.includes(selection));
  assertLocalDocker();
  const image = JSON.parse(docker(["image", "inspect", IMAGE]))[0];
  assert.equal(image.Os, "linux");
  assert.equal(image.Architecture, "amd64");
  assert.equal(
    image.Config.Labels["org.opencontainers.image.revision"],
    REVISION,
  );
  const runs = path.join(__dirname, ".runs");
  if (fs.existsSync(runs))
    assert.equal(fs.lstatSync(runs).isSymbolicLink(), false);
  fs.mkdirSync(runs, { recursive: true });
  const runId = crypto.randomBytes(16).toString("hex");
  const directory = path.join(runs, runId);
  fs.mkdirSync(directory);
  const state = {
    runId,
    container: `h01-${runId}`,
    network: `h01-${runId}-net`,
    volume: `h01-${runId}-store`,
    containerId: null,
  };
  const stateFile = path.join(directory, "state.json");
  const save = () =>
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n");
  save();
  let failed;
  try {
    // Names are random; labels and identity are rechecked before destructive operations.
    for (const [kind, name] of [
      ["container", state.container],
      ["network", state.network],
      ["volume", state.volume],
    ]) {
      assert.equal(
        docker([kind, "inspect", name], true),
        null,
        "Refuse existing resource name",
      );
    }
    docker([
      "network",
      "create",
      "--driver",
      "bridge",
      "--label",
      `${LABEL}=${runId}`,
      state.network,
    ]);
    const network = owned("network", state.network, state);
    const gateway = network.IPAM.Config.find((config) =>
      /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/.test(config.Gateway ?? ""),
    )?.Gateway;
    assert.ok(gateway, "This harness requires a fresh IPv4 bridge");
    const ip = gateway.replace(/\d+$/, "2");
    const config = path.join(directory, "config.yml");
    fs.writeFileSync(
      config,
      `services:\n  - rpc\nfiber:\n  chain: testnet\nrpc:\n  listening_addr: "${ip}:8227"\n  enabled_modules:\n    - invoice\n`,
    );
    docker(["volume", "create", "--label", `${LABEL}=${runId}`, state.volume]);
    state.containerId = docker([
      "run",
      "-d",
      "--platform",
      "linux/amd64",
      "--name",
      state.container,
      "--label",
      `${LABEL}=${runId}`,
      "--network",
      state.network,
      "--ip",
      ip,
      "--publish",
      "127.0.0.1::8227",
      "--cpus",
      "2",
      "--memory",
      "512m",
      "--pids-limit",
      "128",
      "--mount",
      `type=volume,source=${state.volume},target=/fiber`,
      "--mount",
      `type=bind,source=${config},target=/h01-config.yml,readonly`,
      "--env",
      "RUST_LOG=info",
      "--entrypoint",
      "/usr/local/bin/fnn",
      IMAGE,
      "-d",
      "/fiber",
      "-c",
      "/h01-config.yml",
    ]);
    save();
    const container = owned("container", state.container, state);
    const port = container.NetworkSettings.Ports["8227/tcp"];
    assert.equal(port.length, 1);
    assert.equal(port[0].HostIp, "127.0.0.1");
    const endpoint = `http://127.0.0.1:${port[0].HostPort}`;
    await ready(endpoint);
    const version = docker(["exec", state.container, "fnn", "--version"]);
    assert.match(version, /0\.9\.0-rc6/);
    fs.writeFileSync(
      path.join(directory, "environment.json"),
      JSON.stringify(
        {
          label: "NEW RUN, not original 2026-10-16 evidence",
          image: IMAGE,
          revision: REVISION,
          platform: "linux/amd64",
          version,
          selection,
          unsignedInvoiceOnly: true,
          endpoint,
          cpus: 2,
          memory: "512m",
          pids: 128,
        },
        null,
        2,
      ) + "\n",
    );
    const env = {
      ...process.env,
      H01_RUN_ID: runId,
      H01_CONTAINER: state.container,
      H01_CONTAINER_ID: state.containerId,
      H01_ENDPOINT: endpoint,
      H01_OUTPUT: directory,
      H01_CASE: selection,
      H01_OFFLINE_MOCK: "0",
    };
    const scripts =
      selection === "terms"
        ? ["terms-discriminator.cjs"]
        : selection === "all"
          ? ["experiments.cjs", "terms-discriminator.cjs"]
          : ["experiments.cjs"];
    for (const script of scripts) {
      const current = owned("container", state.container, state);
      const mapping = current.NetworkSettings.Ports["8227/tcp"];
      assert.equal(mapping.length, 1);
      assert.equal(mapping[0].HostIp, "127.0.0.1");
      env.H01_ENDPOINT = `http://127.0.0.1:${mapping[0].HostPort}`;
      const result = cp.spawnSync(
        process.execPath,
        [path.join(__dirname, "scripts", script)],
        {
          env,
          encoding: "utf8",
          timeout: 180_000,
          windowsHide: true,
        },
      );
      fs.writeFileSync(
        path.join(directory, `${script}.stdout.txt`),
        result.stdout ?? "",
      );
      fs.writeFileSync(
        path.join(directory, `${script}.stderr.txt`),
        result.stderr ?? "",
      );
      if (result.error || result.status !== 0)
        throw new Error(`${script} failed; inspect this run's local output`);
      process.stdout.write(result.stdout);
    }
  } catch (error) {
    failed = error;
  } finally {
    console.log(
      `Local result directory: ${path.relative(process.cwd(), directory)}`,
    );
    try {
      cleanup(state, directory);
    } catch (error) {
      console.error(`Cleanup refused or failed: ${error.message}`);
      console.error(
        "Review the labelled resources and use: node run.cjs cleanup <this-run-state.json>",
      );
      failed ??= error;
    }
  }
  if (failed) throw failed;
}

function plan() {
  return {
    image: IMAGE,
    sourceRevision: REVISION,
    platform: "linux/amd64",
    cases: CASES,
    nodeServices: ["rpc"],
    rpcModules: ["invoice"],
    cpus: 2,
    signature: null,
    noWalletOrPayment: true,
    defaultCase: "delayed",
    timeoutMs: 40,
    originalForwardDelayMs: 600,
    portableForwardGate: "after early lookup",
    resources:
      "fresh labelled container + bridge + volume; loopback ephemeral port",
    cleanup: "owned IDs/labels only; no image removal or prune",
  };
}

if (require.main === module) {
  const command = process.argv[2] ?? "plan";
  if (command === "plan") console.log(JSON.stringify(plan(), null, 2));
  else if (command === "cleanup") {
    try {
      assert.equal(
        process.argv.length,
        4,
        "Pass exactly one generated state.json",
      );
      const stateFile = path.resolve(process.argv[3]);
      assert.equal(path.basename(stateFile), "state.json");
      assert.equal(fs.lstatSync(stateFile).isSymbolicLink(), false);
      const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      assertLocalDocker();
      cleanup(state, fs.realpathSync(path.dirname(stateFile)));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  } else if (CASES.includes(command)) {
    run(command).catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  } else {
    console.error(
      "Use: node run.cjs [plan|delayed|loss|restart|duplicate|matching|terms|all|cleanup <state.json>]",
    );
    process.exitCode = 1;
  }
}

module.exports = { IMAGE, REVISION, LABEL, CASES, owned, cleanup, plan };
