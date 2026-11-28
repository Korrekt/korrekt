/**
 * One end of a relation, named the way a person writes it (0110).
 *
 * A relation names each end by `(repository key, number)`, so a blocker, a subtask and a
 * parent can all live in another repository. At home the reader keeps the `#12` the console
 * has always drawn; away it is `owner/name#12` and opens that repository's own console,
 * because a number alone would read as this repository's issue. One renderer, so the three
 * facts cannot drift apart.
 */
export function RelationRef(props: {
  /** This console's base path, so a same-repository end stays in it. */
  base: string;
  /** This issue's repository key, to tell its own numbers from another repository's. */
  repo: string;
  /** The end's repository key, as the API answers it. */
  repository: string;
  number: number;
  route?: "issues" | "pulls";
}) {
  const route = props.route ?? "issues";
  const label =
    props.repository === props.repo ? `#${props.number}` : `${props.repository}#${props.number}`;
  const href =
    props.repository === props.repo
      ? `${props.base}/${route}?selected=${props.number}`
      : `/${props.repository}/${route}?selected=${props.number}`;
  return (
    <a class="mono" href={href}>
      {label}
    </a>
  );
}

/** A relation end as the API names it, `owner/name#12`, split into its two halves (0110). */
export function endOf(ref: string): { repository: string; number: number } | undefined {
  const at = ref.lastIndexOf("#");
  const number = Number(ref.slice(at + 1));
  if (at <= 0 || !Number.isSafeInteger(number) || number <= 0) return undefined;
  return { repository: ref.slice(0, at), number };
}
