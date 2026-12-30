import type Database from 'better-sqlite3';
import { createId, IdPrefix } from './id-generator';
import { ownWorkKeyPrefix } from '../../shared/own-work';
import { ADHOC_PROJECT_ID } from '../../shared/adhoc-project';
import { pausesInside, ROUNDING_MS, storePauses, workedUntilMs } from '../../shared/worked-time';

/**
 * A single forward-only schema change.
 *
 * Migrations are append-only: once a version has shipped, its `up` is frozen.
 * Editing a released migration silently desynchronises every database that
 * already ran it, because the runner only replays versions above the stored
 * `PRAGMA user_version`.
 */
export interface Migration {
  /** Monotonic version. Must match the migration's position in MIGRATIONS. */
  readonly version: number;
  /** Human-readable label, used only in log output. */
  readonly name: string;
  /** Applies the change. Runs inside a transaction opened by the runner. */
  readonly up: (db: Database.Database) => void;
}

/**
 * Migration 1 is the schema as it existed before migrations were introduced,
 * reproduced verbatim. Every statement is `IF NOT EXISTS`, so a database
 * created by the old `initTables()` replays it as a no-op and lands on
 * version 1 with its data intact.
 */
const M001_INITIAL_SCHEMA = `
  CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      provider_id TEXT NOT NULL DEFAULT 'local',
      created_at_utc TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      key TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('todo', 'in_progress', 'done')),
      created_at_utc TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS active_sessions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      task_key TEXT NOT NULL,
      task_title TEXT NOT NULL,
      is_ad_hoc INTEGER NOT NULL DEFAULT 0,
      start_time_utc TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('TRACKING', 'PAUSED', 'COMPLETED')),
      total_paused_seconds INTEGER NOT NULL DEFAULT 0,
      last_pause_start_utc TEXT
  );

  CREATE TABLE IF NOT EXISTS paused_intervals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      paused_at_utc TEXT NOT NULL,
      resumed_at_utc TEXT,
      FOREIGN KEY(session_id) REFERENCES active_sessions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS worklogs (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      duration_seconds INTEGER NOT NULL,
      started_at_utc TEXT NOT NULL,
      comment TEXT NOT NULL,
      created_at_utc TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS worklog_sync_queue (
      id TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      duration_seconds INTEGER NOT NULL,
      started_at_utc TEXT NOT NULL,
      comment TEXT NOT NULL,
      created_at_utc TEXT NOT NULL,
      retry_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK(status IN ('PENDING', 'SYNCED', 'FAILED'))
  );

  CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
  );
`;

/**
 * Migration 2 rebuilds `worklog_sync_queue`.
 *
 * SQLite cannot ALTER a CHECK constraint, and the queue needs a fourth state,
 * `SYNCING`, so one worker can claim a row atomically instead of two
 * dispatchers racing over the same PENDING set. It also gains
 * `next_attempt_at_utc` for exponential backoff, `claimed_at_utc` so a claim
 * left behind by a crash can be reclaimed, and `last_error` for diagnosis.
 *
 * The requeue of FAILED rows is the point of this migration. The old dispatcher
 * marked a row FAILED on its first network error with no path back, so any
 * worklog created while offline was stranded permanently: billable time the
 * user recorded and never received. Those rows return to PENDING with
 * retry_count reset, since otherwise the retry ceiling would re-fail them
 * immediately.
 */
function m002RebuildSyncQueue(db: Database.Database): void {
  db.exec(`
    CREATE TABLE worklog_sync_queue_v2 (
        id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        duration_seconds INTEGER NOT NULL,
        started_at_utc TEXT NOT NULL,
        comment TEXT NOT NULL,
        created_at_utc TEXT NOT NULL,
        retry_count INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL CHECK(status IN ('PENDING', 'SYNCING', 'SYNCED', 'FAILED')),
        next_attempt_at_utc TEXT,
        claimed_at_utc TEXT,
        last_error TEXT
    );

    INSERT INTO worklog_sync_queue_v2 (
        id, provider_id, task_id, duration_seconds, started_at_utc, comment,
        created_at_utc, retry_count, status, next_attempt_at_utc, claimed_at_utc, last_error
    )
    SELECT
        id, provider_id, task_id, duration_seconds, started_at_utc, comment,
        created_at_utc,
        CASE WHEN status = 'FAILED' THEN 0 ELSE retry_count END,
        CASE WHEN status = 'FAILED' THEN 'PENDING' ELSE status END,
        NULL,
        NULL,
        NULL
    FROM worklog_sync_queue;

    DROP TABLE worklog_sync_queue;
    ALTER TABLE worklog_sync_queue_v2 RENAME TO worklog_sync_queue;
  `);
}

