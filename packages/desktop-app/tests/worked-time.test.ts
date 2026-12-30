import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { DatabaseConnection } from '../src/main/db/database-connection';
import { MIGRATIONS, runMigrations } from '../src/main/db/migrations';
import { SessionRepository } from '../src/main/db/repositories/session-repository';
import { TaskRepository } from '../src/main/db/repositories/task-repository';
import { WorklogRepository } from '../src/main/db/repositories/worklog-repository';
import { heldByOverlap, overlapOf } from '../src/shared/overlap';
import { checkWeek } from '../src/shared/week-issues';
import {
  openWorkOf, pausesAfterCorrection, pausesInside, pausesOfRest, WorkedEntry, workedUntilMs, workTimeSeconds
} from '../src/shared/worked-time';
import type { ActiveSessionDTO } from '../src/shared/dtos';

const T = (clock: string) => `2026-11-10T${clock.length === 5 ? `${clock}:00.000` : clock}Z`;
const pause = (from: string, to: string) => ({ fromUtc: T(from), toUtc: T(to) });
const worked = (start: string, minutes: number, ...pauses: ReturnType<typeof pause>[]): WorkedEntry =>
  ({ startedAtUtc: T(start), durationSeconds: minutes * 60, pauses });
const minutes = (entries: WorkedEntry[]) => workTimeSeconds(entries) / 60;
const end = (entry: WorkedEntry) => new Date(workedUntilMs(entry)!).toISOString();

/** When an entry was worked, and how much of a day that makes. */
describe('Work time', () => {
  it('WorkTime_NoOverlap_IsTheSum', () => {
    expect(minutes([])).toBe(0);
    expect(minutes([worked('09:00', 60), worked('10:00', 30), worked('13:00', 15)])).toBe(105);
    // Without a start, an entry shares its time with nothing.
    expect(workTimeSeconds([{ durationSeconds: 60 }, { durationSeconds: 60, startedAtUtc: 'nonsense' }])).toBe(120);
  });

  it('WorkTime_InsideAnother_OrThreeAtOnce_CountsOnce', () => {
    expect(minutes([worked('09:00', 120), worked('09:30', 15)])).toBe(120);
    expect(minutes([worked('09:00', 60), worked('09:20', 60), worked('09:40', 60)])).toBe(100);
  });

  it('WorkTime_WorkedInsideAPause_IsCounted_TheRestIsNot', () => {
    // 9:00 to 10:05 with 20 minutes away; the other fills ten of them.
    expect(minutes([worked('09:00', 45, pause('09:20', '09:40')), worked('09:25', 10)])).toBe(55);
    expect(minutes([worked('09:00', 45, pause('09:20', '09:40')), worked('09:10', 20)])).toBe(55);
  });

  it('WorkTime_PiecesTouchingByAFraction_LoseNoSecond', () => {
    // A length is in whole seconds: the first ends 600 ms after the next starts.
    const pieces = [0, 1, 2, 3].map(i => ({ startedAtUtc: new Date(Date.parse(T('09:00')) + i * 59_400).toISOString(), durationSeconds: 60 }));
    expect(workTimeSeconds(pieces)).toBe(240);
  });

  it('PausesInside_OnlyThoseItRunsOver', () => {
    const all = [pause('08:00', '08:10'), pause('09:20', '09:30'), pause('11:00', '11:30')];
    expect(pausesInside(worked('09:00', 60), all)).toEqual([all[1]]);
    expect(end({ ...worked('09:00', 60), pauses: all })).toBe(T('10:10'));
  });

  it('Correction_MoreMinutes_FillTheLastPauseFirst_LessKeepThoseInside', () => {
    const before = worked('09:00', 45, pause('09:10', '09:20'), pause('09:40', '09:50'));
    expect(end(before)).toBe(T('10:05'));

    const longer = { startedAtUtc: T('09:00'), durationSeconds: 50 * 60 };
    expect(pausesAfterCorrection(before, longer)).toEqual([pause('09:10', '09:20'), pause('09:40', '09:45')]);
    const past = { startedAtUtc: T('09:00'), durationSeconds: 90 * 60 };
    expect(pausesAfterCorrection(before, past)).toEqual([]);
    const shorter = { startedAtUtc: T('09:00'), durationSeconds: 25 * 60 };
    expect(pausesAfterCorrection(before, shorter)).toEqual([pause('09:10', '09:20')]);
    // Only the note changed: nothing moves.
    expect(pausesAfterCorrection(before, { startedAtUtc: T('09:00'), durationSeconds: 45 * 60 })).toEqual(before.pauses);
  });

  it('Split_TheRestStartsWhereTheFirstEnds', () => {
    const whole = worked('09:00', 50, pause('09:10', '09:20'), pause('09:40', '09:50'));
    const first = { ...whole, durationSeconds: 20 * 60 };
    const second = { startedAtUtc: T('09:20'), durationSeconds: 30 * 60, pauses: pausesOfRest(first, T('09:20')) };
    expect(end(first)).toBe(T('09:30'));
    expect(second.pauses).toEqual([pause('09:20', '09:30'), pause('09:40', '09:50')]);
    expect(end(second)).toBe(end(whole));
    expect(minutes([first, second])).toBe(50);
  });

  it('OpenWork_WithoutTheList_TheHeldTaskJustBefore', () => {
    const call = { sessionId: 'i', startTimeUtc: T('10:00'), elapsedSeconds: 600, isAdHoc: true, interruption: { heldElapsedSeconds: 1800 } } as ActiveSessionDTO;
    expect(openWorkOf(null)).toEqual([]);
    expect(minutes(openWorkOf(call))).toBe(40);
  });

  it('CheckMyWeek_TheEarlierWaits_SaysTheEarlier', () => {
    const entry = (id: string, start: string, other: string, extra: object) => ({
      id, sessionId: id, taskId: 'A', taskKey: 'A-1', taskTitle: 'A', startedAtUtc: T(start), durationSeconds: 3600,
      comment: '', createdAtUtc: T(start), alongside: [other], ...extra
    });
    const { issues } = checkWeek({
      entries: [entry('a', '09:00', 'b', { syncState: 'held-overlap' }), entry('b', '09:15', 'a', { syncState: 'sent', providerSeconds: 3600 })],
      toPlace: [], dayKeys: ['2026-11-10'], schedule: null, running: null, changes: [], nowMs: Date.parse(T('18:00')),
      providerName: 'Jira', dayName: () => 'Tuesday', clock: ms => new Date(ms).toISOString().slice(11, 16)
    } as unknown as Parameters<typeof checkWeek>[0]);
    const overlap = issues.find(issue => issue.kind === 'overlap')!;
    expect(overlap.title).toMatch(/waits$/);
    expect(overlap.details[0]).toContain('The earlier entry is not sent');
  });
});

