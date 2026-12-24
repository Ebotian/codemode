// L0b: Pure RVTM, VCRM (IADT), and High-Cohesion / Low-Coupling derivations.
// All metrics derive strictly from single-source spec/ and state/ metadata.
// Ordering uses strict (ts, seq) — never probe ID tie-breaking.
// No internal imports (keeps lib/ strictly acyclic).

#let _to-str(v) = {
  if type(v) == str { v }
  else if type(v) == bool { if v { "true" } else { "false" } }
  else if v == none { "none" }
  else if type(v) in (int, float) { str(v) }
  else { repr(v) }
}

#let _dedup(items) = {
  let seen = (:)
  let out = ()
  for x in items {
    let k = _to-str(x)
    if k not in seen {
      seen.insert(k, true)
      out.push(x)
    }
  }
  out
}

#let _join-str(items, sep) = {
  if items.len() == 0 { "" } else { items.map(x => _to-str(x)).join(sep) }
}

#let owner-module(owner) = {
  owner.split("::").first()
}

// Strict chronological ordering by (ISO 8601 basic UTC ts, integer seq).
#let is-newer-probe(a, b) = {
  a.ts > b.ts or (a.ts == b.ts and a.seq > b.seq)
}

// Find chronologically latest probe whose targets explicitly include target-id.
#let latest-probe-for(target-id, probes) = {
  let best = none
  for p in probes {
    if target-id in p.targets {
      if best == none or is-newer-probe(p, best) {
        best = p
      }
    }
  }
  best
}

// Find chronologically latest probe whose targets explicitly include target-id and match tier.
#let latest-probe-for-tier(target-id, tier, probes) = {
  let best = none
  for p in probes {
    if target-id in p.targets and p.at("tier", default: "") == tier {
      if best == none or is-newer-probe(p, best) {
        best = p
      }
    }
  }
  best
}

// Evaluate direct requirement probe status across EVERY declared verify-tier on req.
// Never borrows TODO-only probes or lower-tier probes to satisfy a required tier.
// Overall status is "pass" ONLY when every declared tier has a direct, command-matching,
// probe-rev-matching latest probe with status == "pass".
// Status values: "pass" | "fail" | "skip" | "stale" | "untested".
#let latest-direct-req-probe(req, probes) = {
  let tiers = req.verify_tier
  if tiers.len() == 0 {
    (
      probe: none,
      tier_results: (),
      status: "untested",
      matched: false,
      executed_cmd: none,
      executed_rev: none,
    )
  } else {
    let tier-results = ()
    let newest-probe = none
    for t in tiers {
      let ts = _to-str(t)
      let exp-cmd = req.tier_probes.at(ts, default: "")
      let p = latest-probe-for-tier(req.id, ts, probes)
      if p != none and (newest-probe == none or is-newer-probe(p, newest-probe)) {
        newest-probe = p
      }
      if p == none {
        tier-results.push((
          tier: ts,
          declared_cmd: exp-cmd,
          declared_rev: req.probe_rev,
          executed_cmd: none,
          executed_rev: none,
          cmd_matched: false,
          probe_id: none,
          probe_ts: none,
          probe_seq: none,
          status: "untested",
        ))
      } else {
        let matched = (
          exp-cmd.trim() != ""
          and p.cmd.trim() != ""
          and p.cmd.trim() == exp-cmd.trim()
          and p.probe_rev == req.probe_rev
        )
        let st = if p.status == "fail" {
          "fail"
        } else if not matched {
          "stale"
        } else {
          p.status
        }
        tier-results.push((
          tier: ts,
          declared_cmd: exp-cmd,
          declared_rev: req.probe_rev,
          executed_cmd: p.cmd,
          executed_rev: p.probe_rev,
          cmd_matched: matched,
          probe_id: p.id,
          probe_ts: p.ts,
          probe_seq: p.seq,
          status: st,
        ))
      }
    }

    let rogue-fail = probes.any(p => req.id in p.targets and p.at("tier", default: "") not in tiers and p.status == "fail")
    let statuses = tier-results.map(tr => tr.status)
    let all-matched = tier-results.all(tr => tr.cmd_matched) and not rogue-fail
    let overall-status = if rogue-fail or "fail" in statuses {
      "fail"
    } else if "stale" in statuses {
      "stale"
    } else if "untested" in statuses {
      "untested"
    } else if "skip" in statuses {
      "skip"
    } else {
      "pass"
    }

    let exec-cmd = if tiers.len() == 1 {
      tier-results.at(0).executed_cmd
    } else if tier-results.any(tr => tr.executed_cmd != none) {
      _join-str(
        tier-results.map(tr => tr.tier + ": " + (
          if tr.executed_cmd != none {
            tr.executed_cmd + " [r" + str(tr.executed_rev) + "]"
          } else {
            "—"
          }
        )),
        " | ",
      )
    } else {
      none
    }
    let exec-rev = if tiers.len() == 1 {
      tier-results.at(0).executed_rev
    } else if newest-probe != none {
      newest-probe.probe_rev
    } else {
      none
    }

    (
      probe: newest-probe,
      tier_results: tier-results,
      status: overall-status,
      matched: all-matched,
      executed_cmd: exec-cmd,
      executed_rev: exec-rev,
    )
  }
}

