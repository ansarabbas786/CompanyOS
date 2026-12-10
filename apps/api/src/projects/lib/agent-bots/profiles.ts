/**
 * `agent_profiles` (v1, flag `kortix_bot`): what the platform keeps about one
 * agent and the agent may never write itself (kortix.yaml is
 * agent-writable): the Personal Bot's owner, its own Drive folder switch and
 * its capability list. A missing row means the defaults: no owner, Drive
 * folder on, no per-agent capability list (`capabilities` null).
 */
import { agentProfiles } from '@kortix/db/schema';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../../../shared/db';

export interface AgentProfile {
  ownerUserId: string | null;
  driveEnabled: boolean;
  /** Null: no per-agent list (every capability whose workspace flag is on). */
  capabilities: string[] | null;
  /** Null when no row exists. */
  createdAt: Date | null;
  updatedAt: Date | null;
}

export const DEFAULT_AGENT_PROFILE: AgentProfile = { ownerUserId: null, driveEnabled: true, capabilities: null, createdAt: null, updatedAt: null };

/** The profiles of `agentNames` in one query; a missing row is {@link DEFAULT_AGENT_PROFILE}. */
export async function loadAgentProfiles(projectId: string, agentNames: readonly string[]): Promise<Map<string, AgentProfile>> {
  const profiles = new Map<string, AgentProfile>();
  if (agentNames.length === 0) return profiles;
  const rows = await db
    .select({
      agentName: agentProfiles.agentName,
      ownerUserId: agentProfiles.ownerUserId,
      driveEnabled: agentProfiles.driveEnabled,
      capabilities: agentProfiles.capabilities,
      createdAt: agentProfiles.createdAt,
      updatedAt: agentProfiles.updatedAt,
    })
    .from(agentProfiles)
    .where(and(eq(agentProfiles.projectId, projectId), inArray(agentProfiles.agentName, [...agentNames])));
  for (const row of rows) {
    profiles.set(row.agentName, {
      ownerUserId: row.ownerUserId,
      driveEnabled: row.driveEnabled,
      capabilities: Array.isArray(row.capabilities) ? row.capabilities.filter((value): value is string => typeof value === 'string') : null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });
  }
  return profiles;
}

export function profileOf(profiles: ReadonlyMap<string, AgentProfile>, agentName: string): AgentProfile {
  return profiles.get(agentName) ?? DEFAULT_AGENT_PROFILE;
}

/**
 * Write the profile switches given (`driveEnabled`, `capabilities`), keeping
 * the others. Creates the row with the defaults for any switch not given.
 * The owner is written only at create (`insertBotProfile`).
 */
export async function upsertAgentProfileSwitches(
  projectId: string,
  agentName: string,
  input: { driveEnabled?: boolean; capabilities?: string[] },
): Promise<void> {
  if (input.driveEnabled === undefined && input.capabilities === undefined) return;
  const set: Partial<typeof agentProfiles.$inferInsert> = { updatedAt: new Date() };
  if (input.driveEnabled !== undefined) set.driveEnabled = input.driveEnabled;
  if (input.capabilities !== undefined) set.capabilities = [...input.capabilities];
  await db
    .insert(agentProfiles)
    .values({
      projectId,
      agentName,
      driveEnabled: input.driveEnabled ?? true,
      // No row before this write: no per-agent list unless this write sets one.
      capabilities: input.capabilities === undefined ? null : [...input.capabilities],
    })
    .onConflictDoUpdate({ target: [agentProfiles.projectId, agentProfiles.agentName], set });
}

/**
 * The restrictive profile of a Bot about to be created (no owner, Drive on,
 * no capabilities), written only when the agent has no profile yet. A create
 * that names a slug another Bot already holds (a stale roster) leaves that
 * Bot's profile as it is. Answers whether this call wrote the row.
 */
export async function reserveBotProfile(projectId: string, agentName: string): Promise<boolean> {
  const rows = await db
    .insert(agentProfiles)
    .values({ projectId, agentName, ownerUserId: null, driveEnabled: true, capabilities: [] })
    .onConflictDoNothing({ target: [agentProfiles.projectId, agentProfiles.agentName] })
    .returning({ agentName: agentProfiles.agentName });
  return rows.length > 0;
}

/** Remove a reservation this create made (`reserveBotProfile` answered true) when the create failed. */
export async function releaseBotProfileReservation(projectId: string, agentName: string): Promise<void> {
  await db
    .delete(agentProfiles)
    .where(and(eq(agentProfiles.projectId, projectId), eq(agentProfiles.agentName, agentName), isNull(agentProfiles.ownerUserId)));
}

/**
 * The profile of a Bot created in the Bots area: its owner (Personal; null
 * for Team), Drive folder on, and an empty capability list (D11: a new Bot
 * starts with none). A row left by an earlier agent of the same name is
 * replaced: the new agent is a new Bot.
 */
export async function insertBotProfile(projectId: string, agentName: string, ownerUserId: string | null): Promise<void> {
  await db
    .insert(agentProfiles)
    .values({ projectId, agentName, ownerUserId, driveEnabled: true, capabilities: [] })
    .onConflictDoUpdate({
      target: [agentProfiles.projectId, agentProfiles.agentName],
      set: { ownerUserId, driveEnabled: true, capabilities: sql`'[]'::jsonb`, updatedAt: new Date() },
    });
}
