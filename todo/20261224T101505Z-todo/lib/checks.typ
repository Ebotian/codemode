// L0c: Pure Typst >= 0.15 static & dynamic validation engine + dashboard renderers.
// Zero external dependencies. Invoked inside ONE #context block in main.typ.

#import "graph.typ": dedup-arr, kahn-check, parent-dir, path-depth
#import "rvtm.typ": owner-module, latest-probe-for, derive-vcrm, derive-rvtm, derive-coupling-metrics, derive-delivery

#let RFC2119 = (
  "MUST", "MUST NOT", "SHALL", "SHALL NOT",
  "SHOULD", "SHOULD NOT", "MAY",
  "REQUIRED", "RECOMMENDED", "OPTIONAL",
)
#let MANDATORY-RFC = ("MUST", "MUST NOT", "SHALL", "SHALL NOT", "REQUIRED")
#let IADT = ("I", "A", "D", "T")
// Strict descending verification priority: FV > Live > Regression (pre-existing) > Point.
#let VERIFY-TIERS = ("fv", "live", "regression", "point")
#let TIER-RANK = (fv: 0, live: 1, regression: 2, point: 3)
#let EVIDENCE-KINDS = ("code", "paper", "probe", "oss")
#let PRIOR-KEYS = ("parallel", "probabilistic", "rolling", "continuous")
#let PRIOR-MODES = ("adopted", "deviated")
#let DEVIATION-BASES = ("complexity", "probe", "invariant", "budget")
#let EVIDENCED-BASES = ("complexity", "probe", "budget")
#let BANNED-JUSTIFICATIONS = ("simpler", "simple", "easier", "easy", "tbd", "todo", "n/a", "none", "later")
#let TODO-STATUSES = ("pending", "active", "blocked", "verified", "dropped")
#let PROBE-STATUSES = ("pass", "fail", "skip")
#let DELTA-KINDS = ("amend", "scope", "tradeoff", "prune")
#let CD-MODES = ("artifact", "package", "release", "deploy")
#let COMMIT-KINDS = ("feat", "fix", "refactor", "perf", "test", "ci", "build", "docs", "chore")
#let META-ABSTRACTIONS = ("spec", "ci", "docs", "release", "cross-layer")
#let CI-STATUSES = ("pass", "covered", "pending", "fail")
#let UTC-RE = regex("^[0-9]{8}T[0-9]{6}Z$")
#let SHA-RE = regex("^[0-9a-f]{7,40}$")
#let WIP-SUBJECT-RE = regex("^(wip|fixup!|squash!|tmp|temp)(\\s|:|$)")
#let BANNED-COMMIT-SUBJECTS = ("wip", "fix", "fixed", "update", "updates", "changes", "typo", "misc", "cleanup", "test", "temp", "tmp", "asdf")

#let _to-s(v) = {
  if type(v) == str { v }
  else if type(v) == bool { if v { "true" } else { "false" } }
  else if v == none { "none" }
  else if type(v) in (int, float) { str(v) }
  else { repr(v) }
}

#let _join-s(items, sep) = {
  if items.len() == 0 { "" } else { items.map(x => _to-s(x)).join(sep) }
}

// Strict Gregorian calendar + clock check for ISO 8601 basic UTC (YYYYMMDDTHHMMSSZ).
#let is-valid-utc(ts) = {
  if type(ts) != str or ts.match(UTC-RE) == none {
    false
  } else {
    let y = int(ts.slice(0, 4))
    let mo = int(ts.slice(4, 6))
    let d = int(ts.slice(6, 8))
    let hh = int(ts.slice(9, 11))
    let mm = int(ts.slice(11, 13))
    let ss = int(ts.slice(13, 15))
    let leap = (calc.rem(y, 4) == 0 and calc.rem(y, 100) != 0) or calc.rem(y, 400) == 0
    if mo < 1 or mo > 12 {
      false
    } else {
      let max-days = (31, if leap { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)
      d >= 1 and d <= max-days.at(mo - 1) and hh >= 0 and hh <= 23 and mm >= 0 and mm <= 59 and ss >= 0 and ss <= 59
    }
  }
}

#let _check-unique-ids(kind, items, errors, global-owner) = {
  let seen = (:)
  for it in items {
    let id = it.id
    if type(id) != str or id.trim() == "" {
      errors.push(kind + ": empty id")
    } else if id in seen {
      errors.push(kind + ": duplicate id '" + id + "'")
    } else {
      seen.insert(id, true)
      if id in global-owner {
        errors.push("global ID collision: '" + id + "' used by both '" + global-owner.at(id) + "' and '" + kind + "'")
      } else {
        global-owner.insert(id, kind)
      }
    }
  }
  (errors, seen, global-owner)
}