// Verification Cross-Reference Matrix (VCRM):
// req-code x RFC2119 x Surfaces(binary/formula) x VerifyTiers x IADT x level x rev x declared probe(s).
#let derive-vcrm(reqs) = {
  reqs.map(r => {
    let vm = r.verify_method
    (
      req_id: r.id,
      rfc: r.rfc,
      binary: r.binary,
      formula: r.formula,
      verify_tiers: r.verify_tier,
      tier_justification: r.tier_justification,
      I: "I" in vm,
      A: "A" in vm,
      D: "D" in vm,
      T: "T" in vm,
      verify_level: r.verify_level,
      probe_rev: r.probe_rev,
      tier_probes: r.tier_probes,
      probe: r.probe_display,
    )
  })
}

// Requirements Verification Traceability Matrix (RVTM):
// Goal -> req-code -> Surfaces/Tiers -> Module/Fn (owner) -> TODO -> direct per-tier Probes (declared vs executed).
#let derive-rvtm(reqs, todos, probes) = {
  reqs.map(r => {
    let owner-mods = _dedup(r.owners.map(o => owner-module(o)))
    let covering-todos = todos.filter(t => r.id in t.reqs)
    let todo-ids = covering-todos.map(t => t.id)
    let todo-statuses = covering-todos.map(t => t.status)
    let dp = latest-direct-req-probe(r, probes)
    let p = dp.probe
    (
      req_id: r.id,
      goal: r.goal,
      rfc: r.rfc,
      binary: r.binary,
      formula: r.formula,
      verify_tiers: r.verify_tier,
      owners: r.owners,
      owner_modules: owner-mods,
      scatter: owner-mods.len(),
      algo: r.algo,
      verify_methods: r.verify_method,
      todo_ids: todo-ids,
      todo_statuses: todo-statuses,
      tier_results: dp.tier_results,
      declared_cmd: r.probe_display,
      declared_rev: r.probe_rev,
      executed_cmd: dp.executed_cmd,
      executed_rev: dp.executed_rev,
      cmd_matched: dp.matched,
      latest_probe_id: if p != none { p.id } else { none },
      latest_probe_ts: if p != none { p.ts } else { none },
      latest_probe_seq: if p != none { p.seq } else { none },
      latest_status: dp.status,
      // Keep probe_cmd alias for backwards compatibility with consumers expecting declared command.
      probe_cmd: r.probe_display,
    )
  })
}

// Derive per-module & global High-Cohesion / Low-Coupling metrics.
#let derive-coupling-metrics(modules, reqs) = {
  let ca-map = (:)
  let req-count-map = (:)
  for m in modules {
    ca-map.insert(m.id, 0)
    req-count-map.insert(m.id, 0)
  }

  for m in modules {
    let uniq-deps = _dedup(m.deps)
    for d in uniq-deps {
      if d in ca-map and d != m.id {
        ca-map.insert(d, ca-map.at(d) + 1)
      }
    }
  }

  for r in reqs {
    let mods = _dedup(r.owners.map(o => owner-module(o)))
    for mid in mods {
      if mid in req-count-map {
        req-count-map.insert(mid, req-count-map.at(mid) + 1)
      }
    }
  }

  let per-module = ()
  let total-fns = 0
  let sum-cohesion = 0.0
  let max-ce = 0

  for m in modules {
    let ca = ca-map.at(m.id)
    let ce = _dedup(m.deps).len()
    if ce > max-ce { max-ce = ce }
    let instability = if ca + ce == 0 {
      0.0
    } else {
      calc.round(ce / (ca + ce), digits: 4)
    }

    let intra = 0
    let inter = 0
    let fns = m.fns
    total-fns += fns.len()
    for f in fns {
      for dep in f.deps {
        if dep.contains("::") {
          let target-mod = dep.split("::").first()
          if target-mod == m.id {
            intra += 1
          } else {
            inter += 1
          }
        } else {
          intra += 1
        }
      }
    }
    let cohesion = if intra + inter == 0 {
      1.0
    } else {
      calc.round(intra / (intra + inter), digits: 4)
    }
    sum-cohesion += cohesion

    per-module.push((
      id: m.id,
      layer: m.layer,
      path: m.path,
      ca: ca,
      ce: ce,
      instability: instability,
      req_count: req-count-map.at(m.id),
      fn_count: fns.len(),
      intra_edges: intra,
      inter_edges: inter,
      cohesion: cohesion,
    ))
  }

  let scatters = reqs.map(r => _dedup(r.owners.map(o => owner-module(o))).len())
  let sum-scatter = 0
  let max-scatter = 0
  for s in scatters {
    sum-scatter += s
    if s > max-scatter { max-scatter = s }
  }

  let mod-count = modules.len()
  (
    modules: per-module,
    summary: (
      module_count: mod-count,
      fn_count: total-fns,
      avg_scatter: if reqs.len() == 0 { 0.0 } else { calc.round(sum-scatter / reqs.len(), digits: 4) },
      max_scatter: max-scatter,
      avg_cohesion: if mod-count == 0 { 1.0 } else { calc.round(sum-cohesion / mod-count, digits: 4) },
      max_ce: max-ce,
    ),
  )
}

