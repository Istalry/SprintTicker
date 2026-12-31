import { DatabaseConnection } from '../database-connection';
import { ActiveSessionDTO } from '../../../shared/dtos';

/**
 * Repository layer for active time-tracking session state and paused interval persistence.
 */
/** Why a session paused: the user, or an interruption holding it (migration 15). */
export type PauseReason = 'user' | 'interruption' | 'lunch' | 'away';

/** An open session's row, as the readers below select it. */
interface SessionRow {
  id: string;
  project_id: string;
  task_id: string;
  task_key: string;
  task_title: string;
  is_ad_hoc: number;
  start_time_utc: string;
  status: 'TRACKING' | 'PAUSED' | 'COMPLETED';
  total_paused_seconds: number;
  last_pause_start_utc: string | null;
  provider_id: string | null;
  note: string | null;
}

/** The open sessions, the main one first (migration 20). */
const OPEN_SESSIONS_SQL =
  "SELECT * FROM active_sessions WHERE status IN ('TRACKING', 'PAUSED') ORDER BY main_rank DESC, start_time_utc DESC, rowid DESC";

/** One above every open session's rank: whoever gets it is the main one. */
const NEXT_MAIN_RANK_SQL =
  "(SELECT COALESCE(MAX(main_rank), 0) + 1 FROM active_sessions WHERE status IN ('TRACKING', 'PAUSED'))";

export class SessionRepository {
  private dbConn: DatabaseConnection;

  constructor(dbConn?: DatabaseConnection) {
    this.dbConn = dbConn || DatabaseConnection.getInstance();
  }

  /**
   * The connection this repository reads and writes through.
   *
   * Exposed so a collaborator constructed as a fallback can bind to the *same*
   * database rather than silently resolving the DatabaseConnection singleton,
   * which opens a second, on-disk connection and deadlocks schema migrations.
   */
  public getConnection(): DatabaseConnection {
    return this.dbConn;
  }

  /**
   * Retrieves the main session, tracking or paused: the one a command that
   * names no task acts on. Several can be open (migration 20).
   * Calculates accurate elapsed time using absolute UTC timestamps.
   */
  public getActiveSession(): ActiveSessionDTO | null {
    const row = this.dbConn.getDb().prepare<[], SessionRow>(`${OPEN_SESSIONS_SQL} LIMIT 1`).get();
    return row ? SessionRepository.toDto(row) : null;
  }

  /** Every open session, tracking or paused, the main one first. */
  public getOpenSessions(): ActiveSessionDTO[] {
    return this.dbConn.getDb().prepare<[], SessionRow>(OPEN_SESSIONS_SQL).all().map(SessionRepository.toDto);
  }

  /** Makes an open session the main one; the choice is stored, so a restart keeps it. */
  public setMain(sessionId: string): void {
    this.dbConn.getDb()
      .prepare(`UPDATE active_sessions SET main_rank = ${NEXT_MAIN_RANK_SQL} WHERE id = ? AND status IN ('TRACKING', 'PAUSED')`)
      .run(sessionId);
  }

  /**
   * Records that a session runs beside every other one open now: the user
   * started them alongside each other, so their entries may overlap
   * (`shared/overlap.ts`). A paused one counts, since it may run again.
   */
  public linkWithOpen(sessionId: string): void {
    this.dbConn.getDb().prepare(`
      INSERT OR IGNORE INTO session_links (session_id, other_id)
      SELECT @id, id FROM active_sessions WHERE status IN ('TRACKING', 'PAUSED') AND id <> @id
       UNION ALL
      SELECT id, @id FROM active_sessions WHERE status IN ('TRACKING', 'PAUSED') AND id <> @id
    `).run({ id: sessionId });
  }

  /**
   * Records that two sessions run beside each other, and only those two: an
   * interruption -- its fragment's id is its entry's session id -- and a task
   * kept running through it. Not `linkWithOpen`, which takes the paused ones
   * too: a task that waited shares no minute, and an overlap with it is real.
   */
  public link(sessionId: string, otherId: string): void {
    this.dbConn.getDb()
      .prepare('INSERT OR IGNORE INTO session_links (session_id, other_id) VALUES (@a, @b), (@b, @a)')
      .run({ a: sessionId, b: otherId });
  }

  /** The sessions `sessionId` ran beside. */
  public getLinkedIds(sessionId: string): string[] {
    return this.dbConn.getDb()
      .prepare<[string], { id: string }>('SELECT other_id AS id FROM session_links WHERE session_id = ?')
      .all(sessionId)
      .map(row => row.id);
  }

