import { useNavigate } from "@tanstack/react-router";
import { Segmented } from "@/components/common/segmented";

/** The two kinds of instructions a project gives its agents: memory files and the vision. */
export function InstructionsSwitch({
  projectId,
  value,
}: {
  projectId: string;
  value: "memory" | "vision";
}) {
  const navigate = useNavigate();
  return (
    <Segmented
      label="Instructions"
      value={value}
      segments={[
        { id: "memory", label: "Memory" },
        { id: "vision", label: "Vision" },
      ]}
      onChange={(id) =>
        void navigate({
          to: id === "memory" ? "/projects/$projectId/memory" : "/projects/$projectId/vision",
          params: { projectId },
          replace: true,
        })
      }
    />
  );
}
