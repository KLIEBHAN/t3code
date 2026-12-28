import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { MilestoneEvent } from "@t3tools/contracts/milestones";
import type { ResolvedForkPhonePushSettings } from "@t3tools/contracts/settings";

export type BarkEventKind = "fertig" | "rueckfrage" | "fehler" | "info";
export type PushCategory =
  | "approval"
  | "question"
  | "workflow"
  | "failed"
  | "completed"
  | "pr_failed"
  | "pr_ended";

export interface ThreadPushContext {
  readonly title: string;
  readonly snoozed: boolean;
  readonly settled: boolean;
  readonly heldByBackgroundMonitor: boolean;
}

export interface PendingPhonePush {
  readonly dedupeKey: string;
  readonly urgent: boolean;
  readonly barkEvent: BarkEventKind;
  readonly ntfyPriority: 3 | 4;
  readonly category: PushCategory;
  readonly kindLabel: string;
  readonly subject: string;
  readonly projectTitle: string | null;
  readonly threadId: ThreadId | null;
  readonly projectId: ProjectId | null;
}

export interface FormattedPhonePush {
  readonly barkEvent: BarkEventKind;
  readonly ntfyPriority: 3 | 4;
  readonly title: string;
  readonly message: string;
  readonly count: number;
  readonly categories: ReadonlyArray<PushCategory>;
}

const EVENT_SEVERITY: Record<BarkEventKind, number> = {
  info: 1,
  fertig: 2,
  rueckfrage: 3,
  fehler: 4,
};

const MAX_MESSAGE_CHARS = 240;

/** Whether `localHour` (0..23) falls inside [startHour, endHour), including overnight wraps like 22..7. */
export function isWithinQuietHours(localHour: number, startHour: number, endHour: number): boolean {
  if (startHour === endHour) return false;
  if (startHour < endHour) {
    return localHour >= startHour && localHour < endHour;
  }
  return localHour >= startHour || localHour < endHour;
}

