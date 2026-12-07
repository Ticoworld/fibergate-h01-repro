// Portable adaptation; original execution hashes are recorded in PROVENANCE.json.
// Bounded follow-up to distinguish multiple writes from observational replay.
const fs = require("fs"),
  http = require("http"),
  crypto = require("crypto"),
  assert = require("assert/strict");
const { blake2b } = require("../vendor/noble-hashes/blake2b.js");
const dir = process.env.H01_OUTPUT,
  endpoint = process.env.H01_ENDPOINT;
assert.ok(dir && endpoint, "Use run.cjs");
assert.equal(new URL(endpoint).hostname, "127.0.0.1");
let next = 20000;
const rounds = [];
function rpc(method, p) {
  const id = next++;
  fs.appendFileSync(
    dir + "/terms-trace.jsonl",
    JSON.stringify({
      time: new Date().toISOString(),
      event: "send",
      id,
      method,
      params: {
        ...p,
        payment_preimage: p.payment_preimage ? "[redacted]" : undefined,
      },
    }) + "\n",
  );
  return new Promise((resolve, reject) => {
    const req = http.request(
      endpoint,
      {
        method: "POST",
        agent: false,
        headers: { "content-type": "application/json" },
      },
      (res) => {
        let s = "";
        res.on("data", (x) => (s += x));
        res.on("end", () => {
          const r = JSON.parse(s);
          fs.appendFileSync(
            dir + "/terms-trace.jsonl",
            JSON.stringify({
              time: new Date().toISOString(),
              event: "response",
              id,
              response: r,
            }) + "\n",
          );
          resolve(r);
        });
      },
    );
    req.on("error", reject);
    req.setTimeout(5000, () => req.destroy(Error("timeout")));
    req.end(JSON.stringify({ jsonrpc: "2.0", id, method, params: [p] }));
  });
}
(async () => {
  for (let n = 0; n < 4; n++) {
    const preimage = crypto.randomBytes(32),
      hash =
        "0x" +
        Buffer.from(
          blake2b(preimage, {
            dkLen: 32,
            personalization: Buffer.from("ckb-default-hash"),
          }),
        ).toString("hex");
    const results = await Promise.all(
      Array.from({ length: 4 }, (_, i) =>
        rpc("new_invoice", {
          amount: "0x8f0d180",
          currency: "Fibt",
          payment_preimage: "0x" + preimage.toString("hex"),
          description: `WO01B B2 discriminator round ${n} caller ${i}`,
          expiry: "0xe10",
        }),
      ),
    );
    const stored = await rpc("get_invoice", { payment_hash: hash });
    assert.equal(stored.result.invoice.data.payment_hash, hash);
    const successes = results.filter((r) => r.result);
    const item = {
      round: n,
      hash,
      results,
      stored: stored.result,
      successCount: successes.length,
      uniqueSuccessfulRepresentations: new Set(
        successes.map((r) => r.result.invoice_address),
      ).size,
      descriptions: successes.map(
        (r) =>
          r.result.invoice.data.attrs.find((a) => a.description !== undefined)
            ?.description,
      ),
    };
    rounds.push(item);
    console.log(
      JSON.stringify({
        round: n,
        successes: item.successCount,
        representations: item.uniqueSuccessfulRepresentations,
        descriptions: item.descriptions,
      }),
    );
    if (item.uniqueSuccessfulRepresentations > 1) break;
  }
  fs.writeFileSync(
    dir + "/terms-results.json",
    JSON.stringify(
      {
        purpose:
          "Follow-up to matching-input B2; same identity, deliberately different descriptions to distinguish new writes from replay",
        maxRounds: 4,
        parallelRequests: 4,
        creationInvocations: rounds.length * 4,
        rounds,
      },
      null,
      2,
    ),
  );
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
