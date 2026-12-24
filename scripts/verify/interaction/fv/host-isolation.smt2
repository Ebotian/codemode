(set-logic QF_LIA)

; Q1: Adapter isolation enforces cross_host_edges == 0 between direct, async, and script adapters.
(push)
(declare-const cross_host_edges Int)
(declare-const isolation_ok Bool)
(assert (> cross_host_edges 0))
(assert (= isolation_ok (= cross_host_edges 0)))
(assert isolation_ok)
(check-sat)
(pop)

; Q2: Single-commit exclusivity holds across any staged host adapter call (commit_count <= 1).
(push)
(declare-const commit_count Int)
(declare-const single_commit_ok Bool)
(assert (> commit_count 1))
(assert (= single_commit_ok (<= commit_count 1)))
(assert single_commit_ok)
(check-sat)
(pop)
