; ALGO-SH-AUTOFIX-01 disjoint patch splice & comment preservation proofs (3 named unsat queries)
(set-logic QF_LIA)

; q1_rtl_disjoint_splice_order_invariance:
; Given two disjoint spans [a1, b1) and [a2, b2) with 0 <= a1 <= b1 <= a2 <= b2 <= N,
; splicing span 2 first shifts only indices >= b2, leaving [0, a2) and span 1 bounds intact.
(push)
(declare-const N Int)
(declare-const a1 Int)
(declare-const b1 Int)
(declare-const a2 Int)
(declare-const b2 Int)
(declare-const r2_len Int)
(declare-const pos Int)
(declare-const shifted_pos Int)
(assert (>= N 0))
(assert (and (<= 0 a1) (<= a1 b1) (<= b1 a2) (<= a2 b2) (<= b2 N)))
(assert (>= r2_len 0))
(assert (and (<= 0 pos) (< pos b1)))
(assert (= shifted_pos (ite (>= pos b2) (+ pos (- r2_len (- b2 a2))) pos)))
(assert (not (= shifted_pos pos)))
(check-sat)
(pop)

; q2_comment_disjoint_w203_span:
; W203 replacement spans [a, b) with trailing comment starting at c >= b + 1
; (whitespace delimiter at index b), so the comment slice [c, N) is strictly untouched.
(push)
(declare-const N Int)
(declare-const a Int)
(declare-const b Int)
(declare-const c Int)
(declare-const i Int)
(declare-const touches_comment Bool)
(assert (>= N 0))
(assert (and (<= 0 a) (<= a b) (< b c) (<= c N)))
(assert (and (<= c i) (< i N)))
(assert (= touches_comment (and (<= a i) (< i b))))
(assert touches_comment)
(check-sat)
(pop)

; q3_single_pass_idempotence:
; If autofix f(x) returns a candidate x' with 0 remaining target diagnostics (err_after = 0),
; then applying f to x' sees err(x') = 0 and returns x' unchanged (f(x') = x').
(declare-const err_before Int)
(declare-const err_after Int)
(declare-const changed_first Bool)
(declare-const changed_second Bool)
(push)
(assert (>= err_before 0))
(assert (= err_after 0))
(assert (= changed_first (> err_before 0)))
(assert (= changed_second (> err_after 0)))
(assert changed_second)
(check-sat)
(pop)
