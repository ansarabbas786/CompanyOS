'use client';

import type { Bot } from '@kortix/sdk';
import { useAllBotRuns, useBots, useFeatureFlag, useNeedsYou } from '@kortix/sdk/react';
import { PlusIcon, RobotIcon } from '@phosphor-icons/react';
import { useState, type ReactNode } from 'react';

import { CatalogNoMatch } from '../../customize/shared/catalog/catalog-empty-state';
import { GRID_CLASSNAME } from '../../customize/shared/catalog/catalog-grid-tokens';
import { FeatureGateScreen } from '../../customize/shared/feature-gate-screen';
import { useTranslations } from '../../i18n';
import { useIsMobile } from '../../internal/hooks';
import { ProjectPageHeader } from '../../internal/layout/project-page-header';
import { SidebarToggle } from '../../internal/layout/sidebar-toggle';
import { uiRoutes } from '../../lib/routes';
import { cn } from '../../lib/utils';
import { Button } from '../../primitives/button';
import { CountBadge } from '../../primitives/count-badge';
import { EmptyArt } from '../../primitives/empty-art';
import { EmptyState } from '../../primitives/empty-state';
import { ErrorState } from '../../primitives/error-state';
import { ExpandableSearch } from '../../primitives/expandable-search';
import Loading from '../../primitives/loading';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '../../primitives/resizable';
import { useOptionalSidebar } from '../../primitives/sidebar';
import { Tabs, TabsList, TabsTrigger } from '../../primitives/tabs';
import { UiLink as Link, useUiRouter } from '../../providers/ui-provider';
import { BotHomeCard } from './bot-home-card';
import { botMatches, botsInTab, needsYouOfBot, runsOfBot, type BotsTab } from './bot-nav-model';
import { useMinuteClock } from './bot-sessions-section';
import { BotRailActions, BotSidebarList } from './bot-sidebar-list';
import { BotLoadingShell, BotView } from './bot-view';
import { BOT_TEMPLATE_SHORTCUTS, findBotTemplate, type BotTemplate } from './bot-templates';
import { CreateBotDialog } from './create-bot-dialog';

/** The template library, from the same entry point (`@kortix/ui/workspace/bots/bots-page`). */
export { BotTemplatesPage } from './bot-templates-page';

/** The one leading slot of every row and group header: all names start on one x. */
const LEAD = 'flex w-5 shrink-0 justify-center';

/**
 * `/workspaces/<id>/bot[/<botId>]` (flag `kortix_bot`). A Bot is a primary
 * agent the person chats with one to one; it does the work in the
 * background and brings back the result.
 *
 * `/bot`: All bots, the Personal and Team tabs of Bot cards. `/bot/<botId>`: the Bot's chat. With
 * the icon rail the sidebar panel lists the Bots; without it the chat page
 * keeps its own resizable Bots column, the same `BotSidebarList`. Below `md`
 * the chat stands alone.
 */
