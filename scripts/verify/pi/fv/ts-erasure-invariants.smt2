; ALGO-TS-ERASE-01 formal verification proofs (3 named unsat queries)
(set-logic QF_LIA)

; q1_utf16_length_and_terminator_identity:
; Derive output character code cu_out directly from blanking rule:
; inside [a, b) and non-T4, emit ASCII ' ' (32) or ';' (59); otherwise preserve cu_in.
; Prove length N is preserved and is_t4(cu_out) == is_t4(cu_in) for every index i in [0, N).
(define-fun is_t4 ((c Int)) Bool (or (= c 10) (= c 13) (= c 8232) (= c 8233)))
(declare-const N Int)
(declare-const a Int)
(declare-const b Int)
(declare-const i Int)
(declare-const cu_in Int)
(declare-const cu_out Int)
(declare-const emit_semi Bool)
(declare-const out_len Int)
(push)
(assert (>= N 0))
(assert (and (<= 0 a) (<= a b) (<= b N)))
(assert (and (<= 0 i) (< i N)))
(assert (and (>= cu_in 0) (<= cu_in 65535)))
(assert (= out_len (+ a (- b a) (- N b))))
(assert (= cu_out
  (ite (and (<= a i) (< i b) (not (is_t4 cu_in)))
       (ite emit_semi 59 32)
       cu_in)))
(assert (or (not (= out_len N)) (not (= (is_t4 cu_out) (is_t4 cu_in)))))
(check-sat)
(pop)

; q2_intra_element_zero_semicolon:
; Every intra-element span (is_inter_element = false) emits 0 semicolons,
; and every inter-element gap emits at most 1 semicolon iff prev_exists,
; not_ends_with_semi_or_block, and has_cont_starter.
(declare-const is_inter_element Bool)
(declare-const prev_exists Bool)
(declare-const not_ends_with_semi_or_block Bool)
(declare-const has_cont_starter Bool)
(declare-const emitted_semi Int)
(push)
(assert (= emitted_semi
  (ite (and is_inter_element prev_exists not_ends_with_semi_or_block has_cont_starter) 1 0)))
; Negated invariant: either intra-element emitted > 0 or count outside {0, 1}
(assert (or (and (not is_inter_element) (> emitted_semi 0))
            (< emitted_semi 0)
            (> emitted_semi 1)))
(check-sat)
(pop)

; q3_no_precedence_flip_unparenthesized:
; If an unparenthesized assertion (parenthesized = false) has prec_inner < prec_outer,
; admission rejects it (rejected = true), so no accepted erasure changes operator grouping.
(declare-const parenthesized Bool)
(declare-const prec_inner Int)
(declare-const prec_outer Int)
(declare-const rejected Bool)
(declare-const accepted Bool)
(push)
(assert (and (>= prec_inner 1) (<= prec_inner 100)))
(assert (and (>= prec_outer 1) (<= prec_outer 100)))
(assert (= rejected (and (not parenthesized) (< prec_inner prec_outer))))
(assert (= accepted (not rejected)))
; Negated invariant: accepted unparenthesized assertion with prec_inner < prec_outer
(assert (and accepted (not parenthesized) (< prec_inner prec_outer)))
(check-sat)
(pop)
