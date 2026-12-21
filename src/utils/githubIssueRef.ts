export interface ParsedGithubIssueRef {
  issueNumber: number;
  url: string;
}

const KUKU_REMOTE_ISSUES_BASE = "https://github.com/kukuvm/kuku-remote/issues";

/**
 * Parses a user-entered GitHub Issue reference (`"70"`, `"#70"`, `"issues/70"`, or a full
 * `https://github.com/kukuvm/kuku-remote/issues/70` URL) into a normalized issue number + URL.
 */
export function parseGithubIssueRef(raw: string): ParsedGithubIssueRef | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let numStr: string | null = null;
  const fullUrlMatch = /^https?:\/\/github\.com\/kukuvm\/kuku-remote\/issues\/(\d+)(?:[/?#].*)?$/i.exec(
    trimmed
  );
  if (fullUrlMatch) {
    numStr = fullUrlMatch[1];
  } else {
    const shortMatch = /^(?:#|issues\/)?(\d+)$/i.exec(trimmed);
    if (shortMatch) {
      numStr = shortMatch[1];
    }
  }
  if (!numStr) return null;
  const issueNumber = Number.parseInt(numStr, 10);
  if (!Number.isInteger(issueNumber) || issueNumber < 1 || issueNumber > 999999) {
    return null;
  }
  return {
    issueNumber,
    url: `${KUKU_REMOTE_ISSUES_BASE}/${issueNumber}`,
  };
}

/**
 * Prepends a canonical GitHub Issue link header to the feedback description when a valid issue
 * reference is provided and not already mentioned in the description.
 */
export function attachGithubIssueToFeedbackDescription(
  description: string,
  rawIssueRef: string
): string {
  const cleanDesc = description.trim();
  const parsed = parseGithubIssueRef(rawIssueRef);
  if (!parsed) return cleanDesc;
  const hashToken = `#${parsed.issueNumber}`;
  const pathToken = `issues/${parsed.issueNumber}`;
  const alreadyLinked =
    new RegExp(`(^|[^0-9])${hashToken}([^0-9]|$)`).test(cleanDesc) ||
    new RegExp(`${pathToken}([^0-9]|$)`).test(cleanDesc);
  if (alreadyLinked) return cleanDesc;
  return `[GitHub Issue #${parsed.issueNumber}] ${parsed.url}\n\n${cleanDesc}`;
}