#let evaluate-all(
  phase: "pre",
  strict: false,
  goals: (),
  evidences: (),
  algos: (),
  layers: (),
  modules: (),
  reqs: (),
  todos: (),
  probes: (),
  deltas: (),
  cicds: (),
  commits: (),
) = {
  let errors = ()
  let warnings = ()

  // 1. Phase validation
  if phase not in ("pre", "sync", "post") {
    errors.push("invalid phase '" + str(phase) + "' (expected pre|sync|post)")
  }

  // 2. Global ID uniqueness across ALL 9 entity tables
  let global-owner = (:)
  let (e1, goal-map, go1) = _check-unique-ids("goal", goals, errors, global-owner); errors = e1; global-owner = go1
  let (e2, ev-map, go2) = _check-unique-ids("evidence", evidences, errors, global-owner); errors = e2; global-owner = go2
  let (e3, algo-map, go3) = _check-unique-ids("algo", algos, errors, global-owner); errors = e3; global-owner = go3
  let (e4, layer-map, go4) = _check-unique-ids("layer", layers, errors, global-owner); errors = e4; global-owner = go4
  let (e5, mod-map, go5) = _check-unique-ids("module", modules, errors, global-owner); errors = e5; global-owner = go5
  let (e6, req-map, go6) = _check-unique-ids("req", reqs, errors, global-owner); errors = e6; global-owner = go6
  let (e7, todo-map, go7) = _check-unique-ids("todo", todos, errors, global-owner); errors = e7; global-owner = go7
  let (e8, probe-map, go8) = _check-unique-ids("probe-run", probes, errors, global-owner); errors = e8; global-owner = go8
  let (e9, delta-map, go9) = _check-unique-ids("delta", deltas, errors, global-owner); errors = e9; global-owner = go9
  let (e10, cicd-map, go10) = _check-unique-ids("cicd", cicds, errors, global-owner); errors = e10; global-owner = go10
  let (e11, commit-map, go11) = _check-unique-ids("commit", commits, errors, global-owner); errors = e11; global-owner = go11

  // 3. Non-empty project invariants (fail closed on empty starter/plan)
  if goals.len() == 0 {
    errors.push("project must define at least one #goal")
  }
  if modules.len() == 0 {
    errors.push("project must define at least one #module")
  }
  if reqs.len() == 0 {
    errors.push("project must define at least one #req")
  }
  if cicds.len() == 0 {
    errors.push("project must define at least one #cicd pipeline specification (CI + CD are mandatory)")
  }

  // Lookup dicts + layer rank / module function uniqueness checks
  let layer-by-id = (:)
  let rank-owner = (:)
  for l in layers {
    layer-by-id.insert(l.id, l)
    if type(l.rank) != int or l.rank < 0 {
      errors.push("layer '" + l.id + "': rank must be a non-negative integer (got " + str(l.rank) + ")")
    } else if str(l.rank) in rank-owner {
      errors.push("layer '" + l.id + "': duplicate rank " + str(l.rank) + " (already used by '" + rank-owner.at(str(l.rank)) + "')")
    } else {
      rank-owner.insert(str(l.rank), l.id)
    }
  }

  let mod-by-id = (:)
  let mod-fns-map = (:)
  for m in modules {
    mod-by-id.insert(m.id, m)
    let fset = (:)
    for f in m.fns {
      if type(f.name) != str or f.name.trim() == "" {
        errors.push("module '" + m.id + "': function has empty name")
      } else if f.name in fset {
        errors.push("module '" + m.id + "': duplicate function name '" + f.name + "'")
      } else {
        fset.insert(f.name, true)
      }
    }
    mod-fns-map.insert(m.id, fset)
  }

  let ev-by-id = (:)
  for ev in evidences {
    ev-by-id.insert(ev.id, ev)
  }
  let algo-by-id = (:)
  for a in algos {
    algo-by-id.insert(a.id, a)
  }
  let req-by-id = (:)
  for r in reqs {
    req-by-id.insert(r.id, r)
  }
  let todo-by-id = (:)
  for t in todos {
    todo-by-id.insert(t.id, t)
  }
  let cicd-by-id = (:)
  for ci in cicds {
    cicd-by-id.insert(ci.id, ci)
  }
  let commit-by-id = (:)
  for c in commits {
    commit-by-id.insert(c.id, c)
  }
  let probe-by-id = (:)
  for p in probes {
    probe-by-id.insert(p.id, p)
  }

  // 4. Enums, non-hollow goals, probe fields, strict UTC timestamps & tie-conflict check
  for g in goals {
    for (fld, val) in (
      ("title", g.title),
      ("time-budget", g.time_budget),
      ("space-budget", g.space_budget),
      ("snr-runtime", g.snr_runtime),
      ("snr-static", g.snr_static),
    ) {
      if type(val) != str or val.trim() == "" {
        errors.push("goal '" + g.id + "': field '" + fld + "' must be non-empty")
      }
    }
  }

  for ev in evidences {
    if ev.kind not in EVIDENCE-KINDS {
      errors.push("evidence '" + ev.id + "': invalid kind '" + str(ev.kind) + "'")
    }
    if ev.source.trim() == "" {
      errors.push("evidence '" + ev.id + "': source must be non-empty")
    }
    if ev.summary.trim() == "" {
      errors.push("evidence '" + ev.id + "': summary must be non-empty")
    }
    if ev.goals.len() == 0 {
      errors.push("evidence '" + ev.id + "': must link at least one goal via goals:")
    }
    for gid in ev.goals {
      if gid not in goal-map {
        errors.push("evidence '" + ev.id + "': unknown goal '" + str(gid) + "'")
      }
    }
  }

  for r in reqs {
    if r.rfc not in RFC2119 {
      errors.push("req '" + r.id + "': invalid RFC2119 keyword '" + str(r.rfc) + "'")
    }
    if r.verify_method.len() == 0 {
      errors.push("req '" + r.id + "': empty verify_method (must use I/A/D/T)")
    }
    for vm in r.verify_method {
      if vm not in IADT {
        errors.push("req '" + r.id + "': invalid verify_method '" + str(vm) + "' (expected I|A|D|T)")
      }
    }
    if type(r.binary) != bool {
      errors.push("req '" + r.id + "': field 'binary' must be explicitly true or false (whether requirement involves binary files/formats/executables)")
    }
    if type(r.formula) != bool {
      errors.push("req '" + r.id + "': field 'formula' must be explicitly true or false (whether requirement involves explicit mathematical formulas)")
    }
    if r.verify_tier.len() == 0 {
      errors.push("req '" + r.id + "': empty verify-tier (expected priority order: fv > live > regression > point)")
    }
    let valid-tiers = ()
    for vt in r.verify_tier {
      if vt not in VERIFY-TIERS {
        errors.push("req '" + r.id + "': invalid verify-tier '" + _to-s(vt) + "' (expected fv|live|regression|point)")
      } else {
        valid-tiers.push(vt)
      }
    }
    if dedup-arr(r.verify_tier).len() != r.verify_tier.len() {
      errors.push("req '" + r.id + "': duplicate entries in verify-tier (" + _join-s(r.verify_tier, ", ") + ")")
    } else if valid-tiers.len() == r.verify_tier.len() and valid-tiers.len() > 1 {
      for idx in range(valid-tiers.len() - 1) {
        let a-t = valid-tiers.at(idx)
        let b-t = valid-tiers.at(idx + 1)
        if TIER-RANK.at(a-t) > TIER-RANK.at(b-t) {
          errors.push("req '" + r.id + "': verify-tier must follow descending priority order fv > live > regression > point (got: " + _join-s(r.verify_tier, ", ") + ")")
        }
      }
    }
    // Hard domain verification mandates (cannot be waived or downgraded):
    // 1. Involving binary files => MUST undergo live real-environment real-tool execution ('live').
    // 2. Involving explicit mathematical formulas => MUST undergo formal verification ('fv').
    if r.binary == true and "live" not in r.verify_tier {
      errors.push("req '" + r.id + "': involves binary files (binary: true) -> verify-tier MUST include 'live' (real-environment real-tool execution)")
    }
    if r.formula == true and "fv" not in r.verify_tier {
      errors.push("req '" + r.id + "': involves explicit mathematical formula (formula: true) -> verify-tier MUST include 'fv' (formal verification)")
    }
    // IADT <-> verify-tier coherence checks
    if "fv" in valid-tiers and "A" not in r.verify_method {
      errors.push("req '" + r.id + "': verify-tier 'fv' requires 'A' (formal analysis/proof) in verify-method")
    }
    if "live" in valid-tiers and "T" not in r.verify_method and "D" not in r.verify_method {
      errors.push("req '" + r.id + "': verify-tier 'live' requires 'T' or 'D' in verify-method")
    }
    if ("regression" in valid-tiers or "point" in valid-tiers) and "T" not in r.verify_method {
      errors.push("req '" + r.id + "': verify-tier regression/point requires 'T' in verify-method")
    }
    // Priority degradation check: dropping below 'live' (no 'fv' and no 'live') requires substantive justification.
    if valid-tiers.len() > 0 and "fv" not in valid-tiers and "live" not in valid-tiers {
      let tj = r.tier_justification.trim()
      if tj == "" or lower(tj) in BANNED-JUSTIFICATIONS or tj.len() < 12 {
        errors.push("req '" + r.id + "': degrading verify-tier below 'live' to (" + _join-s(valid-tiers, ", ") + ") requires substantive tier-justification (>= 12 chars, non-placeholder)")
      }
    }
    // Anti-gaming check for 'regression': must cite pre-existing code/probe evidence (newly written unit tests are 'point', not 'regression').
    if "regression" in valid-tiers {
      let has-existing-ev = r.evidence.any(eid => eid in ev-by-id and ev-by-id.at(eid).kind in ("code", "probe"))
      if not has-existing-ev {
        errors.push("req '" + r.id + "': verify-tier 'regression' (pre-existing regression suite) must cite at least one 'code' or 'probe' evidence ID documenting the existing suite")
      }
    }
    // Per-tier probe declaration checks
    if r.probe.trim() != "" and r.probes.len() > 0 {
      errors.push("req '" + r.id + "': set either 'probe' (single-tier shorthand) or 'probes' dictionary, not both")
    }
    if r.verify_tier.len() > 1 and r.probe.trim() != "" {
      errors.push("req '" + r.id + "': multi-tier verify-tier (" + _join-s(r.verify_tier, ", ") + ") must declare distinct per-tier commands via probes: (tier: \"cmd\", ...)")
    }
    for (pk, pv) in r.probes.pairs() {
      if pk not in r.verify_tier {
        errors.push("req '" + r.id + "': probes key '" + pk + "' is not declared in verify-tier (" + _join-s(r.verify_tier, ", ") + ")")
      }
    }
    let seen-tier-cmds = (:)
    for vt in valid-tiers {
      let c = r.tier_probes.at(vt, default: "").trim()
      if c != "" {
        if c in seen-tier-cmds {
          errors.push("req '" + r.id + "': tier '" + vt + "' reuses identical probe command as tier '" + seen-tier-cmds.at(c) + "' (each tier must invoke its own distinct verification tool/command)")
        } else {
          seen-tier-cmds.insert(c, vt)
        }
      } else if r.probes.len() > 0 {
        errors.push("req '" + r.id + "': probes dictionary missing non-empty command for declared tier '" + vt + "'")
      }
    }
    if type(r.probe_rev) != int or r.probe_rev < 1 {
      errors.push("req '" + r.id + "': probe-rev must be an integer >= 1 (got " + str(r.probe_rev) + ")")
    }
  }

  for t in todos {
    if t.status not in TODO-STATUSES {
      errors.push("todo '" + t.id + "': invalid status '" + str(t.status) + "'")
    }
  }

  let probe-slot-owner = (:)
  for p in probes {
    if p.status not in PROBE-STATUSES {
      errors.push("probe-run '" + p.id + "': invalid status '" + _to-s(p.status) + "' (must explicitly set pass|fail|skip)")
    }
    if p.tier not in VERIFY-TIERS {
      errors.push("probe-run '" + p.id + "': invalid tier '" + _to-s(p.tier) + "' (must explicitly set fv|live|regression|point)")
    }
    if not is-valid-utc(p.ts) {
      errors.push("probe-run '" + p.id + "': ts '" + str(p.ts) + "' is not a valid ISO 8601 basic UTC timestamp (YYYYMMDDTHHMMSSZ)")
    }
    if type(p.seq) != int or p.seq < 0 {
      errors.push("probe-run '" + p.id + "': seq must be a non-negative integer (got " + str(p.seq) + ")")
    }
    if type(p.probe_rev) != int or p.probe_rev < 1 {
      errors.push("probe-run '" + p.id + "': probe-rev must be an integer >= 1 (got " + str(p.probe_rev) + ")")
    }
    if p.status in ("pass", "fail") and p.cmd.trim() == "" {
      errors.push("probe-run '" + p.id + "': status '" + p.status + "' requires non-empty cmd")
    }
    if p.status == "skip" and p.note.trim() == "" {
      errors.push("probe-run '" + p.id + "': status 'skip' requires non-empty note explaining reason")
    }
    if is-valid-utc(p.ts) and type(p.seq) == int and p.seq >= 0 {
      for tid in p.targets {
        let slot = tid + "\u{0}" + p.ts + "\u{0}" + str(p.seq)
        if slot in probe-slot-owner {
          errors.push("ambiguous probe ordering: '" + probe-slot-owner.at(slot) + "' and '" + p.id + "' share target '" + tid + "', ts '" + p.ts + "', seq " + str(p.seq) + " — increment seq or use distinct UTC timestamps")
        } else {
          probe-slot-owner.insert(slot, p.id)
        }
      }
    }
  }

  for d in deltas {
    if d.kind not in DELTA-KINDS {
      errors.push("delta '" + d.id + "': invalid kind '" + str(d.kind) + "'")
    }
    if not is-valid-utc(d.ts) {
      errors.push("delta '" + d.id + "': ts '" + str(d.ts) + "' is not a valid ISO 8601 basic UTC timestamp (YYYYMMDDTHHMMSSZ)")
    }
  }

  for ci in cicds {
    if ci.goals.len() == 0 {
      errors.push("cicd '" + ci.id + "': must link at least one goal via goals:")
    }
    for gid in ci.goals {
      if gid not in goal-map {
        errors.push("cicd '" + ci.id + "': unknown goal '" + _to-s(gid) + "'")
      }
    }
    if type(ci.provider) != str or ci.provider.trim() == "" {
      errors.push("cicd '" + ci.id + "': provider must be non-empty")
    }
    if ci.configs.len() == 0 {
      errors.push("cicd '" + ci.id + "': configs must list at least one relative pipeline file path")
    } else {
      for cfg in ci.configs {
        if type(cfg) != str or cfg.trim() == "" or cfg.trim().starts-with("/") {
          errors.push("cicd '" + ci.id + "': config path '" + _to-s(cfg) + "' must be a non-empty relative path")
        }
      }
    }
    if ci.triggers.len() == 0 or ci.triggers.any(tr => type(tr) != str or tr.trim() == "") {
      errors.push("cicd '" + ci.id + "': triggers must be a non-empty array of trigger names")
    }
    if ci.ci_steps.len() == 0 or ci.ci_steps.any(st => type(st) != str or st.trim() == "") {
      errors.push("cicd '" + ci.id + "': ci-steps must be a non-empty array")
    }
    if ci.cd_mode not in CD-MODES {
      errors.push("cicd '" + ci.id + "': invalid cd-mode '" + _to-s(ci.cd_mode) + "' (expected " + CD-MODES.join("|") + ")")
    }
    if ci.cd_steps.len() == 0 or ci.cd_steps.any(st => type(st) != str or st.trim() == "") {
      errors.push("cicd '" + ci.id + "': cd-steps must be a non-empty array")
    }
    let rb = if type(ci.rollback) == str { ci.rollback.trim() } else { "" }
    if rb == "" or lower(rb) in BANNED-JUSTIFICATIONS or rb.len() < 12 {
      errors.push("cicd '" + ci.id + "': rollback must be substantive (>= 12 chars, non-placeholder)")
    }
    if type(ci.probe) != str or ci.probe.trim() == "" {
      errors.push("cicd '" + ci.id + "': probe command must be non-empty")
    }
    if type(ci.probe_rev) != int or ci.probe_rev < 1 {
      errors.push("cicd '" + ci.id + "': probe-rev must be an integer >= 1 (got " + _to-s(ci.probe_rev) + ")")
    }
  }

  for g in goals {
    if not cicds.any(ci => g.id in ci.goals) {
      errors.push("goal '" + g.id + "': missing #cicd pipeline specification linked via cicd.goals")
    }
  }

  // 5. Fixed 4-source evidence completeness per goal (cannot be bypassed by empty field)
  for g in goals {
    let goal-ev-kinds = (:)
    for ev in evidences {
      if g.id in ev.goals {
        goal-ev-kinds.insert(ev.kind, true)
      }
    }
    for k in EVIDENCE-KINDS {
      if k not in goal-ev-kinds {
        errors.push("goal '" + g.id + "': missing required evidence kind '" + k + "' linked via evidence.goals")
      }
    }
  }

  // 6. Algorithm formula flag, 4-prior completeness & structured deviation justification
  for a in algos {
    if type(a.formula) != bool {
      errors.push("algo '" + a.id + "': field 'formula' must be explicitly true or false (whether operator involves explicit mathematical formulas)")
    } else if a.formula == true {
      let covering-fv-reqs = reqs.filter(r => {
        if r.algo != a.id or r.formula != true {
          false
        } else {
          let active-ts = todos.filter(t => r.id in t.reqs and t.status != "dropped")
          active-ts.len() > 0
        }
      })
      if covering-fv-reqs.len() == 0 {
        errors.push("algo '" + a.id + "': formula: true requires at least one linked #req (algo: \"" + a.id + "\") with formula: true, 'fv' verification, and a non-dropped #todo")
      }
    }
    if a.evidence.len() == 0 {
      errors.push("algo '" + a.id + "': must cite at least one evidence ID")
    }
    for eid in a.evidence {
      if eid not in ev-map {
        errors.push("algo '" + a.id + "': unknown evidence '" + eid + "'")
      }
    }
    for pk in PRIOR-KEYS {
      if pk not in a.priors {
        errors.push("algo '" + a.id + "': missing prior '" + pk + "'")
      } else {
        let pv = a.priors.at(pk)
        let mode = pv.at("mode", default: "")
        let basis = pv.at("basis", default: "").trim()
        let pevs = pv.at("evidence", default: ())
        let just = pv.at("justification", default: "").trim()
        if mode not in PRIOR-MODES {
          errors.push("algo '" + a.id + "' prior '" + pk + "': invalid mode '" + mode + "' (expected adopted|deviated)")
        } else if mode == "deviated" {
          if basis not in DEVIATION-BASES {
            errors.push("algo '" + a.id + "' prior '" + pk + "': deviated mode requires basis in (" + DEVIATION-BASES.join("|") + ")")
          }
          if just == "" or lower(just) in BANNED-JUSTIFICATIONS or just.len() < 12 {
            errors.push("algo '" + a.id + "' prior '" + pk + "': deviated justification must be substantive (>= 12 chars, non-placeholder)")
          }
          for pe in pevs {
            if pe not in ev-map and pe not in probe-map {
              errors.push("algo '" + a.id + "' prior '" + pk + "': unknown deviation evidence '" + str(pe) + "'")
            }
          }
          if basis in EVIDENCED-BASES and pevs.len() == 0 {
            errors.push("algo '" + a.id + "' prior '" + pk + "': basis '" + basis + "' requires citing at least one evidence/probe ID")
          }
        }
      }
    }
  }

  // 7. Referential integrity across modules, functions, reqs, todos, probes, deltas
  let mod-edges = ()
  let fn-nodes = ()
  let fn-edges = ()

  for m in modules {
    if m.layer not in layer-by-id {
      errors.push("module '" + m.id + "': unknown layer '" + m.layer + "'")
    }
    let dep-set = (:)
    for d in m.deps {
      dep-set.insert(d, true)
      if d not in mod-by-id {
        errors.push("module '" + m.id + "': unknown dependency module '" + d + "'")
      } else {
        mod-edges.push((m.id, d))
      }
    }

    let local-fns = mod-fns-map.at(m.id)
    for f in m.fns {
      if type(f.name) == str and f.name.trim() != "" {
        let full-fn = m.id + "::" + f.name
        fn-nodes.push(full-fn)
        for fd in f.deps {
          if fd.contains("::") {
            let parts = fd.split("::")
            let tmod = parts.at(0)
            let tfn = parts.slice(1).join("::")
            if tmod not in mod-by-id {
              errors.push("fn '" + full-fn + "': unknown target module '" + tmod + "' in dep '" + fd + "'")
            } else {
              if tmod != m.id and tmod not in dep-set {
                errors.push("fn '" + full-fn + "': cross-module dep '" + fd + "' missing from module.deps of '" + m.id + "'")
              }
              if tfn not in mod-fns-map.at(tmod) {
                errors.push("fn '" + full-fn + "': unknown target function '" + fd + "'")
              } else {
                fn-edges.push((full-fn, fd))
              }
            }
          } else {
            if fd not in local-fns {
              errors.push("fn '" + full-fn + "': unknown local function dep '" + fd + "'")
            } else {
              fn-edges.push((full-fn, m.id + "::" + fd))
            }
          }
        }
      }
    }
  }

  for r in reqs {
    if r.goal not in goal-map {
      errors.push("req '" + r.id + "': unknown goal '" + r.goal + "'")
    }
    if r.algo != none and r.algo not in algo-map {
      errors.push("req '" + r.id + "': unknown algo '" + r.algo + "'")
    } else if r.algo != none and r.algo in algo-by-id {
      let la = algo-by-id.at(r.algo)
      if r.formula == true and la.formula == false {
        errors.push("req '" + r.id + "': sets formula: true, but linked algo '" + r.algo + "' sets formula: false")
      }
    }
    for eid in r.evidence {
      if eid not in ev-map {
        errors.push("req '" + r.id + "': unknown evidence '" + eid + "'")
      }
    }
    for o in r.owners {
      if o.contains("::") {
        let parts = o.split("::")
        let om = parts.at(0)
        let ofn = parts.slice(1).join("::")
        if om not in mod-by-id {
          errors.push("req '" + r.id + "': unknown owner module '" + om + "'")
        } else if ofn not in mod-fns-map.at(om) {
          errors.push("req '" + r.id + "': unknown owner function '" + o + "'")
        }
      } else if o not in mod-by-id {
        errors.push("req '" + r.id + "': unknown owner module '" + o + "'")
      }
    }
  }

  let todo-edges = ()
  for t in todos {
    for rid in t.reqs {
      if rid not in req-map {
        errors.push("todo '" + t.id + "': unknown req '" + rid + "'")
      }
    }
    for mid in t.modules {
      if mid not in mod-map {
        errors.push("todo '" + t.id + "': unknown module '" + mid + "'")
      }
    }
    for dep in t.deps {
      if dep not in todo-map {
        errors.push("todo '" + t.id + "': unknown dependency todo '" + dep + "'")
      } else {
        todo-edges.push((t.id, dep))
      }
    }
  }

  for p in probes {
    if p.targets.len() == 0 {
      errors.push("probe-run '" + p.id + "': targets must not be empty")
    }
    for tid in p.targets {
      if tid not in req-map and tid not in todo-map and tid not in cicd-map {
        errors.push("probe-run '" + p.id + "': target '" + tid + "' is neither a req, todo, nor cicd")
      } else if tid in req-by-id and p.tier in VERIFY-TIERS {
        let tr = req-by-id.at(tid)
        if p.tier not in tr.verify_tier {
          errors.push("probe-run '" + p.id + "': tier '" + p.tier + "' is not declared in target req '" + tid + "' verify-tier (" + _join-s(tr.verify_tier, ", ") + ")")
        }
      } else if tid in cicd-by-id {
        if p.tier in VERIFY-TIERS and p.tier != "live" {
          errors.push("probe-run '" + p.id + "': target cicd '" + tid + "' requires tier 'live' (got '" + p.tier + "')")
        }
        if p.status == "pass" and p.artifact.trim() == "" {
          errors.push("probe-run '" + p.id + "': passing cicd probe for '" + tid + "' requires non-empty artifact (CI run URL/ID or log path)")
        }
      }
    }
  }

  for d in deltas {
    for eid in d.evidence {
      if eid not in ev-map and eid not in probe-map {
        errors.push("delta '" + d.id + "': unknown evidence/probe '" + eid + "'")
      }
    }
    for tid in d.targets {
      if tid not in global-owner {
        errors.push("delta '" + d.id + "': unknown target '" + tid + "'")
      }
    }
  }

  // 8. Dual DAG (exact SCC members only) + Layer monotonicity + Anti-flat checks
  let mod-dag = kahn-check(modules.map(m => m.id), mod-edges)
  if not mod-dag.acyclic {
    errors.push("module DAG cycle detected involving: " + mod-dag.cycle_nodes.join(", "))
  }

  let fn-dag = kahn-check(fn-nodes, fn-edges)
  if not fn-dag.acyclic {
    errors.push("function call DAG cycle detected involving: " + fn-dag.cycle_nodes.join(", "))
  }

  for m in modules {
    if m.layer in layer-by-id and type(layer-by-id.at(m.layer).rank) == int and layer-by-id.at(m.layer).rank >= 0 {
      let src-rank = layer-by-id.at(m.layer).rank
      if src-rank == 0 and m.deps.len() > 0 {
        errors.push("layer violation: L0 module '" + m.id + "' must have zero efferent deps (has: " + m.deps.join(", ") + ")")
      }
      for d in m.deps {
        if d in mod-by-id and mod-by-id.at(d).layer in layer-by-id and type(layer-by-id.at(mod-by-id.at(d).layer).rank) == int {
          let dst-rank = layer-by-id.at(mod-by-id.at(d).layer).rank
          if src-rank < dst-rank {
            errors.push("upward layer violation: '" + m.id + "' (L" + str(src-rank) + ") depends on '" + d + "' (L" + str(dst-rank) + ")")
          } else if src-rank == dst-rank and src-rank > 0 {
            warnings.push("same-layer coupling: '" + m.id + "' and '" + d + "' both sit in L" + str(src-rank))
          }
        }
      }
    }
  }

  let used-layers = dedup-arr(modules.map(m => m.layer).filter(lid => lid in layer-by-id))
  if modules.len() >= 3 and used-layers.len() < 2 {
    errors.push("anti-flat violation: " + str(modules.len()) + " modules collapsed into " + str(used-layers.len()) + " layer(s)")
  }
  let dir-counts = (:)
  let dir-depths = (:)
  for m in modules {
    let dir = parent-dir(m.path)
    dir-counts.insert(dir, dir-counts.at(dir, default: 0) + 1)
    dir-depths.insert(dir, path-depth(m.path))
  }
  for (dir, cnt) in dir-counts.pairs() {
    let depth = dir-depths.at(dir)
    if depth <= 1 and cnt >= 4 {
      errors.push("anti-flat violation: flat directory '" + dir + "' contains " + str(cnt) + " modules at depth " + str(depth))
    } else if cnt > 6 {
      warnings.push("directory width warning: '" + dir + "' directly contains " + str(cnt) + " modules (> 6)")
    }
  }

  // 9. TODO DAG & mandatory RFC 2119 coverage
  let todo-dag = kahn-check(todos.map(t => t.id), todo-edges)
  if not todo-dag.acyclic {
    errors.push("todo DAG cycle detected involving: " + todo-dag.cycle_nodes.join(", "))
  }

  let mandatory-total = reqs.filter(r => r.rfc in MANDATORY-RFC).len()
  if reqs.len() > 0 and mandatory-total == 0 {
    let has-scope-waiver = deltas.any(d => d.kind == "scope" and d.targets.any(tid => tid in goal-map))
    if not has-scope-waiver {
      errors.push("zero mandatory (MUST/SHALL/REQUIRED) requirements declared; add at least one or justify with #delta(kind: \"scope\", targets: (\"<goal-id>\",))")
    }
  }

  // 9b. Abstraction-level commit chain & CI/CD delivery validation
  let delivery = derive-delivery(cicds, commits, probes)
  let commit-edges = ()
  let children-by-parent = (:)
  let seen-shas = (:)
  for c in commits {
    if type(c.sha) != str or lower(c.sha.trim()).match(SHA-RE) == none {
      errors.push("commit '" + c.id + "': sha '" + _to-s(c.sha) + "' must be a 7..40 hex git SHA")
    } else {
      let nsha = lower(c.sha.trim())
      if nsha in seen-shas {
        errors.push("commit '" + c.id + "': duplicate sha '" + nsha + "' (already used by '" + seen-shas.at(nsha) + "')")
      } else {
        seen-shas.insert(nsha, c.id)
      }
    }
    if not is-valid-utc(c.ts) {
      errors.push("commit '" + c.id + "': ts '" + _to-s(c.ts) + "' is not a valid ISO 8601 basic UTC timestamp (YYYYMMDDTHHMMSSZ)")
    }
    if c.kind not in COMMIT-KINDS {
      errors.push("commit '" + c.id + "': invalid kind '" + _to-s(c.kind) + "' (expected " + COMMIT-KINDS.join("|") + ")")
    }
    if type(c.scope) != str or c.scope.trim() == "" {
      errors.push("commit '" + c.id + "': scope must be non-empty")
    }
    let subj = if type(c.subject) == str { c.subject.trim() } else { "" }
    let lsubj = lower(subj)
    if subj.len() < 10 or lsubj in BANNED-COMMIT-SUBJECTS or lsubj.match(WIP-SUBJECT-RE) != none {
      errors.push("commit '" + c.id + "': subject must be descriptive (>= 10 chars, no WIP/fixup/noise subjects; got '" + subj + "')")
    }
    if c.ci_status not in CI-STATUSES {
      errors.push("commit '" + c.id + "': invalid ci-status '" + _to-s(c.ci_status) + "' (expected " + CI-STATUSES.join("|") + ")")
    } else if c.ci_status == "pass" and c.ci_ref.trim() == "" {
      errors.push("commit '" + c.id + "': ci-status 'pass' requires non-empty ci-ref (CI run URL/ID or local verification artifact)")
    }
    if c.parent != none {
      if c.parent not in commit-map {
        errors.push("commit '" + c.id + "': unknown parent commit '" + _to-s(c.parent) + "'")
      } else {
        commit-edges.push((c.id, c.parent))
        let ch = children-by-parent.at(c.parent, default: ())
        ch.push(c.id)
        children-by-parent.insert(c.parent, ch)
      }
    }
    for mid in c.modules {
      if mid not in mod-map {
        errors.push("commit '" + c.id + "': unknown module '" + _to-s(mid) + "'")
      }
    }
    for tid in c.todos {
      if tid not in todo-map {
        errors.push("commit '" + c.id + "': unknown todo '" + _to-s(tid) + "'")
      } else if todo-by-id.at(tid).status == "dropped" {
        errors.push("commit '" + c.id + "': cannot reference dropped todo '" + tid + "'")
      }
    }
    for rid in c.reqs {
      if rid not in req-map {
        errors.push("commit '" + c.id + "': unknown req '" + _to-s(rid) + "'")
      }
    }
    for cid in c.cicds {
      if cid not in cicd-map {
        errors.push("commit '" + c.id + "': unknown cicd '" + _to-s(cid) + "'")
      }
    }
    for pid in c.probes {
      if pid not in probe-map {
        errors.push("commit '" + c.id + "': unknown probe '" + _to-s(pid) + "'")
      } else if probe-by-id.at(pid).status != "pass" {
        errors.push("commit '" + c.id + "': referenced probe '" + pid + "' is not passing (status=" + _to-s(probe-by-id.at(pid).status) + ")")
      }
    }

    // Abstraction-level coherence & anti-mega-commit checks
    if c.abstraction not in layer-by-id and c.abstraction not in META-ABSTRACTIONS {
      errors.push("commit '" + c.id + "': invalid abstraction '" + _to-s(c.abstraction) + "' (expected a defined layer ID or " + META-ABSTRACTIONS.join("|") + ")")
    } else if c.abstraction in layer-by-id {
      if c.modules.len() == 0 {
        errors.push("commit '" + c.id + "': layer abstraction '" + c.abstraction + "' must reference at least one module in that layer")
      } else {
        for mid in c.modules {
          if mid in mod-by-id and mod-by-id.at(mid).layer != c.abstraction {
            errors.push("commit '" + c.id + "': abstraction '" + c.abstraction + "' cannot mix module '" + mid + "' from layer '" + mod-by-id.at(mid).layer + "'")
          }
        }
      }
      if c.probes.len() == 0 {
        errors.push("commit '" + c.id + "': layer commit '" + c.abstraction + "' must cite at least one passing #probe-run for bisectability")
      }
    } else if c.abstraction == "cross-layer" {
      let c-layers = dedup-arr(c.modules.filter(mid => mid in mod-by-id).map(mid => mod-by-id.at(mid).layer))
      if c-layers.len() < 2 {
        errors.push("commit '" + c.id + "': abstraction 'cross-layer' requires modules spanning >= 2 layers (found " + str(c-layers.len()) + ")")
      }
      let crat = if type(c.rationale) == str { c.rationale.trim() } else { "" }
      if crat == "" or lower(crat) in BANNED-JUSTIFICATIONS or crat.len() < 12 {
        errors.push("commit '" + c.id + "': cross-layer commit requires substantive rationale (>= 12 chars, non-placeholder)")
      }
      if c.probes.len() == 0 {
        errors.push("commit '" + c.id + "': cross-layer commit must cite at least one passing #probe-run for bisectability")
      }
      let split-code-commits = commits.filter(x => x.modules.len() > 0).len()
      if used-layers.len() >= 2 and c-layers.len() >= used-layers.len() and not (c.kind == "refactor" and split-code-commits >= 2) {
        errors.push("mega-commit violation: commit '" + c.id + "' collapses all " + str(c-layers.len()) + " used layers (" + c-layers.join(", ") + ") into a single commit; split by abstraction layer")
      } else {
        warnings.push("cross-layer commit: '" + c.id + "' spans layers (" + c-layers.join(", ") + ") — verify it cannot be decomposed cleanly")
      }
    } else {
      // Meta-abstraction plane: spec | ci | docs | release
      if c.modules.len() > 0 {
        errors.push("commit '" + c.id + "': meta abstraction '" + c.abstraction + "' must not mix production modules (" + c.modules.join(", ") + "); keep code and " + c.abstraction + " commits separate")
      }
      if c.abstraction == "ci" {
        if c.cicds.len() == 0 {
          errors.push("commit '" + c.id + "': abstraction 'ci' must reference at least one #cicd ID in cicds:")
        }
        if c.probes.len() == 0 {
          errors.push("commit '" + c.id + "': abstraction 'ci' must cite at least one passing #probe-run")
        }
      }
      if c.abstraction not in ("spec", "docs", "release") and c.modules.len() == 0 and c.todos.len() == 0 and c.reqs.len() == 0 and c.cicds.len() == 0 {
        errors.push("commit '" + c.id + "': commit must reference at least one module, todo, req, or cicd")
      }
    }
  }

  let commit-dag = if commits.len() == 0 {
    (acyclic: true, topo_order: (), cycle_nodes: (), cycle_sccs: (), blocked_nodes: ())
  } else {
    kahn-check(commits.map(c => c.id), commit-edges)
  }
  if commits.len() > 0 {
    if not commit-dag.acyclic {
      errors.push("commit chain cycle detected involving: " + commit-dag.cycle_nodes.join(", "))
    }
    let roots = commits.filter(c => c.parent == none)
    if roots.len() != 1 {
      errors.push("commit chain must have exactly 1 root (parent: none); found " + str(roots.len()))
    }
    for (pid, ch) in children-by-parent.pairs() {
      if ch.len() > 1 {
        errors.push("commit chain forks at '" + pid + "' (children: " + ch.join(", ") + "); rebase into a linear commit chain")
      }
    }
    for c in commits {
      if c.parent != none and c.parent in commit-by-id {
        let par = commit-by-id.at(c.parent)
        if is-valid-utc(c.ts) and is-valid-utc(par.ts) and c.ts < par.ts {
          errors.push("commit '" + c.id + "': ts '" + c.ts + "' predates parent '" + par.id + "' ts '" + par.ts + "'")
        }
      }
    }
    if delivery.chain_linear {
      let pos-map = (:)
      for (idx, cid) in delivery.commit_order.enumerate() {
        pos-map.insert(cid, idx)
      }
      let first-mod-pos = (:)
      let first-todo-pos = (:)
      let todo-commit-counts = (:)
      for cid in delivery.commit_order {
        let cm = commit-by-id.at(cid)
        let p = pos-map.at(cid)
        for mid in cm.modules {
          if mid not in first-mod-pos {
            first-mod-pos.insert(mid, p)
          }
        }
        for tid in cm.todos {
          if tid not in first-todo-pos {
            first-todo-pos.insert(tid, p)
          }
          todo-commit-counts.insert(tid, todo-commit-counts.at(tid, default: 0) + 1)
        }
      }
      for m in modules {
        if m.id in first-mod-pos {
          let mpos = first-mod-pos.at(m.id)
          for dep in m.deps {
            if dep in first-mod-pos and first-mod-pos.at(dep) > mpos {
              errors.push("commit-chain topological violation: module '" + m.id + "' is committed in '" + delivery.commit_order.at(mpos) + "' before its dependency '" + dep + "' in '" + delivery.commit_order.at(first-mod-pos.at(dep)) + "'")
            }
          }
        }
      }
      for t in todos {
        if t.id in first-todo-pos {
          let tpos = first-todo-pos.at(t.id)
          for dep in t.deps {
            if dep in first-todo-pos and first-todo-pos.at(dep) > tpos {
              errors.push("commit-chain todo-order violation: todo '" + t.id + "' is committed in '" + delivery.commit_order.at(tpos) + "' before its dependency '" + dep + "' in '" + delivery.commit_order.at(first-todo-pos.at(dep)) + "'")
            }
          }
        }
      }
      for (tid, cnt) in todo-commit-counts.pairs() {
        if cnt > 3 and not deltas.any(d => tid in d.targets) {
          warnings.push("possible commit micro-fragmentation: todo '" + tid + "' spans " + str(cnt) + " commits (> 3); consider squashing into coherent abstraction-level commits")
        }
      }
    }
  }

  let vcrm = derive-vcrm(reqs)
  let rvtm = derive-rvtm(reqs, todos, probes)
  let metrics = derive-coupling-metrics(modules, reqs)

  let rvtm-by-id = (:)
  for row in rvtm {
    rvtm-by-id.insert(row.req_id, row)
  }

  for row in rvtm {
    let r = req-by-id.at(row.req_id)
    let active-todos = row.todo_statuses.filter(s => s != "dropped")
    if r.binary == true and "live" in r.verify_tier and r.tier_probes.at("live", default: "").trim() == "" {
      errors.push("req '" + r.id + "': binary: true requires a non-empty 'live' probe command")
    }
    if r.formula == true and "fv" in r.verify_tier and r.tier_probes.at("fv", default: "").trim() == "" {
      errors.push("req '" + r.id + "': formula: true requires a non-empty 'fv' probe command")
    }
    if r.rfc in MANDATORY-RFC {
      if r.owners.len() == 0 {
        errors.push("mandatory req '" + r.id + "' (" + r.rfc + "): missing owner module/fn")
      }
      if r.evidence.len() == 0 {
        errors.push("mandatory req '" + r.id + "' (" + r.rfc + "): missing evidence")
      }
      if r.verify_tier.len() == 0 {
        errors.push("mandatory req '" + r.id + "' (" + r.rfc + "): missing probe command")
      } else {
        for vt in r.verify_tier {
          if vt in VERIFY-TIERS and r.tier_probes.at(vt, default: "").trim() == "" {
            errors.push("mandatory req '" + r.id + "' (" + r.rfc + "): missing probe command for verify-tier '" + vt + "'")
          }
        }
      }
      if active-todos.len() == 0 {
        errors.push("mandatory req '" + r.id + "' (" + r.rfc + "): no non-dropped todo covers it")
      }
    }
    // RVTM / VCRM cohesion & scatter diagnostics
    if row.scatter > 2 {
      warnings.push("high requirement scatter: req '" + row.req_id + "' spans " + str(row.scatter) + " modules (" + row.owner_modules.join(", ") + ")")
    }
  }

  for mm in metrics.modules {
    if mm.ce > 4 {
      warnings.push("high efferent coupling: module '" + mm.id + "' has Ce=" + str(mm.ce) + " (> 4)")
    }
    if (mm.intra_edges + mm.inter_edges) > 0 and mm.cohesion < 0.3 {
      warnings.push("low intra-module cohesion: module '" + mm.id + "' cohesion=" + str(mm.cohesion) + " (< 0.3)")
    }
  }

  // 10. Dynamic state checks (phase == sync | post)
  if phase in ("sync", "post") {
    for t in todos {
      if t.status == "verified" {
        for dep in t.deps {
          if dep in todo-by-id and todo-by-id.at(dep).status != "verified" {
            errors.push("sync violation: verified todo '" + t.id + "' has unverified dep '" + dep + "' (" + todo-by-id.at(dep).status + ")")
          }
        }
        if t.reqs.len() > 0 {
          for rid in t.reqs {
            if rid in rvtm-by-id {
              let row = rvtm-by-id.at(rid)
              if row.latest_status != "pass" or not row.cmd_matched {
                errors.push("sync violation: verified todo '" + t.id + "' req '" + rid + "' lacks direct matching passing probe (status=" + row.latest_status + ", matched=" + (if row.cmd_matched { "true" } else { "false" }) + ")")
              }
            }
          }
        } else {
          let tp = latest-probe-for(t.id, probes)
          if tp == none or tp.status != "pass" or tp.cmd.trim() == "" {
            errors.push("sync violation: verified todo '" + t.id + "' has no direct passing probe-run with non-empty cmd")
          }
        }
      }
    }
  }

  // 11. Post delivery closure checks (phase == post)
  if phase == "post" {
    for t in todos {
      if t.status == "blocked" {
        errors.push("post violation: todo '" + t.id + "' is still blocked")
      }
    }
    for row in rvtm {
      let r = req-by-id.at(row.req_id)
      let active-todos = row.todo_statuses.filter(s => s != "dropped")
      if r.rfc in MANDATORY-RFC {
        if row.latest_status != "pass" or not row.cmd_matched {
          errors.push("post violation: mandatory req '" + r.id + "' direct probe status is '" + row.latest_status + "' (matched=" + (if row.cmd_matched { "true" } else { "false" }) + ")")
        }
        for tid in row.todo_ids {
          let ts = todo-by-id.at(tid).status
          if ts != "dropped" and ts != "verified" {
            errors.push("post violation: mandatory req '" + r.id + "' has unverified todo '" + tid + "' (" + ts + ")")
          }
        }
      } else if active-todos.len() > 0 {
        if r.binary == true {
          let live-res = row.tier_results.filter(tr => tr.tier == "live")
          if live-res.len() == 0 or live-res.at(0).status != "pass" or not live-res.at(0).cmd_matched {
            errors.push("post violation: active binary req '" + r.id + "' (binary: true) must pass 'live' verification before closure")
          }
        }
        if r.formula == true {
          let fv-res = row.tier_results.filter(tr => tr.tier == "fv")
          if fv-res.len() == 0 or fv-res.at(0).status != "pass" or not fv-res.at(0).cmd_matched {
            errors.push("post violation: active formula req '" + r.id + "' (formula: true) must pass 'fv' verification before closure")
          }
        }
      }
    }
    if commits.len() == 0 {
      errors.push("post violation: commit chain is empty; record verified abstraction-level #commit entries in state/commits.typ")
    } else {
      for c in commits {
        if c.ci_status in ("pending", "fail") {
          errors.push("post violation: commit '" + c.id + "' has non-passing ci-status '" + _to-s(c.ci_status) + "'")
        }
      }
      if delivery.chain_tip != none {
        let tip = commit-by-id.at(delivery.chain_tip)
        if tip.ci_status != "pass" {
          errors.push("post violation: commit chain tip '" + tip.id + "' must have ci-status 'pass' with ci-ref (got '" + _to-s(tip.ci_status) + "')")
        }
      }
      let committed-todos = (:)
      let committed-reqs = (:)
      let committed-cicds = (:)
      for c in commits {
        for tid in c.todos { committed-todos.insert(tid, true) }
        for rid in c.reqs { committed-reqs.insert(rid, true) }
        for cid in c.cicds { committed-cicds.insert(cid, true) }
      }
      for t in todos {
        if t.status == "verified" and t.id not in committed-todos {
          errors.push("post violation: verified todo '" + t.id + "' is not covered by any #commit in the commit chain")
        }
      }
      for row in rvtm {
        let r = req-by-id.at(row.req_id)
        let active-todos = row.todo_statuses.filter(s => s != "dropped")
        let req-obligated = r.rfc in MANDATORY-RFC or (active-todos.len() > 0 and (r.binary == true or r.formula == true))
        if req-obligated and r.id not in committed-reqs {
          errors.push("post violation: req '" + r.id + "' is not covered by any #commit in the commit chain")
        }
      }
      for ci in cicds {
        if ci.id not in committed-cicds {
          errors.push("post violation: cicd '" + ci.id + "' is not covered by any #commit in the commit chain")
        }
      }
    }
    for crow in delivery.cicd {
      if crow.latest_status != "pass" or not crow.cmd_matched or not crow.artifact_present {
        errors.push("post violation: cicd '" + crow.cicd_id + "' lacks a matching passing 'live' probe-run with artifact (status=" + crow.latest_status + ", matched=" + _to-s(crow.cmd_matched) + ", artifact=" + _to-s(crow.artifact_present) + ")")
      }
    }
  }

  let ok = errors.len() == 0 and (not strict or warnings.len() == 0)
  let verified-count = todos.filter(t => t.status == "verified").len()
  let mandatory-pass = rvtm.filter(row => req-by-id.at(row.req_id).rfc in MANDATORY-RFC and row.latest_status == "pass" and row.cmd_matched).len()
  let fv-reqs = reqs.filter(r => "fv" in r.verify_tier).len()
  let live-reqs = reqs.filter(r => "live" in r.verify_tier).len()
  let binary-reqs = reqs.filter(r => r.binary == true).len()
  let formula-reqs = reqs.filter(r => r.formula == true).len()
  let cicds-pass = delivery.cicd.filter(c => c.latest_status == "pass" and c.cmd_matched and c.artifact_present).len()
  let commits-ci-pass = commits.filter(c => c.ci_status in ("pass", "covered")).len()
  let commit-chain-valid = commit-dag.acyclic and delivery.chain_linear

  (
    report: (
      phase: phase,
      strict: strict,
      ok: ok,
      error_count: errors.len(),
      warning_count: warnings.len(),
      errors: errors,
      warnings: warnings,
      summary: (
        goals: goals.len(),
        evidences: evidences.len(),
        algos: algos.len(),
        layers: layers.len(),
        modules: modules.len(),
        fns: metrics.summary.fn_count,
        reqs: reqs.len(),
        mandatory_reqs: mandatory-total,
        mandatory_pass: mandatory-pass,
        binary_reqs: binary-reqs,
        formula_reqs: formula-reqs,
        fv_reqs: fv-reqs,
        live_reqs: live-reqs,
        todos: todos.len(),
        todos_verified: verified-count,
        probes: probes.len(),
        deltas: deltas.len(),
        cicds: cicds.len(),
        cicds_pass: cicds-pass,
        commits: commits.len(),
        commits_ci_pass: commits-ci-pass,
        commit_chain_valid: commit-chain-valid,
        module_dag_acyclic: mod-dag.acyclic,
        fn_dag_acyclic: fn-dag.acyclic,
        todo_dag_acyclic: todo-dag.acyclic,
        avg_scatter: metrics.summary.avg_scatter,
        avg_cohesion: metrics.summary.avg_cohesion,
      ),
    ),
    vcrm: vcrm,
    rvtm: rvtm,
    metrics: metrics,
    delivery: delivery,
  )
}

