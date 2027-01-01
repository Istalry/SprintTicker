import { vi } from 'vitest';
import { ipcMain } from 'electron';
import type { BrowserWindow } from 'electron';
import { DatabaseConnection } from '../../src/main/db/database-connection';
import { SessionRepository } from '../../src/main/db/repositories/session-repository';
import { WorklogRepository } from '../../src/main/db/repositories/worklog-repository';
import { TaskRepository } from '../../src/main/db/repositories/task-repository';
import { ProjectRepository } from '../../src/main/db/repositories/project-repository';
import { SettingsRepository } from '../../src/main/db/repositories/settings-repository';
import { TimeTrackingEngine } from '../../src/main/engine/time-tracking-engine';
import { PriorityPreemptionEngine } from '../../src/main/services/priority-preemption-engine';
import { BusyBarDriver } from '../../src/main/hardware/busybar-driver';
import { DisplayRenderer } from '../../src/main/hardware/display-renderer';
import { InputDecoder } from '../../src/main/hardware/input-decoder';
import { IPCHandlerRegistry } from '../../src/main/ipc/ipc-handler-registry';
import { ContextScheduleService } from '../../src/main/services/context-schedule-service';
import { UndoService } from '../../src/main/services/undo-service';
import { finalizeUndoOnStart, undoableSessionEnding } from '../../src/main/services/undoable-commands';
import { WorklogCorrectionService } from '../../src/main/services/worklog-correction-service';
import { startAlongside } from '../../src/main/services/open-task-commands';
import { AgentRefusal } from '../../src/main/services/agent-service';
import type { ProviderManager } from '../../src/main/providers/provider-manager';
import { AGENT_PROTOCOL_VERSION } from '../../src/shared/agent-protocol';
import type { ProjectDTO, TaskDTO } from '../../src/shared/dtos';
import { UNDO_WINDOW_MS } from '../../src/main/sync/sync-constants';
import { EXIT, runCli } from '../../../agent-cli/src/cli';
import { fakeRemote } from './fake-worklog-remote';

/** The day of every test: Wednesday 14 October 2026. Lunch is 12:30 to 13:30. */
export const DAY = '2026-10-14';
const [YEAR, MONTH, DATE] = DAY.split('-').map(Number);

const TASKS: TaskDTO[] = [['A', 'MG-12', 'Export the week'], ['B', 'MG-13', 'Fix the glow'], ['C', 'MG-14', 'Write the notes']]
  .map(([id, key, title]) => ({ id, projectId: 'P', key, title, status: 'todo' }));

/**
 * What is typed after `sprintticker`, through the client's own parsing, to
 * the commands of the real app: its registry, engine, schedule, undo and
 * send queue, on a database in memory. Only the provider, the bar and
 * Windows are fake, and the local server between the client and the app is
 * left out (`agent-cli.test.ts` covers it).
 *
 * A file that uses it mocks `electron` itself: a mock is hoisted only there.
 */
