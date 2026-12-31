import { OWNER_GRANT_COVER_LABELS, type OwnerGrant } from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { toast } from "sonner";
import { SettingsSection } from "@/components/settings/settings-ui";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { until } from "@/lib/format";
import { useSnapshotData } from "@/lib/queries";
import { onLiveEvent } from "@/lib/realtime";

const key = ["harden-owner-grants"];

/** The live grants, read again when one is made or ends, and now and then for one that ran out. */
function useOwnerGrants() {
  const client = useClient();
  const queryClient = useQueryClient();
  useEffect(
    () =>
      onLiveEvent((env) => {
        if (env.type === "owner.grant.created" || env.type === "owner.grant.ended") {
          void queryClient.invalidateQueries({ queryKey: key });
        }
      }),
    [queryClient],
  );
  return useQuery({
    queryKey: key,
    queryFn: () => client.ownerGrants.list(),
    refetchInterval: 60_000,
  });
}

/**
 * Settings › General: what the orchestrator and the project managers may finish on your word
 * (`docs/codeharden-owner-grants.md`), with a button to end each. There is nothing here to make
 * one with: a grant only comes from your own message to them.
 */
export function OwnerGrantsSettingsSection() {
  const { data, error } = useOwnerGrants();
  const grants = data?.grants ?? [];
  return (
    <SettingsSection
      title="Owner grants"
      description="When you ask the orchestrator or a project manager to see something through, it keeps your words as a grant and finishes the work without asking again. Each change it makes for you is a message in the inbox."
    >
      {grants.map((g) => (
        <GrantRow key={g.id} grant={g} />
      ))}
      {grants.length === 0 && (
        <p className="px-4 py-3 text-2xs text-muted-foreground" role={error ? "alert" : undefined}>
          {error
            ? `The grants couldn't be read: ${error.message}`
            : data
              ? "No live grants."
              : "Loading…"}
        </p>
      )}
    </SettingsSection>
  );
}

function GrantRow({ grant }: { grant: OwnerGrant }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const projects = useSnapshotData((s) => s.projects, []);
  const name = (id: string) => projects.find((p) => p.id === id)?.name ?? "a removed project";
  const end = useMutation({
    mutationFn: () => client.ownerGrants.end(grant.id),
    onSuccess: (now) => queryClient.setQueryData(key, now),
    onError: (e) => {
      toast.error("The grant wasn't ended", { description: e.message });
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
  const holder =
    grant.holder.role === "orchestrator"
      ? "Orchestrator"
      : `Project manager of ${name(grant.holder.projectId)}`;
  const facts = [
    ["Covers", grant.covers.map((c) => OWNER_GRANT_COVER_LABELS[c]).join(", ")],
    ["For", grant.projectIds?.map(name).join(", ") ?? "Every project and the app's settings"],
    ["Held by", `${holder}${grant.parentId ? ", passed on by the orchestrator" : ""}`],
    ["Ends", `When the work is done, or ${until(grant.expiresAt)}`],
  ];
  return (
    <div className="flex items-start justify-between gap-4 px-4 py-3">
      <div className="min-w-0">
        <p className="text-[13.5px] font-medium break-words">{grant.purpose}</p>
        <blockquote className="mt-1 border-l-2 border-border pl-2.5 text-xs break-words whitespace-pre-wrap text-muted-foreground">
          {grant.quote}
        </blockquote>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-2xs text-muted-foreground">
          {facts.map(([label, value]) => (
            <div key={label} className="contents">
              <dt>{label}</dt>
              <dd className="min-w-0 break-words text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <Button
        size="sm"
        variant="outline"
        className="shrink-0"
        disabled={end.isPending}
        aria-label={`End grant: ${grant.purpose}`}
        onClick={() => end.mutate()}
      >
        End
      </Button>
    </div>
  );
}
