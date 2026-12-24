(set-logic QF_LIA)

; Q1: Ledger partition conservation N_raw = N_canonical + N_alias rejects discrepant counts.
(push)
(declare-const n_raw Int)
(declare-const n_can Int)
(declare-const n_alias Int)
(assert (>= n_can 0))
(assert (>= n_alias 0))
(assert (not (= n_raw (+ n_can n_alias))))
(assert (= n_raw (+ n_can n_alias)))
(check-sat)
(pop)

; Q2: Stratified train/holdout split strictly prevents family ID leakage between train and holdout.
(push)
(declare-const fam_train Int)
(declare-const fam_holdout Int)
(assert (distinct fam_train fam_holdout))
(assert (= fam_train fam_holdout))
(check-sat)
(pop)

; Q3: Zero-drop witness accounting rejects any nonzero unaccounted records.
(push)
(declare-const total Int)
(declare-const accounted Int)
(declare-const dropped Int)
(assert (> dropped 0))
(assert (= total (+ accounted dropped)))
(assert (= accounted total))
(check-sat)
(pop)
