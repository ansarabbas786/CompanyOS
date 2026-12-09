'use client';

import { modelRefToKey, type Bot } from '@kortix/sdk';
import { flattenModels, modelKeyToWire, modelProviderMode, useRuntimeProviders, useUpdateBot } from '@kortix/sdk/react';
import { useMemo } from 'react';

import { useTranslations } from '../../i18n';
import { cn } from '../../lib/utils';
import { errorToast } from '../../primitives/toast';
import { ModelSelector } from '../../session/models/model-selector';
import { BOT_SETTINGS_CARD, BotSettingsRow } from './bot-settings-section';
import { AGENT_COLORS } from '../../customize/agents/agent-overview';

/**
 * The agent colors a Bot may take: the same six the agent page's Color row
 * offers (`AGENT_COLORS`), in the same order, named for the `bots` catalog.
 */
export const BOT_COLORS = AGENT_COLORS.map((color) => ({
  ...color,
  name: color.name.replace(/^color/, '').toLowerCase(),
}));

const SWATCH = cn(
  'size-5 shrink-0 cursor-pointer rounded-sm',
  'ring-offset-background transition-[scale,box-shadow] duration-fast active:scale-[0.96]',
  'focus-visible:ring-ring/50 focus-visible:ring-2 focus-visible:outline-none disabled:cursor-default',
);
const SELECTED = 'ring-foreground ring-[1.5px] ring-offset-2';

/**
 * Color and Model, one card in the General pane. Each saves at once through
 * `useUpdateBot` (the agent's `color` and model pin in kortix.yaml): the new
 * value shows before the server answers, and a refusal puts the old one back.
 */
export function BotGeneralRows({ projectId, bot }: { projectId: string; bot: Bot }) {
  const t = useTranslations('bots.modal');
  const update = useUpdateBot(projectId);
  const save = (input: { color?: string | null; model?: string | null }) =>
    update.mutate({ botId: bot.bot_id, input }, { onError: () => errorToast(t('saveFailed')) });

  return (
    <div className={BOT_SETTINGS_CARD}>
      <BotSettingsRow label={t('color')} description={t('colorHint')}>
        <BotColorSwatches value={bot.color ?? null} onChange={(color) => save({ color })} />
      </BotSettingsRow>
      <BotModelRow model={bot.model ?? null} onChange={(model) => save({ model })} />
    </div>
  );
}

/** None, then the six accents, as one radio group. */
function BotColorSwatches({ value, onChange }: { value: string | null; onChange: (next: string | null) => void }) {
  const t = useTranslations('bots.modal');
  const current = value?.toLowerCase() ?? null;
  const named = BOT_COLORS.some((color) => color.hex === current);
  return (
    <div role="radiogroup" aria-label={t('color')} className="flex items-center gap-1.5">
      <button
        type="button"
        role="radio"
        aria-checked={!current}
        aria-label={t('colorNone')}
        onClick={() => current && onChange(null)}
        className={cn(SWATCH, 'bg-muted-foreground', !current && SELECTED)}
      />
      {BOT_COLORS.map((color) => (
        <button
          key={color.hex}
          type="button"
          role="radio"
          aria-checked={current === color.hex}
          aria-label={t(`colors.${color.name}`)}
          onClick={() => current !== color.hex && onChange(color.hex)}
          className={cn(SWATCH, color.token, current === color.hex && SELECTED)}
        />
      ))}
      {/* A hex set elsewhere (the agent page's picker) shows as its own checked swatch, so the row never hides it. */}
      {current && !named ? (
        <span
          role="radio"
          aria-checked
          aria-label={t('colorCustom')}
          style={{ backgroundColor: current }}
          className={cn(SWATCH, 'cursor-default', SELECTED)}
        />
      ) : null}
    </div>
  );
}

/**
 * The model the Bot runs on: the agent's model pin, or the workspace default.
 * The picker is the agent page's (`ModelSelector`); "Use default" clears the pin.
 */
function BotModelRow({ model, onChange }: { model: string | null; onChange: (next: string | null) => void }) {
  const t = useTranslations('bots.modal');
  const { data: providers } = useRuntimeProviders();
  const models = useMemo(() => flattenModels(providers, { providerMode: modelProviderMode(providers) }), [providers]);
  const pinned = model ? modelRefToKey(model) : null;
  return (
    <BotSettingsRow
      label={t('model')}
      description={
        pinned ? (
          <>
            {t('modelPinned')} ·{' '}
            <button
              type="button"
              onClick={() => onChange(null)}
              className="text-foreground decoration-border hover:decoration-foreground duration-fast underline underline-offset-4 transition-colors"
            >
              {t('modelUseDefault')}
            </button>
          </>
        ) : (
          t('modelDefaultHint')
        )
      }
    >
      <ModelSelector
        models={models}
        providers={providers}
        selectedModel={pinned}
        unsetLabel={t('modelDefault')}
        triggerVariant="secondary"
        onSelect={(next) => {
          const wire = next ? modelKeyToWire(next) : null;
          if (wire !== model) onChange(wire);
        }}
      />
    </BotSettingsRow>
  );
}
