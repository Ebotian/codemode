; ALGO-REPLAY-VERIFY-01 dual-baseline conservation, pipefail law & lift floor (3 named unsat queries)
(set-logic QF_LIA)

; q1_dual_baseline_partition_conservation:
; Symbolic partition conservation: for any non-negative baseline buckets
; (base_e106, base_w203, base_mixed), exited set d_out <= base_total, and entered set d_in,
; active_total = base_total - d_out + d_in holds identically regardless of within-pool shifts.
(push)
(declare-const base_e106 Int)
(declare-const base_w203 Int)
(declare-const base_mixed Int)
(declare-const base_total Int)
(declare-const d_out Int)
(declare-const d_in Int)
(declare-const shift_m_to_w Int)
(declare-const shift_w_to_m Int)
(declare-const act_e106 Int)
(declare-const act_w203 Int)
(declare-const act_mixed Int)
(declare-const act_total Int)
(declare-const d_out_e106 Int)
(declare-const d_out_w203 Int)
(declare-const d_out_mixed Int)
(declare-const d_in_e106 Int)
(declare-const d_in_w203 Int)
(declare-const d_in_mixed Int)
(assert (and (>= base_e106 0) (>= base_w203 0) (>= base_mixed 0)))
(assert (and (>= d_out_e106 0) (>= d_out_w203 0) (>= d_out_mixed 0)))
(assert (and (>= d_in_e106 0) (>= d_in_w203 0) (>= d_in_mixed 0)))
(assert (and (>= shift_m_to_w 0) (>= shift_w_to_m 0)))
(assert (= base_total (+ base_e106 base_w203 base_mixed)))
(assert (= d_out (+ d_out_e106 d_out_w203 d_out_mixed)))
(assert (= d_in (+ d_in_e106 d_in_w203 d_in_mixed)))
(assert (= act_e106 (+ (- base_e106 d_out_e106) d_in_e106)))
(assert (= act_w203 (+ (- base_w203 d_out_w203) d_in_w203 shift_m_to_w (- 0 shift_w_to_m))))
(assert (= act_mixed (+ (- base_mixed d_out_mixed) d_in_mixed shift_w_to_m (- 0 shift_m_to_w))))
(assert (= act_total (+ act_e106 act_w203 act_mixed)))
; Negated invariant: active total fails to equal base_total - d_out + d_in
(assert (not (= act_total (+ (- base_total d_out) d_in))))
(check-sat)
(pop)

; q2_pipefail_rightmost_nonzero_law:
; Universal symbolic 3-stage pipefail exit law for ALL (s1, s2, s3) in [0..255]^3:
; pf_exit is the rightmost non-zero stage status, and pf_exit == 0 iff s1 = s2 = s3 = 0.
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
; Negated universal invariants
(assert (or (and (not (= s3 0)) (not (= pf_exit s3)))
            (and (= s3 0) (not (= s2 0)) (not (= pf_exit s2)))
            (and (= s3 0) (= s2 0) (not (= pf_exit s1)))
            (not (= (= pf_exit 0) (and (= s1 0) (= s2 0) (= s3 0))))))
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
