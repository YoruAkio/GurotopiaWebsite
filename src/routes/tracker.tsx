import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { motion, AnimatePresence } from "framer-motion";
import {
  IconRefresh,
  IconSearch,
  IconShieldLock,
  IconChevronDown,
  IconAlertCircle,
  IconInfoCircle,
  IconLayoutList,
  IconFlag,
  IconFilterOff,
} from "@tabler/icons-react";
import { OverviewContainer } from "@/components/layout/overview-container";
import { Smooth, SMOOTH_LG, SMOOTH_MD, SMOOTH_SM } from "@/components/ui/smooth";
import type { PublicTrackerIssue } from "@/lib/linear-sanitizer";
import type { TrackerResponse } from "@/lib/linear";

const POLL_INTERVAL_MS = 5 * 60 * 1000;
const MANUAL_REFRESH_COOLDOWN_SEC = 10;

type StatusFilter = "all" | "started" | "unstarted" | "completed";
type GroupMode = "status" | "milestone";

export const Route = createFileRoute("/tracker")({ component: TrackerPage });

const fadeUp = {
  hidden: { opacity: 0, y: 16 },
  show: (i: number) => ({
    opacity: 1,
    y: 0,
    transition: { delay: i * 0.07, duration: 0.4, ease: "easeOut" as const },
  }),
};

function formatRelativeTime(iso: string | null, nowMs: number): string {
  if (!iso) return "never";
  const diffSec = Math.max(0, Math.floor((nowMs - Date.parse(iso)) / 1000));
  if (diffSec < 5) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function statusGroupKey(statusType: string): Exclude<StatusFilter, "all"> {
  if (statusType === "started") return "started";
  if (statusType === "completed") return "completed";
  return "unstarted";
}

function statusGroupLabel(key: string): string {
  if (key === "started") return "In Progress";
  if (key === "completed") return "Completed";
  return "Todo";
}

function priorityStyle(priority: number): { label: string; className: string } {
  switch (priority) {
    case 1:
      return {
        label: "Urgent",
        className: "bg-red-500/12 text-red-600 dark:text-red-400",
      };
    case 2:
      return {
        label: "High",
        className: "bg-orange-500/12 text-orange-600 dark:text-orange-400",
      };
    case 3:
      return {
        label: "Medium",
        className: "bg-blue-500/12 text-blue-600 dark:text-blue-400",
      };
    case 4:
      return {
        label: "Low",
        className: "bg-secondary text-muted-foreground",
      };
    default:
      return {
        label: "None",
        className: "bg-secondary text-muted-foreground",
      };
  }
}

function statusBadgeStyle(statusType: string): string {
  if (statusType === "started") {
    return "bg-amber-500/12 text-amber-700 dark:text-amber-300";
  }
  if (statusType === "completed") {
    return "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300";
  }
  return "bg-secondary text-muted-foreground";
}

function IssueCard({
  issue,
  expanded,
  onToggle,
}: {
  issue: PublicTrackerIssue;
  expanded: boolean;
  onToggle: () => void;
}) {
  const prio = priorityStyle(issue.priority);

  return (
    <Smooth
      cornerRadius={SMOOTH_MD}
      className="bg-card transition-colors hover:bg-card/80 overflow-hidden"
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="w-full text-left p-4 flex items-start gap-3 transition-colors"
      >
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-[family-name:var(--font-mono)] text-[11.5px] font-semibold tabular-nums text-muted-foreground mr-0.5">
              {issue.identifier}
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${statusBadgeStyle(issue.statusType)}`}
            >
              <span
                className="size-1.5 rounded-full shrink-0"
                style={{ backgroundColor: issue.statusColor }}
              />
              {issue.status}
            </span>
            {issue.priority > 0 && (
              <span
                className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${prio.className}`}
              >
                {prio.label}
              </span>
            )}
            {issue.redacted && (
              <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold bg-amber-500/12 text-amber-700 dark:text-amber-300">
                <IconShieldLock size={12} stroke={1.75} />
                Security redacted
              </span>
            )}
          </div>

          <p className="text-[14px] font-semibold text-foreground leading-snug">
            {issue.title}
          </p>

          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {issue.milestone && (
              <span className="inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-[11px] text-muted-foreground">
                <IconFlag size={11} stroke={1.75} />
                {issue.milestone}
              </span>
            )}
            {issue.labels.map((label) => (
              <span
                key={label.name}
                className="inline-flex items-center gap-1 rounded-full bg-background/70 px-2 py-0.5 text-[11px] text-muted-foreground"
              >
                <span
                  className="size-1.5 rounded-full shrink-0"
                  style={{ backgroundColor: label.color }}
                />
                {label.name}
              </span>
            ))}
          </div>
        </div>

        <IconChevronDown
          size={16}
          stroke={1.75}
          className={`mt-1 shrink-0 text-muted-foreground transition-transform duration-200 ${
            expanded ? "rotate-180" : ""
          }`}
        />
      </button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className="overflow-hidden"
          >
            <div className="px-4 pb-4 pt-2 border-t border-border/30 space-y-2.5 text-[13px] leading-relaxed">
              {issue.redacted ? (
                <div className="flex items-start gap-2 text-amber-700 dark:text-amber-300">
                  <IconShieldLock size={15} stroke={1.75} className="mt-0.5 shrink-0" />
                  <p>{issue.redactionNote}</p>
                </div>
              ) : issue.summary ? (
                <p className="text-muted-foreground">{issue.summary}</p>
              ) : (
                <p className="text-muted-foreground/80 italic">
                  No public summary available yet.
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11.5px] text-muted-foreground">
                <span className="font-[family-name:var(--font-mono)] tabular-nums">
                  Updated {formatDate(issue.updatedAt)}
                </span>
                {issue.hadPrivateNotesStripped && !issue.redacted && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground/80">
                    <IconShieldLock size={12} stroke={1.75} />
                    Internal notes stripped
                  </span>
                )}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </Smooth>
  );
}

