import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { VerificationPage as Page } from "@codeden/contracts";
import { hardenDocsUrl } from "@codeden/contracts";
import { screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { VerificationPage } from "@/components/harden/verification/page/page";
import { VERIFICATION_RULES } from "@/components/harden/verification/page/rules";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { verificationScenario } from "@/lib/api/mock/harden-verification-scenario";
import { renderWithClient } from "./utils";

/** "The six rules" strip on the Verification page, held to the headings of the verification doc. */
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), message: vi.fn() }),
}));

const DOC = resolve(import.meta.dirname, "../../../docs/codeharden-verification.md");

/** The doc's numbered rule headings, `## 1. Done means proven` … */
function docRules(): { n: number; title: string }[] {
  return readFileSync(DOC, "utf8")
    .split("\n")
    .flatMap((line) => {
      const m = /^## (\d+)\. (.+?)\s*$/.exec(line);
      return m ? [{ n: Number(m[1]), title: m[2] as string }] : [];
    });
}

/** GitHub's anchor for a heading: lower case, punctuation dropped, spaces to dashes. */
function githubSlug(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s/g, "-");
}

function clientWith(page: () => Promise<Page>) {
  const client = createMockClient();
  const dashboard = { ...client.dashboard, verificationPage: vi.fn(page) };
  return { ...client, dashboard } as CodeDenClient;
}

const docUrl = (anchor: string) => `${hardenDocsUrl("codeharden-verification.md")}#${anchor}`;

describe("The six rules", () => {
  it("are the doc's rule headings, worded and ordered as there", () => {
    const doc = docRules();
    expect(doc.length).toBe(6);
    expect(VERIFICATION_RULES.map(({ n, title }) => ({ n, title }))).toEqual(doc);
    for (const rule of VERIFICATION_RULES) {
      expect(rule.docAnchor).toBe(githubSlug(`${rule.n}. ${rule.title}`));
    }
  });

  it("show as six cards, rule 1 going to the page's measures when they are shown", async () => {
    const rich = verificationScenario("rich");
    renderWithClient(
      <VerificationPage />,
      clientWith(async () => rich.page(30)),
      {
        withRouter: true,
      },
    );
    await screen.findByTestId("verification-all");
    const strip = screen.getByRole("region", { name: "The six rules" });
    const cards = within(strip).getAllByTestId("verification-rule");
    expect(cards.map((c) => c.querySelector(".text-2xl")?.textContent)).toEqual([
      "01",
      "02",
      "03",
      "04",
      "05",
      "06",
    ]);
    VERIFICATION_RULES.forEach((rule, i) => {
      const card = cards[i] as HTMLElement;
      expect(card.textContent).toContain("Rule");
      expect(card.textContent).toContain(rule.title);
      expect(card.querySelector("svg")).toBeTruthy();
    });
    expect(cards[0]?.getAttribute("href")).toBe("#verification-all");
    expect(document.getElementById("verification-all")).toBeTruthy();
    VERIFICATION_RULES.slice(1).forEach((rule, i) => {
      expect(cards[i + 1]?.getAttribute("href")).toBe(docUrl(rule.docAnchor));
      expect(cards[i + 1]?.getAttribute("target")).toBe("_blank");
    });
  });

  it("send rule 1 to the doc while the page has no measures to show", async () => {
    renderWithClient(
      <VerificationPage />,
      clientWith(() => new Promise<Page>(() => undefined)),
      { withRouter: true },
    );
    const cards = await screen.findAllByTestId("verification-rule");
    expect(cards.length).toBe(6);
    expect(cards[0]?.getAttribute("href")).toBe(docUrl("1-done-means-proven"));
  });
});
