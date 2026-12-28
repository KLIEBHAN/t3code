import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  PullRequestActivity,
  PullRequestCheck,
  PullRequestChecksState,
  PullRequestComment,
  PullRequestDetail,
  PullRequestMergeability,
} from "@t3tools/contracts/pullRequest";
import type { ThreadPullRequestWatch } from "@t3tools/contracts/threadPullRequest";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  actionableWatchRemarks,
  evaluatePullRequestWatch,
  snippet,
  watchRemarks,
} from "../orchestration-v2/pullRequestWatch.ts";
import type * as PullRequestService from "./PullRequestService.ts";

/** Epoch fallback when a complete initial activity read observed zero non-own remarks. */
export const EPOCH_ISO = "1970-01-01T00:00:00.000Z";
const MAX_SNAPSHOT_REMARKS = 5;

export interface WatchPullRequestCheckSummary {
  readonly passed: number;
  readonly pending: number;
  readonly failed: ReadonlyArray<string>;
  readonly incomplete?: true;
}

export interface WatchPullRequestRemarkSummary {
  readonly author: string | null;
  readonly createdAt: string;
  readonly reviewState: string | null;
  readonly snippet: string;
  readonly url: string | null;
}

export interface WatchPullRequestSnapshot {
  /** CI as the start read saw it. Checks that already passed never wake the watch. */
  readonly checksState?: PullRequestChecksState;
  readonly headSha?: string | null;
  readonly checks?: WatchPullRequestCheckSummary;
  readonly mergeability?: PullRequestMergeability;
  readonly rebaseRequired?: true;
  readonly unresolvedThreads?: number;
  readonly latestRemarks?: ReadonlyArray<WatchPullRequestRemarkSummary>;
  readonly next?: string;
}

export interface SeededPullRequestWatch {
  readonly initialWatch: ThreadPullRequestWatch;
  readonly snapshot: WatchPullRequestSnapshot;
}

/** Floor an epoch millisecond timestamp to whole seconds (matching host comment precision). */
export function floorWholeSecondIso(ms: number): string {
  return DateTime.formatIso(DateTime.makeUnsafe(Math.floor(ms / 1000) * 1000));
}

const activeAt = (remark: PullRequestComment) => remark.editedAt ?? remark.createdAt;

function summarizeChecks(checks: ReadonlyArray<PullRequestCheck>): WatchPullRequestCheckSummary {
  let passed = 0;
  let pending = 0;
  let incomplete = false;
  const failed: Array<string> = [];
  for (const check of checks) {
    if (check.placeholder === true) incomplete = true;
    else if (check.status === "failure" || check.status === "cancelled") failed.push(check.name);
    else if (check.status === "pending" || check.status === "action-required") pending += 1;
    else passed += 1;
  }
  return { passed, pending, failed, ...(incomplete ? { incomplete: true as const } : {}) };
}

function summarizeRemark(remark: PullRequestComment): WatchPullRequestRemarkSummary {
  const body = snippet(remark.body);
  return {
    author: remark.author?.login ?? null,
    createdAt: remark.createdAt,
    reviewState: remark.reviewState,
    snippet: body.length === 0 ? (remark.reviewState ?? "reviewed") : body,
    url: remark.url,
  };
}

function seedRemarksWatermark(
  nonOwnRemarks: ReadonlyArray<PullRequestComment>,
  activityComplete: boolean,
  nowMs: number,
): { readonly remarksThrough: string; readonly remarkIds: ReadonlyArray<string> } {
  if (!activityComplete) {
    return { remarksThrough: floorWholeSecondIso(nowMs), remarkIds: [] };
  }
  if (nonOwnRemarks.length === 0) {
    return { remarksThrough: EPOCH_ISO, remarkIds: [] };
  }
  let latestMs = Number.NEGATIVE_INFINITY;
  for (const remark of nonOwnRemarks) {
    const at = Date.parse(activeAt(remark));
    if (Number.isFinite(at) && at > latestMs) latestMs = at;
  }
  if (!Number.isFinite(latestMs)) {
    return { remarksThrough: floorWholeSecondIso(nowMs), remarkIds: [] };
  }
  const atLatest = nonOwnRemarks.filter((remark) => Date.parse(activeAt(remark)) === latestMs);
  return {
    remarksThrough: activeAt(atLatest[0]!),
    remarkIds: [...new Set(atLatest.map((remark) => remark.id))],
  };
}

