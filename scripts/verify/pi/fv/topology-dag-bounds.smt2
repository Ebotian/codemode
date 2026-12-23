; ALGO-REPLAY-VERIFY-01 topology DAG & coupling envelope proofs (2 named unsat queries)
(set-logic QF_LIA)

; q1_layer_monotonicity_implies_dag:
; In a strict downward-layered DAG (rank(u) > rank(v) for cross-layer edges and Ce(L0) = 0),
; no 3-node cycle u -> v -> w -> u can exist.
(push)
(declare-const rank_u Int)
(declare-const rank_v Int)
(declare-const rank_w Int)
(assert (>= rank_u 0))
(assert (>= rank_v 0))
(assert (>= rank_w 0))
(assert (> rank_u rank_v))
(assert (> rank_v rank_w))
(assert (> rank_w rank_u))
(check-sat)
(pop)

; q2_coupling_cohesion_scatter_bounds:
; Unified architectural thresholds enforce Ce <= 3, cohesion >= 0.60 (60/100),
; scatter <= 2, max_file_loc <= 500, and witness_src_imports = 0.
(push)
(declare-const ce Int)
(declare-const cohesion_pct Int)
(declare-const scatter Int)
(declare-const file_loc Int)
(declare-const witness_src_imports Int)
(declare-const gate_ok Bool)
(assert (= gate_ok (and (<= ce 3)
                        (>= cohesion_pct 60)
                        (<= scatter 2)
                        (<= file_loc 500)
                        (= witness_src_imports 0))))
; Negated invariant: gate_ok accepted a violating module
(assert (and gate_ok (or (> ce 3)
                         (< cohesion_pct 60)
                         (> scatter 2)
                         (> file_loc 500)
                         (> witness_src_imports 0))))
(check-sat)
(pop)
