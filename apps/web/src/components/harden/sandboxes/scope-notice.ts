/**
 * What a credential that says where sandboxes are made (`scope`) warns before it changes: this
 * backend's sandboxes and runner images there stay there (the server refuses while sandboxes
 * do). Null when nothing was made there.
 */
export function scopeNotice(
  label: string,
  made: { sandboxes: number; images: number },
): string | null {
  if (made.sandboxes === 0 && made.images === 0) return null;
  const parts = [
    `Changing the ${label} moves this backend: what was made under the current one stays there.`,
  ];
  if (made.sandboxes > 0) {
    const one = made.sandboxes === 1;
    parts.push(
      `${one ? "1 sandbox" : `${made.sandboxes} sandboxes`} of this install ${one ? "is" : "are"} there: delete ${one ? "it" : "them"} in Live sandboxes first (the change is refused until then).`,
    );
  }
  if (made.images > 0) {
    parts.push(
      "The runner image prepared there is no longer used; Prepare makes one under the new value.",
    );
  }
  return parts.join(" ");
}
