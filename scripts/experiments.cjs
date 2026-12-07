"use strict";
// Portable adaptation of the original HTTP experiments, not a new execution record.
// run.cjs targets a fresh real node; offline tests inject an explicitly labelled mock.
const fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http"),
  crypto = require("node:crypto"),
  cp = require("node:child_process"),
  assert = require("node:assert/strict");
const { blake2b } = require("../vendor/noble-hashes/blake2b.js");
const dir = process.env.H01_OUTPUT,
  name = process.env.H01_CONTAINER;
let endpoint = process.env.H01_ENDPOINT;
const selection = process.env.H01_CASE;
assert.ok(
  dir && endpoint && selection,
  "Use run.cjs or the labelled offline tests",
);
const parsedEndpoint = new URL(endpoint);
assert.equal(parsedEndpoint.hostname, "127.0.0.1");
assert.equal(parsedEndpoint.protocol, "http:");
fs.mkdirSync(dir, { recursive: true });
const traceFile = path.join(dir, "rpc-trace.jsonl"),
  privateFile = path.join(dir, "disposable-preimages.private.json");
let seq = 100,
  creationCalls = 0,
  privateIdentities = {},
  identities = [],
  summary = {
    started: new Date().toISOString(),
    executionEnvironment:
      process.env.H01_OFFLINE_MOCK === "1"
        ? "OFFLINE MOCK RPC, not Fiber Node"
        : "Fresh real fnn invoice-only node",
    experiments: {},
    limitations: [
      process.env.H01_OFFLINE_MOCK === "1"
        ? "Labelled localhost mock; no Fiber Node was executed"
        : "Real fnn invoice RPC/store; Fiber/CKB actors disabled; unsigned invoices",
      "No payment, funded channel, PostgreSQL, power-loss or pending-invocation node kill tested",
    ],
  };
function log(event, data = {}) {
  fs.appendFileSync(
    traceFile,
    JSON.stringify({ time: new Date().toISOString(), event, ...data }) + "\n",
  );
}
function save() {
  fs.writeFileSync(
    path.join(dir, "results.json"),
    JSON.stringify(summary, null, 2),
  );
}
function redact(payload) {
  const copy = JSON.parse(JSON.stringify(payload));
  for (const p of copy.params ?? [])
    if (p.payment_preimage)
      p.payment_preimage = "[redacted disposable 32-byte preimage]";
  return copy;
}
function identity(label) {
  const preimage = crypto.randomBytes(32),
    hash =
      "0x" +
      Buffer.from(
        blake2b(preimage, {
          dkLen: 32,
          personalization: Buffer.from("ckb-default-hash"),
        }),
      ).toString("hex");
  privateIdentities[label] = "0x" + preimage.toString("hex");
  fs.writeFileSync(privateFile, JSON.stringify(privateIdentities));
  const v = {
    label,
    hash,
    algorithm: "ckb_hash",
    retainedBeforeDispatchAt: new Date().toISOString(),
  };
  identities.push(v);
  fs.writeFileSync(
    path.join(dir, "identities.json"),
    JSON.stringify(identities, null, 2),
  );
  log("identity_retained", v);
  return { label, hash, preimage: privateIdentities[label] };
}
function payload(method, params) {
  return { jsonrpc: "2.0", id: seq++, method, params: [params] };
}
function send(url, body, label, timeout = 5000) {
  log("http_send", { label, url, payload: redact(body) });
  const start = performance.now();
  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        agent: false,
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (s) => (data += s));
        res.on("end", () => {
          try {
            const parsed = JSON.parse(data);
            log("http_response", {
              label,
              httpStatus: res.statusCode,
              elapsedMs: performance.now() - start,
              body: parsed,
            });
            resolve(parsed);
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.setTimeout(timeout, () =>
      req.destroy(
        Object.assign(new Error("Diagnostic client timeout"), {
          code: "DIAGNOSTIC_TIMEOUT",
        }),
      ),
    );
    req.on("error", (e) => {
      log("http_error", {
        label,
        elapsedMs: performance.now() - start,
        code: e.code,
        message: e.message,
      });
      reject(e);
    });
    req.end(JSON.stringify(body));
  });
}
function params(id, label) {
  return {
    amount: "0x8f0d180",
    currency: "Fibt",
    payment_preimage: id.preimage,
    description: "WO01B " + label,
    expiry: "0xe10",
  };
}
async function create(id, label) {
  creationCalls++;
  return send(endpoint, payload("new_invoice", params(id, label)), label);
}
const get = (id, label) =>
  send(endpoint, payload("get_invoice", { payment_hash: id.hash }), label);
