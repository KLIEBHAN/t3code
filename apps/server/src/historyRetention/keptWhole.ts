import type * as SqlClient from "effect/sql/SqlClient";

import { STANDING_THREAD_TITLE_PREFIX } from "./retentionPlan.ts";

/**
 * Whether the row `thread` keeps its whole history: it, or a living thread above it, is archived,
 * pinned, snoozed, or a standing thread. `isSettledIdle` has the same rule for the fork's own pass.
 */
export const keptWhole = (sql: SqlClient.SqlClient) => sql`EXISTS (
    WITH RECURSIVE above(thread_id) AS (
      SELECT thread.thread_id
      UNION
      SELECT json_extract(thread.payload_json, '$.lineage.rootThreadId')
      UNION
      SELECT json_extract(child.payload_json, '$.lineage.parentThreadId')
      FROM above
      JOIN orchestration_v2_projection_threads AS child ON child.thread_id = above.thread_id
    )
    SELECT 1 FROM above
    JOIN orchestration_v2_projection_threads AS owner ON owner.thread_id = above.thread_id
    WHERE owner.deleted_at IS NULL
      AND (
        owner.archived_at IS NOT NULL
        OR json_extract(owner.payload_json, '$.pinnedAt') IS NOT NULL
        OR json_extract(owner.payload_json, '$.snoozedUntil') IS NOT NULL
        OR substr(owner.title, 1, ${STANDING_THREAD_TITLE_PREFIX.length}) = ${STANDING_THREAD_TITLE_PREFIX}
      )
  )`;
