import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

/** Notes kept per project. Older notes drop off past this. */
export const MEMORY_LIMIT = 60;

/**
 * What OrhoAI remembers about a project between runs: how to build and test it, its
 * conventions, the user's preferences, what went wrong before. Plain Markdown bullets.
 *
 * - Private notes live in ~/.orhoai/projects/<repo-id>/memory.md, so OrhoAI never writes
 *   into your repository.
 * - A team can also commit shared notes as `.orhoai/memory.md` in the repo; OrhoAI reads
 *   them but does not change them.
 */
export class ProjectMemory {
  constructor(private home = process.env.ORHOAI_HOME ?? join(homedir(), ".orhoai")) {}

  /** Path of the private notes file for a repository. */
  file(repo: string): string {
    let real = resolve(repo);
    try {
      real = realpathSync.native(real);
    } catch {
      // A folder that does not exist yet: hash the path as given.
    }
    const id = createHash("sha1").update(real.toLowerCase()).digest("hex").slice(0, 12);
    return join(this.home, "projects", id, "memory.md");
  }

  /** Private notes (editable). */
  read(repo: string): string {
    const f = this.file(repo);
    return existsSync(f) ? readFileSync(f, "utf8") : "";
  }

  /** Notes committed to the repository, if any (read-only for OrhoAI). */
  shared(repo: string): string {
    const f = join(repo, ".orhoai", "memory.md");
    return existsSync(f) ? readFileSync(f, "utf8") : "";
  }

  write(repo: string, text: string): void {
    const f = this.file(repo);
    mkdirSync(dirname(f), { recursive: true });
    const clean = text.replace(/\r\n/g, "\n").trim();
    writeFileSync(f, clean ? clean + "\n" : "");
  }

  /** Notes as a list (one per bullet line). */
  notes(repo: string): string[] {
    return parseNotes(this.read(repo));
  }

  /** Add notes, skipping ones already there, keeping the newest MEMORY_LIMIT. Returns what was added. */
  add(repo: string, notes: string[]): string[] {
    const have = this.notes(repo);
    const seen = new Set(have.map(normalize));
    const added: string[] = [];
    for (const n of notes) {
      const t = n.replace(/\s+/g, " ").trim();
      if (!t || seen.has(normalize(t))) continue;
      seen.add(normalize(t));
      added.push(t);
    }
    if (added.length)
      this.write(
        repo,
        [...have, ...added]
          .slice(-MEMORY_LIMIT)
          .map((n) => `- ${n}`)
          .join("\n"),
      );
    return added;
  }

  /** Everything known about the project, for prompts. Empty if nothing. */
  context(repo: string): string {
    return [this.shared(repo).trim(), this.read(repo).trim()].filter(Boolean).join("\n");
  }
}

export function parseNotes(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.replace(/^\s*(?:[-*]|\d+\.)\s+/, "").trim())
    .filter(Boolean);
}

const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Prompt section for the lead and workers. */
export function memorySection(memory?: string): string | undefined {
  const m = memory?.trim();
  if (!m) return undefined;
  return `## Project memory\nNotes from earlier OrhoAI runs on this project and from the user. Follow them unless the task says otherwise:\n${m}`;
}

export interface LearnedNotes {
  notes: string[];
}

export const learnSchema = {
  type: "object",
  additionalProperties: false,
  required: ["notes"],
  properties: { notes: { type: "array", items: { type: "string" }, maxItems: 5 } },
} as const;

/** Ask the lead what is worth remembering from a finished run. */
export function buildLearnPrompt(input: {
  goal: string;
  memory: string;
  messages: { role: string; text: string }[];
  tasks: {
    id: string;
    title: string;
    status: string;
    attempts: number;
    assignee?: string;
    feedback?: { file?: string; line?: number; text: string }[];
  }[];
  decisions: string[];
}): string {
  return [
    `You are the lead agent of OrhoAI. A run on this project just ended. Decide what is worth remembering for future runs on the same project.`,
    `## Goal\n${input.goal}`,
    `## Planning conversation\n${input.messages
      .map((m) => `**${m.role}:** ${m.text}`)
      .join("\n\n")
      .slice(-6000)}`,
    `## Tasks\n${input.tasks
      .map(
        (t) =>
          `- ${t.id} (${t.assignee ?? "?"}): ${t.status}, ${t.attempts} attempt(s): ${t.title}` +
          (t.feedback?.length
            ? `\n  The user asked for these changes after reviewing it: ${t.feedback.map((c) => c.text).join(" / ")}`
            : ""),
      )
      .join("\n")}`,
    `## What happened\n${input.decisions.join("\n").slice(-8000)}`,
    `## Already remembered\n${input.memory.trim() || "(nothing yet)"}`,
    `## Rules
- Return at most 5 short, durable facts about THIS PROJECT that would help plan or do future work: real build/test commands, layout and conventions, the user's stated preferences, traps that caused failures here and how they were fixed.
- A preference counts only if the user said it in the conversation or in review comments. Never infer the user's taste from how you or the workers happened to do things.
- Not about this run's specific goal, not generic coding advice, not anything already remembered. If nothing qualifies, return an empty list.
- What the user asked for is their preference. Never record the opposite of a change the user requested, even if a reviewer or worker pushed back on it.
- One sentence each, in the language the user wrote in.`,
  ].join("\n\n");
}
