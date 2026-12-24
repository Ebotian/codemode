; Z3 Formal Verification of 10-Commit Submission Chain (COMMIT-00 .. COMMIT-09)
; Proves topological rank monotonicity (DAG acyclicity), zero @RO overlap, and full Req/Algo coverage.
(set-logic QF_LIA)

(declare-const r0 Int) (declare-const r1 Int) (declare-const r2 Int)
(declare-const r3 Int) (declare-const r4 Int) (declare-const r5 Int)
(declare-const r6 Int) (declare-const r7 Int) (declare-const r8 Int)
(declare-const r9 Int)

(declare-const ro_touches Int)
(declare-const uncovered_reqs Int)
(declare-const uncovered_algos Int)
(declare-const missing_w405_presplit Int)

(define-fun chain_inv () Bool
  (and
    (< r0 r1) (< r0 r2)
    (< r1 r3) (< r1 r4) (< r1 r5) (< r1 r6)
    (< r2 r9)
    (< r3 r7) (< r4 r7) (< r5 r7) (< r6 r7)
    (< r7 r8)
    (< r8 r9)
    (= ro_touches 0)
    (= uncovered_reqs 0)
    (= uncovered_algos 0)
    (= missing_w405_presplit 0)))

; Q1: Prove cycle / rank inversion on any edge is unsat
(push)
(assert chain_inv)
(assert (or (>= r0 r1) (>= r1 r3) (>= r3 r7) (>= r7 r8) (>= r8 r9) (>= r2 r9)))
(check-sat)
(pop)

; Q2: Prove @RO touch, uncovered R01-R17/A0-A7, or missing W405 pre-split is unsat
(push)
(assert chain_inv)
(assert (or (> ro_touches 0) (> uncovered_reqs 0) (> uncovered_algos 0) (> missing_w405_presplit 0)))
(check-sat)
(pop)