// --- Compact visual dashboard & matrix renderers ---

#let render-dashboard(report, metrics) = {
  let badge-col = if report.ok { rgb("#2d6a4f") } else { rgb("#9b2226") }
  let badge-txt = if report.ok { "PASS" } else { "FAIL" }
  let s = report.summary
  block(
    width: 100%,
    stroke: 1pt + badge-col,
    inset: 8pt,
    radius: 3pt,
    fill: badge-col.lighten(93%),
  )[
    #set text(size: 8.5pt)
    #grid(
      columns: (auto, 1fr, auto),
      column-gutter: 8pt,
      align: horizon,
      box(fill: badge-col, inset: (x: 6pt, y: 2pt), radius: 2pt, text(fill: white, weight: "bold", badge-txt)),
      strong("Gate Phase: " + upper(report.phase) + if report.strict { " (STRICT)" } else { "" }),
      raw("errors=" + str(report.error_count) + "  warnings=" + str(report.warning_count)),
    )
    #v(4pt)
    #table(
      columns: (0.8fr, 0.95fr, 1fr, 1.05fr, 1.05fr, 0.85fr),
      stroke: 0.4pt + luma(200),
      inset: 4pt,
      fill: white,
      [*Modules / Fns*], [*DAGs (Mod/Fn/Todo)*], [*Mandatory Pass*], [*Verify (FV / Live)*], [*CI/CD & Commits*], [*Cohesion / Scatter*],
      raw(str(s.modules) + " / " + str(s.fns)),
      raw(
        (if s.module_dag_acyclic { "OK" } else { "CYCLE" }) + " / "
        + (if s.fn_dag_acyclic { "OK" } else { "CYCLE" }) + " / "
        + (if s.todo_dag_acyclic { "OK" } else { "CYCLE" })
      ),
      raw(str(s.mandatory_pass) + " / " + str(s.mandatory_reqs) + "  (TODOs " + str(s.todos_verified) + "/" + str(s.todos) + ")"),
      raw("fv=" + str(s.fv_reqs) + " (F=" + str(s.formula_reqs) + ")  live=" + str(s.live_reqs) + " (B=" + str(s.binary_reqs) + ")"),
      raw("cicd=" + str(s.cicds_pass) + "/" + str(s.cicds) + "  cmt=" + str(s.commits) + " (" + (if s.commit_chain_valid { "OK" } else { "ERR" }) + ")"),
      raw("coh=" + str(s.avg_cohesion) + "  scat=" + str(s.avg_scatter)),
    )
    #if report.errors.len() > 0 {
      v(4pt)
      text(fill: rgb("#9b2226"), weight: "bold", "Errors:")
      for err in report.errors {
        [\u{2022} #err ]
        linebreak()
      }
    }
    #if report.warnings.len() > 0 {
      v(4pt)
      text(fill: rgb("#9c4221"), weight: "bold", "Warnings:")
      for w in report.warnings {
        [\u{2022} #w ]
        linebreak()
      }
    }
  ]
}

