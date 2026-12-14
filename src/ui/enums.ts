/**
 * Helpers for building controls over a closed vocabulary from the generated
 * contract types.
 *
 * A hand-written array of a union has no exhaustiveness check, so a value added
 * to the contract silently vanishes from the control offering it (for
 * permissions: nobody can select what the server rejects). Keying a Record by
 * the union makes the omission a compile error.
 */

/**
 * Always pass the union explicitly - `enumOptions<Capability>({…})`. That is what
 * makes the map exhaustive: let it infer and the union collapses to whatever keys
 * happen to be present, which defeats the point. Key order is the presented order.
 */
export function enumOptions<T extends string>(
  labels: Record<T, string>,
): readonly { value: T; label: string }[] {
  return (Object.keys(labels) as T[]).map((value) => ({
    value,
    label: labels[value],
  }));
}

export function enumMembers<T extends string>(
  table: Record<T, unknown>,
): readonly T[] {
  return Object.keys(table) as T[];
}
