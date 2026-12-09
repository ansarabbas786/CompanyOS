/**
 * Needs you: `GET /v1/workspaces/:workspaceId/needs-you` (flag `kortix_bot`).
 *
 * The route reads who calls and what they may do, then hands plain values to
 * `projects/lib/needs-you/service.ts`. Wire contract: @kortix/api-contract
 * needs-you.ts. Flag off: `403 feature_disabled`. A bad `tz`: `400 needs_you_invalid`.
 */
import { createRoute, z } from '@hono/zod-openapi';
import { NEEDS_YOU_LIMITS, NeedsYouResponseSchema } from '@kortix/api-contract';
import { canonicalAgentName } from '@kortix/shared';
import { requireFeatureFlag } from '../../feature-flags/gate';
import { resolveFeatureFlag } from '../../feature-flags/registry';
import { PROJECT_ACTIONS } from '../../iam';
import { isProjectSessionPrincipal } from '../../iam/agent-scope';
import { callerKortixSessionId } from '../../middleware/caller-session';
import { auth, errors, json, queryText } from '../../openapi';
import { workspaceIdParam } from '../../shared/route-params';
import { loadProjectForUser, projectCapabilityAllowed } from '../lib/access';
import { projectsApp } from '../lib/app';
import type { ApprovalCaller } from '../lib/approval-authority';
import { approvalCallerOf } from '../lib/http-approval-caller';
import { isTimeZone, startOfDay } from '../lib/needs-you/map';
import { listNeedsYou } from '../lib/needs-you/service';
import { projectReadView } from '../lib/project-read-view';

const BOT_SLUG_MAX = 64;

export function registerNeedsYouRoutes(): void {
  projectsApp.openapi(
    createRoute({
      method: 'get',
      path: '/{workspaceId}/needs-you',
      operationId: 'needs_you.list',
      'x-kortix-action': 'project.read',
      'x-kortix-exposure': 'agent',
      tags: ['bots'],
      summary: 'List what waits on the caller',
      description:
        'Open questions, permission asks, connector approvals, colleague access asks, review items, change requests and goals that wait on the caller, ' +
        `newest first (at most ${NEEDS_YOU_LIMITS.items_max}), and what the caller resolved since the start of the day (at most ${NEEDS_YOU_LIMITS.resolved_max}). ` +
        'Only items the caller may decide, by each store\'s own rule. Each item names the agent that asked and the Bot it belongs to. Flag `kortix_bot`.',
      ...auth,
      request: {
        params: z.object({ workspaceId: z.string() }),
        query: z
          .object({
            bot: queryText('Only the items of this Bot (a primary agent slug).'),
            tz: queryText('An IANA time zone for the start of the day of `resolved_today`. Default UTC. An unknown zone is a 400.'),
          })
          .passthrough(),
      },
      responses: { 200: json(NeedsYouResponseSchema, 'What waits on the caller'), ...errors(400, 403, 404) },
    }),
    async (c) => {
      const projectId = workspaceIdParam(c) ?? '';
      const loaded = await loadProjectForUser(c, projectId, 'read');
      if (!loaded) return c.json({ error: 'Not found' }, 404);
      const gate = requireFeatureFlag(c, loaded.row.metadata, 'kortix_bot');
      if (gate) return gate;

      const tz = c.req.query('tz')?.trim() || null;
      if (tz && !isTimeZone(tz)) return c.json({ error: `"${tz.slice(0, 64)}" is not an IANA time zone.`, code: 'needs_you_invalid' }, 400);
      const rawBot = c.req.query('bot')?.trim() || null;
      if (rawBot && rawBot.length > BOT_SLUG_MAX) return c.json({ error: 'bot is not an agent slug.', code: 'needs_you_invalid' }, 400);
      const bot = rawBot ? canonicalAgentName(rawBot) : null;

      const { row, userId } = loaded;
      const boundSessionId = callerKortixSessionId(c);
      let approvalCaller: Promise<ApprovalCaller> | null = null;
      const [reviewRead, reviewAct] = await Promise.all([
        projectCapabilityAllowed(c, userId, row.accountId, projectId, PROJECT_ACTIONS.PROJECT_REVIEW_READ),
        projectCapabilityAllowed(c, userId, row.accountId, projectId, PROJECT_ACTIONS.PROJECT_REVIEW_ACT),
      ]);
      const reviewView = reviewRead ? await projectReadView(c, loaded) : null;
      // A goal is answered by its creator, a person: never by a session credential.
      const goalUserId = resolveFeatureFlag(row.metadata, 'goals') && !isProjectSessionPrincipal(c) ? userId : null;

      const body = await listNeedsYou({
        project: row,
        dayStart: startOfDay(new Date(), tz),
        bot,
        caller: {
          projectId,
          userId,
          loaded,
          visibility: { callerSessionId: (c.get('sessionId') as string | undefined) ?? null, boundCredentialSessionId: boundSessionId },
          boundSessionId,
          approvalCaller: () => (approvalCaller ??= approvalCallerOf(c, loaded, projectId)),
          reviewView,
          reviewAct,
          goalUserId,
        },
      });
      return c.json(body, 200);
    },
  );
}