#let _surf-tag(b, f) = {
  let parts = ()
  if b == true { parts.push("B") }
  if f == true { parts.push("F") }
  if parts.len() == 0 { "—" } else { _join-s(parts, "+") }
}

#let render-vcrm(vcrm) = {
  set text(size: 7.2pt)
  let mark(b) = if b { strong("X") } else { text(fill: luma(190), ".") }
  table(
    columns: (auto, auto, auto, auto, 14pt, 14pt, 14pt, 14pt, auto, 22pt, 1fr),
    stroke: 0.4pt + luma(205),
    inset: 3.5pt,
    align: (left, left, center, left, center, center, center, center, left, center, left),
    fill: (x, y) => if y == 0 { luma(238) } else if calc.even(y) { luma(249) } else { none },
    table.header([*Req*], [*RFC*], [*Surf*], [*Tier*], [*I*], [*A*], [*D*], [*T*], [*Level*], [*Rev*], [*Declared Probe(s)*]),
    ..vcrm.map(r => (
      raw(r.req_id),
      r.rfc,
      raw(_surf-tag(r.binary, r.formula)),
      raw(_join-s(r.verify_tiers, "+")),
      mark(r.I), mark(r.A), mark(r.D), mark(r.T),
      r.verify_level,
      raw(str(r.probe_rev)),
      raw(r.probe),
    )).flatten(),
  )
}

