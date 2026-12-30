import type { AnyServerTool } from "../../mcp/define";
import { releaseForOwner } from "./releases";
import { answerApproval } from "./tools-answer";
import { listOwnerControls, ownerChange } from "./tools-changes";
import { endOwnerGrant, listOwnerGrants, passOwnerGrant, recordOwnerGrant } from "./tools-grants";
import { mergePullRequest } from "./tools-merge";

/** What the orchestrator and the PMs do for the owner; no other session has any of these. */
export const hardenOwnerTools: AnyServerTool[] = [
  recordOwnerGrant,
  passOwnerGrant,
  endOwnerGrant,
  listOwnerGrants,
  ownerChange,
  listOwnerControls,
  mergePullRequest,
  answerApproval,
  releaseForOwner,
];
