/**
 * A person's one-to-one chat with a Bot (v1, flag `kortix_bot`): one
 * `agent_chats` row per (workspace, agent, person) and the one session it
 * continues (`current_session_id`, `generation`). The v0 mechanics
 * (`lib/bots/service.ts` `ensureBotChat`), keyed on the agent and the person:
 *
 * - The first open creates the session, as the caller, with the agent.
 * - A later open returns the same session while it can continue.
 *   `decideBotChatRotation` replaces a session that is gone, failed, runs an
 *   old identity (its `kortix.bot.version` stamp differs; a session with no
 *   stamp is kept and takes the current stamp), or whose log no
 *   longer restores with its model view (`sessionLogRestoreKeepsModelView`).
 *   A session that holds a live turn finishes it first.
 * - The create is keyed `agent-chat:<chat_id>:<generation>` (a new attempt's
 *   key after a failed create, chat-key.ts) and the switch is a
 *   compare-and-set on `generation`, so concurrent opens make one session.
 * - A rotation queues ONE hidden pointer note into the new session (the
 *   earlier session ids and the command that reads them; no copy of the
 *   conversation, no model call), and stops the replaced session's box unless
 *   it holds a live turn.
 */
import type { BotChat } from '@kortix/api-contract';
import { BOT_LIMITS } from '@kortix/api-contract';
import { projectSessions, sessionLifecycleCommands } from '@kortix/db';
import { agentChatRuns, agentChats } from '@kortix/db/schema';
import { and, desc, eq, ne, sql } from 'drizzle-orm';
import { logger } from '../../../lib/logger';
import { trackDetached } from '../../../shared/drain';
import { db } from '../../../shared/db';
import { createSession, drainSessionLifecycleQueue, enqueueContinueSessionCommand, stopSession } from '../../session-lifecycle';
import { sessionHoldsLiveTurn } from '../../session-lifecycle/inbox-admission';
import { sessionLogRestoreKeepsModelView } from '../../session-log-restore';
import { BOT_SESSION_SOURCE } from '../bots/keys';
import { decideBotChatRotation, type BotChatRotation } from '../bots/rotation';
import type { ProjectRow } from '../serializers';
import { loadSessionRuntimeContext } from '../session-runtime-context';
import { sessionIsTombstoned } from '../session-visibility';
import { agentChatCreateKey } from './chat-key';
import { agentChatPointerNote } from './chat-note';
import { AGENT_CHAT_VERSION_CONTEXT_KEY } from './session-hooks';
import { AgentBotPassthroughError } from './types';

type ChatRow = typeof agentChats.$inferSelect;

/** The `metadata` key on a chat session that records its pointer note was queued once. */
export const AGENT_CHAT_POINTER_QUEUED_KEY = 'agent_chat_pointer_queued_at';
/** A chat session younger than this may still be queueing its pointer note. */
const POINTER_REPAIR_GRACE_MS = 30_000;
/** A chat session older than this that has no pointer note is not given one (a removed queue row is not a lost note). */
const POINTER_REPAIR_MAX_AGE_MS = 24 * 60 * 60_000;

export function agentChatPointerKey(toSessionId: string): string {
  return `agent-chat-pointer:${toSessionId}`;
}

const warn = (what: string, chatId: string, sessionId: string | null) => (error: unknown) => {
  logger.warn(`[agent-bots] ${what}`, { chat_id: chatId, session_id: sessionId, error: error instanceof Error ? error.message : String(error) });
};

/** The caller's chat row with agent `agentName`, created on first use. */
export async function upsertAgentChat(projectId: string, agentName: string, userId: string): Promise<ChatRow> {
  await db.insert(agentChats).values({ projectId, agentName, userId }).onConflictDoNothing({ target: [agentChats.projectId, agentChats.agentName, agentChats.userId] });
  const [row] = await db
    .select()
    .from(agentChats)
    .where(and(eq(agentChats.projectId, projectId), eq(agentChats.agentName, agentName), eq(agentChats.userId, userId)))
    .limit(1);
  if (!row) throw new Error('agent chat row missing after upsert');
  return row;
}

async function loadChat(chatId: string): Promise<ChatRow | null> {
  const [row] = await db.select().from(agentChats).where(eq(agentChats.chatId, chatId)).limit(1);
  return row ?? null;
}

/** Whether the chat's session can take another message: it exists in the project, is not failed and not deleted. */
async function sessionContinues(projectId: string, sessionId: string | null): Promise<'continues' | 'failed' | 'gone'> {
  if (!sessionId) return 'gone';
  const [row] = await db
    .select({ status: projectSessions.status, metadata: projectSessions.metadata })
    .from(projectSessions)
    .where(and(eq(projectSessions.sessionId, sessionId), eq(projectSessions.projectId, projectId)))
    .limit(1);
  if (!row || sessionIsTombstoned(row)) return 'gone';
  return row.status === 'failed' ? 'failed' : 'continues';
}

