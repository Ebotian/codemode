; ALGO-SH-AUTOFIX-01 veto lattice & candidate @RO re-check proofs (2 named unsat queries)
(set-logic QF_LIA)

; q1_safety_manual_disjoint_and_veto:
; R_safety and R_manual are disjoint, and any diagnostic in R_safety forces
; allow = false and mutated = false regardless of fixable E106/W203 presence.
(declare-const has_safety Bool)
(declare-const has_manual_unexempt Bool)
(declare-const has_fixable Bool)
(declare-const allow Bool)
(declare-const mutated Bool)
(push)
(assert (= mutated (and (not has_safety) (not has_manual_unexempt) has_fixable)))
(assert (= allow (and (not has_safety) (not has_manual_unexempt))))
; Negated invariant: safety redline escaped via mutation or allow
(assert (and has_safety (or allow mutated)))
(check-sat)
(pop)

; q2_candidate_ro_recheck_no_escape:
; Even if original input passes or is fixable, a candidate @RO boundary hit
; (including sd write targets) or residual error forces deny with mutated = false.
(declare-const cand_ro_hit Bool)
(declare-const cand_residual_err Bool)
(declare-const commit_allow Bool)
(declare-const commit_mutated Bool)
(push)
(assert (= commit_allow (and (not cand_ro_hit) (not cand_residual_err))))
(assert (= commit_mutated (and (not cand_ro_hit) (not cand_residual_err))))
; Negated invariant: protected candidate escaped
(assert (and (or cand_ro_hit cand_residual_err) (or commit_allow commit_mutated)))
(check-sat)
(pop)
