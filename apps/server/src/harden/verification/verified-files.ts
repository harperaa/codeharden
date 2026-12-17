import { errorMessage } from "../../services/errors";
import { type VerifiedPr, verifiedAt } from "./merge-order";
import type { VerificationPorts } from "./ports";
import type { VerificationRecordDb } from "./record-db";

/** Most pull requests' files read from GitHub per pass, so a busy project never floods it. */
export const FILES_READS_PER_PASS = 10;

/**
 * The changed files of each open pull request verified on its current head, for the merge order
 * (phase 4b, `merge-order.ts`). The record keeps no file lists, so each verified head's files are
 * read once from GitHub (`details`) and kept in memory by head: a new head's files are read
 * again, and the page never uses one head's files for another.
 */
export class VerifiedFiles {
  /** By `<project>#<number>`: the head read, and its files (null: too many to list, unknown). */
  private readonly byPr = new Map<string, { headSha: string; files: string[] | null }>();
  private filling = false;

  constructor(
    private readonly ports: VerificationPorts,
    private readonly db: () => VerificationRecordDb,
  ) {}

  /** The project's open pull requests verified on their current head, with the files known. */
  verified(projectId: string): VerifiedPr[] {
    const db = this.db();
    return this.ports.github.openPrs(projectId).flatMap((pr) => {
      if (!pr.headSha || !verifiedAt(db, projectId, pr.number, pr.headSha)) return [];
      const known = this.byPr.get(`${projectId}#${pr.number}`);
      return [
        {
          prNumber: pr.number,
          headSha: pr.headSha,
          files: known?.headSha === pr.headSha ? known.files : null,
        },
      ];
    });
  }

  /** One pass (the service's tick): read the files of verified heads not read yet. */
  async fill(): Promise<void> {
    if (this.filling || this.db().status().state !== "ok") return;
    this.filling = true;
    try {
      let reads = 0;
      for (const project of this.ports.projects()) {
        if (!this.ports.github.isGithubProject(project.id)) continue;
        const open = new Set(this.ports.github.openPrs(project.id).map((p) => p.number));
        for (const key of this.byPr.keys()) {
          const [id, n] = key.split("#");
          if (id === project.id && !open.has(Number(n))) this.byPr.delete(key);
        }
        for (const pr of this.verified(project.id)) {
          const key = `${project.id}#${pr.prNumber}`;
          if (this.byPr.get(key)?.headSha === pr.headSha || reads >= FILES_READS_PER_PASS) continue;
          reads += 1;
          try {
            const d = await this.ports.github.details(project.id, pr.prNumber);
            // Only kept for the head it describes: one that moved meanwhile is read next pass.
            if (d.headSha !== pr.headSha) continue;
            // Past GitHub's file list (3000 files) what it shares can't be told: kept unknown.
            const listed = d.changedFiles === undefined || d.changedFiles <= d.files.length;
            const files = listed ? [...new Set([...d.files, ...(d.renamedFrom ?? [])])] : null;
            this.byPr.set(key, { headSha: pr.headSha, files });
          } catch (error) {
            this.ports.log(`verification: #${pr.prNumber}: read files: ${errorMessage(error)}`);
          }
        }
      }
    } finally {
      this.filling = false;
    }
  }

  /** A new record: nothing read for the old one is kept. */
  clear(): void {
    this.byPr.clear();
  }
}
