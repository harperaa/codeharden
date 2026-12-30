import type { TutorialAnswerRequest } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useClient } from "@/lib/api";
import { reasonFor } from "../live/reach";
import { troubleText } from "../model/trouble";
import { startTutorial } from "./start";
import { keepTutorial, useTutorialData } from "./use-tutorial";

/** The tutorial's entry in the cog's panel: start it, carry on with it, or put it aside. */
export function TutorialSetting({ onDone }: { onDone: () => void }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const { data: tutorial } = useTutorialData();
  const isOn = tutorial?.status === "active";
  const leave = useMutation({
    mutationFn: (request: TutorialAnswerRequest) => client.tutorial.answer(request),
    // The panel stays until it worked: the reason why it didn't is said right here.
    onSuccess: (next) => {
      keepTutorial(queryClient, next);
      onDone();
    },
  });
  const label = isOn
    ? "Leave the tutorial"
    : tutorial?.status === "left"
      ? "Carry on with the tutorial"
      : "Show me with a small app";
  return (
    <div className="-mt-4">
      <button
        type="button"
        className="min-h-10 w-full rounded-lg text-sm text-muted-foreground hover:text-foreground"
        disabled={leave.isPending}
        onClick={() => {
          if (isOn) {
            const { id: tutorialId, step } = tutorial;
            leave.mutate({ tutorialId, step, answer: { do: "leave" } });
            return;
          }
          startTutorial();
          onDone();
        }}
      >
        {label}
      </button>
      {isOn && leave.isError && (
        <p role="alert" className="text-center text-sm text-destructive">
          {troubleText("The tutorial goes on.", reasonFor(leave.error))}
        </p>
      )}
    </div>
  );
}
