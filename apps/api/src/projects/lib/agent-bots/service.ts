/**
 * Bots v1 (flag `kortix_bot`): a Bot is a primary agent of kortix.yaml. The
 * Bot routes (`routes/bots.ts`) call this file with a {@link BotActor}; it
 * reads the roster (roster.ts), the agent grants (grants.ts), the agent
 * profiles (profiles.ts) and the caller's chats, and never the v0 `bots` /
 * `bot_*` tables.
 *
 * The list is built from batched reads: one roster read, one profile query,
 * one grant read, one access check for every slug, one query for the
 * caller's chats with their run counts, one session-log query for the last
 * messages, and one open-ask query.
 */
import type { Bot, BotChat, BotCreateInput, BotRun, BotRunStep, BotUpdateInput } from '@kortix/api-contract';
import { agentChatRuns, agentChats } from '@kortix/db/schema';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { resolveAgentCapabilities } from '../../../connectors/kortix-agent/agent-capabilities';
import { onAgentDriveSwitch } from '../../../drives/agent-folder';
import { actorForUser } from '../../../iam/actor';
import { filterAccessibleObjects } from '../../../iam/authorize';
import { db } from '../../../shared/db';
import { personalFolderOf } from '../bots/context';
import type { ProjectRow } from '../serializers';
import { listOpenAsks } from '../session-asks';
import { agentBotAccess, botVisible, builtinBotRefusedKey } from './access';
import { writeBotBlock } from './agent-write';
import { ensureAgentChat } from './chat';
import { botVisibilityOf, grantBotToPerson, grantBotToWorkspace, loadAgentGrants, setBotVisibility, type ObjectGrantPrincipal } from './grants';
import { chatUnread, loadChatTails, type ChatTail } from './last-message';
import { insertBotProfile, releaseBotProfileReservation, reserveBotProfile, loadAgentProfiles, profileOf, upsertAgentProfileSwitches, type AgentProfile } from './profiles';
import { botPrompts, loadBotRoster, type BotAgent, type BotRoster } from './roster';
import { RECENT_RUN_DAYS, loadChildRuns, serializeAgentChatRun, setAgentChatRunPlan } from './runs';
import { agentChatStamp } from './session-hooks';
import { botSlugFor } from './slug';
import { AgentBotError, botForbidden, botInvalid, botNotFound, type BotActor } from './types';

/** The instructions of a Bot created with none. */
const DEFAULT_INSTRUCTIONS = 'You are a helpful colleague. Do the work you are asked to do, and keep the person informed in short messages.';

/** The caller's chat with one Bot and its counts. */
interface ChatFacts {
  chatId: string;
  currentSessionId: string | null;
  lastReadAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  workingCount: number;
  sessionsCount: number;
}

/** What serializing a set of Bots needs, read once for the set. */
interface BotFacts {
  roster: BotRoster;
  profiles: Map<string, AgentProfile>;
  grants: Map<string, ObjectGrantPrincipal[]>;
  mayRun: Set<string>;
  chats: Map<string, ChatFacts>;
  tails: Map<string, ChatTail>;
  needsYou: Map<string, number>;
  prompts: Map<string, string>;
  personalFolder: string;
}

/** The caller's chats in the workspace, by agent slug, with their child-run counts. One query. */
async function loadChatFacts(projectId: string, userId: string): Promise<Map<string, ChatFacts & { agentName: string }>> {
  const since = new Date(Date.now() - RECENT_RUN_DAYS * 24 * 60 * 60_000);
  const rows = await db
    .select({
      chatId: agentChats.chatId,
      agentName: agentChats.agentName,
      currentSessionId: agentChats.currentSessionId,
      lastReadAt: agentChats.lastReadAt,
      createdAt: agentChats.createdAt,
      updatedAt: agentChats.updatedAt,
      workingCount: sql<number>`(select count(*)::int from ${agentChatRuns} r where r.chat_id = ${agentChats.chatId} and r.trigger = 'child' and r.status = 'running')`,
      sessionsCount: sql<number>`(select count(*)::int from ${agentChatRuns} r where r.chat_id = ${agentChats.chatId} and r.trigger = 'child' and r.created_at >= ${since.toISOString()}::timestamptz)`,
    })
    .from(agentChats)
    .where(and(eq(agentChats.projectId, projectId), eq(agentChats.userId, userId)));
  return new Map(rows.map((row) => [row.agentName, { ...row, workingCount: Number(row.workingCount), sessionsCount: Number(row.sessionsCount) }]));
}