describe('The overlap rule with links and pauses', () => {
  let dbConn: DatabaseConnection;
  let worklogs: WorklogRepository;
  const LATER = '2099-01-01T00:00:00.000Z';

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    dbConn = new DatabaseConnection(':memory:');
    worklogs = new WorklogRepository(dbConn);
  });
  afterEach(() => {
    dbConn.close();
    vi.restoreAllMocks();
  });

  /** A small seeded generator (mulberry32), so a failure replays. */
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  it('RandomDays_TypeScriptAndSql_HoldTheSame', () => {
    const db = dbConn.getDb();
    const tasks = new TaskRepository(dbConn);
    for (const id of ['A', 'B', 'C']) tasks.saveTask({ id, projectId: 'P', key: `${id}-1`, title: id, status: 'todo' });
    const link = db.prepare('INSERT OR IGNORE INTO session_links (session_id, other_id) VALUES (?, ?)');
    let held = 0;
    let free = 0;
    for (let seed = 1; seed <= 150; seed++) {
      const next = random(seed);
      const pick = (n: number) => Math.floor(next() * n);
      db.exec('DELETE FROM worklog_sync_queue; DELETE FROM worklogs; DELETE FROM session_links;');
      for (let i = 0; i < 7; i++) {
        const startMs = Date.parse(T('09:00')) + pick(120) * 60_000 + pick(3) * 400;
        const taskId = ['A', 'B', 'C'][pick(3)];
        const durationSeconds = (5 + pick(60)) * 60;
        const pausedMs = startMs + pick(40) * 60_000;
        const pauses = pick(2)
          ? pausesInside({ startedAtUtc: new Date(startMs).toISOString(), durationSeconds },
            [{ fromUtc: new Date(pausedMs).toISOString(), toUtc: new Date(pausedMs + pick(30) * 60_000 + 700).toISOString() }])
          : [];
        const startedAtUtc = new Date(startMs).toISOString();
        worklogs.saveWorklog({ id: `w${i}`, sessionId: `s${pick(6)}`, taskId, durationSeconds, startedAtUtc, comment: 'c', createdAtUtc: startedAtUtc, pauses });
        worklogs.enqueueSyncItem({ id: `q${i}`, providerId: 'jira', taskId, durationSeconds, startedAtUtc, comment: 'c', worklogId: `w${i}` });
        if (pick(3) === 0) {
          worklogs.claimSyncItem(`q${i}`, LATER);
          worklogs.markSyncItemSynced(`q${i}`, `r${i}`);
        }
      }
      for (let i = 0; i < 6; i++) {
        const [a, b] = [`s${pick(6)}`, `s${pick(6)}`];
        if (a !== b) { link.run(a, b); link.run(b, a); }
      }
      const day = Array.from({ length: 7 }, (_, i) => worklogs.getWorklogById(`w${i}`)!);
      const due = new Set(worklogs.getPendingQueueItems(LATER).map(row => row.worklogId));
      for (const entry of day.filter(e => e.providerSeconds === undefined)) {
        const holds = heldByOverlap(entry, day) !== null;
        expect([seed, entry.id, due.has(entry.id), entry.syncState === 'held-overlap']).toEqual([seed, entry.id, !holds, holds]);
        if (holds) held++; else free++;
      }
    }
    // Both answers were really tried.
    expect(Math.min(held, free)).toBeGreaterThan(100);
  });

  it('Paused_HandWork_InThePause_IsFree_BesideIt_IsHeld', () => {
    const a = { id: 'a', sessionId: 'a', taskId: 'A', startedAtUtc: T('09:00'), durationSeconds: 3600, pauses: [pause('09:20', '09:30')] };
    const inside = { id: 'b', sessionId: 'b', taskId: 'B', startedAtUtc: T('09:20'), durationSeconds: 600 };
    expect(overlapOf(a, inside)).toBeNull();
    expect(overlapOf(a, { ...inside, durationSeconds: 900 })).toMatchObject({ seconds: 300 });
  });

  it('Links_OnlyWithSessionsStillOpen_BothWays_GoneWithTheData', () => {
    const sessions = new SessionRepository(dbConn);
    const add = dbConn.getDb().prepare(
      `INSERT INTO active_sessions (id, project_id, task_id, task_key, task_title, start_time_utc, status) VALUES (?, 'P', ?, 'K', 'T', ?, ?)`
    );
    add.run('over', 't0', T('08:00'), 'COMPLETED');
    add.run('paused', 't1', T('09:00'), 'PAUSED');
    add.run('new', 't2', T('10:00'), 'TRACKING');
    sessions.linkWithOpen('new');
    sessions.linkWithOpen('new');
    const links = () => dbConn.getDb().prepare('SELECT session_id AS a, other_id AS b FROM session_links ORDER BY a').all();
    expect(links()).toEqual([{ a: 'new', b: 'paused' }, { a: 'paused', b: 'new' }]);
    dbConn.wipeAllData();
    expect(links()).toEqual([]);
  });
});