function checkCreated(response, id) {
  assert.equal(response.error, undefined);
  assert.equal(response.result.invoice.data.payment_hash, id.hash);
  assert.equal(response.result.invoice.amount, "0x8f0d180");
  assert.equal(response.result.invoice.currency, "Fibt");
  assert.equal(response.result.invoice.signature, null);
  return response.result;
}
function same(found, created, id) {
  assert.equal(found.error, undefined);
  assert.equal(found.result.invoice_address, created.invoice_address);
  assert.deepEqual(found.result.invoice, created.invoice);
  assert.equal(found.result.invoice.data.payment_hash, id.hash);
  assert.equal(found.result.status, "Open");
}
function docker(args) {
  if (
    !name ||
    args[args.length - 1] !== name ||
    !["inspect", "restart", "logs"].includes(args[0])
  )
    throw Error("Refusing unowned Docker operation");
  if (args[0] === "restart") {
    const state = JSON.parse(
      cp.execFileSync("docker", ["inspect", name], {
        encoding: "utf8",
        windowsHide: true,
      }),
    )[0];
    assert.equal(
      state.Config.Labels["org.fibergate.h01.repro"],
      process.env.H01_RUN_ID,
    );
    assert.equal(state.Id, process.env.H01_CONTAINER_ID);
  }
  const r = cp.spawnSync("docker", args, {
    encoding: "utf8",
    timeout: 30000,
    windowsHide: true,
  });
  log("docker", { operation: args[0], status: r.status });
  if (r.status !== 0) throw Error("docker " + args[0] + " failed: " + r.stderr);
  return r.stdout.trim();
}
async function freshGet(id, label) {
  const file = path.join(dir, label + "-lookup-input.json");
  fs.writeFileSync(file, JSON.stringify({ endpoint, payment_hash: id.hash }));
  const js = `const fs=require('fs'),http=require('http');const p=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));const req=http.request(p.endpoint,{method:'POST',agent:false,headers:{'content-type':'application/json'}},res=>{let b='';res.on('data',x=>b+=x);res.on('end',()=>process.stdout.write(b))});req.setTimeout(5000,()=>req.destroy(Error('timeout')));req.on('error',e=>{console.error(e.message);process.exitCode=1});req.end(JSON.stringify({jsonrpc:'2.0',id:9001,method:'get_invoice',params:[{payment_hash:p.payment_hash}]}));`;
  const result = JSON.parse(
    cp.execFileSync(process.execPath, ["-e", js, file], {
      encoding: "utf8",
      timeout: 10000,
      windowsHide: true,
    }),
  );
  log("fresh_process_get", { label, hash: id.hash, result });
  return result;
}
async function proxyCase(label, delayMs = 0) {
  const id = identity(label);
  let forwarded = 0,
    upstream,
    proxyError;
  let releaseForward;
  const forwardAllowed = new Promise((r) => (releaseForward = r));
  let complete;
  const completed = new Promise((r) => (complete = r));
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    let data = "";
    req.on("data", (s) => (data += s));
    req.on("end", () => {
      const body = JSON.parse(data);
      assert.equal(body.method, "new_invoice");
      log("proxy_received", { label, body: redact(body), delayMs });
      setTimeout(async () => {
        try {
          if (delayMs) await forwardAllowed;
          forwarded++;
          creationCalls++;
          upstream = await send(endpoint, body, label + "-proxy-upstream");
          log("proxy_discarding_response", {
            label,
            upstreamResponseId: upstream.id,
            downstreamAlreadyDestroyed: res.destroyed,
          });
          res.destroy();
          complete();
        } catch (e) {
          proxyError = e.message;
          res.destroy();
          complete();
        }
      }, delayMs);
    });
  });
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const proxyUrl = "http://127.0.0.1:" + server.address().port;
  const caller = send(
    proxyUrl,
    payload("new_invoice", params(id, label)),
    label + "-caller",
    delayMs ? 40 : 5000,
  );
  let error;
  try {
    await caller;
    throw Error("Caller unexpectedly obtained response");
  } catch (e) {
    error = e.code ?? e.name;
  }
  let early;
  if (delayMs) {
    early = await freshGet(id, label + "-early");
    assert.equal(early.error?.message, "invoice not found");
    log("absence_at_observation_only", { label, hash: id.hash });
    releaseForward();
  }
  assert.equal(error, delayMs ? "DIAGNOSTIC_TIMEOUT" : "ECONNRESET");
  await completed;
  assert.equal(proxyError, undefined);
  assert.equal(forwarded, 1);
  const created = checkCreated(upstream, id);
  const recovered = await freshGet(id, label + "-recovery");
  same(recovered, created, id);
  for (const s of sockets) s.destroy();
  await new Promise((r) => server.close(r));
  return {
    hash: id.hash,
    callerError: error,
    proxyNewInvoiceForwardCount: forwarded,
    preDispatchIdentityRetained: true,
    earlyObservation: early?.error?.message ?? null,
    recoveredInvoice: recovered.result,
    comparison:
      "same original upstream representation recovered by fresh process; no resubmission",
    delayMs,
  };
}
(async () => {
  log("run_started", { pid: process.pid, endpoint });
  if (selection === "all" || selection === "restart") {
    const a = identity("A");
    const created = checkCreated(await create(a, "A"), a);
    same(await get(a, "A-before-restart"), created, a);
    const before = JSON.parse(docker(["inspect", name]))[0];
    docker(["restart", "--timeout", "10", name]);
    const after = JSON.parse(docker(["inspect", name]))[0];
    const mapped = after.NetworkSettings.Ports["8227/tcp"];
    assert.equal(mapped.length, 1);
    assert.equal(mapped[0].HostIp, "127.0.0.1");
    endpoint = "http://127.0.0.1:" + mapped[0].HostPort;
    assert.notEqual(after.State.StartedAt, before.State.StartedAt);
    assert.notEqual(after.State.Pid, before.State.Pid);
    let recovered;
    for (let i = 0; i < 20; i++) {
      try {
        recovered = await freshGet(a, "A-after-restart");
        if (recovered.result) break;
      } catch (e) {
        log("restart_readiness", { attempt: i, error: e.message });
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    same(recovered, created, a);
    summary.experiments.A = {
      outcome: "PASS",
      hash: a.hash,
      created,
      afterRestart: recovered.result,
      containerId: after.Id,
      startedBefore: before.State.StartedAt,
      startedAfter: after.State.StartedAt,
      pidBefore: before.State.Pid,
      pidAfter: after.State.Pid,
    };
    save();
    console.log("A PASS: exact invoice recovered after actual node restart");
  }
  if (selection === "all" || selection === "duplicate") {
    const b = identity("B1");
    const bc = checkCreated(await create(b, "B1"), b);
    const duplicate = await create(b, "B1");
    assert.equal(duplicate.error?.message, "invoice already exists");
    const bf = await get(b, "B1-after-duplicate");
    same(bf, bc, b);
    summary.experiments.B1 = {
      outcome: "PASS",
      hash: b.hash,
      first: bc,
      duplicateError: duplicate.error,
      storedAfter: bf.result,
    };
    save();
    console.log("B1 PASS: duplicate rejected, original unchanged");
  }
  if (selection === "all" || selection === "matching") {
    const rounds = [];
    for (let round = 0; round < 12; round++) {
      const id = identity("B2-" + round);
      const responseOrder = [];
      const requests = Array.from({ length: 4 }, (_, index) => {
        const started = performance.now();
        return create(id, "B2-" + round).then((response) => {
          responseOrder.push({
            index,
            elapsedMs: performance.now() - started,
            response,
          });
          return response;
        });
      });
      const responses = await Promise.all(requests);
      const successes = responses.filter((r) => r.result);
      assert.ok(successes.length >= 1);
      for (const r of successes) checkCreated(r, id);
      for (const r of responses.filter((r) => r.error))
        assert.ok(
          /invoice already exists|Duplicated invoice/.test(r.error.message),
        );
      const stored = await get(id, "B2-" + round + "-stored");
      assert.ok(
        successes.some(
          (r) => r.result.invoice_address === stored.result.invoice_address,
        ),
      );
      assert.equal(stored.result.status, "Open");
      rounds.push({
        round,
        hash: id.hash,
        successes: successes.length,
        errors: responses.filter((r) => r.error).length,
        uniqueSuccessfulRepresentations: new Set(
          successes.map((r) => r.result.invoice_address),
        ).size,
        responseOrder,
        stored: stored.result,
      });
      summary.experiments.B2 = {
        outcome: "COMPLETED",
        parallelRequestsPerRound: 4,
        rounds,
        totalRequests: rounds.length * 4,
        multipleSuccessRounds: rounds.filter((r) => r.successes > 1).length,
      };
      save();
    }
    console.log(
      "B2 COMPLETE:",
      rounds.length,
      "rounds; multiple success rounds:",
      summary.experiments.B2.multipleSuccessRounds,
    );
  }
  if (selection === "all" || selection === "loss") {
    summary.experiments.C = { outcome: "PASS", ...(await proxyCase("C")) };
    save();
    console.log(
      "C PASS: response dropped at HTTP proxy; recovered without another create",
    );
  }
  if (selection === "all" || selection === "delayed") {
    summary.experiments.C_delayed = {
      outcome: "PASS",
      ...(await proxyCase("C-delayed", 600)),
    };
    save();
    console.log(
      "C delayed PASS: timeout -> not found -> original found; one forwarded create",
    );
  }
  summary.finished = new Date().toISOString();
  summary.creationInvocations = creationCalls;
  summary.outcome = "COMPLETED";
  save();
  console.log(
    JSON.stringify(
      {
        outcome: summary.outcome,
        creationInvocations: creationCalls,
        experiments: Object.fromEntries(
          Object.entries(summary.experiments).map(([k, v]) => [k, v.outcome]),
        ),
      },
      null,
      2,
    ),
  );
})()
  .catch((e) => {
    summary.outcome = "FAILED";
    summary.failure = { name: e.name, message: e.message, stack: e.stack };
    save();
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    if (fs.existsSync(privateFile)) fs.unlinkSync(privateFile);
  });