/**
 * Open asks in each chat's tree the caller may decide: asks of the chat's
 * sessions (current and earlier) and of its child runs. One run query, one ask query.
 */
async function loadNeedsYou(projectId: string, chats: ReadonlyMap<string, ChatFacts>): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const chatIdToSlug = new Map([...chats].map(([slug, chat]) => [chat.chatId, slug]));
  if (chatIdToSlug.size === 0) return counts;
  const sessionToSlug = new Map<string, string>();
  for (const [slug, chat] of chats) if (chat.currentSessionId) sessionToSlug.set(chat.currentSessionId, slug);
  const runs = await db
    .select({ chatId: agentChatRuns.chatId, sessionId: agentChatRuns.sessionId })
    .from(agentChatRuns)
    .where(and(inArray(agentChatRuns.chatId, [...chatIdToSlug.keys()]), sql`(${agentChatRuns.status} = 'running' or ${agentChatRuns.trigger} = 'chat')`));
  for (const run of runs) sessionToSlug.set(run.sessionId, chatIdToSlug.get(run.chatId)!);
  if (sessionToSlug.size === 0) return counts;
  const asks = await listOpenAsks({ projectId, sessionIds: [...sessionToSlug.keys()], limit: 500 });
  for (const ask of asks) {
    const slug = sessionToSlug.get(ask.session_id) ?? sessionToSlug.get(ask.surface_session_id);
    if (slug) counts.set(slug, (counts.get(slug) ?? 0) + 1);
  }
  return counts;
}

/**
 * Open items per Bot slug: the Needs you feed's `by_bot` for the caller when the route passes it
 * (`BotActor.needsYouByBot`); else the open asks of the caller's chat trees.
 */
async function needsYouCounts(projectId: string, actor: BotActor, chats: ReadonlyMap<string, ChatFacts>): Promise<Map<string, number>> {
  const byBot = actor.needsYouByBot ? await actor.needsYouByBot().catch(() => null) : null;
  return byBot ? new Map(Object.entries(byBot)) : loadNeedsYou(projectId, chats);
}

async function loadBotFacts(project: ProjectRow, actor: BotActor, roster: BotRoster): Promise<BotFacts> {
  const slugs = roster.bots.map((bot) => bot.slug);
  const [profiles, grants, mayRun, chats, personalFolder, prompts] = await Promise.all([
    loadAgentProfiles(project.projectId, slugs),
    loadAgentGrants(project.projectId),
    filterAccessibleObjects(actorForUser(actor.userId, project.accountId), project.projectId, 'agent', slugs),
    loadChatFacts(project.projectId, actor.userId),
    personalFolderOf(project.projectId, actor.userId),
    botPrompts(project, roster.manifest, roster.bots),
  ]);
  const currentSessions = [...chats.values()].map((chat) => chat.currentSessionId).filter((id): id is string => !!id);
  const [tails, needsYou] = await Promise.all([loadChatTails(currentSessions), needsYouCounts(project.projectId, actor, chats)]);
  return { roster, profiles, grants, mayRun: new Set(mayRun), chats, tails, needsYou, prompts, personalFolder };
}

function accessOf(bot: BotAgent, actor: BotActor, facts: BotFacts) {
  return agentBotAccess(
    { mayRun: facts.mayRun.has(bot.slug), enabled: bot.enabled, builtin: bot.builtin, ownerUserId: profileOf(facts.profiles, bot.slug).ownerUserId },
    actor,
  );
}

