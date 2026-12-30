import type { VerificationSizeAllowance } from "@codeden/contracts";

const WHO = { pm: "the project manager", orchestrator: "the orchestrator", person: "you" } as const;
const n = (value: number) => value.toLocaleString("en");

/** Who allowed a pull request over the size limit, up to how much, and why. */
export function SizeAllowedList({ list }: { list: readonly VerificationSizeAllowance[] }) {
  if (list.length === 0) return null;
  return (
    <section className="space-y-1 border-t border-border pt-2 text-xs">
      <h3 className="font-medium">Size allowed</h3>
      <ul className="space-y-1" data-testid="verification-size-allowed">
        {list.map((a) => (
          <li key={a.id} className="break-words">
            By {WHO[a.allowedBy.kind]}, {new Date(a.at).toLocaleString()}, at {n(a.measured.lines)}{" "}
            lines in {n(a.measured.files)} files (up to {n(a.ceiling.lines)} lines in{" "}
            {n(a.ceiling.files)} files): {a.reason}
          </li>
        ))}
      </ul>
    </section>
  );
}