#let render-rvtm(rvtm) = {
  set text(size: 6.6pt)
  table(
    columns: (auto, auto, auto, 0.85fr, 24pt, 0.75fr, 1.1fr, 1.1fr, auto),
    stroke: 0.4pt + luma(205),
    inset: 3.2pt,
    fill: (x, y) => if y == 0 { luma(238) } else if calc.even(y) { luma(249) } else { none },
    table.header([*Req*], [*RFC*], [*Tier*], [*Owners*], [*Scat*], [*TODOs*], [*Declared (rev)*], [*Executed (rev)*], [*Probe Status*]),
    ..rvtm.map(r => {
      let tier-status-detail = if r.tier_results.len() > 1 {
        _join-s(
          r.tier_results.map(tr => tr.tier + ":" + tr.status + (if tr.probe_id != none { "(" + tr.probe_id + ")" } else { "" })),
          " ",
        )
      } else {
        r.latest_status + (if r.latest_probe_id != none { " (" + r.latest_probe_id + ")" } else { "" })
      }
      (
        raw(r.req_id),
        r.rfc,
        raw(_join-s(r.verify_tiers, "+")),
        raw(_join-s(r.owners, ", ")),
        raw(str(r.scatter)),
        raw(if r.todo_ids.len() > 0 { _join-s(r.todo_ids.zip(r.todo_statuses).map(((i, s)) => i + ":" + s), ", ") } else { "—" }),
        raw(r.declared_cmd + " [r" + str(r.declared_rev) + "]"),
        if r.executed_cmd != none {
          let exec-lbl = if r.tier_results.len() > 1 {
            r.executed_cmd
          } else {
            r.executed_cmd + " [r" + str(r.executed_rev) + "]"
          }
          text(
            fill: if r.cmd_matched { luma(30) } else { rgb("#9b2226") },
            raw(exec-lbl),
          )
        } else { text(fill: luma(140), "—") },
        text(
          fill: if r.latest_status == "pass" { rgb("#2d6a4f") } else if r.latest_status in ("fail", "stale") { rgb("#9b2226") } else { luma(110) },
          raw(tier-status-detail),
        ),
      )
    }).flatten(),
  )
}

