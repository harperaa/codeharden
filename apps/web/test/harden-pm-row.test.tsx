import type { Project, Session } from "@codeden/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectGroup } from "@/components/shell/sidebar/project-group";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ClientProvider } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { useLayoutStore } from "@/stores/layout";

/** The project manager's row in the sidebar: first under an unfolded project, always there. */

const initial = useLayoutStore.getState();
afterEach(() => useLayoutStore.setState(initial, true));

const client = createMockClient();
const drag = {
  setNodeRef: () => {},
  setActivatorNodeRef: () => {},
  attributes: {} as never,
  listeners: undefined,
  style: {},
  isDragging: false,
};

async function renderGroup(
  path: string,
  pick: (sessions: Session[]) => Session[] = (s) => s,
  open = true,
) {
  const snapshot = await client.getSnapshot();
  const project = snapshot.projects.find((p) => p.id === "p-storefront") as Project;
  const sessions = pick(snapshot.sessions.filter((s) => s.projectId === project.id));
  useLayoutStore.setState({ expandedProjects: { [project.id]: open } });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <ProjectGroup
          project={project}
          sessions={sessions}
          drag={drag}
          position={{ index: 0, count: 1 }}
        />
      ),
    }),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const { container } = render(
    <ClientProvider client={client}>
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </QueryClientProvider>
    </ClientProvider>,
  );
  await screen.findByRole("link", { name: /^Storefront/ });
  return {
    container,
    hrefs: () => screen.getAllByRole("link").map((a) => a.getAttribute("href")),
    current: () => [...container.querySelectorAll('[aria-current="page"]')],
  };
}

describe("the project manager's row", () => {
  it("comes first under the project, outside the limit of five, with its status", async () => {
    const view = await renderGroup("/", (sessions) => {
      const agent = sessions.find((s) => s.role === "agent") as Session;
      const pm = sessions.find((s) => s.role === "pm") as Session;
      const agents = Array.from({ length: 6 }, (_, i) => ({ ...agent, id: `s-${i}` }));
      return [...agents, { ...pm, status: "waiting" }];
    });
    const rows = view.hrefs().slice(2); // after the project's name and its New session
    expect(rows[0]).toBe("/projects/p-storefront/pm");
    expect(rows.slice(1)).toHaveLength(5);
    expect(rows.slice(1).every((href) => href?.startsWith("/sessions/"))).toBe(true);
    const row = screen.getByRole("link", { name: /^Project manager/ });
    expect(within(row).getByText(/Needs you/)).toBeTruthy();
  });

  it("is there without any session", async () => {
    const view = await renderGroup("/", () => []);
    expect(view.hrefs().slice(2)).toEqual(["/projects/p-storefront/pm"]);
  });

  it("is the only row marked on its page", async () => {
    const unfolded = await renderGroup("/projects/p-storefront/pm");
    expect(unfolded.current().map((a) => a.getAttribute("href"))).toEqual([
      "/projects/p-storefront/pm",
    ]);
  });

  it("leaves the mark to the project's row while the project is folded", async () => {
    const folded = await renderGroup("/projects/p-storefront/pm", undefined, false);
    expect(folded.current().map((a) => a.getAttribute("href"))).toEqual(["/projects/p-storefront"]);
  });

  it("leaves the mark to the project's row on the project's other pages", async () => {
    const other = await renderGroup("/projects/p-storefront/automations");
    expect(other.current().map((a) => a.getAttribute("href"))).toEqual(["/projects/p-storefront"]);
  });
});
