'use client';

import type { Bot, BotRun, NeedsYouItem } from '@kortix/sdk';
import { useId, type ReactNode } from 'react';

import { useLocale, useTranslations } from '../../i18n';
import { relativeTime } from '../../internal/lib/relative-time';
import { cn } from '../../lib/utils';
import { uiRoutes } from '../../lib/routes';
import { CountBadge } from '../../primitives/count-badge';
import Loading from '../../primitives/loading';
import { UiLink as Link } from '../../providers/ui-provider';
import { useBotOpenIntent } from './bot-sidebar-list';
import { BOT_NAV_LIST, BOT_NAV_ROW, NeedsYouRow } from './bot-needs-you-section';
import { BotRunRow } from './bot-sessions-section';
import { BotMarkTile, BotRowState } from './bot-status';

/** A card lists at most this many items per section; the Bots column lists them all. */
const CARD_ROWS = 3;

/**
 * A card section: a small label with its count, then up to three rows. Past
 * three, a quiet "+N more" row opens the Bot's page, which lists them all.
 */
function CardSection({
  label,
  count,
  moreHref,
  children,
}: {
  label: string;
  count: number;
  moreHref: string;
  children: ReactNode;
}) {
  const t = useTranslations('bots.home');
  const id = useId();
  const more = count - CARD_ROWS;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-0.5">
      <h3 id={id} className="text-muted-foreground flex h-7 items-center gap-1.5 px-2 text-xs">
        {label}
        <CountBadge count={count} />
      </h3>
      <ul className={BOT_NAV_LIST}>
        {children}
        {more > 0 ? (
          <li>
            <Link
              href={moreHref}
              prefetch
              className={cn(BOT_NAV_ROW, 'text-muted-foreground hover:text-foreground h-7 text-xs transition-colors duration-fast')}
            >
              {t('more', { count: more })}
            </Link>
          </li>
        ) : null}
      </ul>
    </section>
  );
}

/**
 * One Bot on the All bots page: its mark, its name and when its chat last
 * moved (one link to the chat), then what it holds for the caller: "Needs
 * you N" and "Sessions N", three rows each, every row a link of its own, and
 * "+N more" to the Bot's page past three. A Bot with neither shows its
 * description instead; while those reads load, the spinner. When one of
 * them failed (`activityFailed`) the card shows neither: it cannot say the
 * Bot is quiet, and the page's banner offers the retry.
 */
export function BotHomeCard({
  projectId,
  bot,
  needsYou,
  runs,
  now,
  activityPending = false,
  activityFailed = false,
}: {
  projectId: string;
  bot: Bot;
  needsYou: NeedsYouItem[];
  runs: BotRun[];
  now: number;
  /** The Needs-you or Sessions read has no answer yet: the card shows the spinner, never "nothing here". */
  activityPending?: boolean;
  /** The Needs-you or Sessions read failed with no answer: the card never reads as quiet. */
  activityFailed?: boolean;
}) {
  const t = useTranslations('bots.home');
  const locale = useLocale();
  // Hover or focus starts the Bot's reads (never its chat's POST).
  const intent = useBotOpenIntent(projectId, bot.bot_id);
  const href = uiRoutes().bots?.(projectId, bot.bot_id);
  if (!href) return null;
  const description = bot.description?.trim();
  const lastAt = bot.last_message?.at ?? null;
  const quiet = !activityPending && !activityFailed && needsYou.length === 0 && runs.length === 0;
  return (
    <article className="bg-card border-border flex min-w-0 flex-col gap-2 rounded-md border p-2">
      <Link
        {...intent}
        href={href}
        prefetch
        className="hover:bg-hover focus-visible:ring-ring flex min-w-0 items-center gap-3 rounded-md p-2 outline-none transition-colors duration-fast focus-visible:ring-2"
      >
        <BotMarkTile bot={bot} size={21} tile={32} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-foreground truncate text-sm leading-tight font-medium">{bot.name}</span>
          {lastAt ? (
            <span className="text-muted-foreground truncate text-xs leading-tight tabular-nums">
              {relativeTime(lastAt, locale)}
            </span>
          ) : null}
        </span>
        <span className="flex w-6 shrink-0 items-center justify-end">
          <BotRowState bot={bot} />
        </span>
      </Link>
      {needsYou.length > 0 ? (
        <CardSection label={t('needsYou')} count={needsYou.length} moreHref={href}>
          {needsYou.slice(0, CARD_ROWS).map((item) => (
            <NeedsYouRow key={item.id} projectId={projectId} item={item} bot={bot} showBot={false} />
          ))}
        </CardSection>
      ) : null}
      {runs.length > 0 ? (
        <CardSection label={t('sessions')} count={runs.length} moreHref={href}>
          {runs.slice(0, CARD_ROWS).map((run) => (
            <BotRunRow key={run.run_id} projectId={projectId} run={run} now={now} />
          ))}
        </CardSection>
      ) : null}
      {activityPending ? (
        <div aria-busy className="flex h-7 items-center px-2">
          <Loading className="size-4" />
        </div>
      ) : null}
      {quiet && description ? (
        <p className="text-muted-foreground line-clamp-2 px-2 pb-1 text-xs text-pretty">{description}</p>
      ) : null}
    </article>
  );
}
