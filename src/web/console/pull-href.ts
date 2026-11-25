export function pullHref(state: string, number: number) {
  const params = new URLSearchParams({ selected: String(number) });
  if (state !== "open") params.set("state", state);
  return `?${params.toString()}`;
}