export function BotsPage({ projectId, botId = null }: { projectId: string; botId?: string | null }) {
  const t = useTranslations('botPage');
  const flag = useFeatureFlag(projectId, 'kortix_bot');
  const railFlag = useFeatureFlag(projectId, 'sidebar_rail').enabled;
  const isMobile = useIsMobile();
  // Archived Bots come too: the API adds only the ones the viewer can configure (and so unarchive).
  const bots = useBots(flag.enabled ? projectId : null, { archived: true });
  const router = useUiRouter();
  const [creating, setCreating] = useState(false);
  // A template shortcut opens the dialog at its form, filled from that template.
  const [startTemplateId, setStartTemplateId] = useState<string | null>(null);
  const startCreating = (templateId: string | null = null) => {
    setStartTemplateId(templateId);
    setCreating(true);
  };

  // While the flag loads, the page's own shell: the header and the one spinner, never a blank page.
  if (flag.isLoading) {
    return (
      <div className="bg-background flex h-svh max-h-svh min-h-0 flex-1 flex-col overflow-clip">
        {botId ? (
          <BotLoadingShell />
        ) : (
          <BotsHome
            projectId={projectId}
            live={false}
            bots={[]}
            loading
            error={false}
            onRetry={() => {}}
            onCreate={() => {}}
          />
        )}
      </div>
    );
  }
  if (!flag.enabled) {
    return <FeatureGateScreen featureKey="kortix_bot" featureName={t('title')} description={t('description')} />;
  }

  const dialog = (
    <CreateBotDialog
      projectId={projectId}
      open={creating}
      onOpenChange={setCreating}
      startTemplateId={startTemplateId}
      onCreated={(bot) => {
        const href = uiRoutes().bots?.(projectId, bot.bot_id);
        if (href) router.push(href);
      }}
    />
  );

  if (!botId) {
    return (
      <div className="bg-background flex h-svh max-h-svh min-h-0 flex-1 flex-col overflow-clip">
        <BotsHome
          projectId={projectId}
          live
          bots={(bots.data ?? []).filter((bot) => !bot.archived_at)}
          loading={bots.isLoading}
          error={bots.isError}
          onRetry={() => void bots.refetch()}
          onCreate={startCreating}
        />
        {dialog}
      </div>
    );
  }

  // With the rail on a desktop, the sidebar panel is the Bots list (resized by
  // the sidebar's own edge): no second column here. Without the rail the Bots
  // column and the chat share one resizable group; the width is saved per
  // browser (`autoSaveId`). Below `md` the chat stands alone, its header links back.
  if (railFlag || isMobile) {
    return (
      <div className="bg-background flex h-svh max-h-svh min-h-0 flex-1 overflow-clip">
        <div className="flex min-w-0 flex-1 flex-col">
          <BotView key={botId} projectId={projectId} botId={botId} />
        </div>
        {dialog}
      </div>
    );
  }
  return (
    <div className="bg-background flex h-svh max-h-svh min-h-0 flex-1 overflow-clip">
      <ResizablePanelGroup direction="horizontal" autoSaveId="kortix:bots-column-split" className="min-h-0 flex-1">
        <ResizablePanel id="bots-column" order={1} minSize={15} maxSize={35} defaultSize={22} className="flex min-w-0 flex-col">
          <BotsColumnHeader projectId={projectId} onCreate={() => startCreating()} />
          {/* `px-1` plus the row's `pl-2`: each mark starts on the header's 11px edge. */}
          <nav aria-label={t('title')} className="min-h-0 flex-1 px-1 py-2">
            <BotSidebarList projectId={projectId} />
          </nav>
        </ResizablePanel>
        <ResizableHandle className="w-0 border-l after:absolute after:inset-y-0 after:-left-1.5 after:w-3" />
        <ResizablePanel id="bots-chat" order={2} minSize={40} className="flex min-w-0 flex-col">
          <BotView key={botId} projectId={projectId} botId={botId} />
        </ResizablePanel>
      </ResizablePanelGroup>
      {dialog}
    </div>
  );
}

/**
 * The Bots column's title row, beside the Bot's own header: the same classes
 * as `BotHeader` in bot-view.tsx (`kx-titlebar-row`, `px-2`, an inner `h-10`
 * row with `px-1`), so the two rows are one height on the web and in the
 * desktop title band, and their bottom borders form one line. The sidebar
 * opener, the title, then All bots, New bot and the ⋯ menu.
 */
function BotsColumnHeader({ projectId, onCreate }: { projectId: string; onCreate: () => void }) {
  const t = useTranslations('botPage');
  const sidebar = useOptionalSidebar();
  return (
    <div
      className="kx-titlebar-row kx-capability-titlebar border-border relative flex shrink-0 items-center gap-2 border-b px-2"
      data-sidebar-collapsed={sidebar?.state === 'collapsed' || undefined}
    >
      <div className="kx-titlebar-tabs flex h-12 min-w-0 flex-1 items-center gap-1.5 px-1">
        <SidebarToggle />
        <h2 className="text-foreground min-w-0 flex-1 truncate text-sm font-medium">{t('title')}</h2>
        <BotRailActions projectId={projectId} onCreate={onCreate} />
      </div>
    </div>
  );
}

/**
 * `/bot` with no Bot open: All bots. The header holds search, View templates
 * and Create Bot (the one filled button). Under it the Personal and Team tabs
 * with their counts: Personal is the caller's own Bots plus My Kortix (each
 * person has their own chat with it), Team is every other Bot they may use.
 * Then one card per Bot with what it holds for the caller (`BotHomeCard`). An
 * empty tab shows the template shortcuts. `live`: false while the flag
 * loads, so no read starts before the flag says yes.
 */
