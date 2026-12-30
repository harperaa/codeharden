import { getDraft, isWritten, newSessionDraftKey, useComposerStore } from "@/stores/composer";
import { useNewSessionStore } from "@/stores/new-session";

/**
 * Take the New session draft along to another project: its text and attachments, the model, Plan
 * and permissions picked for it, and its work key. They belong to the task, not the project. A
 * project that already has a draft of its own keeps that one, and both stay as they are.
 */
export function moveNewSessionDraft(from: string, to: string): void {
  const composer = useComposerStore.getState();
  const target = getDraft(composer, newSessionDraftKey(to));
  if (from === to || isWritten(target)) return;
  composer.move(newSessionDraftKey(from), newSessionDraftKey(to));
  useNewSessionStore.getState().move(from, to);
}
