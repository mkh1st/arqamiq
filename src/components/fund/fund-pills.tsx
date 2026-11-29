'use client';

import { useTranslations } from 'next-intl';
import { LocalizedFundPills, LocalizedModeToggle, type FundPillsProps, type ModeToggleProps } from './fund-pills-controls';

export type { EntryMode, FundPillItem, FundPillsProps, ModeToggleProps } from './fund-pills-controls';

export function FundPills(props: FundPillsProps) {
  const t = useTranslations('ui');
  return <LocalizedFundPills {...props} fundLabel={t('fundLabel')} restrictedLabel={t('restricted')} />;
}

export function ModeToggle(props: ModeToggleProps) {
  const t = useTranslations('ui');
  return <LocalizedModeToggle {...props} modeLabel={t('modeLabel')} moneyLabel={t('modes.money')} goodsLabel={t('modes.goods')} />;
}
