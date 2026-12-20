import { env as workerEnv } from "cloudflare:workers";
import {
  sanitizeLinearIssue,
  type PublicTrackerIssue,
  type RawLinearIssue,
} from "@/lib/linear-sanitizer";

export interface TrackerResponse {
  mode: "live" | "preview" | "error";
  teamKey: string;
  fetchedAt: string;
  cached: boolean;
  stale?: boolean;
  error?: string;
  setupHint?: string;
  counts: {
    total: number;
    inProgress: number;
    todo: number;
    completed: number;
  };
  milestones: string[];
  issues: PublicTrackerIssue[];
}

const LINEAR_GRAPHQL_URL = "https://api.linear.app/graphql";
const CACHE_TTL_MS = 5 * 60 * 1000;
const MANUAL_REFRESH_COOLDOWN_MS = 30_000;
const SETUP_HINT =
  "Add LINEAR_API_KEY to gurotopia-website/.dev.vars and restart the dev server to enable live Linear syncing.";

const ISSUES_QUERY = `
  query TrackerIssues($teamKey: String!) {
    issues(
      first: 100
      orderBy: updatedAt
      filter: {
        team: { key: { eq: $teamKey } }
        state: { type: { nin: ["canceled", "triage"] } }
      }
    ) {
      nodes {
        id
        identifier
        title
        description
        priority
        priorityLabel
        createdAt
        updatedAt
        completedAt
        startedAt
        state {
          id
          name
          type
          color
          position
        }
        labels {
          nodes {
            id
            name
            color
          }
        }
        project {
          id
          name
        }
        projectMilestone {
          id
          name
          sortOrder
        }
      }
    }
  }
`;

interface CacheEntry {
  data: TrackerResponse;
  expiresAt: number;
  fetchedAtMs: number;
}

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<TrackerResponse>>();

function getLinearConfig(): {
  apiKey: string | undefined;
  teamKey: string;
  projectName: string | undefined;
} {
  const cfEnv = workerEnv as Partial<Cloudflare.Env> | undefined;
  const procEnv =
    typeof process !== "undefined" && process.env ? process.env : undefined;

  const rawKey = cfEnv?.LINEAR_API_KEY ?? procEnv?.LINEAR_API_KEY;
  const apiKey = rawKey?.trim() || undefined;
  const teamKey = (cfEnv?.LINEAR_TEAM_KEY ?? procEnv?.LINEAR_TEAM_KEY)?.trim() || "GUR";
  const projectName =
    (cfEnv?.LINEAR_PROJECT_NAME ?? procEnv?.LINEAR_PROJECT_NAME)?.trim() || undefined;

  return { apiKey, teamKey, projectName };
}

function statusGroupRank(statusType: string): number {
  if (statusType === "started") return 0;
  if (statusType === "unstarted" || statusType === "backlog") return 1;
  if (statusType === "completed") return 2;
  return 3;
}

function priorityRank(priority: number): number {
  if (priority >= 1 && priority <= 4) return priority;
  return 5;
}

function sortIssues(issues: PublicTrackerIssue[]): PublicTrackerIssue[] {
  return [...issues].sort((a, b) => {
    const statusDiff = statusGroupRank(a.statusType) - statusGroupRank(b.statusType);
    if (statusDiff !== 0) return statusDiff;

    const prioDiff = priorityRank(a.priority) - priorityRank(b.priority);
    if (prioDiff !== 0) return prioDiff;

    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  });
}

function buildResponse(
  base: Omit<TrackerResponse, "counts" | "milestones" | "issues">,
  issues: PublicTrackerIssue[],
): TrackerResponse {
  const sorted = sortIssues(issues);
  const milestoneSet = new Set<string>();
  let inProgress = 0;
  let todo = 0;
  let completed = 0;

  for (const issue of sorted) {
    if (issue.milestone) milestoneSet.add(issue.milestone);
    if (issue.statusType === "started") inProgress += 1;
    else if (issue.statusType === "completed") completed += 1;
    else todo += 1;
  }

  return {
    ...base,
    counts: {
      total: sorted.length,
      inProgress,
      todo,
      completed,
    },
    milestones: Array.from(milestoneSet),
    issues: sorted,
  };
}

function formatAuthHeader(apiKey: string): string {
  // Linear Personal API keys (lin_api_...) must NOT use a "Bearer " prefix.
  if (/^Bearer\s+/i.test(apiKey)) return apiKey;
  return apiKey;
}

