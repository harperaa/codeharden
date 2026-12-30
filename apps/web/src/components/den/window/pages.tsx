import {
  type AnyRouter,
  createMemoryHistory,
  createRouter,
  RouterProvider,
  useRouter,
} from "@tanstack/react-router";
import { useEffect, useEffectEvent, useImperativeHandle, useState } from "react";
import { PageWindow } from "@/lib/page-window";
import { isDen } from "./use-window";

export interface PagesHandle {
  /** One page back; false on the first one. */
  back(): boolean;
  /** The page that is shown. */
  readonly path: string;
}

/**
 * Any page of CodeDen, in the Den's window. It has a history of its own, so a link in it, and
 * whatever else it opens, goes on in the window.
 */
export function Pages({
  path,
  onMoved,
  onDen,
  ref,
}: {
  path: string;
  /** Another page is shown. */
  onMoved: (canGoBack: boolean) => void;
  /** It leads to the Den, which is right behind it. */
  onDen: () => void;
  ref: React.Ref<PagesHandle>;
}) {
  const { options } = useRouter();
  const [router] = useState(
    (): AnyRouter =>
      createRouter({ ...options, history: createMemoryHistory({ initialEntries: [path] }) }),
  );
  const { history } = router;
  const moved = useEffectEvent(() => {
    if (isDen(history.location.pathname)) onDen();
    else onMoved(history.canGoBack());
  });
  useEffect(() => history.subscribe(() => moved()), [history]);
  useImperativeHandle(
    ref,
    () => ({
      back: () => {
        if (!history.canGoBack()) return false;
        history.back();
        return true;
      },
      get path() {
        return history.location.href;
      },
    }),
    [history],
  );
  return (
    <PageWindow value={true}>
      <RouterProvider router={router} />
    </PageWindow>
  );
}
