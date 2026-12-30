import { type Tutorial, type TutorialAnswerRequest, TutorialResponse } from "@codeden/contracts";
import type { Fetcher } from "./http";

/** `/api/tutorial` (§13): the factory tutorial in the Den. */
export interface TutorialApi {
  /** The latest one, whatever became of it; null when there never was one. */
  get(): Promise<Tutorial | null>;
  /** The offer, or the tutorial that goes on. Makes nothing. */
  open(): Promise<Tutorial | null>;
  /** The person's answer to a step; 409 `tutorial_moved_on` when it isn't asked any more. */
  answer(request: TutorialAnswerRequest): Promise<Tutorial | null>;
}

export function httpTutorialApi({ get, post }: Fetcher): TutorialApi {
  const read = (value: unknown) => TutorialResponse.parse(value).tutorial;
  return {
    get: () => get("/tutorial", read),
    open: () => post("/tutorial/open", {}, read),
    answer: (request) => post("/tutorial/answer", request, read),
  };
}