const PREVIEW_RAW_ISSUES: RawLinearIssue[] = [
  {
    id: "preview-2",
    identifier: "GUR-2",
    title: "[BUG] Changing skin color does not update other players in the world",
    description:
      "## Description\n\nWhen a player changes their skin color from the settings menu while other players are in the same world, the new skin color is only visible to the player who changed it.\n\n>>> Agent notes\nInternal notes omitted in preview snapshot.\n>>>",
    priority: 1,
    priorityLabel: "Urgent",
    createdAt: "2026-12-20T12:34:32.703Z",
    updatedAt: "2026-12-20T17:42:43.979Z",
    state: { id: "s-started", name: "In Progress", type: "started", color: "#f2c94c" },
    labels: { nodes: [{ id: "l-bug", name: "Bug", color: "#eb5757" }] },
    project: { id: "p-gur", name: "Gurotopia" },
    projectMilestone: { id: "m-1", name: "Foundation & Roles" },
  },
  {
    id: "preview-7",
    identifier: "GUR-7",
    title: "Broadcast level-up particle, talk bubble, and console message to the whole world",
    description:
      "## Goal\n\nBroadcast level-up visual effects, talk bubble, and console announcement to every player in the same world instead of only the leveling player.",
    priority: 1,
    priorityLabel: "Urgent",
    createdAt: "2026-12-20T13:15:51.309Z",
    updatedAt: "2026-12-20T17:42:47.726Z",
    state: { id: "s-started", name: "In Progress", type: "started", color: "#f2c94c" },
    labels: { nodes: [{ id: "l-bug", name: "Bug", color: "#eb5757" }] },
    project: { id: "p-gur", name: "Gurotopia" },
    projectMilestone: { id: "m-1", name: "Foundation & Roles" },
  },
  {
    id: "preview-11",
    identifier: "GUR-11",
    title: "[BUG] Equipping or unequipping clothing does not update other players in the world",
    description:
      "## Bug\n\nSync clothing changes across all players in the world so equipping or unequipping items updates avatars for everyone immediately.",
    priority: 1,
    priorityLabel: "Urgent",
    createdAt: "2026-12-20T16:58:35.288Z",
    updatedAt: "2026-12-20T17:42:46.221Z",
    state: { id: "s-started", name: "In Progress", type: "started", color: "#f2c94c" },
    labels: { nodes: [{ id: "l-bug", name: "Bug", color: "#eb5757" }] },
    project: { id: "p-gur", name: "Gurotopia" },
    projectMilestone: { id: "m-1", name: "Foundation & Roles" },
  },
  {
    id: "preview-3",
    identifier: "GUR-3",
    title: "Role system: Player, Supporter, Super Supporter, Moderator, Developer",
    description:
      "## Status\n\nDesign note only.\n\n## Planned roles\n\nNew accounts default to Player. Planned DB-backed hierarchy covers Player, Supporter, Super Supporter, Moderator, and Developer with matching visuals and permissions.",
    priority: 2,
    priorityLabel: "High",
    createdAt: "2026-12-20T12:34:32.979Z",
    updatedAt: "2026-12-20T17:22:21.332Z",
    state: { id: "s-todo", name: "Todo", type: "unstarted", color: "#9eabb5" },
    labels: { nodes: [{ id: "l-feat", name: "Feature", color: "#bb87fc" }] },
    project: { id: "p-gur", name: "Gurotopia" },
    projectMilestone: { id: "m-1", name: "Foundation & Roles" },
  },
  {
    id: "preview-4",
    identifier: "GUR-4",
    title: "Trading safety, Vending Machines, and Donation Boxes",
    description:
      "## Goal\n\nComplete safe player-to-player trading flows alongside Vending Machines and Donation Boxes for the player economy.",
    priority: 2,
    priorityLabel: "High",
    createdAt: "2026-12-20T12:56:00.616Z",
    updatedAt: "2026-12-20T16:58:44.083Z",
    state: { id: "s-todo", name: "Todo", type: "unstarted", color: "#9eabb5" },
    labels: {
      nodes: [
        { id: "l-imp", name: "Improvement", color: "#4ea7fc" },
        { id: "l-feat", name: "Feature", color: "#bb87fc" },
      ],
    },
    project: { id: "p-gur", name: "Gurotopia" },
    projectMilestone: { id: "m-2", name: "Player Economy" },
  },
  {
    id: "preview-5",
    identifier: "GUR-5",
    title: "Friends and Private Messages completion",
    description:
      "## Goal\n\nFinish friend list management, online status notifications, and private messaging between players.",
    priority: 2,
    priorityLabel: "High",
    createdAt: "2026-12-20T12:56:00.833Z",
    updatedAt: "2026-12-20T17:22:21.386Z",
    state: { id: "s-todo", name: "Todo", type: "unstarted", color: "#9eabb5" },
    labels: {
      nodes: [
        { id: "l-imp", name: "Improvement", color: "#4ea7fc" },
        { id: "l-feat", name: "Feature", color: "#bb87fc" },
      ],
    },
    project: { id: "p-gur", name: "Gurotopia" },
    projectMilestone: { id: "m-3", name: "Social & World Expression" },
  },
  {
    id: "preview-12",
    identifier: "GUR-12",
    title: "Security, anti-exploit, and packet/dialog validation",
    description:
      "## Goal\n\nHarden Gurotopia against spoofed actions and packet floods before expanding economy systems.",
    priority: 2,
    priorityLabel: "High",
    createdAt: "2026-12-20T16:58:39.300Z",
    updatedAt: "2026-12-20T16:58:39.300Z",
    state: { id: "s-todo", name: "Todo", type: "unstarted", color: "#9eabb5" },
    labels: { nodes: [{ id: "l-imp", name: "Improvement", color: "#4ea7fc" }] },
    project: { id: "p-gur", name: "Gurotopia" },
    projectMilestone: { id: "m-1", name: "Foundation & Roles" },
  },
  {
    id: "preview-13",
    identifier: "GUR-13",
    title: "World persistence hardening, autosave, and core farming/gem baseline",
    description:
      "## Goal\n\nStrengthen world persistence with reliable autosave and finalize core farming and gem drop behavior.",
    priority: 2,
    priorityLabel: "High",
    createdAt: "2026-12-20T16:58:43.597Z",
    updatedAt: "2026-12-20T16:58:43.597Z",
    state: { id: "s-todo", name: "Todo", type: "unstarted", color: "#9eabb5" },
    labels: { nodes: [{ id: "l-imp", name: "Improvement", color: "#4ea7fc" }] },
    project: { id: "p-gur", name: "Gurotopia" },
    projectMilestone: { id: "m-2", name: "Player Economy" },
  },
  {
    id: "preview-6",
    identifier: "GUR-6",
    title: "Display Boxes, Bulletin Boards, and Signs",
    description:
      "## Goal\n\nSupport interactive Display Boxes, Bulletin Boards, and Signs with proper world persistence and permissions.",
    priority: 3,
    priorityLabel: "Medium",
    createdAt: "2026-12-20T12:56:01.956Z",
    updatedAt: "2026-12-20T13:02:46.281Z",
    state: { id: "s-todo", name: "Todo", type: "unstarted", color: "#9eabb5" },
    labels: {
      nodes: [
        { id: "l-imp", name: "Improvement", color: "#4ea7fc" },
        { id: "l-feat", name: "Feature", color: "#bb87fc" },
      ],
    },
    project: { id: "p-gur", name: "Gurotopia" },
    projectMilestone: { id: "m-3", name: "Social & World Expression" },
  },
  {
    id: "preview-8",
    identifier: "GUR-8",
    title: "Implement mod items: Duct Tape, Freeze Wand, Fire Wand, and Curse Wand",
    description:
      "## Goal\n\nAdd core moderator utility items with timed player effects and role-gated usage.",
    priority: 3,
    priorityLabel: "Medium",
    createdAt: "2026-12-20T13:49:30.102Z",
    updatedAt: "2026-12-20T16:54:49.145Z",
    state: { id: "s-todo", name: "Todo", type: "unstarted", color: "#9eabb5" },
    labels: {
      nodes: [
        { id: "l-imp", name: "Improvement", color: "#4ea7fc" },
        { id: "l-feat", name: "Feature", color: "#bb87fc" },
      ],
    },
    project: { id: "p-gur", name: "Gurotopia" },
    projectMilestone: { id: "m-1", name: "Foundation & Roles" },
  },
  {
    id: "preview-9",
    identifier: "GUR-9",
    title: "Implement Blast world-generation system",
    description:
      "## Goal\n\nReplace placeholder blast handling with proper inventory-validated world generation across Growtopia blast types.",
    priority: 3,
    priorityLabel: "Medium",
    createdAt: "2026-12-20T16:39:36.506Z",
    updatedAt: "2026-12-20T16:58:39.675Z",
    state: { id: "s-todo", name: "Todo", type: "unstarted", color: "#9eabb5" },
    labels: {
      nodes: [
        { id: "l-imp", name: "Improvement", color: "#4ea7fc" },
        { id: "l-feat", name: "Feature", color: "#bb87fc" },
      ],
    },
    project: { id: "p-gur", name: "Gurotopia" },
    projectMilestone: { id: "m-3", name: "Social & World Expression" },
  },
  {
    id: "preview-14",
    identifier: "GUR-14",
    title: "Implement Door-to-Door and WORLD:DOORID portal routing",
    description:
      "## Goal\n\nSupport door IDs, intra-world door linking, and cross-world WORLD:DOORID travel.",
    priority: 3,
    priorityLabel: "Medium",
    createdAt: "2026-12-20T17:22:10.331Z",
    updatedAt: "2026-12-20T17:22:10.331Z",
    state: { id: "s-todo", name: "Todo", type: "unstarted", color: "#9eabb5" },
    labels: {
      nodes: [
        { id: "l-imp", name: "Improvement", color: "#4ea7fc" },
        { id: "l-feat", name: "Feature", color: "#bb87fc" },
      ],
    },
    project: { id: "p-gur", name: "Gurotopia" },
    projectMilestone: { id: "m-3", name: "Social & World Expression" },
  },
  {
    id: "preview-15",
    identifier: "GUR-15",
    title: "Fix consumable bugs in tile_change.cpp and add everyday utility consumables",
    description:
      "## Goal\n\nFix existing consumable handling bugs and add commonly used utility consumables.",
    priority: 3,
    priorityLabel: "Medium",
    createdAt: "2026-12-20T17:22:13.269Z",
    updatedAt: "2026-12-20T17:22:13.269Z",
    state: { id: "s-todo", name: "Todo", type: "unstarted", color: "#9eabb5" },
    labels: {
      nodes: [
        { id: "l-bug", name: "Bug", color: "#eb5757" },
        { id: "l-imp", name: "Improvement", color: "#4ea7fc" },
        { id: "l-feat", name: "Feature", color: "#bb87fc" },
      ],
    },
    project: { id: "p-gur", name: "Gurotopia" },
    projectMilestone: { id: "m-1", name: "Foundation & Roles" },
  },
  {
    id: "preview-16",
    identifier: "GUR-16",
    title: "Polish gem drop denominations and world gem merging",
    description:
      "## Goal\n\nMatch Growtopia gem denomination splits and merge nearby world gem drops to reduce clutter.",
    priority: 3,
    priorityLabel: "Medium",
    createdAt: "2026-12-20T17:22:18.189Z",
    updatedAt: "2026-12-20T17:22:18.189Z",
    state: { id: "s-todo", name: "Todo", type: "unstarted", color: "#9eabb5" },
    labels: { nodes: [{ id: "l-imp", name: "Improvement", color: "#4ea7fc" }] },
    project: { id: "p-gur", name: "Gurotopia" },
    projectMilestone: { id: "m-2", name: "Player Economy" },
  },
  {
    id: "preview-17",
    identifier: "GUR-17",
    title:
      "Implement high-value functional blocks (Storage, Mannequins, Entrances, Minigames, Music, GrowScan, Magplant)",
    description:
      "## Goal\n\nAdd interactive behavior for high-value functional world blocks including Storage, Mannequins, Entrances, Minigames, Music, GrowScan, and Magplant.",
    priority: 3,
    priorityLabel: "Medium",
    createdAt: "2026-12-20T17:22:20.921Z",
    updatedAt: "2026-12-20T17:22:20.921Z",
    state: { id: "s-todo", name: "Todo", type: "unstarted", color: "#9eabb5" },
    labels: { nodes: [{ id: "l-feat", name: "Feature", color: "#bb87fc" }] },
    project: { id: "p-gur", name: "Gurotopia" },
    projectMilestone: { id: "m-3", name: "Social & World Expression" },
  },
  {
    id: "preview-10",
    identifier: "GUR-10",
    title: "Implement unified Playmod system (Double Jump, XP/Gem buffs, Food, and Active Mods)",
    description:
      "## Goal\n\nBuild a unified Playmod system to manage temporary buffs, food effects, Double Jump, and active mod displays.",
    priority: 4,
    priorityLabel: "Low",
    createdAt: "2026-12-20T16:54:48.732Z",
    updatedAt: "2026-12-20T17:22:24.609Z",
    state: { id: "s-todo", name: "Todo", type: "unstarted", color: "#9eabb5" },
    labels: {
      nodes: [
        { id: "l-imp", name: "Improvement", color: "#4ea7fc" },
        { id: "l-feat", name: "Feature", color: "#bb87fc" },
      ],
    },
    project: { id: "p-gur", name: "Gurotopia" },
    projectMilestone: { id: "m-3", name: "Social & World Expression" },
  },
  {
    id: "preview-18",
    identifier: "GUR-18",
    title:
      "Classic Growtopia progression and side activities (Daily Quests, Achievements, Geiger, Fishing, Cooking, Surgery, Ghosts)",
    description:
      "## Goal\n\nAdd classic progression and side activities including Daily Quests, Achievements, Geiger, Fishing, Cooking, Surgery, and Ghosts.",
    priority: 4,
    priorityLabel: "Low",
    createdAt: "2026-12-20T17:22:24.307Z",
    updatedAt: "2026-12-20T17:22:24.307Z",
    state: { id: "s-todo", name: "Todo", type: "unstarted", color: "#9eabb5" },
    labels: { nodes: [{ id: "l-feat", name: "Feature", color: "#bb87fc" }] },
    project: { id: "p-gur", name: "Gurotopia" },
    projectMilestone: { id: "m-3", name: "Social & World Expression" },
  },
];

