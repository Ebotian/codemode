(set-logic QF_LIA)

; Q1: State WRITING_UNCONFIRMED (code 1) strictly forbids write retry.
(push)
(declare-const cur_state Int)
(declare-const allow_retry Bool)
(assert (= cur_state 1))
(assert (= allow_retry (not (= cur_state 1))))
(assert allow_retry)
(check-sat)
(pop)

; Q2: Event SILENCE_TIMEOUT (code 5) never produces TERMINATED_OK (code 4).
(push)
(declare-const event_code Int)
(declare-const next_state Int)
(assert (= event_code 5))
(assert (= next_state (ite (= event_code 5) 2 4)))
(assert (= next_state 4))
(check-sat)
(pop)

; Q3: CancelBarrier sets cancelled = true -> postCancelSiblingCommits must equal 0.
(push)
(declare-const cancelled Bool)
(declare-const post_commits Int)
(assert cancelled)
(assert (>= post_commits 0))
(assert (= post_commits (ite cancelled 0 1)))
(assert (> post_commits 0))
(check-sat)
(pop)