/**
 * Migration 3 adds the indexes the repository layer's queries already assume.
 * Each one backs a WHERE or ORDER BY that was running as a full table scan.
 */
const M003_INDEXES = `
  CREATE INDEX IF NOT EXISTS idx_tasks_project_id         ON tasks(project_id);
  CREATE INDEX IF NOT EXISTS idx_worklogs_task_id         ON worklogs(task_id);
  CREATE INDEX IF NOT EXISTS idx_worklogs_session_id      ON worklogs(session_id);
  CREATE INDEX IF NOT EXISTS idx_worklogs_created_at      ON worklogs(created_at_utc);
  CREATE INDEX IF NOT EXISTS idx_sync_queue_dispatch      ON worklog_sync_queue(status, next_attempt_at_utc);
  CREATE INDEX IF NOT EXISTS idx_paused_intervals_session ON paused_intervals(session_id);
  CREATE INDEX IF NOT EXISTS idx_active_sessions_status   ON active_sessions(status);
`;

/**
 * Migration 4 gives a task the provider's priority, as a rank (0 most urgent).
 *
 * Nullable with no default: existing rows have no priority until the next sync
 * brings one, and a local task never has one. Adding a nullable column rewrites
 * nothing, so this is safe on a database with history in it.
 */
const M004_TASK_PRIORITY = `
  ALTER TABLE tasks ADD COLUMN priority_rank INTEGER;
`;

/**
 * Where a tombstone task goes when nothing records its project. Not a real
 * project row: `tasks.project_id` has no foreign key, and an archived task is
 * listed under no project anyway.
 */
export const TOMBSTONE_PROJECT_ID = 'ARCHIVED';

/**
 * Migration 5 makes `worklogs.task_id` a foreign key to `tasks`.
 *
 * It could not simply be declared: the sync prune and project deletion had
 * already deleted tasks that surviving worklogs reference (audit F-01, F-25),
 * so a constraint alone would refuse to rebuild the table on exactly the
 * databases with the most history. Those orphans get a **tombstone** -- an
 * archived task row -- instead of being dropped, because a worklog is billable
 * time the user recorded and losing it to a schema change would be the worst
 * outcome available here.
 *
 * A tombstone is named from the session its worklog came from, since
 * `active_sessions` kept the key and title the bar showed; the task id stands
 * in only when that session is gone too.
 *
 * `archived_at_utc` is what hides a row from the task lists while history can
 * still name it. From here on a task with worklogs is archived rather than
 * deleted, and the constraint -- `NO ACTION` on delete -- is what makes a path
 * that forgets fail loudly rather than orphan history again.
 */
function m005WorklogTaskForeignKey(db: Database.Database): void {
  const now = new Date().toISOString();
  db.exec('ALTER TABLE tasks ADD COLUMN archived_at_utc TEXT;');

  db.prepare(`
    INSERT INTO tasks (id, project_id, key, title, status, created_at_utc, archived_at_utc)
    SELECT
        o.task_id,
        COALESCE(s.project_id, ?),
        COALESCE(s.task_key, o.task_id),
        COALESCE(s.task_title, o.task_id),
        'done',
        o.first_logged_at,
        ?
    FROM (
        SELECT task_id, MIN(created_at_utc) AS first_logged_at
        FROM worklogs
        WHERE task_id NOT IN (SELECT id FROM tasks)
        GROUP BY task_id
    ) o
    LEFT JOIN active_sessions s ON s.id = (
        SELECT w.session_id FROM worklogs w
        JOIN active_sessions ws ON ws.id = w.session_id
        WHERE w.task_id = o.task_id
        ORDER BY w.created_at_utc DESC
        LIMIT 1
    )
  `).run(TOMBSTONE_PROJECT_ID, now);

  db.exec(`
    CREATE TABLE worklogs_v2 (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        duration_seconds INTEGER NOT NULL,
        started_at_utc TEXT NOT NULL,
        comment TEXT NOT NULL,
        created_at_utc TEXT NOT NULL,
        FOREIGN KEY(task_id) REFERENCES tasks(id)
    );

    INSERT INTO worklogs_v2 (id, session_id, task_id, duration_seconds, started_at_utc, comment, created_at_utc)
    SELECT id, session_id, task_id, duration_seconds, started_at_utc, comment, created_at_utc
    FROM worklogs;

    DROP TABLE worklogs;
    ALTER TABLE worklogs_v2 RENAME TO worklogs;

    -- Dropped with the old table; the same three as migration 3.
    CREATE INDEX idx_worklogs_task_id    ON worklogs(task_id);
    CREATE INDEX idx_worklogs_session_id ON worklogs(session_id);
    CREATE INDEX idx_worklogs_created_at ON worklogs(created_at_utc);
    CREATE INDEX idx_tasks_archived      ON tasks(project_id, archived_at_utc);
  `);
}

