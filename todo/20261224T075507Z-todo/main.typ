// L3: Root entry point for an ebt-basic-goal Typst >= 0.15 project.
// Emits static metadata from spec/* and state/*, then runs ONE #context pass
// to derive <check-report>, <vcrm>, <rvtm>, and <metrics> and render live views.

#import "lib/checks.typ": evaluate-all, render-dashboard, render-vcrm, render-rvtm, render-coupling

#set document(title: "跨 Agent 与跨模型的行为优化研究与实施方案")
#set page(paper: "a4", margin: (x: 16mm, y: 16mm))
#set text(font: ("Libertinus Serif","Noto Sans CJK SC"), lang:"zh",size:9.5pt)
#show raw: set text(font: ("DejaVu Sans Mono","Noto Sans Mono CJK SC"), size: 7.4pt)
#set heading(numbering: "1.1")

#let phase = sys.inputs.at("phase", default: "pre")
#let strict = sys.inputs.at("strict", default: "false") == "true"

#set page(numbering:"1",footer:context [#text(size:8pt,fill:luma(100))[Agent Interfaces  /  20261224T075507Z  ·  #upper(phase)] #h(1fr) #counter(page).display("1")])
#show heading.where(level:1): set text(fill:rgb("#153454"),size:15pt)
#show heading.where(level:2): set text(fill:rgb("#075D57"),size:11pt)
#include "spec/05-brief.typ"
#include "spec/00-goal.typ"
#include "spec/06-population.typ"
#include "spec/07-six.typ"
#include "spec/08-contract.typ"
#include "spec/09-related.typ"
#include "spec/10-evidence.typ"
#pagebreak(weak:true)
#include "spec/11-live.typ"
#pagebreak(weak:true)
#include "spec/20-algorithm.typ"
#pagebreak(weak:true)
#include "spec/30-topology.typ"
#pagebreak(weak:true)
#include "spec/40-requirements.typ"
#pagebreak(weak:true)
#include "state/todo.typ"
#include "state/probes.typ"
#pagebreak(weak:true)
#include "state/changelog.typ"
#pagebreak(weak:true)
= 验证矩阵与依赖检查

#context {
  let goals = query(<goal>).map(m => m.value)
  let evidences = query(<evidence>).map(m => m.value)
  let algos = query(<algo>).map(m => m.value)
  let layers = query(<layer>).map(m => m.value)
  let modules = query(<module>).map(m => m.value)
  let reqs = query(<req>).map(m => m.value)
  let todos = query(<todo>).map(m => m.value)
  let probes = query(<probe-run>).map(m => m.value)
  let deltas = query(<delta>).map(m => m.value)

  let res = evaluate-all(
    phase: phase,
    strict: strict,
    goals: goals,
    evidences: evidences,
    algos: algos,
    layers: layers,
    modules: modules,
    reqs: reqs,
    todos: todos,
    probes: probes,
    deltas: deltas,
  )

  // Emit labels directly on metadata(...) inside #context (Typst 0.15 requirement).
  [
    #metadata(res.report) <check-report>
    #metadata(res.vcrm) <vcrm>
    #metadata(res.rvtm) <rvtm>
    #metadata(res.metrics) <metrics>
    #render-dashboard(res.report, res.metrics)
    == VCRM (Verification Cross-Reference Matrix — IADT)
    #render-vcrm(res.vcrm)
    == RVTM (Requirements Verification Traceability Matrix)
    #render-rvtm(res.rvtm)
    == Coupling & Cohesion Diagnostics
    #render-coupling(res.metrics)
  ]
}