/**
 * Seeds a watch's initial baseline and caller snapshot from a fresh PR detail and optional
 * activity read so checks or reviews that finished before `watch_pull_request` are never missed.
 */
export function seedPullRequestWatch(input: {
  readonly detail: PullRequestDetail;
  readonly activity: PullRequestActivity | undefined;
  readonly endedWatch: ThreadPullRequestWatch | undefined;
  readonly nowMs: number;
}): SeededPullRequestWatch {
  const { detail, activity, endedWatch, nowMs } = input;
  const startedAt = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
  const own = (detail.viewer ?? detail.author?.login)?.toLowerCase();
  const activityComplete =
    activity !== undefined &&
    !(activity.commentsTruncated && activity.reviewThreadsTruncated !== false) &&
    !activity.reviewThreads.some((thread) => thread.nextCommentsCursor != null);
  const nonOwnRemarks = (activity?.comments ?? []).filter(
    (remark) => remark.author?.login.toLowerCase() !== own,
  );
  const { remarksThrough, remarkIds } = seedRemarksWatermark(
    nonOwnRemarks,
    activityComplete,
    nowMs,
  );

  const baseWatch: ThreadPullRequestWatch = {
    startedAt,
    headSha: null,
    failedChecks: [],
    passed: false,
    passedChecks: [],
    remarksThrough,
    remarkIds,
    conflicting: false,
    wakes: 0,
    awaitingBaseline: "all",
    // As upstream does on a re-watch: a push after running checks still owes news if none show up.
    ...(endedWatch?.checksExpected && { checksExpected: true }),
  };
  let initialWatch: ThreadPullRequestWatch = {
    ...evaluatePullRequestWatch(baseWatch, detail, null, nowMs).next,
    wakes: 0,
  };

  const checks = summarizeChecks(detail.checks);
  const realChecks = detail.checks.filter((check) => check.placeholder !== true);
  const sameEndedHead =
    endedWatch !== undefined &&
    endedWatch.headSha !== null &&
    endedWatch.headSha === (detail.headSha ?? null);
  // Keep a finished no-checks timeout from an earlier watch on the same head.
  const endedHadNoChecksTimeout =
    sameEndedHead &&
    endedWatch.awaitingBaseline === undefined &&
    endedWatch.checksAwaitedSince === null &&
    endedWatch.checksPending === false &&
    !endedWatch.passed &&
    endedWatch.failedChecks.length === 0 &&
    endedWatch.passedChecks.length === 0 &&
    (endedWatch.awaitingApproval?.length ?? 0) === 0;
  if (realChecks.length === 0 && checks.incomplete !== true && endedHadNoChecksTimeout) {
    initialWatch = {
      ...initialWatch,
      checksAwaitedSince: null,
      checksPending: false,
    };
  } else if (
    sameEndedHead &&
    endedWatch.checksPending === true &&
    checks.incomplete === true &&
    initialWatch.awaitingBaseline === "checks"
  ) {
    // Preserve pending CI across an incomplete placeholder read on the same head.
    initialWatch = {
      ...initialWatch,
      checksPending: true,
    };
  }
  const runningCount = realChecks.filter((check) => check.status === "pending").length;
  const awaitingApprovalCount = realChecks.filter(
    (check) => check.status === "action-required",
  ).length;
  const unresolvedThreads =
    activity === undefined
      ? 0
      : activity.reviewThreads.filter((thread) => !thread.isResolved).length;

  const relevant = actionableWatchRemarks(
    watchRemarks(nonOwnRemarks, activity?.reviewThreads ?? []),
    {
      limit:
        activityComplete && !activity?.commentsTruncated && !activity?.reviewThreadsTruncated
          ? MAX_SNAPSHOT_REMARKS
          : 0,
    },
  );
  const latestRemarks =
    relevant.length === 0
      ? undefined
      : relevant
          .toSorted((left, right) => {
            const diff = Date.parse(activeAt(left)) - Date.parse(activeAt(right));
            return Number.isFinite(diff) && diff !== 0
              ? diff
              : left.createdAt.localeCompare(right.createdAt);
          })
          .slice(-MAX_SNAPSHOT_REMARKS)
          .map(summarizeRemark);

  const clauses: Array<string> = [];
  if (checks.failed.length > 0) {
    const unit = checks.failed.length === 1 ? "check" : "checks";
    clauses.push(
      runningCount > 0
        ? `${checks.failed.length} failing ${unit} (${runningCount} still pending)`
        : `${checks.failed.length} failing ${unit}`,
    );
  } else if (awaitingApprovalCount > 0) {
    clauses.push(
      `${awaitingApprovalCount} ${awaitingApprovalCount === 1 ? "check awaits" : "checks await"} approval`,
    );
  } else if (initialWatch.passed && checks.incomplete !== true) {
    if (runningCount > 0) {
      const reqCount = initialWatch.passedChecks.length;
      clauses.push(
        `all ${reqCount} required ${reqCount === 1 ? "check" : "checks"} passed (${runningCount} other still pending)`,
      );
    } else if (realChecks.length > 0) {
      clauses.push(
        `all ${realChecks.length} ${realChecks.length === 1 ? "check" : "checks"} passed`,
      );
    }
  }
  if (detail.mergeability === "conflicting") clauses.push("branch conflicts with base");
  if (detail.rebaseRequired === true) clauses.push("rebase required");
  if (relevant.length > 0) {
    clauses.push(`${relevant.length} existing ${relevant.length === 1 ? "remark" : "remarks"}`);
  }
  if (unresolvedThreads > 0) {
    clauses.push(
      `${unresolvedThreads} unresolved ${unresolvedThreads === 1 ? "thread" : "threads"}`,
    );
  }

  const next =
    clauses.length === 0
      ? undefined
      : `Current state recorded as baseline (will not trigger a later wake): ${clauses.join("; ")}. Act on this now if ready (call unwatch_pull_request before handing back), or end your turn only if still waiting on a later change.`;

  const checksState: PullRequestChecksState | undefined =
    checks.failed.length > 0
      ? "failing"
      : checks.pending > 0 || checks.incomplete === true
        ? "pending"
        : realChecks.length > 0
          ? "passing"
          : undefined;
  // Fork: upstream's tool handler swaps `next` for a generic note when checks pass. The
  // baseline note above already says so and also names remarks, threads, and conflicts, so
  // passing is left out whenever that note is present.
  const reportedChecksState =
    checksState === "passing" && next !== undefined ? undefined : checksState;

  return {
    initialWatch,
    snapshot: {
      ...(reportedChecksState !== undefined ? { checksState: reportedChecksState } : {}),
      headSha: detail.headSha ?? null,
      checks,
      mergeability: detail.mergeability,
      ...(detail.rebaseRequired === true ? { rebaseRequired: true as const } : {}),
      ...(unresolvedThreads > 0 ? { unresolvedThreads } : {}),
      ...(latestRemarks !== undefined ? { latestRemarks } : {}),
      ...(next !== undefined ? { next } : {}),
    },
  };
}