/** The chat as the API answers it. `previous_session_ids`: the chat's older sessions, newest first. */
export async function serializeAgentChat(chat: ChatRow): Promise<BotChat> {
  const current = chat.currentSessionId ?? '';
  const previous = await db
    .select({ sessionId: agentChatRuns.sessionId })
    .from(agentChatRuns)
    .where(and(eq(agentChatRuns.chatId, chat.chatId), eq(agentChatRuns.trigger, 'chat'), ne(agentChatRuns.sessionId, current)))
    .orderBy(desc(agentChatRuns.createdAt))
    .limit(BOT_LIMITS.previous_sessions_max);
  return {
    bot_id: chat.agentName,
    session_id: current,
    generation: Math.max(1, chat.generation),
    previous_session_ids: previous.map((row) => row.sessionId),
    member_count: 1,
  };
}

/** Facts `ensureAgentChat` needs about the Bot; the service resolves them. */
export interface AgentChatBot {
  slug: string;
  name: string;
  /** `agentChatVersion` of the Bot now (chat-note.ts); null when unknown (a prompt file not read): the session is kept. */
  version: string | null;
}

/** Injected in tests; production passes none. */
export interface AgentChatDeps {
  createSession?: typeof createSession;
  stopSession?: typeof stopSession;
  holdsLiveTurn?: typeof sessionHoldsLiveTurn;
}

/**
 * The caller's chat with `bot`, its session created or replaced as needed.
 * The service checked that the caller may use the Bot. Throws
 * {@link AgentBotPassthroughError} with the create's own status and body when
 * the session could not be created.
 */
export async function ensureAgentChat(project: ProjectRow, userId: string, bot: AgentChatBot, deps: AgentChatDeps = {}): Promise<BotChat> {
  const chat = await upsertAgentChat(project.projectId, bot.slug, userId);
  const current = chat.currentSessionId;
  const session = await sessionContinues(project.projectId, current);
  // An unknown version is no evidence of a change: a failed prompt read never replaces the session.
  // Neither is a session with no stamp (created while the prompt could not be read): only a different stamp is.
  const stamp =
    session === 'continues' && current && bot.version !== null ? (await loadSessionRuntimeContext(current))?.[AGENT_CHAT_VERSION_CONTEXT_KEY] : undefined;
  const promptCurrent = stamp === undefined || stamp === null || stamp === bot.version;
  const restoreFits =
    session === 'continues' && promptCurrent && current ? await db.transaction((tx) => sessionLogRestoreKeepsModelView(tx, current)) : true;
  // A reply still being written finishes in this session first.
  const busy =
    session === 'continues' && current && !(promptCurrent && restoreFits)
      ? await (deps.holdsLiveTurn ?? sessionHoldsLiveTurn)(current).catch(() => false)
      : false;
  const decision = decideBotChatRotation({ session, promptCurrent, restoreFits, busy });
  if (!decision.rotate && current) {
    // A kept session with no stamp takes the current one, so a later prompt or model edit rotates it.
    if (session === 'continues' && bot.version !== null && (stamp === undefined || stamp === null)) await stampAgentChatVersion(current, bot.version);
    await repairAgentChatPointer(project, chat, current);
    return serializeAgentChat(chat);
  }
  return rotateAgentChat(project, userId, bot, chat, decision, deps);
}

/**
 * Write `version` as the session's `kortix.bot.version` stamp, the same
 * runtime_context row session create writes. Other keys are kept; a stamp
 * written meanwhile is not replaced. Best effort: a failed write keeps the open.
 */
async function stampAgentChatVersion(sessionId: string, version: string): Promise<void> {
  const added = JSON.stringify({ [AGENT_CHAT_VERSION_CONTEXT_KEY]: version });
  try {
    await db.execute(sql`
      INSERT INTO kortix.project_session_runtime_contexts AS ctx (session_id, context, byte_size)
      VALUES (${sessionId}, ${added}::jsonb, ${new TextEncoder().encode(added).byteLength})
      ON CONFLICT (session_id) DO UPDATE
        SET context = ctx.context || excluded.context,
            byte_size = octet_length((ctx.context || excluded.context)::text),
            updated_at = now()
        WHERE ctx.context ->> ${AGENT_CHAT_VERSION_CONTEXT_KEY} IS NULL
    `);
  } catch (error) {
    logger.warn('[agent-bots] chat version stamp not written', { session_id: sessionId, error: error instanceof Error ? error.message : String(error) });
  }
}