function getPreviewResponse(teamKey: string): TrackerResponse {
  const issues = PREVIEW_RAW_ISSUES.map(sanitizeLinearIssue).filter(
    (issue): issue is PublicTrackerIssue => issue !== null,
  );
  return buildResponse(
    {
      mode: "preview",
      teamKey,
      fetchedAt: new Date().toISOString(),
      cached: false,
      setupHint: SETUP_HINT,
    },
    issues,
  );
}

interface LinearGraphQLResponse {
  data?: {
    issues?: {
      nodes?: RawLinearIssue[];
    };
  };
  errors?: Array<{ message: string }>;
}

export async function fetchTrackerData(options?: {
  forceRefresh?: boolean;
}): Promise<TrackerResponse> {
  const forceRefresh = options?.forceRefresh ?? false;
  const { apiKey, teamKey, projectName } = getLinearConfig();

  if (!apiKey) {
    return getPreviewResponse(teamKey);
  }

  const cacheKey = `${teamKey}::${projectName ?? "*"}`;
  const existing = cache.get(cacheKey);
  const now = Date.now();

  if (!forceRefresh && existing && existing.expiresAt > now) {
    return {
      ...existing.data,
      cached: true,
    };
  }

  if (forceRefresh && existing && now - existing.fetchedAtMs < MANUAL_REFRESH_COOLDOWN_MS) {
    return {
      ...existing.data,
      cached: true,
    };
  }

  const activeRequest = inFlight.get(cacheKey);
  if (activeRequest) {
    return activeRequest;
  }

  const requestPromise = (async (): Promise<TrackerResponse> => {
    try {
      const res = await fetch(LINEAR_GRAPHQL_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: formatAuthHeader(apiKey),
        },
        body: JSON.stringify({
          query: ISSUES_QUERY,
          variables: { teamKey },
        }),
      });

      if (!res.ok) {
        throw new Error(`Linear API returned HTTP ${res.status}`);
      }

      const payload = (await res.json()) as LinearGraphQLResponse;
      if (payload.errors && payload.errors.length > 0) {
        throw new Error(payload.errors[0].message);
      }

      let nodes = payload.data?.issues?.nodes ?? [];
      if (projectName) {
        const target = projectName.toLowerCase();
        nodes = nodes.filter((n) => n.project?.name.toLowerCase() === target);
      }

      const sanitized = nodes
        .map(sanitizeLinearIssue)
        .filter((issue): issue is PublicTrackerIssue => issue !== null);

      const fetchedAtMs = Date.now();
      const fresh = buildResponse(
        {
          mode: "live",
          teamKey,
          fetchedAt: new Date(fetchedAtMs).toISOString(),
          cached: false,
        },
        sanitized,
      );

      cache.set(cacheKey, {
        data: fresh,
        fetchedAtMs,
        expiresAt: fetchedAtMs + CACHE_TTL_MS,
      });

      return fresh;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to fetch Linear issues";

      if (existing && existing.data.mode === "live") {
        return {
          ...existing.data,
          cached: true,
          stale: true,
          error: message,
        };
      }

      return buildResponse(
        {
          mode: "error",
          teamKey,
          fetchedAt: new Date().toISOString(),
          cached: false,
          error: message,
          setupHint: SETUP_HINT,
        },
        [],
      );
    } finally {
      inFlight.delete(cacheKey);
    }
  })();

  inFlight.set(cacheKey, requestPromise);
  return requestPromise;
}
