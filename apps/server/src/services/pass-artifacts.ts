import { readFileSync } from "node:fs";
import {
  type Artifact,
  type Attachment,
  ImageMediaType,
  type Session,
  type UserInput,
} from "@codeden/contracts";
import type { ArtifactService } from "./artifacts";
import { badRequest, ServiceError } from "./errors";
import { assertNotSecret } from "./secret-files";

/** Most artifact ids one manager or orchestrator message may pass on. */
export const MAX_PASSED_ARTIFACTS = 10;

type ArtifactStore = Pick<
  ArtifactService,
  "get" | "save" | "realFilePath" | "filePath" | "artifactForFile"
>;

/**
 * Attachments that name the caller's own artifacts, after checking each id is theirs and is
 * not a secrets file. The session start or send then copies them into the receiver.
 */
export function attachmentsFromCaller(
  artifacts: ArtifactStore,
  callerSessionId: string | null,
  ids: readonly string[] | undefined,
  home: string | undefined,
): Attachment[] {
  if (!ids?.length) return [];
  if (!callerSessionId) {
    throw badRequest("artifactIds need a calling session", "artifact_caller_required");
  }
  return ids.map((id) => attachmentOf(ownedArtifact(artifacts, id, callerSessionId, home)));
}

/**
 * Copy artifact attachments that belong to `fromSessionId` into `receiver`. Attachments the
 * receiver already owns stay as they are. Any other artifact id is refused.
 */
export function copyPassedArtifacts(
  artifacts: ArtifactStore,
  input: UserInput,
  fromSessionId: string | undefined,
  receiver: Pick<Session, "id" | "projectId">,
  home: string | undefined,
): UserInput {
  if (!fromSessionId || !input.attachments.some(hasArtifact)) return input;
  const attachments = input.attachments.map((attachment) => {
    const id = artifactIdOf(attachment);
    if (!id) return attachment;
    const artifact = findOwned(artifacts, id);
    if (artifact.sessionId === receiver.id) return attachment;
    if (artifact.sessionId !== fromSessionId) {
      throw badRequest(`Artifact ${id} belongs to another session`, "foreign_artifact");
    }
    refuseSecret(artifacts, artifact, home);
    return attachmentOf(copyArtifact(artifacts, artifact, receiver));
  });
  return { ...input, attachments };
}

/** The session whose artifacts a PM or the orchestrator may pass on with this send. */
export function passerSessionId(
  from: string,
  receiver: Pick<Session, "projectId">,
  roleSession: (role: "pm" | "orchestrator", projectId: string | null) => string | undefined,
): string | undefined {
  if (from === "pm" && receiver.projectId) return roleSession("pm", receiver.projectId);
  if (from === "orchestrator") return roleSession("orchestrator", null);
  return undefined;
}

/** The calling manager or orchestrator of a start, whose artifacts the first message may carry. */
export function startPasserId(req: {
  parentSessionId?: string;
  startedBy: { kind: string; id?: string };
}): string | undefined {
  if (req.startedBy.kind !== "pm" && req.startedBy.kind !== "orchestrator") return undefined;
  return req.parentSessionId ?? req.startedBy.id;
}

/**
 * A note for a PM or the orchestrator: the artifact ids of this message's attachments, so they
 * can pass those files on without listing CodeDen's home.
 */
export function withAttachmentIdNote(input: UserInput): UserInput {
  const lines = input.attachments.flatMap((attachment) => {
    const id = artifactIdOf(attachment);
    if (!id) return [];
    const name = attachment.name ?? (attachment.type === "file" ? attachment.path : "image");
    return [`- ${id} ${name} (${attachment.type})`];
  });
  if (lines.length === 0) return input;
  const note = [
    "Attached files (pass these artifact ids with start_session, message_session, message_pm or ask_pm):",
    ...lines,
  ].join("\n");
  return { ...input, text: `${input.text}\n\n${note}` };
}

/** Artifact ids named on stored attachments. */
export function artifactIdsOf(input: UserInput): string[] {
  return input.attachments.flatMap((attachment) => {
    const id = artifactIdOf(attachment);
    return id ? [id] : [];
  });
}

/** Attachments for artifacts the receiver already owns (held copies on a later wake). */
export function attachmentsOfOwned(
  artifacts: ArtifactStore,
  ids: readonly string[],
  ownerSessionId: string,
): Attachment[] {
  return ids.map((id) => {
    const artifact = findOwned(artifacts, id);
    if (artifact.sessionId !== ownerSessionId) {
      throw badRequest(`Artifact ${id} belongs to another session`, "foreign_artifact");
    }
    return attachmentOf(artifact);
  });
}

function ownedArtifact(
  artifacts: ArtifactStore,
  id: string,
  callerSessionId: string,
  home: string | undefined,
): Artifact {
  const artifact = findOwned(artifacts, id);
  if (artifact.sessionId !== callerSessionId) {
    throw badRequest(`Artifact ${id} belongs to another session`, "foreign_artifact");
  }
  refuseSecret(artifacts, artifact, home);
  return artifact;
}

function findOwned(artifacts: ArtifactStore, id: string): Artifact {
  try {
    return artifacts.get(id);
  } catch (error) {
    if (error instanceof ServiceError && error.code === "artifact_not_found") {
      throw badRequest(`No artifact ${id}`, "unknown_artifact");
    }
    throw error;
  }
}

function refuseSecret(
  artifacts: ArtifactStore,
  artifact: Artifact,
  home: string | undefined,
): void {
  const real = artifacts.realFilePath(artifact);
  const stored = artifacts.artifactForFile(real)?.name;
  assertNotSecret(
    {
      realPath: real,
      paths: [artifacts.filePath(artifact)],
      names: [artifact.name, stored],
    },
    home,
  );
}

function copyArtifact(
  artifacts: ArtifactStore,
  artifact: Artifact,
  receiver: Pick<Session, "id" | "projectId">,
): Artifact {
  const bytes = readFileSync(artifacts.realFilePath(artifact));
  const image = ImageMediaType.safeParse(artifact.mediaType).success;
  return artifacts.save({
    bytes,
    name: artifact.name,
    mediaType: artifact.mediaType,
    kind: image ? (artifact.kind === "screenshot" ? "screenshot" : "image") : "file",
    projectId: receiver.projectId,
    sessionId: receiver.id,
    ...(image ? {} : { fileName: artifact.name }),
  });
}

function attachmentOf(artifact: Artifact): Attachment {
  const image = ImageMediaType.safeParse(artifact.mediaType);
  const source = { type: "artifact" as const, artifactId: artifact.id };
  if (image.success && (artifact.kind === "image" || artifact.kind === "screenshot")) {
    return { type: "image", mediaType: image.data, source, name: artifact.name };
  }
  return {
    type: "file",
    path: artifact.name,
    name: artifact.name,
    mediaType: artifact.mediaType,
    source,
  };
}

const hasArtifact = (attachment: Attachment) => artifactIdOf(attachment) !== undefined;

function artifactIdOf(attachment: Attachment): string | undefined {
  if (attachment.type === "image") {
    return attachment.source.type === "artifact" ? attachment.source.artifactId : undefined;
  }
  return attachment.source?.type === "artifact" ? attachment.source.artifactId : undefined;
}