function serializeBot(project: ProjectRow, bot: BotAgent, actor: BotActor, facts: BotFacts): Bot {
  const profile = profileOf(facts.profiles, bot.slug);
  const chat = facts.chats.get(bot.slug) ?? null;
  const tail = chat?.currentSessionId ? (facts.tails.get(chat.currentSessionId) ?? null) : null;
  const needsYou = facts.needsYou.get(bot.slug) ?? 0;
  const working = chat?.workingCount ?? 0;
  const status = !bot.enabled ? 'archived' : needsYou > 0 ? 'waiting' : working > 0 ? 'working' : 'idle';
  const stamp = (chat?.updatedAt ?? profile.updatedAt ?? project.createdAt).toISOString();
  return {
    bot_id: bot.slug,
    project_id: project.projectId,
    name: bot.name,
    description: bot.description,
    instructions: facts.prompts.get(bot.slug) ?? '',
    agent_name: bot.slug,
    owner_user_id: profile.ownerUserId ?? '',
    visibility: botVisibilityOf(facts.grants.get(bot.slug)),
    status,
    memory_paths: { bot: `/Agents/${bot.slug}/Memory`, mine: `${facts.personalFolder}/Memory/${bot.slug}` },
    memory_layer_keys: { bot: '', mine: '' },
    blocked_connectors: [],
    open_inbox_count: needsYou,
    access: accessOf(bot, actor, facts),
    created_at: (profile.createdAt ?? chat?.createdAt ?? project.createdAt).toISOString(),
    updated_at: stamp,
    archived_at: bot.enabled ? null : stamp,
    color: bot.color,
    builtin: bot.builtin,
    personal: !bot.builtin && profile.ownerUserId !== null && profile.ownerUserId === actor.userId,
    last_message: tail?.lastMessage ?? null,
    unread: tail ? chatUnread(tail, chat?.lastReadAt ?? null) : false,
    needs_you_count: needsYou,
    working_count: working,
    sessions_count: chat?.sessionsCount ?? 0,
    drive_enabled: profile.driveEnabled,
    drive_path: `/Agents/${bot.slug}`,
    capabilities: resolveAgentCapabilities(project.metadata, profile.capabilities),
    capabilities_limited: profile.capabilities !== null,
    model: bot.model,
  };
}

/**
 * The Bots the caller sees. A disabled agent (`archived`) lists only with
 * `archived: true`, and only to a person who may configure it.
 */
export async function listAgentBots(project: ProjectRow, actor: BotActor, opts: { archived: boolean }): Promise<Bot[]> {
  const roster = await loadBotRoster(project);
  const facts = await loadBotFacts(project, actor, roster);
  return roster.bots
    .filter((bot) => {
      const access = accessOf(bot, actor, facts);
      if (!bot.enabled) return opts.archived && access.configure;
      return botVisible(access);
    })
    .map((bot) => serializeBot(project, bot, actor, facts));
}

/** One Bot and its facts; `bot_not_found` when the caller may neither use nor configure it. */
async function visibleAgentBot(project: ProjectRow, actor: BotActor, botId: string): Promise<{ bot: BotAgent; facts: BotFacts }> {
  const roster = await loadBotRoster(project);
  const bot = roster.bots.find((entry) => entry.slug === botId);
  if (!bot) throw botNotFound();
  const facts = await loadBotFacts(project, actor, { ...roster, bots: [bot] });
  if (!botVisible(accessOf(bot, actor, facts))) throw botNotFound();
  return { bot, facts };
}

export async function getAgentBot(project: ProjectRow, actor: BotActor, botId: string): Promise<Bot> {
  const { bot, facts } = await visibleAgentBot(project, actor, botId);
  return serializeBot(project, bot, actor, facts);
}

/**
 * Create a Bot: a new primary agent. Personal (`private`, the default): any
 * member; the agent is granted to the creator only. Team (`workspace`): needs
 * `project.agent.write`; the agent is granted to the whole workspace.
 */
