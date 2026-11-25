/**
 * Join two halves of the runtime without losing either side's type.
 *
 * The runtime is built as a chain: each module is a factory that closes over the
 * object it was handed, so a later module must see everything an earlier one
 * installed. Spreading would do that silently at the type level too, but an
 * explicit signature keeps `bun check` honest about what each half carries.
 */
export function merge<A extends object, B extends object>(left: A, right: B): A & B {
  return { ...left, ...right };
}
