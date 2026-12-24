#import "../lib/schema.typ": req

= Normative Requirements (RFC 2119 + Mandatory FV & Live Surface Coverage)

#let r(id, algo, owners, ev, slug, stmt) = {
  let base = "bun scripts/verify/interaction/verify.ts "
  req(
    id: id,
    goal: "GOAL-001",
    rfc: "MUST",
    statement: stmt,
    owners: owners,
    algo: algo,
    evidence: ev,
    binary: true,
    formula: true,
    verify-tier: ("fv", "live"),
    verify-method: ("A", "T"),
    verify-level: "system",
    probes: (fv: base + "fv " + slug, live: base + "live " + slug),
    probe-rev: 1,
  )
}

#r("REQ-INT-01", "A0", ("ledger::countOnce", "oracle::readWitness"), ("EV-CODE-01", "EV-PAPER-02"), "coverage", "Ledger partition accounting MUST satisfy N_raw == N_canonical + N_alias with explicit TriState unknown handling and independent oracle verification.")
#r("REQ-INT-02", "A0", ("ledger::eventKey", "scope::sameEpoch"), ("EV-CODE-01", "EV-PAPER-02"), "visibility", "Every host projection MUST track unique eventKey, UTF-8 byte counts, and isolated ScopeEpoch across concurrent actors.")
#r("REQ-INT-03", "A0", ("verify::freezeRun", "oracle::checkReceipt"), ("EV-CODE-02", "EV-PROBE-01"), "split", "Corpus and topology checks MUST extract genuine Shell AST pipelines (zero quoted/heredoc false positives) and enforce 0-cycle Dual DAG invariance.")
#r("REQ-INT-04", "A1", ("repair::repairOnce", "direct::invokeDirect"), ("EV-CODE-02", "EV-PROBE-01"), "repair", "Bounded repair MUST preserve all safety/manual vetoes, run at most once on certified read-only aliases, and fail closed to raw input on ambiguity.")
#r("REQ-INT-05", "A2", ("focus::extraEvidence", "oracle::checkReceipt"), ("EV-PROBE-02", "EV-OSS-01"), "search", "Protective focus MUST preserve every baseline anchor (S subset.eq T, 0 loss) and append middle diagnostics strictly within freedBytes.")
#r("REQ-INT-06", "A3", ("watch::nextEvent", "async::invokeJob"), ("EV-PAPER-02", "EV-OSS-01"), "wait", "Async wait FSM MUST separate NEED_INPUT, progress, silence, and EOF across all 7 states and NEVER equate silence with TERMINATED_OK.")
#r("REQ-INT-07", "A3", ("watch::writeState", "script::invokeTree"), ("EV-PAPER-02", "EV-OSS-01"), "effects", "WRITING_UNCONFIRMED MUST prohibit write retries (returning read-only status hint), and CancelBarrier MUST guarantee 0 post-cancel sibling commits.")
#r("REQ-INT-08", "A4", ("codec::packDelta", "oracle::readWitness"), ("EV-CODE-01", "EV-OSS-01"), "roundtrip", "Reversible @F codec and pty sanitize MUST enforce strict UTF-8 byte budgets (fixing 120B->1616B overflow), safe surrogate slicing, @@ escaping, and lossless roundtrip.")
#r("REQ-INT-09", "A5", ("compose::fuseRead", "intent::candidate"), ("EV-PROBE-01", "EV-CODE-02"), "compose", "Snapshot compose MUST require matching epoch, immutable snapshot without write conflicts, and strict literal-filter before slice ordering.")
#r("REQ-INT-10", "A6", ("args::expand", "scope::bindObject"), ("EV-PROBE-01", "EV-PAPER-02"), "expand", "Scoped arg expansion MUST require unique candidate |C| == 1 with matching actor/cwd/epoch, evict on compaction, and honor explicit overrides.")
#r("REQ-INT-11", "A4", ("observe::frame", "intent::stage"), ("EV-PAPER-02", "EV-PROBE-02"), "surface", "Observation surface MUST suppress consumed child errors (0 B delta) and cap any new actionable control hint at <= 96 UTF-8 bytes.")
#r("REQ-INT-12", "A0", ("direct::normalizeDirect", "async::normalizeJob"), ("EV-CODE-02", "EV-PROBE-01"), "adapters", "Host adapters MUST enforce mutual isolation, honor existing REQ-TOP-001 <= 500 LOC (after 494L hook pre-splits), and zero Pi-to-src IPC leaks.")
#r("REQ-INT-13", "A7", ("metric::dominates", "oracle::checkReceipt"), ("EV-PAPER-01", "EV-CODE-01"), "dominance", "Dominance evaluator MUST use sample mean overline(d), enforce J_hard <= 0, non-empty J_behavior (< 0), J_prot <= tau_j, and n_power80 = 12365.")
#r("REQ-INT-14", "A7", ("verify::judge", "metric::validEndpoint"), ("EV-PROBE-01", "EV-PROBE-02"), "paired", "Live confirmation MUST pair KV cache_n-aligned W6800 GPU and CPU arms with >= 18 KiB 2-turn closed-loop logs, recording logit margins and DRM counters.")
#r("REQ-INT-15", "A7", ("switch::selectPath", "switch::render"), ("EV-PROBE-01", "EV-OSS-01"), "fallback", "Signed ActivationCertificate switch MUST fail closed to byte-identical 0 B bypass upon any drift in host/model/quant/template/kv/rev or expiry.")
#r("REQ-INT-16", "A7", ("verify::judge", "switch::authorized"), ("EV-PAPER-01", "EV-PROBE-02"), "release", "End-to-end release gate MUST require all FV proofs, Dual-DAG drift check, 4-cell live GPU confirmation, full bun run check, and instant rollback.")
