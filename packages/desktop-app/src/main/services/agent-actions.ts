import type { TimeTrackingEngine } from '../engine/time-tracking-engine';
import type { AgentActions } from './agent-service';
import { startAlongside } from './open-task-commands';
import type { SessionEnding } from './session-commands';

type AgentEngine = Parameters<typeof startAlongside>[0] & Pick<TimeTrackingEngine, 'isInterrupted'>;

/**
 * An AI agent's writes as the window's own commands (AGENT-INTERFACE.md §6):
 * the picker's start, Stop and Done with their Undo, the pause button.
 *
 * A task named is resumed by its session, the main one too: without the name
 * the engine also brings back every task the same break holds, which is what
 * the pause button means and not what "resume MG-12" says.
 */
export function agentActions(engine: AgentEngine, ending: SessionEnding): AgentActions {
  return {
    startTask: (taskId, title) => { engine.startTask(taskId, false, title); },
    startAlongside: taskId => { startAlongside(engine, { taskId }); },
    isInterrupted: () => engine.isInterrupted(),
    ending,
    pause: sessionId => { engine.pauseSession('user', sessionId); },
    resume: sessionId => { engine.resumeSession(undefined, sessionId ? { sessionId } : {}); }
  };
}