export async function agentRig() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  const at = (hour: number, minute = 0, date = DATE) => { vi.setSystemTime(new Date(YEAR, MONTH - 1, date, hour, minute)); };
  at(9);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);

  const dbConn = new DatabaseConnection(':memory:');
  const worklogs = new WorklogRepository(dbConn);
  const tasks = new TaskRepository(dbConn);
  const projects = new ProjectRepository(dbConn);
  const settings = new SettingsRepository(dbConn);
  projects.saveProject({ id: 'P', key: 'MG', name: 'Mango', providerId: 'jira' } as ProjectDTO);
  for (const task of TASKS) tasks.saveTask(task);
  settings.setSetting('schedule_settings', { lunchStartTime: '12:30', lunchEndTime: '13:30' });

  const remote = fakeRemote();
  const manager = {
    getActiveProvider: () => remote.provider,
    getProvider: () => remote.provider,
    getActiveCapabilities: () => ({ providerName: 'Jira' }),
    getProjects: async () => projects.getAllProjects(),
    getTasks: async () => TASKS,
    updateTaskStatus: async () => true,
    updateTaskStatusFor: async () => true,
    logTimeForProvider: async (_id: string, payload: Parameters<typeof remote.provider.logTime>[0]) => remote.provider.logTime(payload)
  } as unknown as ProviderManager;

  const engine = new TimeTrackingEngine(new SessionRepository(dbConn), worklogs, tasks, manager, projects);
  const driver = new BusyBarDriver('10.0.4.20', true);
  await driver.connect();
  const renderer = new DisplayRenderer(driver);
  const undo = new UndoService();
  finalizeUndoOnStart(engine, undo);
  const priorityEngine = new PriorityPreemptionEngine(settings);
  renderer.setPriorityEngine(priorityEngine);

  /** What the window was sent, as `[channel, payload]`. */
  const sent: Array<[string, unknown]> = [];
  const window = {
    isDestroyed: () => false,
    isMinimized: () => false,
    isVisible: () => true,
    webContents: { send: (channel: string, payload: unknown) => { sent.push([channel, payload]); }, isDestroyed: () => false }
  } as unknown as BrowserWindow;
  const schedule = new ContextScheduleService(priorityEngine, settings, engine, renderer, () => window);
  const system = {
    saveOpenEditors: vi.fn(async () => ({ isSaved: false })),
    scheduleShutdown: vi.fn(async () => true),
    abortShutdown: vi.fn(async () => true),
    isShutdownPending: () => false
  };
  vi.mocked(ipcMain.handle).mockClear();
  const registry = new IPCHandlerRegistry({
    engine, taskRepo: tasks, settingsRepo: settings, worklogRepo: worklogs, driver, renderer, priorityEngine, undo,
    inputDecoder: new InputDecoder(driver, engine),
    getWindow: () => window,
    contextScheduleService: schedule,
    sessionEnding: undoableSessionEnding({ db: dbConn.getDb(), undo, engine }, renderer),
    worklogCorrections: new WorklogCorrectionService(worklogs, manager, () => engine.getSyncWorker().dispatchAfterHold(), Date.now, {
      getTask: id => tasks.getTaskById(id),
      destinationOf: id => engine.sendDestinationOfTask(id),
      retireAdHocIfUnused: id => engine.retireAdHocTaskIfUnused(id),
      createOwnTask: (title, id, project) => engine.createOwnTask(title, id, project),
      findOwnTask: (title, project) => engine.findOwnTask(title, project)
    }),
    systemAutomationService: system as never,
    providerManager: manager,
    syncWorker: engine.getSyncWorker()
  });
  registry.registerAllHandlers();
  const agent = registry.agentService();

  /** `sprintticker <argv>`: what it prints, and how it ends. */
  const type = async (...argv: string[]): Promise<{ code: number; text: string }> => {
    const said: string[] = [];
    const io = { out: (text: string) => { said.push(text); }, err: (text: string) => { said.push(text); } };
    const code = await runCli(argv, { port: 0, token: '' }, io, async (command, request) => {
      try {
        return { ok: true, answer: agent.run(command, request) };
      } catch (err) {
        if (!(err instanceof AgentRefusal)) throw err;
        return { ok: false, failure: { kind: 'refused', error: { protocol: AGENT_PROTOCOL_VERSION, error: err.code, message: err.message } } };
      }
    });
    return { code, text: said.join('\n') };
  };

  return {
    at, type, agent, engine, undo, worklogs, tasks, projects, settings, schedule, priorityEngine, remote, system, sent,
    /** What a click in the window asks of main. */
    click: async (channel: string, ...args: unknown[]): Promise<unknown> => {
      const handler = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channel)?.[1];
      if (!handler) throw new Error(`The window has no ${channel}.`);
      return (handler as (...all: unknown[]) => unknown)({}, ...args);
    },
    /** How often the window was told on `channel`. */
    told: (channel: string) => sent.filter(([name]) => name === channel).length,
    alongside: (taskId: string) => startAlongside(engine, { taskId }),
    sessionOf: (taskId: string) => engine.getOpenSessions().find(session => session.taskId === taskId)!,
    /** Each open task and its state, the main one first. */
    open: () => engine.getOpenSessions().map(session => `${session.taskKey} ${session.status}`),
    /** Every entry of `date`, as the database holds it, in the order worked: task, start, minutes, note. */
    entries: (date = DAY) => [...worklogs.getWorklogsByDate(date)]
      .sort((a, b) => a.startedAtUtc.localeCompare(b.startedAtUtc))
      .map(log => [log.taskKey, new Date(log.startedAtUtc).toTimeString().slice(0, 5), log.durationSeconds / 60, log.comment]),
    /** What the provider holds once Undo has passed and the queue has run: minutes and note, its marker left out. */
    atProvider: async () => {
      vi.setSystemTime(Date.now() + UNDO_WINDOW_MS + 1000);
      undo.commitPending();
      // A correction waits behind the send it corrects, so a pass each.
      for (let pass = 0; pass < 3; pass++) await engine.getSyncWorker().processPendingQueue();
      return [...remote.entries.values()].map(e => [e.taskId, e.durationSeconds / 60, e.comment.replace(/ ?\[#.*$/, '')]);
    },
    dispose: () => {
      undo.dispose();
      schedule.stop?.();
      engine.dispose();
      dbConn.close();
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  };
}

export type AgentRig = Awaited<ReturnType<typeof agentRig>>;
export const ok = (text: unknown) => ({ code: EXIT.OK, text });
export const refused = (text: unknown) => ({ code: EXIT.REFUSED, text });
