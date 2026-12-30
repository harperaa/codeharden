import type { Settings } from "@codeden/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useClient } from "@/lib/api";
import { onPageHidden, pageHidden } from "@/lib/page-hidden";
import { useSnapshot } from "@/lib/queries";
import { getDraft, newSessionDraftKey, useComposerStore } from "@/stores/composer";
import { invites } from "./once";
import { saveDen } from "./save";

/** It counts as asked once it could be read, not when Home was only passed through. */
const READ_MS = 4_000;

/**
 * It is asked once per person, but the question stays open for as long as this page is loaded:
 * coming back to Home from a session finds it where it was, until it is answered.
 */
let open = false;

const stillFits = ({ den }: Settings) => den.introducedAt === null && den.home !== "den";

/**
 * Whether Home shows the one-time invitation to the Den (§13). Decided when Home opens and never
 * while it is on screen, so nothing appears under someone's hands; not at all while a message is
 * half written.
 */
export function useInvitation(projectId: string | undefined) {
  const client = useClient();
  const queryClient = useQueryClient();
  const settings = useSnapshot().data?.settings;
  const [shown, setShown] = useState<boolean | null>(null);
  if (shown === null && settings && projectId) {
    const draft = getDraft(useComposerStore.getState(), newSessionDraftKey(projectId));
    const busy = draft.text.trim() !== "" || draft.attachments.length > 0;
    setShown(!busy && (open ? stillFits(settings) : invites(settings, Date.now())));
  }

  const asked = settings?.den.invitedAt != null;
  const visible = shown === true;
  useEffect(() => {
    if (!visible) return;
    open = true;
    if (asked) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watch = () => {
      clearTimeout(timer);
      if (pageHidden()) return;
      timer = setTimeout(() => {
        client.updateSettings({ den: { invitedAt: new Date().toISOString() } }).catch(() => {});
      }, READ_MS);
    };
    watch();
    const offHidden = onPageHidden(watch);
    return () => {
      clearTimeout(timer);
      offHidden();
    };
  }, [visible, asked, client]);

  return {
    shown: visible,
    /** Answered, whatever the answer: it is never asked again, here or on another device. */
    answered: ({ introduced = false } = {}) => {
      open = false;
      const now = new Date().toISOString();
      const den = { invitedAt: now, ...(introduced && { introducedAt: now }) };
      if (!asked || introduced) saveDen(client, queryClient, den).catch(() => {});
    },
    dismiss: () => setShown(false),
  };
}