/** Create the chat's next session and move the chat onto it (compare-and-set on the generation). */
async function rotateAgentChat(
  project: ProjectRow,
  userId: string,
  bot: AgentChatBot,
  chat: ChatRow,
  decision: BotChatRotation,
  deps: AgentChatDeps,
): Promise<BotChat> {
  const current = chat.currentSessionId;
  const previousGeneration = chat.generation;
  const generation = previousGeneration + 1;
  const result = await (deps.createSession ?? createSession)({
    source: BOT_SESSION_SOURCE,
    project,
    userId,
    requestingPrincipalType: 'human',
    // `space_id: null`: the chat is filed in no channel.
    body: { agent_name: bot.slug, space_id: null },
    metadata: { name: bot.name },
    // The `agent_chats` id: session create gives the session the chat note and records its `chat` run.
    botChatId: chat.chatId,
    visibility: 'private',
    inSession: false,
    callerSessionId: null,
    idempotencyKey: await agentChatCreateKey(project.projectId, chat.chatId, generation),
  });
  const sessionId = result.row?.sessionId ?? result.sessionId ?? null;
  if (result.error || !sessionId) {
    throw new AgentBotPassthroughError(result.error?.status ?? 503, result.error?.body ?? { error: 'The Bot chat session was not created.' });
  }
  const now = new Date();
  const moved = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(agentChats)
      .set({ currentSessionId: sessionId, generation, updatedAt: now })
      .where(and(eq(agentChats.chatId, chat.chatId), eq(agentChats.generation, previousGeneration)))
      .returning();
    if (!row) return null;
    if (current && current !== sessionId) {
      await tx
        .update(agentChatRuns)
        .set({ status: decision.rotate && decision.reason === 'failed' ? 'failed' : 'done', finishedAt: now })
        .where(and(eq(agentChatRuns.sessionId, current), eq(agentChatRuns.status, 'running')));
    }
    // Session create recorded the run; written again in case that best-effort insert failed.
    await tx
      .insert(agentChatRuns)
      .values({ chatId: chat.chatId, sessionId, trigger: 'chat', requestedByUserId: userId, title: `Chat with ${bot.name}`.slice(0, 200) })
      .onConflictDoNothing({ target: agentChatRuns.sessionId });
    return row;
  });
  const latest = moved ?? (await loadChat(chat.chatId)) ?? chat;
  // Lost the compare-and-set with a session of its own (a different create key): that session is not the chat.
  if (!moved && latest.currentSessionId !== sessionId) {
    await settleLostAgentChatCreate({ project, chatId: chat.chatId, sessionId, userId }, deps);
  }
  if (moved && current && current !== sessionId && decision.rotate) {
    await queueAgentChatPointer(project, chat.chatId, sessionId, userId);
    if (decision.reason !== 'gone') trackDetached(stopReplacedAgentChatSession({ project, chatId: chat.chatId, sessionId: current, userId }, deps));
  }
  return serializeAgentChat(latest);
}

/** The chat's earlier sessions, newest first (at most `BOT_LIMITS.previous_sessions_max`), all but `current`. */
async function earlierChatSessions(chatId: string, current: string): Promise<string[]> {
  const rows = await db
    .select({ sessionId: agentChatRuns.sessionId })
    .from(agentChatRuns)
    .where(and(eq(agentChatRuns.chatId, chatId), eq(agentChatRuns.trigger, 'chat'), ne(agentChatRuns.sessionId, current)))
    .orderBy(desc(agentChatRuns.createdAt))
    .limit(BOT_LIMITS.previous_sessions_max);
  return rows.map((row) => row.sessionId);
}

/**
 * Queue the pointer note into `toSessionId` (hidden, `noReply`), keyed
 * `agent-chat-pointer:<session>` so two callers queue one. Records the queue on
 * the session's metadata. Never throws.
 */
async function queueAgentChatPointer(project: ProjectRow, chatId: string, toSessionId: string, userId: string): Promise<void> {
  try {
    const previous = await earlierChatSessions(chatId, toSessionId);
    if (previous.length === 0) return;
    const idempotencyKey = agentChatPointerKey(toSessionId);
    await enqueueContinueSessionCommand({
      source: BOT_SESSION_SOURCE,
      projectId: project.projectId,
      accountId: project.accountId,
      actorUserId: userId,
      sessionId: toSessionId,
      text: agentChatPointerNote(previous),
      noReply: true,
      idempotencyKey,
    });
    await db
      .update(projectSessions)
      .set({ metadata: sql`coalesce(${projectSessions.metadata}, '{}'::jsonb) || jsonb_build_object(${AGENT_CHAT_POINTER_QUEUED_KEY}::text, now())` })
      .where(eq(projectSessions.sessionId, toSessionId));
    drainSessionLifecycleQueue({ idempotencyKey, burst: false }).catch(() => {});
  } catch (error) {
    warn('pointer note not queued; the next open repairs it', chatId, toSessionId)(error);
  }
}

