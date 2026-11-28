/**
 * A repository's icon (0108): the same image store as a person's avatar (0061), keyed by
 * `owner/name`. The URL keeps the slash as two path segments, because that is what the
 * reader in `routes/assets.ts` matches; `encodeURIComponent` on the whole key would send
 * one segment and miss it.
 *
 * A caller draws this only when a version exists — the fallback is whatever that surface
 * drew before an icon was possible, not a hole.
 */
export function RepoAvatar(props: { repo: string; version: string; size?: number }) {
  const size = props.size ?? 24;
  const [owner = "", name = ""] = props.repo.split("/");
  // The framework names the three sizes it has; an arbitrary height keeps the inline pair,
  // so a row can ask for 20px without a class for it.
  const named = size === 24 ? " avatar--sm" : size === 56 ? " avatar--lg" : "";
  return (
    <img
      class={`avatar${named}`}
      src={`/avatars/${encodeURIComponent(owner)}/${encodeURIComponent(name)}?v=${props.version}`}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      style={`width:${size}px;height:${size}px`}
    />
  );
}