/** Comment on the worklog migration 6 writes for a session it had to close. */
export const RECOVERED_SESSION_COMMENT =
  'Recovered: this session was never stopped. Closed where the next session began; not sent to the provider.';

interface OpenSessionRow {
  id: string;
  project_id: string;
  task_id: string;
  task_key: string;
  task_title: string;
  start_time_utc: string;
  status: 'TRACKING' | 'PAUSED';
  total_paused_seconds: number;
  last_pause_start_utc: string | null;
}

/**
 * Migration 6 allows at most one open session -- `TRACKING` or `PAUSED` -- with
 * a partial unique index.
 *
 * The engine has always meant there to be one: starting a task stops the
 * current session first, and `getActiveSession` reads only the newest open
 * row. But nothing enforced it (audit F-25), so a crash or a race between the
 * two could leave an older row open. That row was invisible from then on --
 * never shown, never stopped, its time never logged.
 *
 * The index would refuse to build over such rows, which is why it waited for
 * a repair: every open session but the newest -- the one the app already
 * shows -- is closed where the next session began, the latest it can have
 * run, and its time is written as a local worklog saying so. Not queued for
 * the provider: the end is inferred, and sending an inferred duration to a
 * timesheet is a decision for the user, who can see it in history.
 *
 * The SQL that names a missing task repeats `TaskRepository.ensureTaskExists`
 * on purpose. A migration is frozen once shipped, so it must not call code
 * that may change after it.
 */