function clip(text: string, max: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

export function classifyMilestoneForPush(input: {
  readonly event: MilestoneEvent;
  readonly settings: ResolvedForkPhonePushSettings;
  readonly localHour: number;
  readonly activeForegroundLeaseCount: number;
  readonly thread: ThreadPushContext | null;
  readonly projectTitle: string | null;
}): PendingPhonePush | null {
  const { event, settings, localHour, activeForegroundLeaseCount, thread, projectTitle } = input;
  if (!settings.enabled) return null;
  if (event.isSubagentChild) return null;
  if (thread !== null && (thread.snoozed || thread.settled)) return null;
  if (event.projectId !== null && settings.mutedProjectIds.includes(event.projectId)) return null;
  if (settings.skipWhenActive && activeForegroundLeaseCount > 0) return null;

  let candidate: Omit<PendingPhonePush, "projectTitle" | "threadId" | "projectId"> | null = null;
  const threadSubject = clip(thread?.title || "Thread", 90);

  switch (event.type) {
    case "thread.needs_input":
      candidate =
        event.kind === "approval"
          ? {
              dedupeKey: `thread:${event.threadId ?? event.id}:approval`,
              urgent: true,
              barkEvent: "rueckfrage",
              ntfyPriority: 4,
              category: "approval",
              kindLabel: "Approval needed",
              subject: threadSubject,
            }
          : {
              dedupeKey: `thread:${event.threadId ?? event.id}:question`,
              urgent: true,
              barkEvent: "rueckfrage",
              ntfyPriority: 4,
              category: "question",
              kindLabel: "Question waiting",
              subject: threadSubject,
            };
      break;
    case "workflow.needs_input":
      candidate = {
        dedupeKey: `workflow:${event.workflowRunId}:${event.step}`,
        urgent: true,
        barkEvent: "rueckfrage",
        ntfyPriority: 4,
        category: "workflow",
        kindLabel: "Workflow needs input",
        subject: clip(event.runTitle || event.workflow || event.question, 90),
      };
      break;
    case "thread.run_settled":
      if (event.outcome === "failed") {
        candidate = {
          dedupeKey: `thread:${event.threadId ?? event.id}:failed`,
          urgent: true,
          barkEvent: "fehler",
          ntfyPriority: 4,
          category: "failed",
          kindLabel: "Run failed",
          subject: threadSubject,
        };
      } else if (
        event.outcome === "completed" &&
        settings.events === "all" &&
        thread?.heldByBackgroundMonitor !== true
      ) {
        candidate = {
          dedupeKey: `thread:${event.threadId ?? event.id}:completed`,
          urgent: false,
          barkEvent: "fertig",
          ntfyPriority: 3,
          category: "completed",
          kindLabel: "Finished",
          subject: threadSubject,
        };
      }
      break;
    case "pr.watch_wake":
      if (event.outcome === "failed") {
        candidate = {
          dedupeKey: `pr:${event.threadId ?? event.id}:failed`,
          urgent: true,
          barkEvent: "fehler",
          ntfyPriority: 4,
          category: "pr_failed",
          kindLabel: "PR checks failed",
          subject: clip(event.summary || threadSubject, 90),
        };
      } else if (event.watchEnded && settings.events === "all") {
        candidate = {
          dedupeKey: `pr:${event.threadId ?? event.id}:ended`,
          urgent: false,
          barkEvent: "info",
          ntfyPriority: 3,
          category: "pr_ended",
          kindLabel: "PR update",
          subject: clip(event.summary || threadSubject, 90),
        };
      }
      break;
    default:
      candidate = null;
  }

  if (candidate === null) return null;
  if (
    settings.quietHoursEnabled &&
    isWithinQuietHours(localHour, settings.quietStartHour, settings.quietEndHour) &&
    !(settings.allowUrgentDuringQuiet && candidate.urgent)
  ) {
    return null;
  }

  return {
    ...candidate,
    projectTitle: projectTitle ? clip(projectTitle, 40) : null,
    threadId: event.threadId,
    projectId: event.projectId,
  };
}

const SUMMARY_LABELS: Record<PushCategory, readonly [string, string]> = {
  approval: ["approval", "approvals"],
  question: ["question", "questions"],
  workflow: ["workflow input", "workflow inputs"],
  failed: ["failure", "failures"],
  completed: ["finished", "finished"],
  pr_failed: ["PR failure", "PR failures"],
  pr_ended: ["PR update", "PR updates"],
};

export function formatPhonePushBatch(
  hostLabel: string,
  rawItems: ReadonlyArray<PendingPhonePush>,
): FormattedPhonePush | null {
  if (rawItems.length === 0) return null;
  const deduped = new Map<string, PendingPhonePush>();
  for (const item of rawItems) {
    deduped.set(item.dedupeKey, item);
  }
  const items = [...deduped.values()];
  if (items.length === 0) return null;

  let barkEvent: BarkEventKind = items[0]!.barkEvent;
  let ntfyPriority: 3 | 4 = items[0]!.ntfyPriority;
  const categoryCounts = new Map<PushCategory, number>();
  const projects = new Set<string>();
  for (const item of items) {
    if (EVENT_SEVERITY[item.barkEvent] > EVENT_SEVERITY[barkEvent]) {
      barkEvent = item.barkEvent;
    }
    if (item.ntfyPriority > ntfyPriority) {
      ntfyPriority = item.ntfyPriority;
    }
    categoryCounts.set(item.category, (categoryCounts.get(item.category) ?? 0) + 1);
    if (item.projectTitle) projects.add(item.projectTitle);
  }

  const host = clip(hostLabel || "T3 Code", 40);
  if (items.length === 1) {
    const only = items[0]!;
    const scope = only.projectTitle ? ` (${only.projectTitle})` : "";
    return {
      barkEvent,
      ntfyPriority,
      title: "T3 Code (Fork)",
      message: clip(`${host}: ${only.kindLabel}${scope} · ${only.subject}`, MAX_MESSAGE_CHARS),
      count: 1,
      categories: [only.category],
    };
  }

  const parts = [...categoryCounts.entries()].map(([category, count]) => {
    const [singular, plural] = SUMMARY_LABELS[category];
    return `${count} ${count === 1 ? singular : plural}`;
  });
  const projectList = [...projects].slice(0, 3).join(", ");
  const suffix = projectList ? ` · ${projectList}${projects.size > 3 ? "…" : ""}` : "";
  return {
    barkEvent,
    ntfyPriority,
    title: "T3 Code (Fork)",
    message: clip(`${host}: ${parts.join(", ")}${suffix}`, MAX_MESSAGE_CHARS),
    count: items.length,
    categories: [...categoryCounts.keys()],
  };
}
