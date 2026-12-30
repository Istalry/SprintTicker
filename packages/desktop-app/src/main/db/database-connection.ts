import Database from 'better-sqlite3';
import path from 'path';
import { runMigrations, LATEST_SCHEMA_VERSION } from './migrations';
import { readPauses, ROUNDING_MS, sharedWorkMs } from '../../shared/worked-time';

/**
 * Singleton database connection wrapper managing SQLite database lifecycle,
 * pragma settings, and schema migrations.
 */
export class DatabaseConnection {
  private static instance: DatabaseConnection | null = null;
  private db: Database.Database;

  constructor(dbPath?: string) {
    let defaultDir = process.cwd();
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const electron = require('electron');
      if (electron?.app?.getPath) {
        defaultDir = electron.app.getPath('userData');
      }
    } catch {
      // Not running in Electron environment
    }
    const defaultPath = path.join(defaultDir, 'sprintticker.db');
    this.db = new Database(dbPath || defaultPath);
    try {
      this.db.pragma('foreign_keys = ON');
      this.db.pragma('journal_mode = WAL');
    } catch {
      // Memory databases or test instances skip WAL pragma safely
    }
    // The overlap rule asks when an entry with pauses was really worked. The
    // same function answers here and in shared/overlap.ts, so the queue and
    // the window cannot disagree.
    this.db.function(
      'share_work',
      { deterministic: true },
      (aStart: string, aSeconds: number, aPauses: string | null, bStart: string, bSeconds: number, bPauses: string | null) =>
        sharedWorkMs(
          { startedAtUtc: aStart, durationSeconds: aSeconds, pauses: readPauses(aPauses) },
          { startedAtUtc: bStart, durationSeconds: bSeconds, pauses: readPauses(bPauses) }
        ) >= ROUNDING_MS ? 1 : 0
    );
    runMigrations(this.db);
  }

  public static getInstance(dbPath?: string): DatabaseConnection {
    if (!DatabaseConnection.instance) {
      DatabaseConnection.instance = new DatabaseConnection(dbPath);
    }
    return DatabaseConnection.instance;
  }

  public static resetInstance(): void {
    if (DatabaseConnection.instance) {
      DatabaseConnection.instance.close();
      DatabaseConnection.instance = null;
    }
  }

  public getDb(): Database.Database {
    return this.db;
  }

  /**
   * Schema version currently applied to this database.
   *
   * Exposed for diagnostics and tests; the runner keeps it at
   * LATEST_SCHEMA_VERSION after a successful open.
   */
  public getSchemaVersion(): number {
    return this.db.pragma('user_version', { simple: true }) as number;
  }

  /** Schema version this build expects. */
  public static get latestSchemaVersion(): number {
    return LATEST_SCHEMA_VERSION;
  }

  public close(): void {
    if (this.db && this.db.open) {
      this.db.close();
    }
  }

  public wipeAllData(): void {
    if (!this.db || !this.db.open) return;

    // Interruptions (migration 15) and stars (14) are history and choices
    // about tasks too: left behind, an erased day still listed fragments to
    // place, and stars named tasks that no longer existed.
    this.db.exec(`
      DELETE FROM interruptions;
      DELETE FROM task_stars;
      DELETE FROM worklog_sync_queue;
      DELETE FROM worklogs;
      DELETE FROM paused_intervals;
      DELETE FROM session_links;
      DELETE FROM active_sessions;
      DELETE FROM tasks;
      DELETE FROM projects;
    `);
  }
}
