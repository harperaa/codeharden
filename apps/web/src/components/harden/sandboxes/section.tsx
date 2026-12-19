import { Boxes, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { lazyComponent } from "@/components/common/lazy-component";

/** The Sandboxes page, from its own chunk the first time it is opened. */
const SandboxesPage = lazyComponent(() => import("./page").then((m) => m.SandboxesPage));

/** Settings › Sandboxes, the entry in Settings' section list (one line in `settings.tsx`). */
export const hardenSandboxesSection: {
  id: string;
  label: string;
  icon: LucideIcon;
  render: () => ReactNode;
} = { id: "sandboxes", label: "Sandboxes", icon: Boxes, render: () => <SandboxesPage /> };
