import type { TimeTrackingEngine } from '../engine/time-tracking-engine';
import type { AgentActions, AgentDesk } from './agent-service';
import { startAlongside } from './open-task-commands';
import type { SessionEnding } from './session-commands';

type AgentEngine = Parameters<typeof startAlongside>[0] & Pick<TimeTrackingEngine, 'isInterrupted' | 'setMainSession' | 'findOwnTask' | 'startOwnWork'>;

/**
 * An AI agent's writes as the window's own commands (AGENT-INTERFACE.md §6):
 * the picker's start, Stop and Done with their Undo, the pause button.
 *
 * A task named is resumed by its session, the main one too: without the name
 * the engine also brings back every task the same break holds, which is what
 * the pause button means and not what "resume MG-12" says.
 *
 * `desk` is what the window's own handlers call for the rest, and tell the
 * window about after: without it, those commands are refused.
 */
export function agentActions(engine: AgentEngine, ending: SessionEnding, desk: AgentDesk = {}): AgentActions {
  return {
    startTask: (taskId, title) => { engine.startTask(taskId, false, title); },
    startAlongside: taskId => { startAlongside(engine, { taskId }); },
    startOwn: work => { engine.startOwnWork(work); },
    findOwn: work => engine.findOwnTask(work.title, work.project),
    makeMain: sessionId => { engine.setMainSession(sessionId); },
    isInterrupted: () => engine.isInterrupted(),
    ending,
    pause: sessionId => { engine.pauseSession('user', sessionId); },
    resume: sessionId => { engine.resumeSession(undefined, sessionId ? { sessionId } : {}); },
    ...desk
  };
}
