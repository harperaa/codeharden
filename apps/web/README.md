# @codeden/web

The CodeDen web UI: a React 19 + Vite single-page app that the CodeDen server serves. Commands are in the repository's `AGENTS.md` (`pnpm dev`, `pnpm build`, `pnpm test`).

## Keeping the first load small

Phones and tablets open CodeDen over plain http on the LAN or a VPN, where no service worker caches the app. Every first load downloads and parses whatever the entry chunk (and the chunks `index.html` preloads) holds before Home, the inbox or a session can render. Keep heavy code out of it:

- **Pages load on demand.** Every page in `src/router.tsx` is a `lazyPage`. The router fetches a page's chunk before it shows the route, and when a link to it is hovered or focused, so pages don't flash a loading state. Add new pages the same way, and keep `validateSearch` helpers in a small module of their own (like `src/routes/agent-tabs.ts`) so the router doesn't import the page.
- **Heavy panels load on demand.** Libraries only some panels need are imported through `src/components/on-demand.tsx`: the terminal (`@xterm/*`), the diff viewer (`@pierre/diffs`), the code editor (`@codemirror/*`), the Factory view's Floor mode (`three`), and what only the Den shows now and then: its settings panel, its window, its introduction, its invitation on Home and setup's choice of first view. Charts (`recharts`) are used only by their own pages. To add one, export a `lazyComponent` there with a fallback sized like the component, and import that instead of the module.
- **The Den's worlds load one at a time.** Each world in `src/components/den/worlds/` is a chunk of its own, imported by `registry.ts` when it is chosen (Lights out brings `three`, and its sound only once someone turns it on). A new world gets an entry there and an id in `DEN_WORLDS` (contracts). Nothing the Den's page imports may reach a world, `three` or the settings forms.
- **Never import a heavy module statically** from the shell, the router or anything else the entry reaches, not even through a helper module that also imports it. `import type` is fine: it is erased at build time.
- **The test guards it.** `test/entry-chunk.test.ts` walks the static imports from `src/main.tsx` and fails, showing the import chain, when one of these libraries becomes reachable from the entry again. Add a new heavy library to its list. It checks the Den's page the same way.
- **Updates.** A tab that was open across an update still asks for the old chunk names. For a page the app reloads once; for a panel it shows a reload prompt (`ChunkErrorBoundary` in `src/components/common/lazy-component.tsx`). While the server is gone, both say that instead, and load by themselves once the server answers. Every opening tries again.

`pnpm --filter @codeden/web build` prints every chunk's size; `index-*.js` is the entry.
