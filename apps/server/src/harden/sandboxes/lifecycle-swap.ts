import type { Session } from "@codeden/contracts";
import { and, desc, eq, gt } from "drizzle-orm";
import { usageLedger } from "../../db/schema-usage";
import type { CloudExecutionBackend } from "./backend";
import { noteSwapSeen } from "./injection/keys";
import type { HardenSandboxService } from "./wrapper";

/**
 * The minute tick's check that a key at the provider's proxy was swapped on a real turn (final
 * review, minor 3): the sandbox holds only the placeholder, so a turn of its session that reported
 * the model's output tokens after the key's rule was laid suggests the proxy put the key in. The
 * usage rows come from the sandbox's runner, and a sign-in made inside the sandbox some other way
 * produces them too, so it is shown as a turn that got an answer, never as proof, and nothing is
 * gated on it (final review of the fixes, minor 6). Recorded once per stored key; the Sandboxes
 * page shows when. Never throws.
 */
export function checkSwapSeen(opts: {
  sandboxes: HardenSandboxService;
  backend: CloudExecutionBackend;
  name: string;
  session: Session;
  now: number;
  note: (message: string) => void;
}): boolean {
  const { sandboxes, session } = opts;
  const lanes = sandboxes.injection?.lanes;
  const laidAt = lanes?.keysLaidAt({ backend: opts.backend, name: opts.name }) ?? null;
  if (laidAt === null) return false;
  try {
    const row = sandboxes.db
      .select({ at: usageLedger.updatedAt })
      .from(usageLedger)
      .where(and(eq(usageLedger.sessionId, session.id), gt(usageLedger.outputTokens, 0)))
      .orderBy(desc(usageLedger.updatedAt))
      .limit(1)
      .get();
    const answeredAt = row ? Date.parse(row.at) : null;
    return noteSwapSeen({
      signIn: sandboxes.signIn,
      provider: session.provider,
      laidAt,
      answeredAt: answeredAt !== null && Number.isFinite(answeredAt) ? answeredAt : null,
      now: opts.now,
      note: opts.note,
    });
  } catch {
    return false;
  }
}