  private static toDto(this: void, row: SessionRow): ActiveSessionDTO {
    const startTime = new Date(row.start_time_utc).getTime();
    const now = Date.now();
    let currentPauseDuration = 0;

    if (row.status === 'PAUSED' && row.last_pause_start_utc) {
      // Negative when the clock was set back during the pause, and left so on
      // purpose: `now - startTime` is short by the same jump, and the two
      // cancel. Clamped to zero, the work before the pause would lose the
      // jump. workedSecondsUntil reads a pause row that ends before it began
      // the same way.
      currentPauseDuration = Math.floor((now - new Date(row.last_pause_start_utc).getTime()) / 1000);
    }

    const effectivePausedSeconds = row.total_paused_seconds + currentPauseDuration;
    let elapsedSeconds = Math.floor((now - startTime) / 1000) - effectivePausedSeconds;
    if (elapsedSeconds < 0) elapsedSeconds = 0;

    return {
      sessionId: row.id,
      projectId: row.project_id,
      taskId: row.task_id,
      taskKey: row.task_key,
      taskTitle: row.task_title,
      isAdHoc: Boolean(row.is_ad_hoc),
      status: row.status,
      startTimeUtc: row.start_time_utc,
      totalPausedSeconds: effectivePausedSeconds,
      elapsedSeconds,
      lastPauseStartUtc: row.last_pause_start_utc || undefined,
      ...(row.provider_id ? { providerId: row.provider_id } : {}),
      ...(row.note ? { note: row.note } : {})
    };
  }

  /**
   * Creates a new tracking session, which becomes the main one: the last one
   * started is, until the user chooses another. `previousTaskId` is the task
   * of the session stopped to start this one (migration 14); written once, here.
   */
  public saveSession(session: Omit<ActiveSessionDTO, 'elapsedSeconds'>, previousTaskId?: string): void {
    if (!session.sessionId || !session.taskId || !session.projectId) {
      throw new Error('Session ID, Task ID, and Project ID are required');
    }

    const stmt = this.dbConn.getDb().prepare(`
      INSERT INTO active_sessions (
        id, project_id, task_id, task_key, task_title, is_ad_hoc, start_time_utc, status, total_paused_seconds,
        last_pause_start_utc, provider_id, previous_task_id, note, main_rank
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${NEXT_MAIN_RANK_SQL})
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status,
        start_time_utc = excluded.start_time_utc,
        total_paused_seconds = excluded.total_paused_seconds,
        last_pause_start_utc = excluded.last_pause_start_utc
    `);

    stmt.run(
      session.sessionId,
      session.projectId,
      session.taskId,
      session.taskKey,
      session.taskTitle,
      session.isAdHoc ? 1 : 0,
      session.startTimeUtc,
      session.status,
      session.totalPausedSeconds,
      session.lastPauseStartUtc || null,
      session.providerId ?? null,
      previousTaskId ?? null,
      session.note ?? null
    );
  }

  /** The task the session replaced, as `startTask` recorded it; null when none was. */
  public getPreviousTaskId(sessionId: string): string | null {
    if (!sessionId) return null;
    const row = this.dbConn.getDb()
      .prepare<[string], { previousTaskId: string | null }>('SELECT previous_task_id AS previousTaskId FROM active_sessions WHERE id = ?')
      .get(sessionId);
    return row?.previousTaskId ?? null;
  }

  /** The tasks of the latest ended sessions, newest first, one entry per session. */
  public getRecentEndedTaskIds(limit: number): string[] {
    return this.dbConn.getDb()
      .prepare<[number], { taskId: string }>(
        "SELECT task_id AS taskId FROM active_sessions WHERE status = 'COMPLETED' ORDER BY start_time_utc DESC LIMIT ?"
      )
      .all(limit)
      .map(r => r.taskId);
  }

  /**
   * Updates status of an existing session.
   */
  public updateStatus(
    sessionId: string,
    status: 'TRACKING' | 'PAUSED' | 'COMPLETED',
    totalPausedSeconds: number,
    lastPauseStartUtc?: string
  ): void {
    const stmt = this.dbConn.getDb().prepare(`
      UPDATE active_sessions
      SET status = ?, total_paused_seconds = ?, last_pause_start_utc = ?
      WHERE id = ?
    `);

    stmt.run(status, totalPausedSeconds, lastPauseStartUtc || null, sessionId);
  }

  /**
   * Points an open session at another task, keeping its start and pauses:
   * an interruption assigned to a task while it runs, whose whole time then
   * goes to that task. The provider is set here, once, for a session that had
   * none -- ad-hoc work has no provider until it is assigned one.
   */
  public retargetSession(
    sessionId: string,
    target: { projectId: string; taskId: string; taskKey: string; taskTitle: string; providerId?: string }
  ): void {
    this.dbConn.getDb()
      .prepare(
        `UPDATE active_sessions
            SET project_id = ?, task_id = ?, task_key = ?, task_title = ?, is_ad_hoc = 0, provider_id = ?
          WHERE id = ?`
      )
      .run(target.projectId, target.taskId, target.taskKey, target.taskTitle, target.providerId ?? null, sessionId);
  }

  /**
   * Renames an open session's task: its key and title as the provider now
   * gives them. The session copies them when it starts, and nothing else
   * wrote them, so a rename or a Jira move left the old ones on the bar.
   */
  public renameSessionTask(sessionId: string, taskKey: string, taskTitle: string): void {
    this.dbConn.getDb()
      .prepare('UPDATE active_sessions SET task_key = ?, task_title = ? WHERE id = ?')
      .run(taskKey, taskTitle, sessionId);
  }

