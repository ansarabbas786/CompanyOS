/**
 * Per-agent capabilities (Bots v1, flag `kortix_bot`): the database reads
 * behind ./agent-capabilities.ts. With `kortix_bot` off each function reads
 * only the project row (or nothing, when the caller passes the metadata) and
 * answers "no limit": no agent_profiles query runs.
 */
import { schema } from '@kortix/db';
import type { BotCapability } from '@kortix/api-contract';
import { and, eq } from 'drizzle-orm';
import { resolveFeatureFlag } from '../../feature-flags/registry';
import { db } from '../../shared/db';
import { projectsView } from '../../workspaces/rows';
import { storedCapabilityList, withheldAgentCapabilities } from './agent-capabilities';

/** `agent_profiles.capabilities` of one agent: null when it has no row or no list. */
export async function agentProfileCapabilities(projectId: string, agentName: string): Promise<string[] | null> {
  const [row] = await db
    .select({ capabilities: schema.agentProfiles.capabilities })
    .from(schema.agentProfiles)
    .where(and(eq(schema.agentProfiles.projectId, projectId), eq(schema.agentProfiles.agentName, agentName)))
    .limit(1);
  return storedCapabilityList(row?.capabilities ?? null);
}

/**
 * The agent's per-agent list when it applies: null with `kortix_bot` off
 * (no query) or when the agent has none. `metadata` is the project row's,
 * read already by the caller.
 */
export async function agentCapabilityLimit(projectId: string, metadata: unknown, agentName: string | null | undefined): Promise<string[] | null> {
  if (!agentName || !resolveFeatureFlag(metadata, 'kortix_bot')) return null;
  return agentProfileCapabilities(projectId, agentName);
}

/**
 * The capabilities a session's agent may not use although their workspace flag
 * is on. Empty for an unknown session, with `kortix_bot` off, or when the
 * agent has no per-agent list. The session must be the project's.
 */
export async function sessionWithheldCapabilities(projectId: string, sessionId: string): Promise<BotCapability[]> {
  const [row] = await db
    .select({ metadata: projectsView.metadata })
    .from(projectsView)
    .where(eq(projectsView.projectId, projectId))
    .limit(1);
  if (!row || !resolveFeatureFlag(row.metadata, 'kortix_bot')) return [];
  const [session] = await db
    .select({ agentName: schema.projectSessions.agentName })
    .from(schema.projectSessions)
    .where(and(eq(schema.projectSessions.sessionId, sessionId), eq(schema.projectSessions.projectId, projectId)))
    .limit(1);
  if (!session) return [];
  return withheldAgentCapabilities(row.metadata, await agentProfileCapabilities(projectId, session.agentName));
}

/** The session's agent may use `capability` (its workspace flag is checked by the caller). */
export async function sessionMayUseCapability(projectId: string, sessionId: string | null, capability: BotCapability): Promise<boolean> {
  if (!sessionId) return true;
  return !(await sessionWithheldCapabilities(projectId, sessionId)).includes(capability);
}
