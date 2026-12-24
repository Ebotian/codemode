/** Explicit tri-state accounting for incomplete or unobservable fields (never coerce unknown to 0). */
export type TriState<T> =
  | { readonly kind: "known"; readonly value: T }
  | { readonly kind: "unknown" }
  | { readonly kind: "unavailable" };