function m006OneOpenSession(db: Database.Database): void {
  const open = db
    .prepare<[], OpenSessionRow>(
      `SELECT id, project_id, task_id, task_key, task_title, start_time_utc, status,
              total_paused_seconds, last_pause_start_utc
       FROM active_sessions
       WHERE status IN ('TRACKING', 'PAUSED')
       ORDER BY start_time_utc DESC, rowid DESC`
    )
    .all();

  const nextStart = db.prepare<[string, string], { start_time_utc: string }>(
    `SELECT start_time_utc FROM active_sessions
     WHERE start_time_utc >= ? AND id <> ?
     ORDER BY start_time_utc ASC LIMIT 1`
  );
  const close = db.prepare(
    "UPDATE active_sessions SET status = 'COMPLETED', total_paused_seconds = ?, last_pause_start_utc = NULL WHERE id = ?"
  );
  const ensureTask = db.prepare(`
    INSERT INTO tasks (id, project_id, key, title, status, created_at_utc, archived_at_utc)
    VALUES (?, ?, ?, ?, 'done', ?, ?)
    ON CONFLICT(id) DO NOTHING
  `);
  const log = db.prepare(`
    INSERT INTO worklogs (id, session_id, task_id, duration_seconds, started_at_utc, comment, created_at_utc)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const now = new Date().toISOString();
  // The first row is the newest, the one getActiveSession returns: it stays open.
  for (const session of open.slice(1)) {
    const endIso = nextStart.get(session.start_time_utc, session.id)!.start_time_utc;
    const end = Date.parse(endIso);
    const openPause =
      session.status === 'PAUSED' && session.last_pause_start_utc
        ? Math.max(0, Math.floor((end - Date.parse(session.last_pause_start_utc)) / 1000))
        : 0;
    const paused = session.total_paused_seconds + openPause;
    const seconds = Math.max(0, Math.floor((end - Date.parse(session.start_time_utc)) / 1000) - paused);

    close.run(paused, session.id);
    ensureTask.run(session.task_id, session.project_id, session.task_key, session.task_title, now, now);
    log.run(createId(IdPrefix.WORKLOG), session.id, session.task_id, seconds, session.start_time_utc, RECOVERED_SESSION_COMMENT, endIso);
  }

  if (open.length > 1) {
    console.warn(`[Migrations] Closed ${open.length - 1} session(s) left open behind the current one; their time is in history.`);
  }

  db.exec(`
    CREATE UNIQUE INDEX idx_active_sessions_one_open
      ON active_sessions((1))
      WHERE status IN ('TRACKING', 'PAUSED');
  `);
}

/**
 * Migration 7 gives a task its description, as plain text.
 *
 * Nullable, like the priority in migration 4: existing rows have none until the
 * next sync brings one, and a local task never has one.
 */
const M007_TASK_DESCRIPTION = `
  ALTER TABLE tasks ADD COLUMN description TEXT;
`;

/**
 * Migration 8 ties each queued send to its worklog and keeps the id the
 * provider gave it, so a worklog already sent can be corrected.
 *
 * Nothing linked the two: the engine wrote a worklog and a queue row side by
 * side with separate ids, and the provider's answer -- Jira's worklog id,
 * OpenProject's time entry id -- was read for `success` and dropped. So
 * correcting a worklog here could not say which remote entry to change.
 *
 * The identity lives on the queue, not on the worklog: a deletion removes
 * the local worklog at once, and its queued DELETE still has to name the
 * remote entry. `operation` says what a row asks of the provider; an
 * `UPDATE` or `DELETE` names in `origin_sync_id` the `CREATE` row whose
 * marker (`withSyncMarker`) the remote comment carries, which is how an
 * entry sent before this migration is found again.
 *
 * Existing rows are linked to the worklog written beside them -- same task,
 * same start, same duration, which the engine took from one session -- but
 * only where the match is one to one. Two identical worklogs cannot be told
 * apart, and a wrong link would correct the wrong entry; an unlinked row
 * leaves its worklog correctable locally only. No remote id is known for
 * anything sent before now.
 */
const M008_WORKLOG_REMOTE_IDENTITY = `
  ALTER TABLE worklog_sync_queue ADD COLUMN worklog_id TEXT;
  ALTER TABLE worklog_sync_queue ADD COLUMN operation TEXT NOT NULL DEFAULT 'CREATE'
      CHECK(operation IN ('CREATE', 'UPDATE', 'DELETE'));
  ALTER TABLE worklog_sync_queue ADD COLUMN remote_worklog_id TEXT;
  ALTER TABLE worklog_sync_queue ADD COLUMN origin_sync_id TEXT;

  UPDATE worklog_sync_queue AS q
     SET worklog_id = (
       SELECT w.id FROM worklogs w
        WHERE w.task_id = q.task_id
          AND w.started_at_utc = q.started_at_utc
          AND w.duration_seconds = q.duration_seconds)
   WHERE (SELECT COUNT(*) FROM worklogs w
           WHERE w.task_id = q.task_id
             AND w.started_at_utc = q.started_at_utc
             AND w.duration_seconds = q.duration_seconds) = 1
     AND (SELECT COUNT(*) FROM worklog_sync_queue o
           WHERE o.task_id = q.task_id
             AND o.started_at_utc = q.started_at_utc
             AND o.duration_seconds = q.duration_seconds) = 1;

  CREATE INDEX idx_sync_queue_worklog ON worklog_sync_queue(worklog_id);
`;

/**
 * Migration 9: a session records the provider its task came from.
 *
 * Its time used to be queued for whichever provider was active when it
 * ended, so switching provider mid-session sent a Jira issue's id to
 * OpenProject -- where a numeric id can name a real, different work package.
 * The provider is now read from the task's project when the session starts.
 *
 * Existing sessions take their project's provider, the same rule. NULL is
 * "not known", and keeps the old rule of the active provider: an ad-hoc
 * session, a session whose project is gone, and one whose project holds the
 * column's default 'local' -- which every OpenProject project held, since
 * that adapter did not name itself, so it does not mean "made here".
 */
const M009_SESSION_PROVIDER = `
  ALTER TABLE active_sessions ADD COLUMN provider_id TEXT;

  UPDATE active_sessions
     SET provider_id = (SELECT NULLIF(p.provider_id, 'local') FROM projects p WHERE p.id = active_sessions.project_id)
   WHERE is_ad_hoc = 0;
`;

/**
 * Migration 10: a project's key is no longer unique.
 *
 * Nothing reads a project by its key, and two providers -- or a provider and
 * a project made here -- can each have a `WEB`. The constraint made the
 * second one's save throw, which the repository logs and swallows, so that
 * project was simply missing: for one sync when Jira recreated a project
 * under a new id, and for good once a project made here held the key, since
 * the sync no longer deletes those. SQLite cannot drop a constraint, so the
 * table is rebuilt; nothing references it by foreign key.
 */
const M010_PROJECT_KEY_NOT_UNIQUE = `
  CREATE TABLE projects_new (
      id TEXT PRIMARY KEY,
      key TEXT NOT NULL,
      name TEXT NOT NULL,
      provider_id TEXT NOT NULL DEFAULT 'local',
      created_at_utc TEXT NOT NULL
  );
  INSERT INTO projects_new (id, key, name, provider_id, created_at_utc)
       SELECT id, key, name, provider_id, created_at_utc FROM projects;
  DROP TABLE projects;
  ALTER TABLE projects_new RENAME TO projects;
`;

/**
 * Migration 11: a queue row counts its sending attempts, for good.
 *
 * A send whose answer was lost -- a timeout, a dropped connection, the app
 * closing mid-request -- may have been recorded by the provider, and posting
 * it again bills the time twice. `retry_count` cannot say so: correcting an
 * unsent row and entering credentials both reset it to restore the retry
 * budget, and recovering a crashed claim never raised it. This one only ever
 * goes up, and a row sent before is looked for before it is sent again.
 *
 * A row from before that shows any sign of an attempt starts at 1.
 */
const M011_SEND_ATTEMPTS = `
  ALTER TABLE worklog_sync_queue ADD COLUMN send_attempts INTEGER NOT NULL DEFAULT 0;

  UPDATE worklog_sync_queue
     SET send_attempts = 1
   WHERE retry_count > 0 OR last_error IS NOT NULL OR status IN ('SYNCING', 'FAILED', 'SYNCED');
`;

/**
 * Migration 12: a task says whose it is.
 *
 * The sync kept the user's own work only, so every row was theirs and
 * nothing recorded an assignee. It now keeps unassigned tasks and teammates'
 * tasks in progress too, and the lists, the bar and "is this still mine?"
 * need to tell them apart. Every existing row was fetched as the user's, so
 * `mine` is both the default and the truth for them; the next sync rewrites
 * each from its assignee.
 */
const M012_TASK_OWNERSHIP = `
  ALTER TABLE tasks ADD COLUMN ownership TEXT NOT NULL DEFAULT 'mine'
    CHECK (ownership IN ('mine', 'unassigned', 'other'));
  ALTER TABLE tasks ADD COLUMN assignee_name TEXT;
`;

/**
 * Migration 13: an interruption's task waits to be sorted.
 *
 * Interrupt starts a timer at once on a new ad-hoc task with a name the app
 * makes up, so the user can name it, or move its time to a real task,
 * afterwards. History and the wrap-up list the ones still waiting; a title
 * pattern would have hidden that meaning in a string the user may type.
 * Every existing row was named by someone, so 0 is the truth for them.
 */
const M013_TASK_UNSORTED = `
  ALTER TABLE tasks ADD COLUMN unsorted INTEGER NOT NULL DEFAULT 0 CHECK (unsorted IN (0, 1));
`;

/**
 * Migration 14: starred tasks, and the task a session replaced.
 *
 * A star is keyed by the task's provider and **key**, not its id: the sync
 * retires a task that leaves the user's scope and a later sync can fetch it
 * again, under the same key, and a star tied to the row would be lost with
 * it. `task_id` is the row last seen, kept for reading, never for matching.
 * An ad-hoc task's key is the shared ad-hoc key, so its star is keyed by its
 * id under the provider `adhoc` (`starIdentity` in `shared/task-stars.ts`).
 *
 * `previous_task_id` is the task of the session `startTask` stopped to start
 * this one: "Previous task" reads it first. Every existing session started
 * before it was recorded, so NULL is the truth for them, and the reader
 * falls back to the sessions themselves.
 */
/**
 * Migration 16: an entry the provider refused (redesign P11c).
 *
 * A 4xx on a worklog's own send -- time tracking off on the issue, the issue
 * deleted -- answers the same way however often it is asked. It used to park
 * as FAILED, and new credentials or "retry failed" sent it again, to the
 * same refusal. A refused row stays FAILED, so every path that treats an
 * unsent row as unsent still does, and `refused_at_utc` keeps it out of
 * the requeue: only moving it to another task, correcting it or keeping it
 * off the provider ends it. Every existing row was parked for a reason this
 * did not record, so NULL is the truth for them.
 */
const M016_REFUSED_ENTRIES = `
  ALTER TABLE worklog_sync_queue ADD COLUMN refused_at_utc TEXT;
`;

/**
 * An interruption pauses as a task does (2026-11-16, the user's choice: an
 * interruption is a task nobody planned). One open pause at a time, and the
 * seconds of the pauses already ended: a fragment's time is its span less
 * both. Additive -- an existing fragment reads as never paused.
 */
const M017_INTERRUPTION_PAUSES = `
  ALTER TABLE interruptions ADD COLUMN paused_at_utc TEXT;
  ALTER TABLE interruptions ADD COLUMN paused_seconds INTEGER NOT NULL DEFAULT 0;
`;

/**
 * The note a session was started with -- `Dash: Backup files: before v2`
 * (LOCAL-WORK-AND-CALENDAR.md §2) -- kept so a restart keeps it, and the
 * entry's comment at its end. Null for every session before it.
 */
const M018_SESSION_NOTE = `
  ALTER TABLE active_sessions ADD COLUMN note TEXT;
`;

/**
 * A key per task of the user's own work with no project. Every such task
 * was keyed with the setting itself, MISC-1, so Today showed two MISC-1 rows
 * for two tasks (2.0.2). Numbered once in the order they were made, after
 * the setting's start (MISC-1 gives MISC-1, MISC-2...), and the open
 * session, which copies its task's key, follows. Stars name an ad-hoc task
 * by its id, so none moves.
 */
function m019OwnWorkKeys(db: Database.Database): void {
  const stored = db.prepare("SELECT value FROM settings WHERE key = 'fallback_ticket_key'").get() as { value: string } | undefined;
  const prefix = ownWorkKeyPrefix(stored?.value);
  const tasks = db.prepare('SELECT id FROM tasks WHERE project_id = ? ORDER BY created_at_utc, id').all(ADHOC_PROJECT_ID) as Array<{ id: string }>;
  const setTask = db.prepare('UPDATE tasks SET key = ? WHERE id = ?');
  const setSession = db.prepare('UPDATE active_sessions SET task_key = ? WHERE task_id = ?');
  tasks.forEach((task, i) => {
    const key = `${prefix}-${i + 1}`;
    setTask.run(key, task.id);
    setSession.run(key, task.id);
  });
}

const M014_STARS_AND_PREVIOUS_TASK = `
  CREATE TABLE task_stars (
      provider_id TEXT NOT NULL,
      task_key TEXT NOT NULL,
      task_id TEXT,
      starred_at_utc TEXT NOT NULL,
      PRIMARY KEY (provider_id, task_key)
  );

  ALTER TABLE active_sessions ADD COLUMN previous_task_id TEXT;

  CREATE INDEX idx_active_sessions_task_start ON active_sessions(task_id, start_time_utc);
`;

/**
 * Migration 15: interruptions in a row (D2).
 *
 * An interruption is no longer a session on an ad-hoc task. It is a fragment
 * of its own, and the session it interrupts is held as it was: paused, with
 * the pause's reason saying why. Nothing is logged at the start; a fragment
 * gets a worklog only when it is placed on a task.
 *
 * - One fragment runs at a time, as one session is open at a time
 *   (migration 6): a unique index on the running ones.
 * - `after_id` chains a run: ⚡ Another closes one and opens the next.
 * - `paused_intervals.reason`: every existing pause was the user's.
 * - Legacy: each worklog of an unsorted ad-hoc task (migration 13) becomes
 *   a fragment pointing at it (`legacy_worklog_id`). The task and the
 *   worklog are kept -- `db:check-migration` counts them -- and placing the
 *   fragment moves that worklog rather than writing another.
 */
function m015Interruptions(db: Database.Database): void {
  db.exec(`
    CREATE TABLE interruptions (
        id TEXT PRIMARY KEY,
        started_at_utc TEXT NOT NULL,
        ended_at_utc TEXT,
        name TEXT,
        source TEXT NOT NULL
          CHECK (source IN ('window', 'mini', 'tray', 'bar', 'deck', 'shortcut', 'notification', 'legacy')),
        interrupted_session_id TEXT,
        interrupted_was_paused INTEGER NOT NULL DEFAULT 0 CHECK (interrupted_was_paused IN (0, 1)),
        after_id TEXT,
        placed_task_id TEXT,
        placed_worklog_id TEXT,
        kept_off INTEGER NOT NULL DEFAULT 0 CHECK (kept_off IN (0, 1)),
        discarded_at_utc TEXT,
        legacy_worklog_id TEXT
    );

    CREATE UNIQUE INDEX idx_interruptions_one_running ON interruptions((ended_at_utc IS NULL)) WHERE ended_at_utc IS NULL;
    CREATE INDEX idx_interruptions_started ON interruptions(started_at_utc);

    ALTER TABLE paused_intervals ADD COLUMN reason TEXT NOT NULL DEFAULT 'user'
      CHECK (reason IN ('user', 'interruption', 'lunch', 'away'));
  `);
  db.prepare(`
    INSERT INTO interruptions (id, started_at_utc, ended_at_utc, source, legacy_worklog_id)
    SELECT 'legacy_' || w.id,
           w.started_at_utc,
           strftime('%Y-%m-%dT%H:%M:%fZ', julianday(w.started_at_utc) + w.duration_seconds / 86400.0),
           'legacy',
           w.id
      FROM worklogs w JOIN tasks t ON t.id = w.task_id
     WHERE t.unsorted = 1
  `).run();
}

/** From this version on several sessions may be open; before it, one at most. */
export const SEVERAL_OPEN_SESSIONS_VERSION = 20;

/**
 * Migration 20: several open sessions, one per task.
 *
 * Migration 6 allowed one open session in all. The user now times several
 * tasks at once, so the rule it enforced narrows to one open session **per
 * task**: a task started twice still never gets a second timer, whatever path
 * starts it.
 *
 * `main_rank` says which open session is the main one -- the highest -- which
 * a command that names no task acts on. A rank rather than a flag: a flag
 * needs two rows changed together, and none or two could be set. Zero for
 * every session so far, of which one at most is open.
 */
const M020_SEVERAL_OPEN_SESSIONS = `
  DROP INDEX idx_active_sessions_one_open;

  ALTER TABLE active_sessions ADD COLUMN main_rank INTEGER NOT NULL DEFAULT 0;

  CREATE UNIQUE INDEX idx_active_sessions_one_open_per_task
      ON active_sessions(task_id)
      WHERE status IN ('TRACKING', 'PAUSED');
`;

/**
 * Migration 21: what tells time worked together from time counted twice.
 *
 * - `session_links`: the sessions that were open at the same time, because
 *   the user started one alongside another. One row each way. Only entries of
 *   linked sessions may overlap and still be sent. Kept by session and not by
 *   entry, so a split, a correction or an undo cannot lose it, and without a
 *   foreign key: an interruption's time carries its fragment's id.
 * - `worklogs.pauses`: the pauses inside an entry, as JSON. Its length leaves
 *   them out, so without them its real end is not known.
 *
 * The pauses of the entries already there are read back from their session,
 * where it recorded them. An entry ended when it was written at the latest,
 * so none is made to run past that.
 */
function m021WorkedTogether(db: Database.Database): void {
  db.exec(`
    CREATE TABLE session_links (
        session_id TEXT NOT NULL,
        other_id TEXT NOT NULL,
        PRIMARY KEY (session_id, other_id)
    );

    ALTER TABLE worklogs ADD COLUMN pauses TEXT;
  `);
  const entries = db.prepare(`
    SELECT id, session_id AS sessionId, started_at_utc AS startedAtUtc, duration_seconds AS durationSeconds, created_at_utc AS createdAtUtc
      FROM worklogs w
     WHERE EXISTS (SELECT 1 FROM paused_intervals p WHERE p.session_id = w.session_id AND p.resumed_at_utc IS NOT NULL)
  `).all() as Array<{ id: string; sessionId: string; startedAtUtc: string; durationSeconds: number; createdAtUtc: string }>;
  const pausesOf = db.prepare<[string], { fromUtc: string; toUtc: string }>(`
    SELECT paused_at_utc AS fromUtc, resumed_at_utc AS toUtc FROM paused_intervals
     WHERE session_id = ? AND resumed_at_utc IS NOT NULL ORDER BY id
  `);
  const keep = db.prepare('UPDATE worklogs SET pauses = ? WHERE id = ?');
  for (const entry of entries) {
    const inside = pausesInside(entry, pausesOf.all(entry.sessionId));
    const until = workedUntilMs({ ...entry, pauses: inside });
    if (inside.length === 0 || until === null || until > Date.parse(entry.createdAtUtc) + ROUNDING_MS) continue;
    keep.run(storePauses(inside), entry.id);
  }
}

/** Ordered, append-only migration list. */
export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: 'initial-schema', up: db => db.exec(M001_INITIAL_SCHEMA) },
  { version: 2, name: 'sync-queue-claim-and-backoff', up: m002RebuildSyncQueue },
  { version: 3, name: 'query-indexes', up: db => db.exec(M003_INDEXES) },
  { version: 4, name: 'task-priority-rank', up: db => db.exec(M004_TASK_PRIORITY) },
  { version: 5, name: 'worklog-task-foreign-key', up: m005WorklogTaskForeignKey },
  { version: 6, name: 'one-open-session', up: m006OneOpenSession },
  { version: 7, name: 'task-description', up: db => db.exec(M007_TASK_DESCRIPTION) },
  { version: 8, name: 'worklog-remote-identity', up: db => db.exec(M008_WORKLOG_REMOTE_IDENTITY) },
  { version: 9, name: 'session-provider', up: db => db.exec(M009_SESSION_PROVIDER) },
  { version: 10, name: 'project-key-not-unique', up: db => db.exec(M010_PROJECT_KEY_NOT_UNIQUE) },
  { version: 11, name: 'send-attempts', up: db => db.exec(M011_SEND_ATTEMPTS) },
  { version: 12, name: 'task-ownership', up: db => db.exec(M012_TASK_OWNERSHIP) },
  { version: 13, name: 'task-unsorted', up: db => db.exec(M013_TASK_UNSORTED) },
  { version: 14, name: 'stars-and-previous-task', up: db => db.exec(M014_STARS_AND_PREVIOUS_TASK) },
  { version: 15, name: 'interruptions', up: m015Interruptions },
  { version: 16, name: 'refused-entries', up: db => db.exec(M016_REFUSED_ENTRIES) },
  { version: 17, name: 'interruption-pauses', up: db => db.exec(M017_INTERRUPTION_PAUSES) },
  { version: 18, name: 'session-note', up: db => db.exec(M018_SESSION_NOTE) },
  { version: 19, name: 'own-work-keys', up: m019OwnWorkKeys },
  { version: SEVERAL_OPEN_SESSIONS_VERSION, name: 'several-open-sessions', up: db => db.exec(M020_SEVERAL_OPEN_SESSIONS) },
  { version: 21, name: 'worked-together', up: m021WorkedTogether }
];

/** Schema version a fully migrated database reports. */
export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

/**
 * Applies every migration newer than the database's `user_version`.
 *
 * Each migration runs in its own transaction together with its version bump, so
 * an interrupted upgrade leaves the database on the last fully applied version
 * rather than in a half-migrated state. That guarantee depends on
 * `user_version` being transactional in SQLite, which it is.
 */
export function runMigrations(db: Database.Database): void {
  const currentVersion = db.pragma('user_version', { simple: true }) as number;

  if (currentVersion > LATEST_SCHEMA_VERSION) {
    throw new Error(
      `Database schema version ${currentVersion} is newer than this build supports ` +
        `(${LATEST_SCHEMA_VERSION}). Refusing to open it, because an older build writing ` +
        `to a newer schema can corrupt data. Update the application instead.`
    );
  }

  const pending = MIGRATIONS.filter(m => m.version > currentVersion);
  if (pending.length === 0) return;

  console.log(
    `[Migrations] Upgrading schema ${currentVersion} -> ${LATEST_SCHEMA_VERSION} ` +
      `(${pending.length} migration(s) pending).`
  );

  for (const migration of pending) {
    const apply = db.transaction(() => {
      migration.up(db);
      // Interpolated, not bound: SQLite does not accept a parameter in a PRAGMA.
      db.pragma(`user_version = ${migration.version}`);
    });
    apply();
    console.log(`[Migrations] Applied ${migration.version}: ${migration.name}`);
  }
}
