/**
 * Needs you: `GET /v1/workspaces/:workspaceId/needs-you` (flag `kortix_bot`).
 *
 * One list of everything that waits on the caller, from the stores that hold
 * it: parked session asks (questions, permission asks, connector approvals,
 * colleague access), review items, change requests, connector calls held for
 * approval, and goals waiting on a person. No store of its own: each item keeps
 * its own resolve path (`href`).
 *
 * Every item names the agent whose session asked (`agent_name`) and the Bot it
 * belongs to (`bot_id`): the primary agent of the session itself or of the
 * nearest ancestor session that runs one. `?bot=<slug>` keeps one Bot's items.
 *
 * Only items the caller may decide are listed. `resolved_today` lists the
 * items the caller may decide that were resolved since the start of the
 * caller's day (UTC when no `tz` is given), by anyone: not only the caller's
 * own decisions.
 */
import { z } from 'zod';

export const NEEDS_YOU_LIMITS = {
  items_max: 200,
  resolved_max: 50,
  title_chars: 200,
  detail_chars: 300,
} as const;

/**
 * - `question`: an agent asks the person a question in a session.
 * - `permission`: an agent asks to run a tool or command.
 * - `approval`: a connector action waits for approval.
 * - `access`: a colleague-access ask.
 * - `review`: a review item (an output or a decision).
 * - `change_request`: a config change waits for review.
 * - `goal`: a goal waits on a person.
 */
export const NeedsYouKindSchema = z.enum(['question', 'permission', 'approval', 'access', 'review', 'change_request', 'goal']);
export type NeedsYouKind = z.infer<typeof NeedsYouKindSchema>;

export const NeedsYouItemSchema = z.object({
  /** Stable across reads, prefixed by its store: `ask:`, `review:`, `cr:`, `call:`, `goal:`. */
  id: z.string(),
  kind: NeedsYouKindSchema,
  title: z.string(),
  detail: z.string().nullable(),
  /** The agent of the session that asked; null when no session asked. */
  agent_name: z.string().nullable(),
  /** The Bot (primary agent) the item belongs to; null when none. */
  bot_id: z.string().nullable(),
  session_id: z.string().nullable(),
  created_at: z.string(),
  resolved_at: z.string().nullable(),
  /** Where the web app resolves it, relative to the workspace (`/review?item=…`, `/sessions/<id>`). */
  href: z.string(),
});
export type NeedsYouItem = z.infer<typeof NeedsYouItemSchema>;

export const NeedsYouResponseSchema = z.object({
  /** Open items, newest first, at most `NEEDS_YOU_LIMITS.items_max`. */
  items: z.array(NeedsYouItemSchema),
  /** Items the caller may decide, resolved today by anyone, newest first, at most `NEEDS_YOU_LIMITS.resolved_max`. */
  resolved_today: z.array(NeedsYouItemSchema),
  /** Open items per Bot slug (items with no Bot are not counted here). */
  by_bot: z.record(z.string(), z.number().int().nonnegative()),
});
export type NeedsYouResponse = z.infer<typeof NeedsYouResponseSchema>;

export const NEEDS_YOU_ROUTES = {
  list: '/needs-you',
} as const;