#let render-coupling(metrics) = {
  set text(size: 7.8pt)
  table(
    columns: (auto, auto, 1fr, auto, auto, auto, auto, auto),
    stroke: 0.4pt + luma(205),
    inset: 4pt,
    align: (left, center, left, right, right, right, right, right),
    fill: (x, y) => if y == 0 { luma(238) } else if calc.even(y) { luma(249) } else { none },
    table.header([*Module*], [*Layer*], [*Path*], [*Ca*], [*Ce*], [*I*], [*Reqs*], [*Cohesion*]),
    ..metrics.modules.map(m => (
      raw(m.id),
      raw(m.layer),
      raw(m.path),
      raw(str(m.ca)),
      raw(str(m.ce)),
      raw(str(m.instability)),
      raw(str(m.req_count)),
      raw(str(m.cohesion)),
    )).flatten(),
  )
}

#let render-delivery(delivery) = {
  set text(size: 7pt)
  let cicd-body = if delivery.cicd.len() == 0 {
    (
      table.cell(colspan: 7, text(fill: luma(120), "(no #cicd pipeline declared)")),
    )
  } else {
    delivery.cicd.map(c => (
      raw(c.cicd_id),
      raw(c.provider),
      raw(_join-s(c.configs, ", ")),
      raw(c.cd_mode),
      raw(if c.commit_ids.len() > 0 { _join-s(c.commit_ids, ", ") } else { "—" }),
      raw(c.declared_cmd + " [r" + str(c.declared_rev) + "]"),
      text(
        fill: if c.latest_status == "pass" and c.cmd_matched and c.artifact_present { rgb("#2d6a4f") } else if c.latest_status in ("fail", "stale") { rgb("#9b2226") } else { luma(110) },
        raw(c.latest_status + (if c.latest_probe_id != none { " (" + c.latest_probe_id + ")" } else { "" })),
      ),
    )).flatten()
  }
  let commit-body = if delivery.commits.len() == 0 {
    (
      table.cell(colspan: 9, text(fill: luma(120), "(no #commit entries recorded yet)")),
    )
  } else {
    delivery.commits.map(cm => {
      let idx-lbl = if cm.index != none { str(cm.index) } else { "?" }
      let tgt-lbl = _join-s(cm.modules + cm.cicds, ", ")
      (
        raw(idx-lbl),
        raw(cm.id),
        raw(cm.sha),
        raw(cm.abstraction),
        raw(cm.kind + "(" + cm.scope + "): " + cm.subject),
        raw(if tgt-lbl != "" { tgt-lbl } else { "—" }),
        raw(if cm.reqs.len() > 0 { _join-s(cm.reqs, ", ") } else { "—" }),
        raw(if cm.probes.len() > 0 { _join-s(cm.probes, ", ") } else { "—" }),
        text(
          fill: if cm.ci_status == "pass" { rgb("#2d6a4f") } else if cm.ci_status == "covered" { rgb("#2b6cb0") } else if cm.ci_status == "fail" { rgb("#9b2226") } else { luma(110) },
          raw(cm.ci_status),
        ),
      )
    }).flatten()
  }
  [
    #table(
      columns: (auto, auto, 0.9fr, auto, 0.7fr, 1.2fr, auto),
      stroke: 0.4pt + luma(205),
      inset: 3.5pt,
      fill: (x, y) => if y == 0 { luma(238) } else if calc.even(y) { luma(249) } else { none },
      table.header([*CI/CD*], [*Provider*], [*Configs*], [*CD*], [*Commits*], [*Declared Probe (rev)*], [*Live Status*]),
      ..cicd-body,
    )
    #v(4pt)
    #table(
      columns: (18pt, auto, auto, auto, 1.3fr, 0.8fr, 0.7fr, 0.6fr, auto),
      stroke: 0.4pt + luma(205),
      inset: 3.2pt,
      fill: (x, y) => if y == 0 { luma(238) } else if calc.even(y) { luma(249) } else { none },
      table.header([*\#*], [*ID*], [*SHA*], [*Abs*], [*Kind(Scope): Subject*], [*Modules / CICDs*], [*Reqs*], [*Probes*], [*CI*]),
      ..commit-body,
    )
  ]
}
