; ALGO-TS-ERASE-01 wrapper coordinate & multi-line span proofs (2 named unsat queries)
(set-logic QF_LIA)

; q1_wrapper_coordinate_inverse:
; W = "(async () => {" (len 14) + B + "\n})" with raw S = H + B, |S| = |H| + |B|.
; pos_S(pos_W) = pos_W - 14 + |H| is an exact bijection from [14, 14 + |B|)
; onto [|H|, |H| + |B|), never touching header [0, |H|).
(declare-const len_H Int)
(declare-const len_B Int)
(declare-const pos_W Int)
(declare-const pos_S Int)
(declare-const inv_W Int)
(push)
(assert (>= len_H 0))
(assert (>= len_B 0))
(assert (and (<= 14 pos_W) (< pos_W (+ 14 len_B))))
(assert (= pos_S (+ (- pos_W 14) len_H)))
(assert (= inv_W (+ (- pos_S len_H) 14)))
(assert (or (< pos_S len_H) (>= pos_S (+ len_H len_B)) (not (= inv_W pos_W))))
(check-sat)
(pop)

; q2_multiline_span_no_endcol_clamp:
; On multi-line spans (end_line > start_line), end_col is NOT clamped up to start_col,
; so when actual end_col < start_col it cannot overshoot into subsequent tokens/comments.
(declare-const start_line Int)
(declare-const end_line Int)
(declare-const start_col Int)
(declare-const raw_end_col Int)
(declare-const out_end_col Int)
(push)
(assert (and (>= start_line 1) (> end_line start_line)))
(assert (and (>= start_col 1) (>= raw_end_col 1) (< raw_end_col start_col)))
(assert (= out_end_col (ite (= end_line start_line)
                            (ite (> start_col raw_end_col) start_col raw_end_col)
                            raw_end_col)))
; Negated invariant: multi-line span overshot raw_end_col
(assert (> out_end_col raw_end_col))
(check-sat)
(pop)
