import type { CloudSetupGuide, CloudSetupStep } from "@codeden/contracts";
import { Check, Copy, ExternalLink } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

/**
 * A cloud backend's setup guide, as its driver wrote it (`CloudSetupGuide`): numbered steps, each
 * one line with the place or a command to copy, and links to the provider's documentation in a
 * new tab. Open while the backend isn't set up; once it is, folded behind "Setup guide". A person's
 * own open or close wins until the page is left.
 */
export function SetupGuideRow({
  guide,
  configured,
}: {
  guide: CloudSetupGuide;
  configured: boolean;
}) {
  const [open, setOpen] = useState<boolean | null>(null);
  const shown = open ?? !configured;
  return (
    <div className="px-4 py-3.5" data-testid="sandbox-setup-guide">
      <div className="flex items-center justify-between gap-4">
        <div className="text-[13.5px] font-medium">{guide.title}</div>
        <Button
          size="sm"
          variant="link"
          className="h-auto px-0"
          aria-expanded={shown}
          onClick={() => setOpen(!shown)}
          data-testid="sandbox-setup-guide-toggle"
        >
          {shown ? "Hide setup guide" : "Setup guide"}
        </Button>
      </div>
      {shown && (
        <ol className="mt-3 space-y-3" data-testid="sandbox-setup-steps">
          {guide.steps.map((step, i) => (
            <Step key={step.title} step={step} n={i + 1} />
          ))}
        </ol>
      )}
    </div>
  );
}

function Step({ step, n }: { step: CloudSetupStep; n: number }) {
  return (
    <li className="flex gap-3" data-testid="sandbox-setup-step">
      <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-2xs font-medium tabular-nums">
        {n}
      </span>
      <div className="min-w-0 space-y-1">
        <div className="text-[13px] font-medium">{step.title}</div>
        {step.detail && (
          <p className="text-2xs leading-relaxed text-muted-foreground">{step.detail}</p>
        )}
        {step.command && <CommandLine command={step.command} />}
        {step.links.length > 0 && (
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-2xs">
            {step.links.map((link) => (
              <a
                key={link.url}
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 text-primary underline-offset-4 hover:underline"
                data-testid="sandbox-setup-link"
              >
                {link.label}
                <ExternalLink className="size-3" aria-hidden />
              </a>
            ))}
          </div>
        )}
      </div>
    </li>
  );
}

function CommandLine({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <code
        className="min-w-0 select-all break-all rounded bg-muted px-2 py-1 font-mono text-2xs"
        data-testid="sandbox-setup-command"
      >
        {command}
      </code>
      <button
        type="button"
        className="inline-flex shrink-0 items-center gap-1 rounded border px-2 py-1 text-2xs hover:bg-muted"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(command);
            setCopied(true);
          } catch {
            toast.error("Couldn't copy: select the command and copy it yourself");
          }
        }}
      >
        {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