export async function createAgentBot(project: ProjectRow, actor: BotActor, input: BotCreateInput): Promise<Bot> {
  if (actor.sessionBound) throw botForbidden('A session credential cannot create a Bot.');
  const visibility = input.visibility ?? 'private';
  if (visibility === 'workspace' && !actor.mayWriteAgents) throw botForbidden('Only a person who may edit agents creates a Team Bot.');
  const roster = await loadBotRoster(project);
  const slug = botSlugFor(input.agent_name?.trim() || input.name, roster.agentKeys);
  const instructions = input.instructions?.trim() ? input.instructions : DEFAULT_INSTRUCTIONS;
  // The restrictive capability list exists before the agent or its grant does: the agent never
  // runs, even for a moment, with every workspace capability. Written only when no profile exists,
  // so a create that loses the slug to another Bot never changes that Bot's profile.
  const reserved = await reserveBotProfile(project.projectId, slug);
  try {
    await writeBotBlock({
      project,
      userId: actor.userId,
      slug,
      create: true,
      block: { title: input.name.trim(), description: input.description ?? '', prompt: instructions, model: input.model ?? undefined, color: input.color ?? undefined },
    });
  } catch (error) {
    // The slug was taken (a stale roster) or the write was refused: a row this create made goes again.
    if (reserved) await releaseBotProfileReservation(project.projectId, slug);
    throw error;
  }
  // The agent is new: a row left by an earlier agent of the same name never lends it that agent's list.
  await upsertAgentProfileSwitches(project.projectId, slug, { capabilities: [] });
  const grant = { accountId: project.accountId, projectId: project.projectId, slug, grantedBy: actor.userId };
  if (visibility === 'workspace') await grantBotToWorkspace(grant);
  else await grantBotToPerson({ ...grant, userId: actor.userId });
  await insertBotProfile(project.projectId, slug, visibility === 'private' ? actor.userId : null);
  try {
    return await getAgentBot(project, actor, slug);
  } catch (error) {
    // The config was written; a read that serves an older version answers the Bot as written.
    if (!(error instanceof AgentBotError) || error.code !== 'bot_not_found') throw error;
    const bot: BotAgent = {
      slug,
      name: input.name.trim(),
      title: input.name.trim(),
      description: input.description ?? '',
      color: input.color ?? null,
      model: input.model ?? null,
      enabled: true,
      builtin: false,
      inlinePrompt: instructions,
      promptFile: null,
    };
    const facts = await loadBotFacts(project, actor, { ...roster, bots: [bot] });
    facts.mayRun.add(slug);
    facts.grants.set(slug, visibility === 'workspace' ? [{ principalType: 'project', principalId: project.projectId }] : [{ principalType: 'user', principalId: actor.userId }]);
    facts.profiles.set(slug, { ownerUserId: visibility === 'private' ? actor.userId : null, driveEnabled: true, capabilities: [], createdAt: new Date(), updatedAt: new Date() });
    facts.prompts.set(slug, instructions);
    return serializeBot(project, bot, actor, facts);
  }
}

/** Change a Bot. Needs `configure`. My Kortix takes only `drive_enabled` and `capabilities`. */
export async function updateAgentBot(project: ProjectRow, actor: BotActor, botId: string, input: BotUpdateInput): Promise<Bot> {
  const { bot, facts } = await visibleAgentBot(project, actor, botId);
  if (!accessOf(bot, actor, facts).configure) throw botForbidden('Only the Bot owner or a person who may edit agents changes it.');
  if (bot.builtin) {
    const refused = builtinBotRefusedKey(input as Record<string, unknown>);
    if (refused) throw botForbidden(`My Kortix is built in: "${refused}" cannot be changed.`);
  }
  if (input.blocked_connectors && input.blocked_connectors.length > 0) {
    throw botInvalid('A Bot uses the connectors its agent is granted; change them on the agent.');
  }
  const block = {
    title: input.name,
    description: input.description,
    prompt: input.instructions,
    model: input.model,
    color: input.color,
  };
  if (Object.values(block).some((value) => value !== undefined)) {
    await writeBotBlock({ project, userId: actor.userId, slug: bot.slug, create: false, block });
  }
  if (input.visibility !== undefined && input.visibility !== botVisibilityOf(facts.grants.get(bot.slug))) {
    if (input.visibility === 'workspace' && !actor.mayWriteAgents) throw botForbidden('Only a person who may edit agents makes a Bot a Team Bot.');
    await setBotVisibility({
      accountId: project.accountId,
      projectId: project.projectId,
      slug: bot.slug,
      visibility: input.visibility,
      ownerUserId: profileOf(facts.profiles, bot.slug).ownerUserId ?? actor.userId,
      grantedBy: actor.userId,
    });
  }
  await upsertAgentProfileSwitches(project.projectId, bot.slug, { driveEnabled: input.drive_enabled, capabilities: input.capabilities });
  if (input.drive_enabled !== undefined && input.drive_enabled !== profileOf(facts.profiles, bot.slug).driveEnabled) {
    // Running sessions attach or detach /drives/agent now; a failure never fails the update.
    await onAgentDriveSwitch(project.projectId, bot.slug).catch(() => 0);
  }
  return getAgentBot(project, actor, bot.slug);
}