  /**
   * Records a paused interval entry in paused_intervals table.
   */
  public recordPauseInterval(
    sessionId: string,
    pausedAtUtc: string,
    resumedAtUtc?: string,
    reason: PauseReason = 'user'
  ): void {
    const stmt = this.dbConn.getDb().prepare(`
      INSERT INTO paused_intervals (session_id, paused_at_utc, resumed_at_utc, reason)
      VALUES (?, ?, ?, ?)
    `);

    stmt.run(sessionId, pausedAtUtc, resumedAtUtc || null, reason);
  }

  /** The task key a session was on, open or ended; null for no such session. */
  public getTaskKeyOf(sessionId: string): string | null {
    const row = this.dbConn.getDb()
      .prepare<[string], { key: string }>('SELECT task_key AS key FROM active_sessions WHERE id = ?')
      .get(sessionId);
    return row?.key ?? null;
  }

  /** Why the session's open pause was made, or null with none open (migration 15). */
  public getOpenPauseReason(sessionId: string): PauseReason | null {
    const row = this.dbConn.getDb().prepare<[string], { reason: PauseReason }>(`
      SELECT reason FROM paused_intervals
       WHERE id = (SELECT MAX(id) FROM paused_intervals WHERE session_id = ?) AND resumed_at_utc IS NULL
    `).get(sessionId);
    return row?.reason ?? null;
  }

  /**
   * Gives the session's open pause another reason, its span untouched: a task
   * a break held, once the user has chosen to leave it paused.
   */
  public setOpenPauseReason(sessionId: string, reason: PauseReason): void {
    this.dbConn.getDb().prepare(`
      UPDATE paused_intervals SET reason = ?
      WHERE id = (SELECT MAX(id) FROM paused_intervals WHERE session_id = ?) AND resumed_at_utc IS NULL
    `).run(reason, sessionId);
  }

  /**
   * Closes the session's latest pause, if it is still open. Only the latest:
   * pauses recorded before `resumed_at_utc` was filled in are open too, and
   * stamping them with this resume would invent their length.
   *
   * @returns false when the latest pause was already closed, or there is none.
   */
  public closeLatestPause(sessionId: string, resumedAtUtc: string): boolean {
    const result = this.dbConn.getDb().prepare(`
      UPDATE paused_intervals SET resumed_at_utc = ?
      WHERE id = (SELECT MAX(id) FROM paused_intervals WHERE session_id = ?)
        AND resumed_at_utc IS NULL
    `).run(resumedAtUtc, sessionId);
    return result.changes > 0;
  }

  /**
   * Removes the session's latest pause if it is still open and began at
   * `pausedAtUtc`: a pause taken back as though it never happened ("I
   * worked through it"). Only that row -- an older open row is a pause
   * recorded before resumes were, and its length lives in the total.
   */
  public deleteOpenPause(sessionId: string, pausedAtUtc: string): boolean {
    const result = this.dbConn.getDb().prepare(`
      DELETE FROM paused_intervals
      WHERE id = (SELECT MAX(id) FROM paused_intervals WHERE session_id = ?)
        AND resumed_at_utc IS NULL AND paused_at_utc = ?
    `).run(sessionId, pausedAtUtc);
    return result.changes > 0;
  }

  /**
   * Moves the start of the session's open pause from `fromUtc` to `toUtc`,
   * with the session's own copy of it: an interruption backdated while it
   * holds the session, whose minutes come off the task. Only the latest
   * row, and only while it is open and starts where it is said to.
   *
   * @returns false when there was no such pause.
   */
  public moveOpenPauseStart(sessionId: string, fromUtc: string, toUtc: string): boolean {
    const db = this.dbConn.getDb();
    const moved = db.prepare(`
      UPDATE paused_intervals SET paused_at_utc = ?
      WHERE id = (SELECT MAX(id) FROM paused_intervals WHERE session_id = ?)
        AND resumed_at_utc IS NULL AND paused_at_utc = ?
    `).run(toUtc, sessionId, fromUtc);
    if (moved.changes === 0) return false;
    db.prepare('UPDATE active_sessions SET last_pause_start_utc = ? WHERE id = ? AND last_pause_start_utc = ?').run(toUtc, sessionId, fromUtc);
    return true;
  }

  /** The session's pauses, oldest first; `resumedAtUtc` is null while one is open. */
  public getPauseIntervals(sessionId: string): Array<{ pausedAtUtc: string; resumedAtUtc: string | null }> {
    return this.dbConn.getDb().prepare<[string], { pausedAtUtc: string; resumedAtUtc: string | null }>(`
      SELECT paused_at_utc AS pausedAtUtc, resumed_at_utc AS resumedAtUtc
      FROM paused_intervals WHERE session_id = ? ORDER BY id
    `).all(sessionId);
  }

  /** The paused seconds stored for the session, without the live length of a pause in progress. */
  public getStoredPausedSeconds(sessionId: string): number {
    const row = this.dbConn.getDb()
      .prepare<[string], { total: number }>('SELECT total_paused_seconds AS total FROM active_sessions WHERE id = ?')
      .get(sessionId);
    return row?.total ?? 0;
  }
}
