'use client';

import type { Bot, NeedsYouItem, NeedsYouKind } from '@kortix/sdk';
import { useNeedsYou } from '@kortix/sdk/react';
import {
  CaretRightIcon,
  ChatCircleDotsIcon,
  CheckCircleIcon,
  EyeIcon,
  GitPullRequestIcon,
  PlugsConnectedIcon,
  ShieldCheckIcon,
  TargetIcon,
  UserPlusIcon,
  type Icon,
} from '@phosphor-icons/react';
import { useId, useState } from 'react';

import { useTranslations } from '../../i18n';
import { uiRoutes } from '../../lib/routes';
import { cn } from '../../lib/utils';
import { CountBadge } from '../../primitives/count-badge';
import { useOptionalSidebar } from '../../primitives/sidebar';
import { UiLink as Link } from '../../providers/ui-provider';
import { groupNeedsYou, needsYouPath } from './bot-nav-model';
import { BotMarkTile } from './bot-status';

/** The glyph of each kind: the same one on the sidebar row and on the Bot card. */
export const NEEDS_YOU_KIND_ICON: Record<NeedsYouKind, Icon> = {
  question: ChatCircleDotsIcon,
  permission: ShieldCheckIcon,
  approval: PlugsConnectedIcon,
  access: UserPlusIcon,
  review: EyeIcon,
  change_request: GitPullRequestIcon,
  goal: TargetIcon,
};

/**
 * A link row of the Bots column and the Bot cards: the sidebar row's shape
 * (8px radius, `px-2`, the hover fill) without the sidebar context, so the
 * All bots page can draw the same rows.
 */
export const BOT_NAV_ROW =
  'hover:bg-hover focus-visible:ring-ring flex w-full min-w-0 items-center gap-2 rounded-md px-2 text-sm outline-none focus-visible:ring-2 [&_svg]:size-4 [&_svg]:shrink-0';

/** The list around those rows. */
export const BOT_NAV_LIST = 'flex w-full min-w-0 flex-col gap-px';

/** The web path of an item, or null when its `href` is not an app path. */
export function needsYouHref(projectId: string, item: Pick<NeedsYouItem, 'href'>): string | null {
  return needsYouPath(uiRoutes().project(projectId), item.href);
}

/**
 * One item: its kind glyph, its title, and the small mark of the Bot it
 * belongs to. A resolved item (`muted`) draws a check and meta ink. The link
 * goes where the item is decided (`href`). Shared by the sidebar section and
 * the Bot card, so both read the same.
 */
export function NeedsYouRow({
  projectId,
  item,
  bot,
  muted = false,
  showBot = true,
  onNavigate,
}: {
  projectId: string;
  item: NeedsYouItem;
  bot: Bot | undefined;
  muted?: boolean;
  /** False on a Bot's own card: the card already names the Bot. */
  showBot?: boolean;
  onNavigate?: () => void;
}) {
  const href = needsYouHref(projectId, item);
  const KindIcon = muted ? CheckCircleIcon : NEEDS_YOU_KIND_ICON[item.kind];
  const body = (
    <>
      <KindIcon aria-hidden className="text-muted-foreground" />
      <span className={cn('min-w-0 flex-1 truncate', muted ? 'text-muted-foreground' : 'text-foreground')}>
        {item.title}
      </span>
      {showBot && bot ? <BotMarkTile bot={bot} tile={18} className="ml-auto" /> : null}
    </>
  );
  return (
    <li>
      {href ? (
        <Link href={href} prefetch onClick={onNavigate} title={item.detail ?? item.title} className={cn(BOT_NAV_ROW, 'h-8')}>
          {body}
        </Link>
      ) : (
        <span aria-disabled title={item.detail ?? item.title} className={cn(BOT_NAV_ROW, 'h-8 hover:bg-transparent')}>
          {body}
        </span>
      )}
    </li>
  );
}

/** A section title of the Bots column: a label and its count. */
export function BotColumnHeading({ id, label, count }: { id: string; label: string; count?: number }) {
  return (
    <h3 id={id} className="text-sidebar-foreground flex h-8 items-center gap-1.5 px-2 text-sm font-medium">
      {label}
      {count ? <CountBadge count={count} /> : null}
    </h3>
  );
}

/**
 * The Bots column's "Needs you N": what waits on the caller across every Bot,
 * grouped by kind under small labels, each row with the asking Bot's mark.
 * Then "Resolved today N", folded; open, it lists what was resolved today in
 * meta ink. The section hides when nothing is open and nothing was resolved
 * today, and while the feed loads or fails (the Bot rows already carry their counts).
 */
export function BotNeedsYouSection({ projectId, bots }: { projectId: string; bots: readonly Bot[] }) {
  const t = useTranslations('bots.nav');
  const headingId = useId();
  const sidebar = useOptionalSidebar();
  const feed = useNeedsYou(projectId);
  const [resolvedOpen, setResolvedOpen] = useState(false);
  const items = feed.data?.items ?? [];
  const resolved = feed.data?.resolved_today ?? [];
  if (items.length === 0 && resolved.length === 0) return null;
  const botsById = new Map(bots.map((bot) => [bot.bot_id, bot]));
  const close = () => {
    if (sidebar?.isMobile) sidebar.setOpenMobile(false);
  };
  return (
    <section aria-labelledby={headingId} className="flex flex-col">
      <BotColumnHeading id={headingId} label={t('needsYou')} count={items.length} />
      {groupNeedsYou(items).map((group) => (
        <div key={group.kind} className="flex flex-col">
          <p className="text-muted-foreground flex h-7 items-center px-2 text-xs">{t(`kinds.${group.kind}`)}</p>
          <ul className={BOT_NAV_LIST}>
            {group.items.map((item) => (
              <NeedsYouRow
                key={item.id}
                projectId={projectId}
                item={item}
                bot={item.bot_id ? botsById.get(item.bot_id) : undefined}
                onNavigate={close}
              />
            ))}
          </ul>
        </div>
      ))}
      {resolved.length > 0 ? (
        <>
          <button
            type="button"
            aria-expanded={resolvedOpen}
            onClick={() => setResolvedOpen((open) => !open)}
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring flex h-8 items-center gap-1.5 rounded-md px-2 text-xs outline-none transition-colors duration-fast focus-visible:ring-2"
          >
            {t('resolvedToday')}
            <CountBadge count={resolved.length} />
            <CaretRightIcon aria-hidden className={cn('size-3 transition-transform duration-fast', resolvedOpen && 'rotate-90')} />
          </button>
          {resolvedOpen ? (
            <ul className={BOT_NAV_LIST}>
              {resolved.map((item) => (
                <NeedsYouRow
                  key={item.id}
                  projectId={projectId}
                  item={item}
                  bot={item.bot_id ? botsById.get(item.bot_id) : undefined}
                  muted
                  onNavigate={close}
                />
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
