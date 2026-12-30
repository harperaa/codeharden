import type { DenSnapshot, InboxItem } from "@codeden/contracts";
import type { TranscriptState } from "@/lib/transcript/reducer";
import type { AskSources } from "./asks";
import type { DenPage, NeedCall } from "./needs";
import type { ResumeResult, StopResult } from "./sayings";

/** What goes in and out of the live engine (`engine.ts`); the hook passes the real ones. */

/** What the engine does to the outside world. */
export interface LiveActions {
  /** To the orchestrator, which the first message starts. */
  send(text: string): Promise<void>;
  /** An answer, by the same calls as the full app's cards. */
  call(call: Exclude<NeedCall, { do: "open" }>): Promise<void>;
  /** Every factory project's kill switch, and back. Neither throws: what failed is in the result. */
  stop(how: "drain" | "now"): Promise<StopResult>;
  resume(): Promise<ResumeResult>;
  open(page: DenPage): void;
  loadEarlier(): void;
  /** Something was settled here: read the snapshot again. */
  refresh(): void;
}

/** Everything the server has said, as of now. */
export interface LiveData extends Omit<AskSources, "snapshot"> {
  snapshot: DenSnapshot;
  /** Undefined until the orchestrator has a conversation. */
  transcript: TranscriptState | undefined;
  /** What waits for the person and is only asked in the full app (`elsewhere.ts`). */
  elsewhere: readonly InboxItem[];
  /** An agent didn't stop, however CodeDen tried: an open inbox item says so. */
  isStuck: boolean;
  /** No connection, or the snapshot can't be read any more: what is shown may be out of date. */
  offline: boolean;
}
