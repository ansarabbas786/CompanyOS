/**
 * Needs you (flag `kortix_bot`): `GET /v1/workspaces/:workspaceId/needs-you`.
 *
 * One list of what waits on the caller, from the stores that hold it, with no
 * store of its own (bots-as-agents D12). The stores are read at the same time,
 * one round each; every session they name is then attributed in one recursive
 * read (attribution.ts). A store that fails is logged and left out, so one
 * broken source never empties the whole list (the Review inbox does the same).
 *
 * Stores (stores.ts): open and resolved session asks, Review items (native
 * items, change requests, connector calls held for approval), and goals that
 * wait on their creator.
 */
import type { NeedsYouResponse } from '@kortix/api-contract';
import { logger } from '../../../lib/logger';
import { loadProjectAgents } from '../../agents';
import type { ProjectRow } from '../serializers';
import { type AgentRoster, attributeChains, loadSessionChains, rosterOf } from './attribution';
import { type SourceItem, assembleNeedsYou, sessionIdsOf } from './map';
import {
  type NeedsYouCaller,
  readOpenAsks,
  readOpenGoals,
  readOpenReview,
  readResolvedAsks,
  readResolvedGoals,
  readResolvedReview,
} from './stores';

export type { NeedsYouCaller } from './stores';

/** Run one store read; a failure is logged and reads as no items. */
async function isolated(store: string, projectId: string, run: () => Promise<SourceItem[]>): Promise<SourceItem[]> {
  try {
    return await run();
  } catch (error) {
    logger.error('[needs-you] a store read failed; its items are left out', {
      store,
      projectId,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

/** The project's Bots and default agent. An unreadable config reads as no Bots: items keep their agent, without a Bot. */
async function rosterFor(project: ProjectRow): Promise<AgentRoster> {
  const metadata = project.metadata && typeof project.metadata === 'object' ? (project.metadata as Record<string, unknown>) : {};
  try {
    return rosterOf(await loadProjectAgents(project, { memoByCommit: true }), metadata.default_agent);
  } catch (error) {
    logger.warn('[needs-you] the agent config could not be read; no item is attributed to a Bot', {
      projectId: project.projectId,
      error: error instanceof Error ? error.message : String(error),
    });
    return rosterOf(null, metadata.default_agent);
  }
}

/**
 * What waits on the caller, and what the caller resolved since `dayStart`.
 * `bot` keeps one Bot's items (an agent slug); null keeps all.
 */
export async function listNeedsYou(input: {
  project: ProjectRow;
  caller: NeedsYouCaller;
  dayStart: Date;
  bot: string | null;
}): Promise<NeedsYouResponse> {
  const { caller, dayStart, project } = input;
  const id = project.projectId;
  const [roster, openAsks, openReview, openGoals, doneAsks, doneReview, doneGoals] = await Promise.all([
    rosterFor(project),
    isolated('asks', id, () => readOpenAsks(caller)),
    isolated('review', id, () => readOpenReview(caller)),
    isolated('goals', id, () => readOpenGoals(caller)),
    isolated('asks_resolved', id, () => readResolvedAsks(caller, dayStart)),
    isolated('review_resolved', id, () => readResolvedReview(caller, dayStart)),
    isolated('goals_resolved', id, () => readResolvedGoals(caller, dayStart)),
  ]);
  const open = [...openAsks, ...openReview, ...openGoals];
  const resolved = [...doneAsks, ...doneReview, ...doneGoals];
  let chains: Awaited<ReturnType<typeof loadSessionChains>> = [];
  try {
    chains = await loadSessionChains(id, sessionIdsOf(open, resolved));
  } catch (error) {
    logger.error('[needs-you] the attribution read failed; items carry no agent', {
      projectId: id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return assembleNeedsYou({ open, resolved, attribution: attributeChains(chains, roster), bot: input.bot });
}
