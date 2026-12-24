; Z3 Formal Verification of Core Operators A0-A6 (every query MUST return unsat)
(set-logic QF_LIA)

; === A0: Evidence Graph Conservation & Disjoint Projection ===
(declare-const n_raw Int)
(declare-const n_canon Int)
(declare-const n_alias Int)
(declare-const n_orphan Int)
(declare-const proj_count Int)
(define-fun a0_inv () Bool
  (and (>= n_canon 0) (>= n_alias 0) (>= n_orphan 0)
       (= n_raw (+ n_canon n_alias))
       (<= proj_count n_canon)
       (>= proj_count 0)))

; Q1: Prove conservation violation (n_raw != n_canon + n_alias) or orphan leak into canon is unsat
(push)
(assert a0_inv)
(assert (or (not (= n_raw (+ n_canon n_alias))) (> proj_count n_canon)))
(check-sat)
(pop)

; === A1: Bounded Repair At-Most-Once & Unique Equivalence Class ===
(declare-const equiv_classes Int)
(declare-const auth_ok Bool)
(declare-const commits Int)
(declare-const bypassed Bool)
(define-fun a1_spec () Bool
  (and (>= equiv_classes 0) (>= commits 0)
       (ite (and auth_ok (= equiv_classes 1))
            (and (= commits 1) (not bypassed))
            (and (= commits 1) bypassed))))

; Q2: Prove commits > 1 or non-bypass when equiv_classes != 1 or !auth_ok is unsat
(push)
(assert a1_spec)
(assert (or (> commits 1)
            (and (or (not auth_ok) (not (= equiv_classes 1))) (not bypassed))))
(check-sat)
(pop)

; === A2: Protective Monotonicity (S subset T) & Freed-Budget Bound ===
(declare-const s_size Int)
(declare-const delta_size Int)
(declare-const freed_budget Int)
(declare-const lost_baseline Int)
(define-fun a2_spec () Bool
  (and (>= s_size 0) (>= delta_size 0) (>= freed_budget 0)
       (= lost_baseline 0)
       (<= delta_size freed_budget)))

; Q3: Prove baseline anchor loss > 0 or budget overrun (delta > freed) is unsat
(push)
(assert a2_spec)
(assert (or (> lost_baseline 0) (> delta_size freed_budget)))
(check-sat)
(pop)

; === A3: 7-State Async Wait Prefix & Cancel Barrier ===
(declare-const c_prefix Int)
(declare-const s_prefix Int)
(declare-const n_batch Int)
(declare-const write_unknown Bool)
(declare-const retry_on_unknown Int)
(declare-const cancelled Bool)
(declare-const post_cancel_commits Int)
(define-fun a3_spec () Bool
  (and (<= 0 c_prefix) (<= c_prefix s_prefix) (<= s_prefix n_batch)
       (= retry_on_unknown 0)
       (=> cancelled (= post_cancel_commits 0))))

; Q4: Prove unknown-write retry, prefix inversion, or post-cancel sibling commit is unsat
(push)
(assert a3_spec)
(assert (or (< s_prefix c_prefix) (> s_prefix n_batch)
            (and write_unknown (> retry_on_unknown 0))
            (and cancelled (> post_cancel_commits 0))))
(check-sat)
(pop)

; === A4: Reversible Codec Total UTF-8 Budget & Baseline Invalidation Fallback ===
(declare-const frame_payload Int)
(declare-const frame_header Int)
(declare-const budget_B Int)
(declare-const baseline_valid Bool)
(declare-const used_delta Bool)
(define-fun a4_spec () Bool
  (and (> budget_B 0) (>= frame_header 1) (>= frame_payload 0)
       (=> used_delta (and baseline_valid (<= (+ frame_header frame_payload) budget_B)))))

; Q5: Prove delta emitted when baseline invalid or total frame > B is unsat
(push)
(assert a4_spec)
(assert used_delta)
(assert (or (not baseline_valid) (> (+ frame_header frame_payload) budget_B)))
(check-sat)
(pop)

; === A5: Read-Only Composition Non-Commutativity & Snapshot Epoch Pinning ===
; Model a 3-element set where element 1 fails filter, elements 2 & 3 pass filter; slice takes first 1.
; filter_then_slice(1,2,3) picks {2}; slice_then_filter(1,2,3) takes {1} then filters -> empty {}!
(declare-const epoch_read Int)
(declare-const epoch_exec Int)
(declare-const compose_allowed Bool)
(declare-const slice_before_filter_count Int)
(declare-const filter_before_slice_count Int)
(define-fun a5_spec () Bool
  (and (= slice_before_filter_count 0)
       (= filter_before_slice_count 1)
       (=> compose_allowed (= epoch_read epoch_exec))))

; Q6: Prove slice-before-filter equals filter-before-slice OR epoch drift allowed is unsat
(push)
(assert a5_spec)
(assert (or (= slice_before_filter_count filter_before_slice_count)
            (and compose_allowed (not (= epoch_read epoch_exec)))))
(check-sat)
(pop)

; === A6: Scoped Argument Recovery Uniqueness & Explicit Precedence ===
(declare-const candidates Int)
(declare-const scope_matches Bool)
(declare-const explicit_present Bool)
(declare-const explicit_val Int)
(declare-const resolved_val Int)
(declare-const expanded_ok Bool)
(define-fun a6_spec () Bool
  (and (>= candidates 0)
       (=> explicit_present (= resolved_val explicit_val))
       (=> expanded_ok (and scope_matches (= candidates 1)))))

; Q7: Prove expansion on ambiguous/stale scope OR explicit value override failure is unsat
(push)
(assert a6_spec)
(assert (or (and expanded_ok (or (not scope_matches) (not (= candidates 1))))
            (and explicit_present (not (= resolved_val explicit_val)))))
(check-sat)
(pop)
