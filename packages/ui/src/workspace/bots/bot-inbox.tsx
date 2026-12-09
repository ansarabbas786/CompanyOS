'use client';

import type { NeedsYouItem } from '@kortix/sdk';
import { useNeedsYou } from '@kortix/sdk/react';
import { CaretRightIcon } from '@phosphor-icons/react';
import { formatDistanceToNowStrict } from 'date-fns';
import { useId, useState } from 'react';

import { useTranslations } from '../../i18n';
import { uiRoutes } from '../../lib/routes';
import { cn } from '../../lib/utils';
import { Button } from '../../primitives/button';
import { CountBadge } from '../../primitives/count-badge';
import { ErrorState } from '../../primitives/error-state';
import { InlineMetaTime } from '../../primitives/inline-meta';
import Loading from '../../primitives/loading';
import { UiLink as Link } from '../../providers/ui-provider';
import { shortRelative } from '../../session/actions/project-session-list-helpers';
import { SessionStatusMark } from '../../session/list/session-status-mark';

/**
 * Where an item is resolved: its `href` is relative to the workspace
 * (`/review?item=…`, `/sessions/<id>`), so it hangs off the workspace's own
 * route. Each item keeps the resolve path of the store it came from. Pure.
 */
export function needsYouHref(projectId: string, item: Pick<NeedsYouItem, 'href'>): string {
  const home = uiRoutes().project(projectId);
  return `${home}${item.href.startsWith('/') ? '' : '/'}${item.href}`;
}

/**
 * "Needs you" for one Bot: what its sessions wait on the viewer for (the
 * workspace's one feed, `useNeedsYou` with `bot`), newest first, then
 * "Resolved today" folded under a toggle when anything was resolved. A row
 * opens the item where it is resolved (a session, Review). Rows are
 * hairline-free one-line entries on the Work tab's grid.
 */
export function BotNeedsYou({ projectId, botId }: { projectId: string; botId: string }) {
  const t = useTranslations('bots.page.needsYou');
  const tPage = useTranslations('botPage');
  const feed = useNeedsYou(projectId, { bot: botId });

  if (feed.isLoading) {
    return (
      <div aria-busy className="flex justify-center py-10">
        <Loading className="size-5" />
      </div>
    );
  }
  if (feed.isError && !feed.data) {
    return (
      <ErrorState
        size="sm"
        className="py-16"
        title={t('loadFailed')}
        action={
          <Button variant="outline" size="sm" onClick={() => void feed.refetch()}>
            {tPage('tryAgain')}
          </Button>
        }
      />
    );
  }
  const open = feed.data?.items ?? [];
  const resolved = feed.data?.resolved_today ?? [];
  return (
    // `px-2.5` plus the row's `px-2.5` puts every glyph on the tab row's first label, as the Work tab.
    <div className="space-y-3 px-2.5 py-2">
      {open.length === 0 ? (
        <p className="text-muted-foreground px-2.5 py-4 text-sm">{t('empty')}</p>
      ) : (
        <ul aria-label={t('label')}>
          {open.map((item) => (
            <NeedsYouRow key={item.id} projectId={projectId} item={item} />
          ))}
        </ul>
      )}
      {resolved.length > 0 ? <ResolvedToday projectId={projectId} items={resolved} /> : null}
    </div>
  );
}

/** "Resolved today" and its count: a toggle that shows what was decided since the start of the day. */
function ResolvedToday({ projectId, items }: { projectId: string; items: NeedsYouItem[] }) {
  const t = useTranslations('bots.page.needsYou');
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <section>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((value) => !value)}
        className="text-muted-foreground hover:text-foreground focus-visible:ring-ring duration-fast flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors outline-none focus-visible:ring-2"
      >
        {t('resolvedToday')}
        <CountBadge count={items.length} />
        <CaretRightIcon aria-hidden className={cn('duration-fast size-3 transition-transform', open && 'rotate-90')} />
      </button>
      {open ? (
        <ul id={listId}>
          {items.map((item) => (
            <NeedsYouRow key={item.id} projectId={projectId} item={item} resolved />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** A review or a change request waits on a review; every other kind blocks the agent on an answer. */
function waitingOn(item: Pick<NeedsYouItem, 'kind'>): 'answer' | 'review' {
  return item.kind === 'review' || item.kind === 'change_request' ? 'review' : 'answer';
}

/**
 * One item on one `h-8` line, as a Work row: the session status glyph (waits
 * on the viewer, or done), the title in name ink while it waits, then what
 * kind of ask it is and how long ago, with the exact time on hover.
 */
function NeedsYouRow({ projectId, item, resolved = false }: { projectId: string; item: NeedsYouItem; resolved?: boolean }) {
  const t = useTranslations('bots.page.needsYou');
  const at = item.resolved_at ?? item.created_at;
  const kind = t(`kind.${item.kind}`);
  return (
    <li className="hover:bg-hover duration-fast relative flex h-8 items-center gap-2 rounded-md px-2.5 transition-colors">
      <span role="img" aria-label={resolved ? t('resolved') : kind} className="flex size-4 shrink-0 items-center justify-center">
        <SessionStatusMark status={resolved ? 'done' : 'needs-you'} waitingOn={waitingOn(item)} />
      </span>
      <Link
        href={needsYouHref(projectId, item)}
        title={item.detail ?? undefined}
        className="focus-visible:after:ring-ring flex min-w-0 flex-1 items-baseline gap-1.5 outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2"
      >
        <span className={cn('min-w-0 truncate text-sm', resolved ? 'text-muted-foreground' : 'text-foreground')}>{item.title}</span>
        <span className="text-muted-foreground shrink-0 text-xs">{kind}</span>
      </Link>
      <span className="text-muted-foreground relative z-10 w-10 shrink-0 text-right text-xs tabular-nums">
        <InlineMetaTime date={at}>{shortRelative(formatDistanceToNowStrict(new Date(at), { addSuffix: false }))}</InlineMetaTime>
      </span>
    </li>
  );
}
