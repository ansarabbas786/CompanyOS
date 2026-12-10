'use client';

import { modelRefToKey, type Bot } from '@kortix/sdk';
import { flattenModels, modelKeyToWire, modelProviderMode, useRuntimeProviders, useUpdateBot } from '@kortix/sdk/react';
import { useMemo, type KeyboardEvent } from 'react';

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

/**
 * The next radio of a group for an arrow key (wrapping, RTL-aware), or null
 * for any other key: Left/Up go back, Right/Down go on, Home and End jump.
 */
export function radioStep(key: string, index: number, count: number, rtl = false): number | null {
  if (count === 0) return null;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  const back = key === 'ArrowUp' || key === (rtl ? 'ArrowRight' : 'ArrowLeft');
  const on = key === 'ArrowDown' || key === (rtl ? 'ArrowLeft' : 'ArrowRight');
  if (!back && !on) return null;
  return (index + (on ? 1 : -1) + count) % count;
}

/**
 * None, then the six accents, as one radio group: one tab stop (the checked
 * swatch), and the arrow keys move to the next swatch and pick it, as a radio
 * group does. A custom hex is the checked radio until another one is picked.
 */
function BotColorSwatches({ value, onChange }: { value: string | null; onChange: (next: string | null) => void }) {
  const t = useTranslations('bots.modal');
  const current = value?.toLowerCase() ?? null;
  const named = BOT_COLORS.some((color) => color.hex === current);
  const options: { value: string | null; label: string; className: string }[] = [
    { value: null, label: t('colorNone'), className: 'bg-muted-foreground' },
    ...BOT_COLORS.map((color) => ({ value: color.hex, label: t(`colors.${color.name}`), className: color.token })),
  ];
  const pick = (next: string | null) => {
    if (next !== current) onChange(next);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const radios = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="radio"]')];
    const index = radios.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
    const next = radioStep(event.key, index, radios.length, rtl);
    if (next === null) return;
    event.preventDefault();
    radios[next]?.focus();
    radios[next]?.click();
  };
  return (
    <div role="radiogroup" aria-label={t('color')} className="flex items-center gap-1.5" onKeyDown={onKeyDown}>
      {options.map((option) => {
        const checked = option.value === current;
        return (
          <button
            key={option.value ?? 'none'}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={option.label}
            tabIndex={checked ? 0 : -1}
            onClick={() => pick(option.value)}
            className={cn(SWATCH, option.className, checked && SELECTED)}
          />
        );
      })}
      {/* A hex set elsewhere (the agent page's picker) shows as its own checked swatch, so the row never hides it. */}
      {current && !named ? (
        <button
          type="button"
          role="radio"
          aria-checked
          aria-label={t('colorCustom')}
          tabIndex={0}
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
              className="text-foreground decoration-border hover:decoration-foreground focus-visible:ring-ring duration-fast rounded-sm underline underline-offset-4 transition-colors outline-none focus-visible:ring-2"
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