/** Whether a pointer note into `sessionId` was ever queued: its queue row in any state, or the session's marker. */
async function agentChatPointerEverQueued(sessionId: string): Promise<boolean> {
  const [[row], [session]] = await Promise.all([
    db
      .select({ commandId: sessionLifecycleCommands.commandId })
      .from(sessionLifecycleCommands)
      .where(eq(sessionLifecycleCommands.idempotencyKey, agentChatPointerKey(sessionId)))
      .limit(1),
    db
      .select({ queued: sql<boolean>`(${projectSessions.metadata} ? ${AGENT_CHAT_POINTER_QUEUED_KEY})` })
      .from(projectSessions)
      .where(eq(projectSessions.sessionId, sessionId))
      .limit(1),
  ]);
  return !!row || session?.queued === true;
}

/**
 * A rotation that moved the generation and then stopped short (the process
 * died before the pointer note was queued) must not leave the chat that way:
 * on an open that keeps the session, `generation > 1`, no note ever queued,
 * and the session's age between 30 s and 24 h, queue it. Never throws.
 */
async function repairAgentChatPointer(project: ProjectRow, chat: ChatRow, current: string): Promise<void> {
  if (chat.generation <= 1) return;
  try {
    if (await agentChatPointerEverQueued(current)) return;
    const [run] = await db.select({ createdAt: agentChatRuns.createdAt }).from(agentChatRuns).where(eq(agentChatRuns.sessionId, current)).limit(1);
    const age = run ? Date.now() - run.createdAt.getTime() : Infinity;
    if (age < POINTER_REPAIR_GRACE_MS || age > POINTER_REPAIR_MAX_AGE_MS) return;
    await queueAgentChatPointer(project, chat.chatId, current, chat.userId);
  } catch (error) {
    warn('pointer note not repaired', chat.chatId, current)(error);
  }
}

/**
 * Stop the replaced session's box, so a rotation does not leave one running:
 * the normal stop (disk kept, log readable). A session that holds a live
 * turn, or whose turn state cannot be read, keeps running; the idle reaper
 * stops it later. Never throws.
 */
async function stopReplacedAgentChatSession(
  input: { project: ProjectRow; chatId: string; sessionId: string; userId: string },
  deps: AgentChatDeps,
): Promise<'stopped' | 'busy' | 'failed'> {
  const busy = await (deps.holdsLiveTurn ?? sessionHoldsLiveTurn)(input.sessionId).catch(() => true);
  if (busy) return 'busy';
  try {
    const result = await (deps.stopSession ?? stopSession)({
      projectId: input.project.projectId,
      accountId: input.project.accountId,
      sessionId: input.sessionId,
      userId: input.userId,
      stoppedBy: null,
    });
    return result.status < 300 ? 'stopped' : 'failed';
  } catch (error) {
    warn('replaced session not stopped', input.chatId, input.sessionId)(error);
    return 'failed';
  }
}

/**
 * A create that lost the generation compare-and-set made a session that never
 * became the chat. Its `running` chat run is removed (so it never lists as an
 * earlier session) and its box stops in the background. Only a run that is
 * still `running` and whose session is no chat's current one is removed.
 * Never throws.
 */
export async function settleLostAgentChatCreate(
  input: { project: ProjectRow; chatId: string; sessionId: string; userId: string },
  deps: AgentChatDeps = {},
): Promise<{ stop: Promise<'stopped' | 'failed' | 'skipped'> }> {
  const { project, chatId, sessionId } = input;
  const removed = await db
    .delete(agentChatRuns)
    .where(
      and(
        eq(agentChatRuns.sessionId, sessionId),
        eq(agentChatRuns.chatId, chatId),
        eq(agentChatRuns.trigger, 'chat'),
        eq(agentChatRuns.status, 'running'),
        sql`not exists (select 1 from ${agentChats} where ${agentChats.currentSessionId} = ${sessionId})`,
      ),
    )
    .returning({ sessionId: agentChatRuns.sessionId })
    .catch((error: unknown) => {
      warn('lost chat create not settled', chatId, sessionId)(error);
      return null;
    });
  if (removed && removed.length === 0) return { stop: Promise.resolve('skipped' as const) };
  const stop = (deps.stopSession ?? stopSession)({ projectId: project.projectId, accountId: project.accountId, sessionId, userId: input.userId, stoppedBy: null })
    .then((result) => (result.status < 300 ? ('stopped' as const) : ('failed' as const)))
    .catch((error: unknown) => {
      warn('lost chat session not stopped', chatId, sessionId)(error);
      return 'failed' as const;
    });
  trackDetached(stop);
  return { stop };
}
