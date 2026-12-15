/**
 * Changes a worker made that a person should see before they are accepted. Agents run
 * headless in their own worktree, so OrhoAI cannot stop a single command as it happens;
 * it checks the finished change instead, before it is committed and merged.
 */
export interface Risk {
  /** Stable key, e.g. "dependencies". */
  kind: RiskKind;
  /** One line for the user. */
  action: string;
  /** Files involved. */
  files: string[];
  /** The relevant part of the diff, when it is safe to show (never for secret files). */
  diff?: string;
}

export type RiskKind = "dependencies" | "deleted-files" | "ci-config" | "secrets";

export const RISK_KINDS: RiskKind[] = ["dependencies", "deleted-files", "ci-config", "secrets"];

const MANIFESTS =
  /(^|\/)(package\.json|requirements[^/]*\.txt|pyproject\.toml|Pipfile|setup\.py|Cargo\.toml|go\.mod|Gemfile|composer\.json|pom\.xml|build\.gradle(\.kts)?)$/i;
const CI =
  /(^|\/)(\.github\/|\.gitlab-ci\.yml$|\.circleci\/|azure-pipelines\.yml$|Jenkinsfile$|Dockerfile$|docker-compose[^/]*\.ya?ml$|\.husky\/)/i;
const SECRETS = /(^|\/)(\.env(\..+)?|[^/]*\.(pem|key|p12|pfx)|id_rsa[^/]*|\.npmrc|\.pypirc|credentials[^/]*)$/i;

/** Dependency blocks whose added lines mean "a new or changed dependency". */
function dependencyLinesAdded(file: string, diff: string): boolean {
  const section = fileSection(file, diff);
  if (!section) return false;
  const added = section.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  if (/package\.json$/i.test(file)) {
    // Only dependency entries count (their values are versions); scripts or metadata edits are routine.
    return added.some(
      (l) =>
        /^\+\s*"[@\w./-]+"\s*:\s*"([\^~<>=*]|\d|latest|next|workspace:|file:|link:|git|github:|npm:|https?:)/.test(l) &&
        !/^\+\s*"(version|node|npm|pnpm|yarn|bun)"\s*:/.test(l),
    );
  }
  return added.some((l) => l.slice(1).trim() && !l.slice(1).trim().startsWith("#"));
}

/** The changed lines of these files, for the approval card (capped). */
function excerpt(files: string[], diff: string, max = 3000): string | undefined {
  const lines = files.flatMap((f) => {
    const section = fileSection(f, diff);
    if (!section) return [];
    const changed = section
      .split("\n")
      .filter((l) => (l.startsWith("+") || l.startsWith("-")) && !l.startsWith("+++") && !l.startsWith("---"));
    return changed.length ? [`${f}:`, ...changed] : [];
  });
  if (!lines.length) return undefined;
  const text = lines.join("\n");
  return text.length > max ? `${text.slice(0, max)}\n…` : text;
}

/** The part of a unified diff that belongs to one file. */
function fileSection(file: string, diff: string): string | undefined {
  const parts = diff.split(/^diff --git /m);
  return parts.find((p) => p.startsWith(`a/${file} `) || p.includes(` b/${file}\n`));
}

/**
 * Find risky parts of a change. `changed` = paths the worker touched; `deleted` = paths it
 * removed; `diff` = the unified diff against the task's starting point.
 */
export function assessRisk(input: { changed: string[]; deleted: string[]; diff: string }, kinds = RISK_KINDS): Risk[] {
  const risks: Risk[] = [];
  const want = new Set(kinds);
  const deps = input.changed.filter((f) => MANIFESTS.test(f) && dependencyLinesAdded(f, input.diff));
  if (want.has("dependencies") && deps.length)
    risks.push({
      kind: "dependencies",
      action: "Adds or changes dependencies",
      files: deps,
      diff: excerpt(deps, input.diff),
    });
  if (want.has("deleted-files") && input.deleted.length)
    risks.push({ kind: "deleted-files", action: `Deletes ${input.deleted.length} file(s)`, files: input.deleted });
  const ci = input.changed.filter((f) => CI.test(f));
  if (want.has("ci-config") && ci.length)
    risks.push({
      kind: "ci-config",
      action: "Changes CI, Docker or git hooks",
      files: ci,
      diff: excerpt(ci, input.diff),
    });
  const secrets = input.changed.filter((f) => SECRETS.test(f));
  if (want.has("secrets") && secrets.length)
    risks.push({ kind: "secrets", action: "Touches files that usually hold secrets", files: secrets });
  return risks;
}
