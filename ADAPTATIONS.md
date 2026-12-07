# Original experiments versus portable adaptations

The original 16 October artifacts remain untouched. Their SHA-256 values are in
`PROVENANCE.json`; the original recorded manifest was checked for those files.
The scripts here are newly adapted and have **not** been rerun against Fiber Node.

| Area | Original | Packaged adaptation / reason |
| --- | --- | --- |
| Primary experiment operations | `experiments.cjs`: restart, duplicate, matching race, lost response and delayed forwarding. | Same experiment bodies and RPC parameters; select one case or all. Results explicitly belong to a new run. |
| Terms discriminator | Separate `terms-discriminator.cjs`, bounded at 4 rounds/4 callers, stopped on distinct addresses. | Same bounded algorithm and descriptions; uses fresh run output/endpoint. |
| Hash dependency | Extracted `@noble/hashes@1.8.0` under a diagnostics-relative path. | Vendor only the unchanged CJS require closure, package exports and MIT license from the verified original archive. No dependency download/install needed. |
| Endpoint/resources | Fixed loopback port, dated container/network names and a bind store under the original diagnostics. | A wrapper creates unique labelled container/network/volume, a random loopback port and generated config. No existing-resource option. |
| Resource ownership | Original experiment directly restarted its fixed named container. | Adapted restart checks run label and saved container ID first. Wrapper cleanup checks all owners and refuses a shared network. |
| Delayed forwarding | 40 ms timeout; fixed 600 ms forwarding delay. Fresh-process lookup had to finish within that window. | Keep timeout/minimum delay; additionally await the early lookup before releasing the sole forwarding request. This avoids machine-speed dependence and preserves the causal ambiguity being demonstrated. It does not test node-internal queueing. |
| Proxy assertions | Caller failure code was recorded, but a successful caller could enter the same catch via a diagnostic exception. | Explicitly require `ECONNRESET` for dropped response and `DIAGNOSTIC_TIMEOUT` for delayed forwarding. |
| Invoice mode | Original results had `signature: null`. | Explicitly assert null signature in primary creation checks; do not silently claim signed-network coverage. |
| Diagnostics | Full Docker inspect/log and before/after machine inventories; local details. | Ship neither machine inventories nor raw store. Adapted result labels explicitly distinguish offline mock from real-node execution. Adapted trace records Docker operation/status only; wrapper output remains local under ignored `.runs/`. |
| Cleanup | Original cleanup could remove its pulled image after checking for users and captured global inventories. | No image removal, prune, global listing or host recursive deletion in the runnable wrapper. Delete only label-verified newly created resources. |
| Validation | Original node experiments produced the preserved 53 + 8 create observations. | Six mocked/offline safety and transport tests, plus the separate December real-node run described below. These do not replace original node evidence. |

The delayed-forwarding original run establishes a possible execution: an earlier
request can still be dispatched after the caller timed out and a lookup found
nothing. The portable gate makes that schedule reproducible; it does not establish
its frequency in an actual FiberGate deployment or a safe delay after which retry
becomes valid. No node patch, gateway implementation or settlement assertion is
included.


## FL01 portability corrections (7 December 2026)

Recognize Docker network-not-found diagnostics during ownership checks. Refresh the loopback published port after restarting a container and before each experiment script, since Docker may reassign an ephemeral port. The original evidence and original bundle are unchanged. The full real-node run completed on Docker Desktop; race outcomes vary. No payment or settlement was tested.

The portable JavaScript was formatted for review after verification; behavior was not deliberately changed by formatting. Re-run verification and real-node tests on the published source.
