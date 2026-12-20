export interface RawLinearIssue {
  id: string;
  identifier: string;
  title: string;
  description?: string | null;
  priority: number;
  priorityLabel: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string | null;
  startedAt?: string | null;
  state: {
    id: string;
    name: string;
    type: string;
    color: string;
    position?: number;
  };
  labels: {
    nodes: Array<{
      id: string;
      name: string;
      color: string;
    }>;
  };
  project?: {
    id: string;
    name: string;
  } | null;
  projectMilestone?: {
    id: string;
    name: string;
    sortOrder?: number;
  } | null;
}

export interface PublicTrackerIssue {
  identifier: string;
  title: string;
  summary: string | null;
  status: string;
  statusType: string;
  statusColor: string;
  priority: number;
  priorityLabel: string;
  labels: Array<{ name: string; color: string }>;
  milestone: string | null;
  project: string | null;
  updatedAt: string;
  createdAt: string;
  completedAt: string | null;
  redacted: boolean;
  redactionNote: string | null;
  hadPrivateNotesStripped: boolean;
}

const HIDDEN_LABELS = new Set(["private", "internal", "secret", "hidden"]);
const SECURITY_LABEL_RE = /^(security|exploit|vulnerability|cve)$/i;

const EXPLOIT_PATTERN_RE =
  /\b(anti-exploit|exploit(able|s)?|spoof(ed|able|ing)?|vulnerabilit(y|ies)|forged\s+\w+|packet\s+flood(s|ing)?|rate\s+limit(ing)?|client-trusted|without\s+checking\s+inventory|bypass(ing|es)?|dupe|duplication\s+bug|rce|sql\s+injection|buffer\s+overflow|crash\s+vector)\b/i;

const PRIVATE_COLLAPSIBLE_RE = /^>>>[^\r\n]*[\s\S]*?^>>>\s*$/gm;
const UNCLOSED_PRIVATE_COLLAPSIBLE_RE =
  /^>>>\s*(agent\s+notes?|private|internal|security\s+notes?)[\s\S]*$/gim;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const LINEAR_ISSUE_TAG_RE = /<issue\b[^>]*\blabel="([^"]+)"[^>]*\/?>/gi;
const GENERIC_LINEAR_TAG_RE = /<\/?issue\b[^>]*>/gi;

const STRIPPED_SECTION_HEADING_RE =
  /^(agent notes?|private|internal|security notes?|exploit|vulnerabilit|steps to reproduce|reproduction|tests?|findings|reference behavior|likely fix|related observation)/i;

const SOURCE_PATH_RE =
  /\b(?:include|Src|src)\/[a-zA-Z0-9_./-]+\.(?:cpp|hpp|hh|cc|h|c|ts|tsx|js|jsx)\b/g;
const INTERNAL_VAR_RE = /\bhPipe\["[^"]+"\]|\bpPeer->[a-zA-Z0-9_]+/g;

const MAX_SUMMARY_LENGTH = 220;
const REDACTION_NOTE =
  "Technical details are hidden while security hardening is in progress.";

function stripPrivateBlocks(description: string): {
  cleaned: string;
  stripped: boolean;
} {
  let stripped = false;
  let cleaned = description.replace(/\r\n/g, "\n");

  const withoutCollapsible = cleaned.replace(PRIVATE_COLLAPSIBLE_RE, () => {
    stripped = true;
    return "\n";
  });
  cleaned = withoutCollapsible;

  const withoutUnclosed = cleaned.replace(UNCLOSED_PRIVATE_COLLAPSIBLE_RE, () => {
    stripped = true;
    return "\n";
  });
  cleaned = withoutUnclosed;

  const withoutComments = cleaned.replace(HTML_COMMENT_RE, () => {
    stripped = true;
    return "";
  });
  cleaned = withoutComments;

  cleaned = cleaned.replace(LINEAR_ISSUE_TAG_RE, "$1");
  cleaned = cleaned.replace(GENERIC_LINEAR_TAG_RE, "");

  return { cleaned, stripped };
}

interface MarkdownSection {
  heading: string | null;
  body: string;
}

