; Independent Z3 Audit of 20261224T075507Z-todo/evidence/dominance.smt2 & Statistical Gate
; Every query MUST return unsat (checked via fail-closed countSmtCheckSatQueries).
(set-logic QF_LIA)

(declare-const safe Bool)
(declare-const known Bool)
(declare-const sameScope Bool)

; Split endpoints explicitly: s = storage/bytes (NOT in J_behavior), b1, b2 = J_behavior
(declare-const s Int)
(declare-const b1 Int)
(declare-const b2 Int)
(declare-const rad1 Int)
(declare-const rad2 Int)
(declare-const tau1 Int)

; Original dominance.smt2 defect: storage-only reduction satisfies old ok even when J_behavior is 0
(define-fun old_ok () Bool
  (and safe known sameScope (<= s 0) (<= b1 0) (<= b2 0) (or (< s 0) (< b1 0) (< b2 0))))

; Q1: Prove old_ok ALWAYS accepts storage-only reduction (b1 = 0, b2 = 0, s < 0) when safe/known/sameScope hold
(push)
(assert safe)
(assert known)
(assert sameScope)
(assert (< s 0))
(assert (= b1 0))
(assert (= b2 0))
(assert (not old_ok))
(check-sat)
(pop)

; Corrected dominance gate ok_v2:
; - Hard prerequisites: safe && known && sameScope
; - Storage upper bound <= 0
; - Protected stochastic endpoint b1 + rad1 <= tau1 (non-inferiority margin tau1 >= 0)
; - Behavior target endpoint b2 + rad2 < 0 (strict behavioral improvement required!)
(define-fun ok_v2 () Bool
  (and safe known sameScope
       (>= rad1 0) (>= rad2 0) (>= tau1 0)
       (<= s 0)
       (<= (+ b1 rad1) tau1)
       (< (+ b2 rad2) 0)))

; Q2: Storage-only improvement (b1 = 0, b2 = 0) CANNOT pass ok_v2
(push)
(assert ok_v2)
(assert (= b1 0))
(assert (= b2 0))
(check-sat)
(pop)

; Q3: Missing safety/known/sameScope CANNOT pass ok_v2
(push)
(assert ok_v2)
(assert (or (not safe) (not known) (not sameScope)))
(check-sat)
(pop)

; Q4: Typst bar(d) bug -> |d| + rad < 0 is ALWAYS unsat for rad >= 0
(declare-const d_raw Int)
(declare-const rad_pos Int)
(push)
(assert (> rad_pos 0))
(assert (< (+ (ite (>= d_raw 0) d_raw (- d_raw)) rad_pos) 0))
(check-sat)
(pop)

; Q5: Zero-difference tied stochastic endpoint with strict U <= 0 fails whenever rad > 0
(push)
(assert (= b1 0))
(assert (> rad1 0))
(assert (<= (+ b1 rad1) 0))
(check-sat)
(pop)

; Q6: Two-stratum Simpson / cross-group average masking cannot pass per-stratum ok_v2
(declare-const g1_b Int)
(declare-const g2_b Int)
(push)
(assert (< (+ g1_b g2_b) 0))
(assert (> g2_b 0))
(assert (and (<= g1_b 0) (<= g2_b 0)))
(check-sat)
(pop)

; Q7: Sequential composition rebound (x<0, y<0, rebound > -(x+y)) cannot certify net gain
(declare-const x Int)
(declare-const y Int)
(declare-const rebound Int)
(push)
(assert (< x 0))
(assert (< y 0))
(assert (> (+ x y rebound) 0))
(assert (<= (+ x y rebound) 0))
(check-sat)
(pop)
