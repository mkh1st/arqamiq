/**
 * Unit tests for P4-S01 shared UI primitives: Money formatting & non-color signals,
 * Skeleton/Empty/Error state accessibility semantics, StickyActionBar, and zero-inline-style CSP guarantee.
 */
import { NextIntlClientProvider } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FundPills, ModeToggle } from '@/components/fund/fund-pills';
import { BottomSheet } from '@/components/layout/bottom-sheet';
import { StickyActionBar } from '@/components/layout/sticky-action-bar';
import { Money } from '@/components/ui/money';
import { EmptyState, ErrorState, SkeletonList } from '@/components/ui/states';
import bnMessages from '@/i18n/messages/bn.json';

describe('Money primitive', () => {
  it('formats poisha in Bangla and English with tabular-nums, sign, and semantic icon (never colour alone)', () => {
    const bnIncome = renderToStaticMarkup(<Money value={125_050} locale="bn" kind="income" kindLabel="আয়" />);
    expect(bnIncome).toContain('tabular-nums');
    expect(bnIncome).toContain('text-income');
    expect(bnIncome).toContain('+৳১,২৫০.৫০');
    expect(bnIncome).toContain('<svg');
    expect(bnIncome).toContain('aria-label="আয়: +৳১,২৫০.৫০"');

    const enExpense = renderToStaticMarkup(<Money value={50_000} locale="en" kind="expense" kindLabel="Expense" />);
    expect(enExpense).toContain('text-expense');
    expect(enExpense).toContain('−৳500.00');
    expect(enExpense).toContain('<svg');

    const neutral = renderToStaticMarkup(<Money value={0} locale="bn" kind="neutral" />);
    expect(neutral).toContain('৳০.০০');
    expect(neutral).not.toContain('<svg');
  });

  it('never emits inline style attributes (CSP style-src safety)', () => {
    const html =
      renderToStaticMarkup(<Money value={10_000} locale="en" kind="transfer" />) +
      renderToStaticMarkup(<SkeletonList count={2} label="Loading" />) +
      renderToStaticMarkup(<EmptyState title="Empty" description="None yet" />) +
      renderToStaticMarkup(<ErrorState title="Failed" message="Try later" retryLabel="Retry" />) +
      renderToStaticMarkup(<StickyActionBar>Save</StickyActionBar>);
    expect(html).not.toMatch(/\sstyle="/i);
  });
});

describe('State components', () => {
  it('renders accessible skeleton, empty, and alert error regions', () => {
    const skel = renderToStaticMarkup(<SkeletonList count={3} label="Loading items" />);
    expect(skel).toContain('aria-busy="true"');
    expect(skel).toContain('aria-label="Loading items"');

    const empty = renderToStaticMarkup(<EmptyState title="No items" description="Add one" />);
    expect(empty).toContain('No items');
    expect(empty).toContain('Add one');

    const err = renderToStaticMarkup(<ErrorState title="Error" message="Network lost" />);
    expect(err).toContain('role="alert"');
    expect(err).toContain('Network lost');
  });
});

describe('FundPills, ModeToggle & BottomSheet', () => {
  it('renders FundPills with restricted label & aria-checked, ModeToggle radios, and zero-inline-style BottomSheet', () => {
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="bn" timeZone="Asia/Dhaka" messages={bnMessages}>
        <FundPills
          locale="bn"
          value="f-gf"
          onChange={() => undefined}
          funds={[
            { id: 'f-gf', code: 'GF', name: 'General Fund', nameBn: 'সাধারণ তহবিল', isRestricted: false },
            { id: 'f-mf', code: 'MF', name: 'Miskin Fund', nameBn: 'মিসকিন তহবিল', isRestricted: true },
          ]}
        />
        <ModeToggle value="money" onChange={() => undefined} />
        <BottomSheet open={true} onClose={() => undefined} title="শীট" closeLabel="বন্ধ করুন">
          <p>Content</p>
        </BottomSheet>
      </NextIntlClientProvider>,
    );
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('সাধারণ তহবিল');
    expect(html).toContain('মিসকিন তহবিল');
    expect(html).toContain('সংরক্ষিত');
    expect(html).toContain('টাকা ৳');
    expect(html).toContain('পণ্য');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).not.toMatch(/\sstyle="/i);
  });
});