function splitAndFilterSections(markdown: string): {
  sections: MarkdownSection[];
  strippedSection: boolean;
} {
  const lines = markdown.split("\n");
  const sections: MarkdownSection[] = [];
  let currentHeading: string | null = null;
  let currentLevel = 0;
  let currentLines: string[] = [];
  let skippingLevel = 0;
  let strippedSection = false;

  const flush = () => {
    const body = currentLines.join("\n").trim();
    if (body.length > 0 || currentHeading !== null) {
      sections.push({ heading: currentHeading, body });
    }
    currentLines = [];
  };

  for (const line of lines) {
    const headingMatch = line.match(/^(#{1,3})\s+(.+?)\s*$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const headingText = headingMatch[2].trim();

      if (skippingLevel > 0 && level > skippingLevel) {
        continue;
      }

      if (skippingLevel === 0) {
        flush();
      }

      if (STRIPPED_SECTION_HEADING_RE.test(headingText)) {
        skippingLevel = level;
        strippedSection = true;
        currentHeading = null;
        currentLevel = 0;
        currentLines = [];
        continue;
      }

      skippingLevel = 0;
      currentHeading = headingText;
      currentLevel = level;
      continue;
    }

    if (skippingLevel > 0) {
      continue;
    }

    // Ignore stray closing >>> markers
    if (/^>>>\s*$/.test(line)) {
      strippedSection = true;
      continue;
    }

    if (currentLevel >= 0) {
      currentLines.push(line);
    }
  }

  if (skippingLevel === 0) {
    flush();
  }

  return { sections, strippedSection };
}

function cleanInlineMarkdown(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\((?:<[^>]+>|[^)]+)\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^[-*+]\s+/gm, "")
    .replace(/^\d+\.\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateAtWord(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const sliced = text.slice(0, maxLength - 3);
  const lastSpace = sliced.lastIndexOf(" ");
  const base = lastSpace > maxLength * 0.5 ? sliced.slice(0, lastSpace) : sliced;
  return `${base.replace(/[,;:.\s-]+$/, "")}...`;
}

function sanitizeTitle(title: string, isSecuritySensitive: boolean): string {
  if (!isSecuritySensitive) return title.trim();
  return title
    .replace(SOURCE_PATH_RE, "server code")
    .replace(/\s+/g, " ")
    .trim();
}

function isCleanLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (/^>>>/.test(trimmed)) return false;
  if (/^\|.*\|$/.test(trimmed)) return false;
  if (/^```/.test(trimmed)) return false;
  if (SOURCE_PATH_RE.test(trimmed)) {
    SOURCE_PATH_RE.lastIndex = 0;
    return false;
  }
  SOURCE_PATH_RE.lastIndex = 0;
  if (INTERNAL_VAR_RE.test(trimmed)) {
    INTERNAL_VAR_RE.lastIndex = 0;
    return false;
  }
  INTERNAL_VAR_RE.lastIndex = 0;
  return true;
}

function extractParagraph(body: string): string | null {
  const paragraphs = body
    .split(/\n{2,}/)
    .map((p) =>
      p
        .split("\n")
        .filter((line) => isCleanLine(line))
        .join(" ")
        .trim(),
    )
    .filter((p) => p.length > 0);

  for (const para of paragraphs) {
    const cleaned = cleanInlineMarkdown(para);
    if (cleaned.length === 0) continue;
    if (/^design note only\b/i.test(cleaned)) continue;
    return truncateAtWord(cleaned, MAX_SUMMARY_LENGTH);
  }
  return null;
}

function extractSafeSummary(sections: MarkdownSection[]): string | null {
  const preferredOrder = [/^(goal|description)$/i, /^bug$/i];

  for (const pattern of preferredOrder) {
    for (const section of sections) {
      if (section.heading && pattern.test(section.heading)) {
        const extracted = extractParagraph(section.body);
        if (extracted) return extracted;
      }
    }
  }

  for (const section of sections) {
    if (section.heading && /^status$/i.test(section.heading)) {
      continue;
    }
    const extracted = extractParagraph(section.body);
    if (extracted) return extracted;
  }

  return null;
}

export function sanitizeLinearIssue(
  raw: RawLinearIssue,
): PublicTrackerIssue | null {
  const labels = raw.labels?.nodes ?? [];

  if (labels.some((l) => HIDDEN_LABELS.has(l.name.trim().toLowerCase()))) {
    return null;
  }

  const rawDescription = raw.description ?? "";
  const isSecuritySensitive =
    labels.some((l) => SECURITY_LABEL_RE.test(l.name.trim())) ||
    EXPLOIT_PATTERN_RE.test(`${raw.title}\n${rawDescription}`);

  const { cleaned, stripped: strippedBlocks } =
    stripPrivateBlocks(rawDescription);
  const { sections, strippedSection } = splitAndFilterSections(cleaned);
  const hadPrivateNotesStripped = strippedBlocks || strippedSection;

  const summary = isSecuritySensitive ? null : extractSafeSummary(sections);

  return {
    identifier: raw.identifier,
    title: sanitizeTitle(raw.title, isSecuritySensitive),
    summary,
    status: raw.state.name,
    statusType: raw.state.type,
    statusColor: raw.state.color,
    priority: raw.priority,
    priorityLabel: raw.priorityLabel,
    labels: labels.map((l) => ({ name: l.name, color: l.color })),
    milestone: raw.projectMilestone?.name ?? null,
    project: raw.project?.name ?? null,
    updatedAt: raw.updatedAt,
    createdAt: raw.createdAt,
    completedAt: raw.completedAt ?? null,
    redacted: isSecuritySensitive,
    redactionNote: isSecuritySensitive ? REDACTION_NOTE : null,
    hadPrivateNotesStripped,
  };
}