// Find chronologically latest "live" probe targeting a #cicd specification.
#let latest-cicd-probe(cicd, probes) = {
  let p = latest-probe-for-tier(cicd.id, "live", probes)
  let rogue-fail = probes.any(pr => cicd.id in pr.targets and pr.at("tier", default: "") != "live" and pr.status == "fail")
  if p == none {
    (
      probe: none,
      status: if rogue-fail { "fail" } else { "untested" },
      cmd_matched: false,
      artifact_present: false,
      executed_cmd: none,
      executed_rev: none,
      artifact: none,
    )
  } else {
    let matched = (
      cicd.probe.trim() != ""
      and p.cmd.trim() != ""
      and p.cmd.trim() == cicd.probe.trim()
      and p.probe_rev == cicd.probe_rev
    )
    let art-ok = p.artifact.trim() != ""
    let st = if rogue-fail or p.status == "fail" {
      "fail"
    } else if not matched {
      "stale"
    } else {
      p.status
    }
    (
      probe: p,
      status: st,
      cmd_matched: matched,
      artifact_present: art-ok,
      executed_cmd: p.cmd,
      executed_rev: p.probe_rev,
      artifact: p.artifact,
    )
  }
}

// Derive linear commit chain ordering and CI/CD delivery traceability matrix.
#let derive-delivery(cicds, commits, probes) = {
  let commit-by-id = (:)
  let children-map = (:)
  for c in commits {
    commit-by-id.insert(c.id, c)
    children-map.insert(c.id, ())
  }
  for c in commits {
    if c.parent != none and c.parent in children-map {
      let ch = children-map.at(c.parent)
      ch.push(c.id)
      children-map.insert(c.parent, ch)
    }
  }
  let probe-by-id = (:)
  for p in probes {
    probe-by-id.insert(p.id, p)
  }

  let roots = commits.filter(c => c.parent == none)
  let has-fork = children-map.values().any(ch => ch.len() > 1)
  let ordered = ()
  if roots.len() == 1 and not has-fork {
    let visited = (:)
    let cur = roots.at(0).id
    while cur != none and cur not in visited {
      visited.insert(cur, true)
      ordered.push(cur)
      let ch = children-map.at(cur, default: ())
      if ch.len() == 1 {
        cur = ch.at(0)
      } else {
        cur = none
      }
    }
  }
  let chain-linear = commits.len() == 0 or (roots.len() == 1 and not has-fork and ordered.len() == commits.len())
  let chain-tip = if chain-linear and ordered.len() > 0 { ordered.last() } else { none }

  let ordered-set = (:)
  for cid in ordered {
    ordered-set.insert(cid, true)
  }
  let display-ids = ordered
  for c in commits {
    if c.id not in ordered-set {
      display-ids.push(c.id)
    }
  }

  let idx-by-id = (:)
  if chain-linear {
    for (i, cid) in ordered.enumerate() {
      idx-by-id.insert(cid, i + 1)
    }
  }

  let commit-rows = display-ids.map(cid => {
    let c = commit-by-id.at(cid)
    let probe-ok = c.probes.len() > 0 and c.probes.all(pid => pid in probe-by-id and probe-by-id.at(pid).status == "pass")
    (
      index: idx-by-id.at(cid, default: none),
      id: c.id,
      sha: c.sha,
      parent: c.parent,
      ts: c.ts,
      kind: c.kind,
      scope: c.scope,
      subject: c.subject,
      abstraction: c.abstraction,
      modules: c.modules,
      todos: c.todos,
      reqs: c.reqs,
      cicds: c.cicds,
      probes: c.probes,
      ci_status: c.ci_status,
      ci_ref: c.ci_ref,
      probe_ok: probe-ok,
    )
  })

  let cicd-rows = cicds.map(ci => {
    let dp = latest-cicd-probe(ci, probes)
    let p = dp.probe
    let cids = commits.filter(cm => ci.id in cm.cicds).map(cm => cm.id)
    (
      cicd_id: ci.id,
      goals: ci.goals,
      provider: ci.provider,
      configs: ci.configs,
      cd_mode: ci.cd_mode,
      declared_cmd: ci.probe,
      declared_rev: ci.probe_rev,
      executed_cmd: dp.executed_cmd,
      executed_rev: dp.executed_rev,
      cmd_matched: dp.cmd_matched,
      artifact_present: dp.artifact_present,
      artifact: dp.artifact,
      latest_probe_id: if p != none { p.id } else { none },
      latest_status: dp.status,
      commit_ids: cids,
    )
  })

  (
    chain_linear: chain-linear,
    chain_tip: chain-tip,
    commit_order: ordered,
    commits: commit-rows,
    cicd: cicd-rows,
  )
}
