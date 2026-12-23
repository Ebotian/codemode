; ALGO-REPLAY-VERIFY-01 dual-baseline conservation, pipefail law & lift floor (3 named unsat queries)
(set-logic QF_LIA)

; q1_dual_baseline_partition_conservation:
; Frozen HEAD (3788 + 4098 + 817 = 8703) and Active (3782 + 4102 + 813 = 8697)
; reconcile exactly with symmetric diff: 8703 - 8 (head->allow) + 2 (safety->active) = 8697.
(push)
(declare-const head_e106 Int)
(declare-const head_w203 Int)
(declare-const head_mixed Int)
(declare-const head_total Int)
(declare-const act_e106 Int)
(declare-const act_w203 Int)
(declare-const act_mixed Int)
(declare-const act_total Int)
(assert (and (= head_e106 3788) (= head_w203 4098) (= head_mixed 817)))
(assert (= head_total (+ head_e106 head_w203 head_mixed)))
(assert (and (= act_e106 3782) (= act_w203 4102) (= act_mixed 813)))
(assert (= act_total (+ act_e106 act_w203 act_mixed)))
(assert (or (not (= head_total 8703))
            (not (= act_total 8697))
            (not (= (+ (- head_total 8) 2) act_total))))
(check-sat)
(pop)

; q2_pipefail_rightmost_nonzero_law:
; For a 3-stage pipeline s1 | s2 | s3 under set -o pipefail,
; exit code is rightmost non-zero stage status (0 iff all stages exit 0).
(push)
(declare-const s1 Int)
(declare-const s2 Int)
(declare-const s3 Int)
(declare-const pf_exit Int)
(assert (and (>= s1 0) (<= s1 255)))
(assert (and (>= s2 0) (<= s2 255)))
(assert (and (>= s3 0) (<= s3 255)))
(assert (= pf_exit (ite (not (= s3 0)) s3
                        (ite (not (= s2 0)) s2 s1))))
; Concrete multi-stage failure law check: s1=3, s2=7, s3=0 => pf_exit MUST equal 7
(assert (and (= s1 3) (= s2 7) (= s3 0) (not (= pf_exit 7))))
(check-sat)
(pop)

; q3_lift_denominator_invariance:
; With fixed denominator |B_admit| = 53, meeting >= 95% requires |S_verified| >= 51.
(push)
(declare-const denom Int)
(declare-const num Int)
(assert (= denom 53))
(assert (and (>= num 0) (<= num denom)))
(assert (>= (* num 100) (* denom 95)))
; Negated invariant: num < 51 passes >= 95%
(assert (< num 51))
(check-sat)
(pop)