export type WatchStartReadResult =
  | { readonly endedState: "merged" | "closed" }
  | { readonly seeded: SeededPullRequestWatch | undefined };

export const readAndSeedPullRequestWatch = Effect.fn("PullRequestWatchService.readAndSeedWatch")(
  function* (
    pullRequests: PullRequestService.PullRequestService["Service"],
    ref: {
      readonly projectId: ProjectId;
      readonly host: string;
      readonly repository: string;
      readonly number: number;
    },
    endedWatch: ThreadPullRequestWatch | undefined,
  ): Effect.fn.Return<
    WatchStartReadResult,
    Exclude<PullRequestService.PullRequestError, { readonly _tag: "PullRequestOperationError" }>
  > {
    yield* pullRequests.invalidate({ reference: ref });
    const detailRead = pullRequests.detail({ ...ref, allowStale: false }).pipe(
      Effect.catchTags({
        // Host and transport errors can recover while the watch is active.
        PullRequestOperationError: () => Effect.undefined,
      }),
    );
    const activityRead = pullRequests
      .activity(ref)
      .pipe(Effect.option, Effect.map(Option.getOrUndefined));
    const [detail, activity] = yield* Effect.all([detailRead, activityRead], { concurrency: 2 });
    if (detail?.state === "merged" || detail?.state === "closed") {
      return { endedState: detail.state };
    }
    if (detail === undefined) return { seeded: undefined };
    const nowMs = yield* Clock.currentTimeMillis;
    return {
      seeded: seedPullRequestWatch({
        detail,
        activity,
        endedWatch,
        nowMs,
      }),
    };
  },
);