function TrackerPage() {
  const [data, setData] = useState<TrackerResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const lastFetchMsRef = useRef<number>(0);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [milestoneFilter, setMilestoneFilter] = useState<string>("all");
  const [groupMode, setGroupMode] = useState<GroupMode>("status");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const loadTracker = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) setRefreshing(true);
    try {
      const res = await fetch(
        forceRefresh ? "/api/tracker?refresh=1" : "/api/tracker",
        { cache: "no-store" },
      );
      if (res.status === 429) {
        let retryAfter = 30;
        const headerVal = Number(res.headers.get("Retry-After"));
        if (Number.isFinite(headerVal) && headerVal > 0) {
          retryAfter = Math.ceil(headerVal);
        }
        try {
          const body = (await res.json()) as { retryAfterSeconds?: number };
          if (
            typeof body.retryAfterSeconds === "number" &&
            body.retryAfterSeconds > 0
          ) {
            retryAfter = Math.ceil(body.retryAfterSeconds);
          }
        } catch {
          // Keep header/default retry value.
        }
        setCooldownSec(retryAfter);
        return;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const json = (await res.json()) as TrackerResponse;
      const fetchedNow = Date.now();
      lastFetchMsRef.current = fetchedNow;
      setData(json);
      setFetchError(null);
      setNowMs(fetchedNow);
      if (forceRefresh) {
        setCooldownSec(MANUAL_REFRESH_COOLDOWN_SEC);
      }
    } catch (err) {
      setFetchError(
        err instanceof Error ? err.message : "Could not load tracker data",
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  const isCoolingDown = cooldownSec > 0;

  useEffect(() => {
    if (!isCoolingDown) return;
    const timer = window.setInterval(() => {
      setCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isCoolingDown]);

  useEffect(() => {
    void loadTracker(false);

    const pollTimer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadTracker(false);
      }
    }, POLL_INTERVAL_MS);

    const clockTimer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);

    const onVisibility = () => {
      if (
        document.visibilityState === "visible" &&
        Date.now() - lastFetchMsRef.current >= POLL_INTERVAL_MS
      ) {
        void loadTracker(false);
      }
    };

    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      window.clearInterval(pollTimer);
      window.clearInterval(clockTimer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [loadTracker]);

  const filteredIssues = useMemo(() => {
    const items = data?.issues ?? [];
    const q = search.trim().toLowerCase();

    return items.filter((issue) => {
      if (statusFilter !== "all" && statusGroupKey(issue.statusType) !== statusFilter) {
        return false;
      }
      if (milestoneFilter !== "all" && issue.milestone !== milestoneFilter) {
        return false;
      }
      if (q.length > 0) {
        const haystack = [
          issue.identifier,
          issue.title,
          issue.summary ?? "",
          issue.milestone ?? "",
          ...issue.labels.map((l) => l.name),
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [data?.issues, search, statusFilter, milestoneFilter]);

  const groupedIssues = useMemo(() => {
    const groups = new Map<string, PublicTrackerIssue[]>();

    if (groupMode === "status") {
      const order: Array<Exclude<StatusFilter, "all">> = [
        "started",
        "unstarted",
        "completed",
      ];
      for (const key of order) {
        const bucket = filteredIssues.filter(
          (i) => statusGroupKey(i.statusType) === key,
        );
        if (bucket.length > 0) {
          groups.set(statusGroupLabel(key), bucket);
        }
      }
      return Array.from(groups.entries());
    }

    for (const issue of filteredIssues) {
      const key = issue.milestone ?? "Unassigned";
      const list = groups.get(key);
      if (list) list.push(issue);
      else groups.set(key, [issue]);
    }
    return Array.from(groups.entries());
  }, [filteredIssues, groupMode]);

  const counts = data?.counts ?? {
    total: 0,
    inProgress: 0,
    todo: 0,
    completed: 0,
  };
  const completedPct =
    counts.total > 0 ? Math.round((counts.completed / counts.total) * 100) : 0;
  const activePct =
    counts.total > 0 ? Math.round((counts.inProgress / counts.total) * 100) : 0;

  const modeBadge = (() => {
    if (fetchError || data?.mode === "error") {
      return {
        label: "Error",
        dotClass: "bg-red-500",
        pillClass: "bg-red-500/12 text-red-700 dark:text-red-300",
        pulse: false,
      };
    }
    if (data?.mode === "live") {
      return {
        label: data.stale ? "Live (stale)" : "Live",
        dotClass: "bg-emerald-500",
        pillClass: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
        pulse: !data.stale,
      };
    }
    return {
      label: "Preview",
      dotClass: "bg-amber-500",
      pillClass: "bg-amber-500/12 text-amber-700 dark:text-amber-300",
      pulse: false,
    };
  })();

  const hasFilters =
    search.trim().length > 0 || statusFilter !== "all" || milestoneFilter !== "all";

  return (
    <OverviewContainer>
      <div className="max-w-[880px] px-6 pt-14 pb-12 space-y-8 overflow-hidden">
        {/* header */}
        <motion.div
          className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4 sm:gap-6"
          initial="hidden"
          animate="show"
          custom={0}
          variants={fadeUp}
        >
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="text-[32px] leading-[1.15] font-bold tracking-tight text-foreground">
              Live Tracker
            </h1>
            <p className="text-[15px] leading-relaxed text-muted-foreground">
              Real-time roadmap and bug status synced from Linear. Private notes
              and security details stay hidden.
            </p>
          </div>

          <div className="flex flex-col items-start sm:items-end gap-2 shrink-0 sm:pt-0.5">
            <div className="flex items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-semibold ${modeBadge.pillClass}`}
              >
                <span className="relative flex size-2">
                  {modeBadge.pulse && (
                    <span
                      className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-75 ${modeBadge.dotClass}`}
                    />
                  )}
                  <span
                    className={`relative inline-flex size-2 rounded-full ${modeBadge.dotClass}`}
                  />
                </span>
                {modeBadge.label}
              </span>

              <Smooth
                as="button"
                type="button"
                cornerRadius={SMOOTH_SM}
                onClick={() => void loadTracker(true)}
                disabled={refreshing || cooldownSec > 0}
                aria-label="Refresh tracker"
                className="inline-flex items-center gap-1.5 h-8 px-3 bg-card text-[12px] font-semibold text-foreground hover:bg-secondary disabled:opacity-60 transition-colors tabular-nums"
              >
                <IconRefresh
                  size={14}
                  stroke={1.75}
                  className={refreshing ? "animate-spin" : ""}
                />
                {cooldownSec > 0 ? `Wait ${cooldownSec}s` : "Refresh"}
              </Smooth>
            </div>

            <div className="flex flex-wrap items-center sm:justify-end gap-x-2 gap-y-0.5 text-[12px] text-muted-foreground sm:text-right">
              <span className="font-[family-name:var(--font-mono)] tabular-nums">
                Updated {formatRelativeTime(data?.fetchedAt ?? null, nowMs)}
              </span>
              <span aria-hidden="true">·</span>
              <span>Auto-refreshes every 5m</span>
              {data?.cached && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Cached</span>
                </>
              )}
            </div>
          </div>
        </motion.div>

        {/* preview / error notices */}
        {data?.mode === "preview" && (
          <motion.div initial="hidden" animate="show" custom={0.75} variants={fadeUp}>
            <Smooth
              cornerRadius={SMOOTH_LG}
              className="bg-card p-4 border border-amber-500/25 flex items-start gap-3"
            >
              <IconInfoCircle
                size={18}
                stroke={1.75}
                className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5"
              />
              <div className="space-y-1.5 text-[13px] leading-relaxed">
                <p className="font-semibold text-foreground">
                  Showing preview snapshot
                </p>
                <p className="text-muted-foreground">
                  Live Linear sync is not configured yet. To pull live updates
                  locally:
                </p>
                <ol className="list-decimal list-inside space-y-1 text-muted-foreground">
                  <li>
                    Create a Personal API key at{" "}
                    <a
                      href="https://linear.app/gurotopia/settings/account/security"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-foreground underline underline-offset-2"
                    >
                      linear.app/gurotopia/settings/account/security
                    </a>
                  </li>
                  <li>
                    Add{" "}
                    <code className="font-[family-name:var(--font-mono)] text-[12px] bg-secondary px-1.5 py-0.5 rounded">
                      LINEAR_API_KEY=lin_api_...
                    </code>{" "}
                    to{" "}
                    <code className="font-[family-name:var(--font-mono)] text-[12px] bg-secondary px-1.5 py-0.5 rounded">
                      .dev.vars
                    </code>{" "}
                    and restart{" "}
                    <code className="font-[family-name:var(--font-mono)] text-[12px] bg-secondary px-1.5 py-0.5 rounded">
                      bun run dev
                    </code>
                    .
                  </li>
                </ol>
              </div>
            </Smooth>
          </motion.div>
        )}

        {(fetchError || data?.error) && (
          <Smooth
            cornerRadius={SMOOTH_LG}
            className="bg-card p-4 border border-red-500/25 flex items-start gap-3"
          >
            <IconAlertCircle
              size={18}
              stroke={1.75}
              className="text-red-600 dark:text-red-400 shrink-0 mt-0.5"
            />
            <div className="space-y-1 text-[13px]">
              <p className="font-semibold text-foreground">
                {data?.stale
                  ? "Showing last live snapshot (refresh failed)"
                  : "Unable to reach Linear API"}
              </p>
              <p className="text-muted-foreground">{fetchError ?? data?.error}</p>
            </div>
          </Smooth>
        )}

        {/* stats & progress */}
        <motion.div
          className="space-y-3"
          initial="hidden"
          animate="show"
          custom={1}
          variants={fadeUp}
        >
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[
              { label: "Total", value: counts.total, tone: "text-foreground" },
              {
                label: "In Progress",
                value: counts.inProgress,
                tone: "text-amber-600 dark:text-amber-400",
              },
              { label: "Todo", value: counts.todo, tone: "text-muted-foreground" },
              {
                label: "Completed",
                value: counts.completed,
                tone: "text-emerald-600 dark:text-emerald-400",
              },
            ].map((stat) => (
              <Smooth
                key={stat.label}
                cornerRadius={SMOOTH_LG}
                className="bg-card p-4"
              >
                <p className="text-[11.5px] font-medium text-muted-foreground uppercase tracking-wider">
                  {stat.label}
                </p>
                <p
                  className={`mt-1 text-[24px] leading-none font-bold font-[family-name:var(--font-mono)] tabular-nums ${stat.tone}`}
                >
                  {loading ? "–" : stat.value}
                </p>
              </Smooth>
            ))}
          </div>

          <Smooth cornerRadius={SMOOTH_MD} className="bg-card px-4 py-3 space-y-2">
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-muted-foreground font-medium">
                Overall progress
              </span>
              <span className="font-[family-name:var(--font-mono)] tabular-nums text-foreground font-semibold">
                {completedPct}% done · {activePct}% active
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-secondary overflow-hidden flex">
              <div
                className="h-full bg-emerald-500 transition-all duration-300"
                style={{ width: `${completedPct}%` }}
              />
              <div
                className="h-full bg-amber-500 transition-all duration-300"
                style={{ width: `${activePct}%` }}
              />
            </div>
          </Smooth>
        </motion.div>

        {/* filters */}
        <motion.div
          className="space-y-3"
          initial="hidden"
          animate="show"
          custom={2}
          variants={fadeUp}
        >
          <div className="flex flex-wrap items-center gap-2.5">
            <Smooth
              cornerRadius={SMOOTH_MD}
              className="flex items-center gap-2 flex-1 min-w-[200px] h-9 px-3 bg-card"
            >
              <IconSearch size={15} stroke={1.75} className="text-muted-foreground shrink-0" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search ID, title, label, or milestone..."
                className="w-full bg-transparent text-[13px] text-foreground placeholder:text-muted-foreground outline-none"
              />
            </Smooth>

            <Smooth
              cornerRadius={SMOOTH_SM}
              className="inline-flex items-center p-0.5 bg-card h-9"
            >
              <Smooth
                as="button"
                type="button"
                cornerRadius={14}
                onClick={() => setGroupMode("status")}
                className={`inline-flex items-center gap-1.5 h-8 px-2.5 text-[12px] font-semibold transition-colors ${
                  groupMode === "status"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <IconLayoutList size={14} stroke={1.75} />
                Status
              </Smooth>
              <Smooth
                as="button"
                type="button"
                cornerRadius={14}
                onClick={() => setGroupMode("milestone")}
                className={`inline-flex items-center gap-1.5 h-8 px-2.5 text-[12px] font-semibold transition-colors ${
                  groupMode === "milestone"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <IconFlag size={14} stroke={1.75} />
                Milestone
              </Smooth>
            </Smooth>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: "all", label: "All" },
                { id: "started", label: "In Progress" },
                { id: "unstarted", label: "Todo" },
                { id: "completed", label: "Completed" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setStatusFilter(opt.id)}
                className={`h-7 px-3 rounded-full text-[12px] font-semibold transition-colors ${
                  statusFilter === opt.id
                    ? "bg-foreground text-background"
                    : "bg-card text-muted-foreground hover:text-foreground hover:bg-secondary"
                }`}
              >
                {opt.label}
              </button>
            ))}

            {(data?.milestones?.length ?? 0) > 0 && (
              <>
                <span className="h-4 w-px bg-border mx-1" aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => setMilestoneFilter("all")}
                  className={`h-7 px-3 rounded-full text-[12px] font-semibold transition-colors ${
                    milestoneFilter === "all"
                      ? "bg-primary text-primary-foreground"
                      : "bg-card text-muted-foreground hover:text-foreground hover:bg-secondary"
                  }`}
                >
                  All milestones
                </button>
                {data?.milestones.map((ms) => (
                  <button
                    key={ms}
                    type="button"
                    onClick={() => setMilestoneFilter(ms)}
                    className={`h-7 px-3 rounded-full text-[12px] font-semibold transition-colors ${
                      milestoneFilter === ms
                        ? "bg-primary text-primary-foreground"
                        : "bg-card text-muted-foreground hover:text-foreground hover:bg-secondary"
                    }`}
                  >
                    {ms}
                  </button>
                ))}
              </>
            )}

            {hasFilters && (
              <button
                type="button"
                onClick={() => {
                  setSearch("");
                  setStatusFilter("all");
                  setMilestoneFilter("all");
                }}
                className="inline-flex items-center gap-1 h-7 px-2.5 rounded-full text-[12px] font-semibold text-muted-foreground hover:text-foreground transition-colors"
              >
                <IconFilterOff size={13} stroke={1.75} />
                Clear
              </button>
            )}
          </div>
        </motion.div>

        {/* issue groups */}
        <motion.div
          initial="hidden"
          animate="show"
          custom={3}
          variants={fadeUp}
        >
          {loading ? (
            <div className="space-y-3" aria-busy="true" aria-label="Loading issues">
              <div className="flex items-center gap-3">
                <div className="h-4 w-24 rounded-full bg-card animate-pulse" />
                <div className="h-4 w-7 rounded-full bg-card animate-pulse" />
                <div className="h-px flex-1 bg-border/60" />
              </div>
              <div className="space-y-2.5">
                {[0, 1, 2].map((idx) => (
                  <Smooth
                    key={idx}
                    cornerRadius={SMOOTH_MD}
                    className="bg-card p-4 space-y-2.5 animate-pulse"
                  >
                    <div className="flex items-center gap-2">
                      <div className="h-3.5 w-14 rounded-full bg-secondary" />
                      <div className="h-4 w-20 rounded-full bg-secondary" />
                      <div className="h-4 w-14 rounded-full bg-secondary" />
                    </div>
                    <div className="h-4 w-3/4 rounded-full bg-secondary" />
                    <div className="flex items-center gap-1.5 pt-0.5">
                      <div className="h-4 w-28 rounded-full bg-secondary" />
                      <div className="h-4 w-14 rounded-full bg-secondary" />
                    </div>
                  </Smooth>
                ))}
              </div>
            </div>
          ) : groupedIssues.length === 0 ? (
            <motion.div
              key="empty"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3, ease: "easeOut" }}
            >
              <Smooth
                cornerRadius={SMOOTH_LG}
                className="bg-card p-8 text-center space-y-2"
              >
                <p className="text-[14px] font-semibold text-foreground">
                  No matching issues
                </p>
                <p className="text-[13px] text-muted-foreground">
                  Try adjusting your search or filter selection.
                </p>
              </Smooth>
            </motion.div>
          ) : (
            <motion.div
              key="loaded"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3, ease: "easeOut" }}
              className="space-y-7"
            >
              {groupedIssues.map(([groupTitle, issues]) => (
                <section key={groupTitle} className="space-y-3">
                  <div className="flex items-center gap-3">
                    <span className="text-[14px] font-bold text-foreground whitespace-nowrap">
                      {groupTitle}
                    </span>
                    <span className="font-[family-name:var(--font-mono)] text-[11px] font-bold tabular-nums px-2 py-0.5 rounded-full bg-card text-muted-foreground">
                      {issues.length}
                    </span>
                    <div className="h-px flex-1 bg-border" />
                  </div>

                  <div className="space-y-2.5">
                    {issues.map((issue) => (
                      <IssueCard
                        key={issue.identifier}
                        issue={issue}
                        expanded={expandedId === issue.identifier}
                        onToggle={() =>
                          setExpandedId((prev) =>
                            prev === issue.identifier ? null : issue.identifier,
                          )
                        }
                      />
                    ))}
                  </div>
                </section>
              ))}
            </motion.div>
          )}
        </motion.div>
      </div>
    </OverviewContainer>
  );
}
