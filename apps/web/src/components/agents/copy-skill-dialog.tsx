import type {
  AgentConfigFile,
  AgentConfigProvider,
  SkillCopyPreview,
  SkillCopyResponse,
  SkillCopyTarget,
} from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { Segmented } from "@/components/settings/settings-ui";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ApiRequestError, useClient } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { useSnapshotData } from "@/lib/queries";
import { useHasUnsaved } from "@/stores/unsaved";
import { locatorOf, unsavedFileKey } from "./config-file-editor";

const AGENT: Record<AgentConfigProvider, string> = { claude: "Claude Code", codex: "Codex" };

/**
 * Copy a skill's whole folder to another agent or scope (§12.4). The server says where it goes
 * and what it holds, and copies exactly that once confirmed; it refuses an existing skill.
 */
export function CopySkillDialog({
  file,
  projectId,
  onClose,
  onCopied,
}: {
  /** The skill's `SKILL.md`. */
  file: AgentConfigFile;
  /** The page's project, offered first. */
  projectId: string | null;
  onClose: () => void;
  onCopied: (copy: SkillCopyResponse) => void;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const projects = useSnapshotData((s) => s.projects, []);
  const unsaved = useHasUnsaved(unsavedFileKey(file));
  const [provider, setProvider] = useState<AgentConfigProvider>(
    file.provider === "claude" ? "codex" : "claude",
  );
  const [scope, setScope] = useState<"user" | "project">(
    file.scope === "user" ? "user" : "project",
  );
  const [picked, setPicked] = useState<string | null>(file.projectId ?? projectId);
  const project = picked ?? projects[0]?.id ?? null;

  const req: SkillCopyTarget | null =
    scope === "user"
      ? { source: locatorOf(file), target: { provider, scope } }
      : project
        ? { source: locatorOf(file), target: { provider, scope, projectId: project } }
        : null;
  const preview = useQuery({
    queryKey: ["agent-config-skill-copy", req],
    queryFn: () => client.agentConfig.previewSkillCopy(req as SkillCopyTarget),
    enabled: req !== null,
    retry: false,
    // The folder on disk decides: never show what an earlier look found.
    staleTime: 0,
    gcTime: 0,
  });
  const ready = preview.data && !preview.error ? preview.data : null;

  const copy = useMutation({
    mutationFn: (confirmed: { req: SkillCopyTarget; digest: string }) =>
      client.agentConfig.copySkill({ ...confirmed.req, digest: confirmed.digest }),
    onSuccess: (res) => {
      // Every project's lists: the copy may be in one that isn't on the page.
      void queryClient.invalidateQueries({ queryKey: ["agent-config-files"] });
      void queryClient.invalidateQueries({ queryKey: ["agent-config-skills"] });
      toast.success(`Copied ${file.name}`, { description: res.to });
      onCopied(res);
      onClose();
    },
    onError: (e) => {
      // The skill or the destination changed since the preview: show how it is now.
      if (e instanceof ApiRequestError) void preview.refetch();
      toast.error(`Couldn't copy ${file.name}`, { description: e.message });
    },
  });

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg" data-testid="copy-skill-dialog">
        <DialogHeader>
          <DialogTitle>Copy {file.name} to…</DialogTitle>
          <DialogDescription>
            Copies the skill's whole folder. The copy is independent: later changes to one don't
            reach the other.
          </DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <Segmented
              value={provider}
              onChange={setProvider}
              options={[
                { value: "claude", label: AGENT.claude },
                { value: "codex", label: AGENT.codex },
              ]}
            />
            <Segmented
              value={scope}
              onChange={setScope}
              options={[
                { value: "user", label: "Everywhere (user)" },
                {
                  value: "project",
                  label: "A project",
                  disabled: projects.length === 0 && !project,
                },
              ]}
            />
            {scope === "project" && (
              <Select value={project ?? undefined} onValueChange={setPicked}>
                <SelectTrigger size="sm" className="w-48" aria-label="Project">
                  <SelectValue placeholder="Pick a project" />
                </SelectTrigger>
                <SelectContent>
                  {projects.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          {preview.error ? (
            <p role="alert" className="text-xs break-words text-status-failed">
              {preview.error.message}
            </p>
          ) : ready ? (
            <PreviewDetails preview={ready} />
          ) : (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" /> Checking the skill's folder…
            </p>
          )}
          <ul className="space-y-1.5 text-xs text-muted-foreground">
            {ready && ready.otherAgentKeys.length > 0 && (
              <Note>
                SKILL.md is copied unchanged. {AGENT[provider]} may ignore{" "}
                {keyList(ready.otherAgentKeys.map((k) => k.key))}, which only{" "}
                {AGENT[ready.otherAgentKeys[0]?.provider ?? file.provider]} documents.
              </Note>
            )}
            {scope === "project" && (
              <Note>
                This adds files to the project's repository folder. Commit them to share the skill.
              </Note>
            )}
            {ready?.skippedGit && <Note>The skill's .git isn't copied.</Note>}
            {unsaved && (
              <Note>Your unsaved edits aren't copied. Save them first to include them.</Note>
            )}
          </ul>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!ready || !req || preview.isFetching || copy.isPending}
            onClick={() => ready && req && copy.mutate({ req, digest: ready.digest })}
          >
            {copy.isPending ? "Copying…" : "Copy skill"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const Note = ({ children }: { children: ReactNode }) => <li>{children}</li>;

/** `allowed-tools`, `model` and `hooks`. */
function keyList(keys: string[]): ReactNode {
  return keys.map((key, i) => (
    <span key={key}>
      {i > 0 && (i === keys.length - 1 ? " and " : ", ")}
      <code className="font-mono text-2xs">{key}</code>
    </span>
  ));
}

function PreviewDetails({ preview }: { preview: SkillCopyPreview }) {
  const { files, totalBytes, to } = preview;
  return (
    <div className="space-y-2">
      <div className="text-xs">
        <span className="text-muted-foreground">Goes to</span>
        <code className="mt-0.5 block font-mono text-2xs break-all" data-testid="copy-skill-to">
          {to}
        </code>
      </div>
      <div className="text-xs text-muted-foreground">
        {files.length} {files.length === 1 ? "file" : "files"}, {formatBytes(totalBytes)}
      </div>
      <ul
        className="max-h-48 overflow-y-auto rounded-lg border border-border bg-background/60 py-1 scroll-thin"
        data-testid="copy-skill-files"
      >
        {files.map((f) => (
          <li key={f.path} className="flex items-baseline gap-3 px-3 py-0.5 text-2xs">
            <span className="min-w-0 flex-1 font-mono break-all">{f.path}</span>
            <span className="shrink-0 text-muted-foreground">{formatBytes(f.sizeBytes)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
