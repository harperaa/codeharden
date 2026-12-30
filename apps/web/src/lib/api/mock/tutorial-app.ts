/**
 * The tutorial's to-do app in the mock UI, made from its real files
 * (`apps/server/templates/tutorial-app`), so there is something to open and the change the person
 * asked for shows in it. Mock only: with a server the app really runs.
 */
const FILES = import.meta.glob<string>(
  "../../../../../server/templates/tutorial-app/*.{html,css,js}",
  { query: "?raw", import: "default" },
);
/** An open window of the app moves on to the new one by itself. */
const NEWS = "codeden-mock-tutorial-app";

const COLOURS: Record<string, string> = {
  green: "#2f8f4e",
  blue: "#2f6fde",
  pink: "#d6457f",
  purple: "#7a4fd0",
  red: "#cf3530",
  yellow: "#b07d00",
  black: "#22201c",
};

/** The app's page, with the change in it where the mock knows how. */
export async function appPage(changes: readonly string[]): Promise<string> {
  const file = async (name: string) => {
    const path = Object.keys(FILES).find((p) => p.endsWith(`/${name}`));
    return (path && (await FILES[path]?.())) ?? "";
  };
  let css = await file("style.css");
  let html = await file("index.html");
  let app = await file("app.js");
  for (const change of changes) {
    const colour = Object.keys(COLOURS).find((c) => change.toLowerCase().includes(c));
    if (colour) css = css.replace(/--accent: [^;]+;/, `--accent: ${COLOURS[colour]};`);
    const name = /\bcall it ([^.]+)/i.exec(change)?.[1]?.trim();
    if (name) html = html.replaceAll("Little list", name);
    if (/how many/i.test(change))
      app = app.replace(
        "list.replaceChildren(...tasks.map(row));",
        `$&\n  document.querySelector("#today").textContent = tasks.filter((t) => !t.done).length + " left to do";`,
      );
  }
  const list = (await file("list.js")).replaceAll("export function", "function");
  const script = `${list}\n${app.replace(/^import .*$/m, "")}
new BroadcastChannel("${NEWS}").onmessage = ({ data }) => location.replace(data);`;
  // CodeHarden: the script's tag as index.html writes it, not a pattern for script tags.
  const page = html
    .replace(/<link rel="stylesheet"[^>]*>/, `<style>${css}</style>`)
    .replace(
      '<script type="module" src="app.js"></script>',
      `<script type="module">${script}</script>`,
    );
  const url = URL.createObjectURL(new Blob([page], { type: "text/html" }));
  new BroadcastChannel(NEWS).postMessage(url);
  return url;
}
