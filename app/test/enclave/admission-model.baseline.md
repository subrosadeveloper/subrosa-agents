# Admission model: baseline on the wire contract before seats

> History. This is what the model found on the contract that seats replaced (base commit eb10a31). That contract
> and its driver no longer exist in the tree, so the `main-baseline` mode below runs at commit 69e66f4 only. On the
> seat contract the same properties run in enforce mode by default and must find nothing: see README.md here.

What `admission-model.test.ts` finds on the current contract (master signature on every call, request MAC for a
master with a key slot), base commit eb10a31. These are the failures the admission redesign is built to remove.
Until it lands, the model runs are skipped by default.

Reproduce: `ADMISSION_MODEL=main-baseline bun test ./test/enclave/admission-model.test.ts` (about 40 s). That mode
passes only when every failure below is found again. `ADMISSION_MODEL=enforce` is the real run and fails on the
first violation, printing the seed and the steps.

Each seed runs 2 setup steps, its scripted prefix (`seed % 10`), then 200 random steps. Properties are checked after
every step. Step numbers are where a violation first shows.

## Found with every seed

| Property | Code | Fact |
|---|---|---|
| P2 | `recoveries:owner` | An owner's request runs one signature recovery. The bound is none. |
| P2 | `sealed:new-agents` | Asking for an agent key seals records (3 seals) before any venue accepted the master. The bound is none. |
| P3 | `stranger-grew-state` | A master no venue accepted grows sealed state (2 blobs, about 400 bytes a request). |
| P3 | `blob-over-cap` | The runner keeps every master in one sealed blob; it passes 4,096 bytes at about 12 masters. |
| P4 | `malformed-accepted` | A body with an unknown field or a wrong type is answered 200. |

## By seed

Prefix names are those at 69e66f4. The Elysium port (2026-11-27) renamed two: `arcus-junk-index` is now
`huge-field` (same oversized field, on a Hyperliquid venue) and `rhc-self-activate` is now `unfunded-self-activate`
(a master that never deposited asks for and activates a hl-core agent).

| Seed | Prefix | Property | Code | Fact |
|---|---|---|---|---|
| 0 | none | P4 | `malformed-stored` | A wrongly typed field changed sealed state (step 78). |
| 0 | none | P5 | `replay-accepted-after-restart` | A request replayed after a restart, inside its time window, was answered 200 (step 81). |
| 0 | none | P1 | `probe-awaited-timer` | An owner's brake waited on a timer once it passed its per-minute recovery window (step 16). |
| 1, 2, 6 | many-sources, keyed-junk, arcus-junk-index | P4 | `malformed-stored` | As seed 0. The 8 KB arcus `accountIndex` itself is refused 400 and stores nothing (fixed in eb10a31). |
| 3 | fill-and-hold | P3 | `blob-count`, `heap-items` | 135 sealed blobs and 132 records in memory for 2 seats (step 2). |
| 3, 9 | fill-and-hold, seal-fails-once | P5 | `replay-accepted-after-restart` | As seed 0. |
| 4 | approved-fill | P6 | `newcomer-displaced` | EV-1u shape. With 1,536 venue-approved masters holding the key slots, a new approved master gets no request key; alone, it gets one (step 126). |
| 5 | ask-twice | P3 | `blob-count`, `heap-items` | 607 sealed blobs and 604 records in memory for 2 seats (step 2). |
| 7 | rhc-self-activate | P3 | `live-without-venue` | EV-5r shape. An rhc-spot activation is answered 200 with no venue confirmation (step 2). The production configuration leaves rhc-spot out of the allowed venues; the model allows all three. |
| 7 | rhc-self-activate | P2 | `live-master-unbounded` | EV-5r shape. 200 of 200 signed requests in one minute from a live master with no key slot were served, one recovery each (step 3). |
| 8 | double-activate | P5 | `activated-twice` | Two activations of one agent request, started together, were both answered 200. |
| 8 | double-activate | P2 | `venue-calls:new-active` | The same pair posted to the venue twice. |

## Holds on the current contract

Junk signatures and MACs, forged and foreign activations, expired agent requests and same-process replays were all
refused in these runs. Fill-and-hold by masters with no agent did not displace a new owner (seed 3).

## Not measured here

Loop iterations per request, real heap, `open()` time and wall-clock latency need the separate bound test at full
capacity. The scripted prefixes run at reduced counts unless `ADMISSION_MODEL_SCALE=full`.
