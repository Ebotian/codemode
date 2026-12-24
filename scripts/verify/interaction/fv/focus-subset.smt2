(set-logic QF_LIA)

; Q1: Monotonic subset invariant S subset.eq T rejects any candidate dropping >= 1 baseline anchor.
(push)
(declare-const s_size Int)
(declare-const missing_from_t Int)
(declare-const ok_subset Bool)
(assert (>= s_size 1))
(assert (> missing_from_t 0))
(assert (= ok_subset (= missing_from_t 0)))
(assert ok_subset)
(check-sat)
(pop)

; Q2: Extra middle evidence bytes cannot exceed freed byte budget.
(push)
(declare-const freed_bytes Int)
(declare-const extra_bytes Int)
(declare-const ok_budget Bool)
(assert (>= freed_bytes 0))
(assert (= ok_budget (<= extra_bytes freed_bytes)))
(assert (and ok_budget (> extra_bytes freed_bytes)))
(check-sat)
(pop)