function BotsHome({
  projectId,
  live,
  bots,
  loading,
  error,
  onRetry,
  onCreate,
}: {
  projectId: string;
  live: boolean;
  bots: Bot[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  onCreate: (templateId?: string | null) => void;
}) {
  const t = useTranslations('botPage');
  const tHome = useTranslations('bots.home');
  const ready = live && !loading && !error;
  // The same cache entries as the Bots column: one read each for the column and the page.
  const needsYou = useNeedsYou(ready ? projectId : null);
  const runs = useAllBotRuns(ready ? projectId : null);
  const now = useMinuteClock((runs.data ?? []).some((run) => run.status === 'running'));
  const templatesHref = uiRoutes().botTemplates?.(projectId) ?? null;
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<BotsTab>('personal');

  const personal = botsInTab(bots, 'personal');
  const team = botsInTab(bots, 'team');
  const needle = query.trim().toLowerCase();
  const inTab = (tab === 'personal' ? personal : team).filter((bot) => botMatches(bot, needle));

  let body: ReactNode;
  if (loading) {
    body = (
      <div aria-busy className="flex justify-center py-16">
        <Loading className="size-5" />
      </div>
    );
  } else if (error) {
    body = (
      <ErrorState
        size="sm"
        className="py-16"
        title={t('home.loadFailed')}
        description={t('home.loadFailedDescription')}
        action={
          <Button variant="outline" size="sm" onClick={onRetry}>
            {t('tryAgain')}
          </Button>
        }
      />
    );
  } else if ((tab === 'personal' ? personal : team).length === 0) {
    body = (
      <div className="flex flex-col items-center gap-6 px-3 pt-4 pb-16">
        <EmptyState
          size="sm"
          media={<EmptyArt icon={RobotIcon} />}
          title={tab === 'personal' ? tHome('emptyPersonalTitle') : tHome('emptyTeamTitle')}
          description={tab === 'personal' ? tHome('emptyPersonalDescription') : tHome('emptyTeamDescription')}
        />
        <TemplateShortcuts onPick={onCreate} />
      </div>
    );
  } else if (inTab.length === 0) {
    body = <CatalogNoMatch query={query} />;
  } else {
    body = (
      <div className={cn(GRID_CLASSNAME, 'items-start')}>
        {inTab.map((bot) => (
          <BotHomeCard
            key={bot.bot_id}
            projectId={projectId}
            bot={bot}
            needsYou={needsYouOfBot(needsYou.data?.items, bot.bot_id)}
            runs={runsOfBot(runs.data, bot.bot_id)}
            now={now}
          />
        ))}
      </div>
    );
  }

  return (
    <>
      <ProjectPageHeader title={tHome('title')}>
        {/* While the list loads, Search and Create Bot hold their place (hidden), so View templates does not move. */}
        <div aria-hidden={!ready || undefined} className={cn('contents', !ready && 'invisible')}>
          <ExpandableSearch
            value={query}
            onValueChange={setQuery}
            label={t('home.search')}
            size="sm"
            buttonVariant="outline"
            className="w-40 sm:w-56"
          />
        </div>
        {templatesHref ? (
          <Button asChild variant="outline" size="sm">
            <Link href={templatesHref} prefetch>
              {t('viewTemplates')}
            </Link>
          </Button>
        ) : null}
        <div aria-hidden={!ready || undefined} className={cn('contents', !ready && 'invisible')}>
          <Button size="sm" className="gap-1.5" disabled={!ready} onClick={() => onCreate()}>
            <PlusIcon />
            {tHome('createBot')}
          </Button>
        </div>
      </ProjectPageHeader>
      {/* The Apps gallery's column: capped at 7xl, the same gutter, so the grid
          spans the page with the sidebar open or closed. */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex min-h-full w-full max-w-7xl flex-col gap-4 px-4 py-6 pb-20 md:px-8">
          <Tabs value={tab} onValueChange={(value) => setTab(value as BotsTab)}>
            <TabsList type="secondary" size="sm" aria-label={tHome('tabs')} className="justify-start">
              <TabsTrigger value="personal" className="gap-1.5 text-xs">
                {tHome('personal')}
                <CountBadge count={personal.length} />
              </TabsTrigger>
              <TabsTrigger value="team" className="gap-1.5 text-xs">
                {tHome('team')}
                <CountBadge count={team.length} />
              </TabsTrigger>
            </TabsList>
          </Tabs>
          {body}
        </div>
      </div>
    </>
  );
}

/** Under the first-Bot empty state: a few templates that open "New bot" at its form, already filled in. */
function TemplateShortcuts({ onPick }: { onPick: (templateId: string) => void }) {
  const t = useTranslations('botPage');
  const templates = BOT_TEMPLATE_SHORTCUTS.map(findBotTemplate).filter((tpl): tpl is BotTemplate => tpl !== undefined);
  return (
    <section aria-labelledby="bot-template-shortcuts" className="w-full max-w-md space-y-2">
      <h2 id="bot-template-shortcuts" className="text-muted-foreground px-3 text-xs font-medium">
        {t('home.templates')}
      </h2>
      <ul className="divide-border border-border bg-background divide-y overflow-hidden rounded-md border">
        {templates.map((template) => {
          const TemplateIcon = template.icon;
          return (
            <li key={template.id}>
              <button
                type="button"
                className="focus-visible:ring-ring duration-fast hover:bg-hover flex h-11 w-full items-center gap-3 px-3 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset"
                onClick={() => onPick(template.id)}
              >
                <span className={LEAD}>
                  <TemplateIcon className="text-muted-foreground size-4" />
                </span>
                <span className="text-foreground shrink-0 truncate text-sm">{template.name}</span>
                <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">{template.tagline}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
