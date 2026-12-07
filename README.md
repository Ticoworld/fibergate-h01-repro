# FiberGate H01 invoice recovery reproduction

Portable reproduction corrected and verified 7 December 2026. The original October evidence remains unchanged.

This packages the real-node invoice experiments behind issue #93. The executable
copies are **portable adaptations**, not the exact files executed on 16 October.
Original file hashes and the changes are recorded in `PROVENANCE.json` and
`ADAPTATIONS.md`. The redacted sample is derived from that original run.

## What this tests

The actual Fiber invoice RPC/builder/RocksDB path, unsigned invoices, known-hash
lookup after an ordinary restart, sequential/concurrent identity reuse, and
lost/delayed HTTP responses. It does not run FiberGate or PostgreSQL, authenticate
an invoice on a payment network, or test payment, channels, settlement or funds.

Pinned environment:

- Image originally tagged `nervos/fiber:0.9.0-rc6`, repository/index digest
  `sha256:be56111fffeb520b17f7d0e745bde290c17e502245a5416cdca76f5f779d1c32`.
- Explicit Linux/amd64 platform, original platform manifest
  `sha256:0cd29f6dec3b5b25d75fdd8d2df3fd429561cc91ed312f4e6252ea330b3112a4`.
- Source revision label `002cda52bab101526093195f24546582d0758f00`.
  The published binary reports `dirty/modified`; this is not attestation of a
  clean-source reproducible build. The harness does not substitute a newer tag.
- RPC service only; `invoice` module only. Fiber networking and CKB chain actors
  are disabled. No wallet/private signing key, peer, channel or chain actor is
  created. Invoices must have `signature: null`.
- Two CPUs, 512 MiB memory, 128 PIDs; a fresh RocksDB store and ordinary Docker
  bridge; only an ephemeral `127.0.0.1` RPC port is published. This is not an air gap.
- Calls use `Fibt`, amount `0x8f0d180` (150,000,000 raw units), expiry `0xe10`
  (3600 seconds), and freshly generated disposable 32-byte preimages. The default
  CKB hash is independently computed before dispatch using CKB-personalized
  Blake2b-256; no explicit `hash_algorithm` is sent.

The minimal CJS dependency closure of `@noble/hashes@1.8.0` is vendored unchanged,
with its MIT license, from the original integrity-verified registry archive.
No npm installation, SDK, funding or public Fiber endpoint is required.

## Setup and commands

Use Node.js 22+ and a local Docker engine running Linux containers. Docker Desktop
or Linux Docker works in principle; the corrected Docker lifecycle wrapper has been run against the pinned real node on Docker Desktop. Architecture/emulation can change
race timing. Choose an extraction path without commas for Docker bind-mount syntax.

First verify the archive files and run the clearly labelled offline safety tests:

```sh
node verify.cjs
node --test test/offline.test.cjs
node run.cjs plan
```

These commands do not call Docker or start a real Fiber Node. The proxy tests use
a localhost mock, so they test the adapted client/proxy lifecycle only.

Explicitly obtain the pinned image if it is not already present:

```sh
docker pull --platform linux/amd64 nervos/fiber@sha256:be56111fffeb520b17f7d0e745bde290c17e502245a5416cdca76f5f779d1c32
```

Run the most relevant real-node experiment:

```sh
node run.cjs delayed
```

Other independently bounded cases:

```sh
node run.cjs loss
node run.cjs restart
node run.cjs duplicate
node run.cjs matching
node run.cjs terms
node run.cjs all
```

There is no existing-node URL/container/volume option. Each execution creates its
own randomly named and labelled resources, checks image revision/platform, waits
using read-only lookups, runs the chosen case and removes only its own resources.
The image is retained. No existing user container, network or volume is reused.
No network-wide stop, compose down, prune or image removal is used.

## Expected observations

| Case | Expected observation / original result | Creation bound per run |
| --- | --- | --- |
| `delayed` | Caller timeout; independent lookup says not found; one create is subsequently forwarded; later fresh-process lookup finds its exact invoice. Never a second create. | 1 |
| `loss` | Proxy forwards once and drops the returned response; client gets reset; fresh-process lookup by the pre-retained hash recovers the exact original. | 1 |
| `restart` | Exact encoded invoice and full structured invoice recovered after restarting only this run's container with its same fresh store. | 1 |
| `duplicate` | Identical sequential preimage/terms: second create returns `invoice already exists`; stored result unchanged. | 2 |
| `matching` | 12 rounds Ã— 4 overlapping requests. Original: six rounds had 2 successes, six had 1. Frequency is not a contract; matching successes had equal encoded addresses in the original run. | 48 |
| `terms` | Up to 4 rounds Ã— 4 callers with one preimage but distinct descriptions. Stop on differing successful encoded addresses; original observed it in the second round. | 16 |
| `all` | Primary cases then terms discriminator; original was 53 primary + 8 follow-up = 61 creates. A new full run can use up to 69. | 69 |

Concurrency observations are timing-dependent. No multiple-success result on a
new run is not proof of atomic uniqueness; neither result proves double payment.
The delayed proxy now gates forwarding until the early lookup completes, retaining
the 40 ms caller timeout and minimum 600 ms delay. Original evidence used a fixed
600 ms delay without that gate. This portable timing correction is explained in
`ADAPTATIONS.md`; do not label a new run as the original experiment.

## Output and safe cleanup

Results remain in `.runs/<random-run-id>/`. Preimages are redacted from traces;
the diagnostic plaintext preimage file is deleted on normal completion, and the
container/store volume are removed by the owner wrapper. The store necessarily
contains fresh disposable preimages while running. Runtime state/output is local
and may include local paths; do not upload `.runs/` wholesale.

After interruption, inspect this run's generated state and use only:

```sh
node run.cjs cleanup .runs/<random-run-id>/state.json
```

Cleanup validates resource names, labels and saved container ID, refuses an
occupied/shared network, and removes a volume without force. It never recursively
deletes host directories or removes images. If ownership checks fail, stop and
inspect; do not bypass them or use a blanket Docker cleanup. Result directories
are deliberately retained. Host/process loss or forced termination can leave this
run's resources until that explicit cleanup.

## Evidence and limits

`samples/original-observations.redacted.json` is a derived original-run sample:
invoice addresses are replaced by SHA-256 digests and public lookup hashes/resource
identifiers are omitted. It is not a verbatim raw trace or a fresh execution log.
`PROVENANCE.json` identifies original source/data hashes; `SHA256SUMS.json` verifies
this bundle. Hashes identify bytes; they do not authenticate a third party's run.

The original October evidence and the December portable runs are distinct. On
7 December the corrected harness ran against the pinned, invoice-only Fiber Node
on Docker Desktop. Restart recovery, sequential duplicate rejection, dropped
response recovery and delayed forwarding passed. In the formatted-source full
run, 7 of 12 same-identity concurrency rounds produced multiple successes; the
four different-terms rounds produced no differing representation. A separate
portable run observed differing invoice representations under one hash. These
races are timing-dependent and neither result guarantees a future outcome.

No payments, funded channels or settlement were tested. Signed invoices,
live-network timing, paid-status reset, power-loss durability, corrupted/restored
storage and production exploitability remain unverified.

## License

The reproduction source is ISC licensed; see `LICENSE`. The vendored `@noble/hashes` files retain their own MIT license in `vendor/noble-hashes/LICENSE`.