describe('Migration 21: worked together', () => {
  it('Migration021_OldEntries_GetTheirPauses_NeverPastWhenTheyWereWritten', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const db = new Database(':memory:');
    for (const migration of MIGRATIONS.filter(m => m.version <= 20)) migration.up(db);
    db.pragma('user_version = 20');
    db.prepare("INSERT OR IGNORE INTO projects (id, key, name) VALUES ('P', 'P', 'P')").run();
    db.prepare("INSERT INTO tasks (id, project_id, key, title, status, created_at_utc) VALUES ('t', 'P', 'P-1', 'T', 'todo', '2026-11-10T08:00:00.000Z')").run();
    const session = db.prepare(
      `INSERT INTO active_sessions (id, project_id, task_id, task_key, task_title, start_time_utc, status) VALUES (?, 'P', 't', 'P-1', 'T', ?, 'COMPLETED')`
    );
    const paused = db.prepare('INSERT INTO paused_intervals (session_id, paused_at_utc, resumed_at_utc) VALUES (?, ?, ?)');
    const entry = db.prepare(
      `INSERT INTO worklogs (id, session_id, task_id, duration_seconds, started_at_utc, comment, created_at_utc) VALUES (?, ?, 't', ?, ?, 'c', ?)`
    );
    session.run('s1', T('10:00'));
    paused.run('s1', T('10:20'), T('10:25'));
    entry.run('w1', 's1', 55 * 60, T('10:00'), T('11:00'));
    // Its length was corrected later to the whole hour: the pause no longer fits.
    session.run('s2', T('12:00'));
    paused.run('s2', T('12:20'), T('12:25'));
    entry.run('w2', 's2', 60 * 60, T('12:00'), T('13:00'));
    session.run('s3', T('14:00'));
    entry.run('w3', 's3', 60 * 60, T('14:00'), T('15:00'));

    runMigrations(db);

    expect(db.prepare('SELECT id, duration_seconds AS s, pauses FROM worklogs ORDER BY id').all()).toEqual([
      { id: 'w1', s: 55 * 60, pauses: JSON.stringify([pause('10:20', '10:25')]) },
      { id: 'w2', s: 60 * 60, pauses: null },
      { id: 'w3', s: 60 * 60, pauses: null }
    ]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM session_links').get()).toEqual({ n: 0 });
    db.close();
    vi.restoreAllMocks();
  });
});