/** The caller's chat with a Bot, its session created or replaced as needed (chat.ts). */
export async function openAgentBotChat(project: ProjectRow, actor: BotActor, botId: string): Promise<BotChat> {
  // The chat is a person's root session: a session credential never opens it (it would drop the caller's agent scope).
  if (actor.sessionBound) throw botForbidden("A session credential cannot open a person's chat with a Bot.");
  const { bot, facts } = await visibleAgentBot(project, actor, botId);
  if (!accessOf(bot, actor, facts).use) throw botForbidden(bot.enabled ? 'You may not use this Bot.' : 'This Bot is archived.');
  const stamp = await agentChatStamp(project, facts.roster.manifest, bot, profileOf(facts.profiles, bot.slug));
  return ensureAgentChat(project, actor.userId, { slug: bot.slug, name: bot.name, version: stamp.version });
}

/** The child runs of the caller's chat with a Bot, newest first. */
export async function listAgentBotRuns(project: ProjectRow, actor: BotActor, botId: string): Promise<BotRun[]> {
  const { bot, facts } = await visibleAgentBot(project, actor, botId);
  const chat = facts.chats.get(bot.slug);
  if (!chat) return [];
  return (await loadChildRuns([chat.chatId], { recentOnly: false })).map((row) => serializeAgentChatRun(row, bot.slug));
}

/** The child runs of every chat of the caller in the workspace, last 30 days, newest first, at most 200. */
export async function listAllAgentBotRuns(project: ProjectRow, actor: BotActor): Promise<BotRun[]> {
  const chats = await loadChatFacts(project.projectId, actor.userId);
  const slugOf = new Map([...chats.values()].map((chat) => [chat.chatId, chat.agentName]));
  const rows = await loadChildRuns([...slugOf.keys()], { recentOnly: true });
  return rows.map((row) => serializeAgentChatRun(row, slugOf.get(row.chatId) ?? ''));
}

/** Mark the caller's chat with a Bot read now. No chat yet: nothing to mark, no row created. */
export async function markAgentBotRead(project: ProjectRow, actor: BotActor, botId: string): Promise<void> {
  const { bot } = await visibleAgentBot(project, actor, botId);
  await db
    .update(agentChats)
    .set({ lastReadAt: new Date() })
    .where(and(eq(agentChats.projectId, project.projectId), eq(agentChats.agentName, bot.slug), eq(agentChats.userId, actor.userId)));
}

/**
 * Replace a Bot task's plan. Only the task's own session writes it, with its
 * own token: 403 `bot_forbidden` for any other caller, 404 `bot_not_found`
 * when the session is no child run of a Bot chat in this workspace.
 */
export async function setAgentBotRunPlan(project: ProjectRow, actor: BotActor, sessionId: string, steps: BotRunStep[]): Promise<BotRun> {
  if (actor.sessionId !== sessionId) throw botForbidden("Only the task's own session writes its plan.");
  const updated = await setAgentChatRunPlan(project.projectId, sessionId, steps);
  if (!updated) throw new AgentBotError(404, 'bot_not_found', 'This session is not a task of a Bot.');
  return serializeAgentChatRun(updated.run, updated.agentName);
}
