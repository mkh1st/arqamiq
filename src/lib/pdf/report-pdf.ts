import { loadPdfImage } from './pdf-image';
import type { Content, TableCell, TDocumentDefinitions } from 'pdfmake/interfaces';
import { displayName } from '@/lib/display-name';
import { formatQuantity } from '@/lib/goods';
import { formatTaka, type Locale } from '@/lib/money';
import {
  buildExportFilename,
  getReportExportDict,
  resolveFundFilterLabel,
  resolveReportTitle,
} from '@/lib/reports/export-labels';
import type { ProfitAndLossReportDto, PositionSummaryReportDto } from '@/server/reports/pnl';
import type {
  CashBookReportDto,
  CollectorReportDto,
  FundSummaryReportDto,
  GoodsRegisterReportDto,
  HeadSummaryReportDto,
  HeadSummaryRowDto,
  PledgeMatrixReportDto,
  ReportsWorkspaceDto,
  TransferRegisterReportDto,
} from '@/server/reports/reports';
import { triggerBlobDownload } from './receipt-pdf';

const LANDSCAPE_REPORTS = new Set(['fund', 'cashbook', 'pledge', 'goods', 'transfer', 'position']);

function fmtNum(n: number, locale: Locale): string {
  return locale === 'en' ? new Intl.NumberFormat('en-IN').format(n) : new Intl.NumberFormat('bn-BD').format(n);
}

function headerCell(text: string, align: 'left' | 'right' | 'center' = 'left'): TableCell {
  return {
    text,
    bold: true,
    fontSize: 8.5,
    color: '#0f172a',
    fillColor: '#f1f5f9',
    alignment: align,
  };
}

function totalCell(text: string, align: 'left' | 'right' | 'center' = 'left'): TableCell {
  return {
    text,
    bold: true,
    fontSize: 8.5,
    color: '#0f172a',
    fillColor: '#ecfdf5',
    alignment: align,
  };
}

function buildSummaryStrip(items: { label: string; value: string }[]): Content {
  return {
    table: {
      widths: items.map(() => '*'),
      body: [
        items.map((item) => ({
          stack: [
            { text: item.label, fontSize: 7.5, color: '#475569' },
            { text: item.value, fontSize: 10, bold: true, color: '#0f172a', margin: [0, 2, 0, 0] },
          ],
          fillColor: '#f8fafc',
        })),
      ],
    },
    layout: 'lightHorizontalLines',
    margin: [0, 0, 0, 10],
  };
}

function buildFundContent(
  report: FundSummaryReportDto,
  locale: Locale,
  dict: ReturnType<typeof getReportExportDict>,
): Content[] {
  const money = (v: number) => formatTaka(v, locale);
  if (report.funds.length === 0) {
    return [{ text: dict.meta.noData, fontSize: 10, color: '#64748b', margin: [0, 10, 0, 0] }];
  }

  const body: TableCell[][] = [
    [
      headerCell(dict.fund.code),
      headerCell(dict.fund.fund),
      headerCell(dict.fund.liquid, 'right'),
      headerCell(dict.fund.inventory, 'right'),
      headerCell(dict.fund.payable, 'right'),
      headerCell(dict.fund.receivable, 'right'),
      headerCell(dict.fund.netBalance, 'right'),
      headerCell(dict.fund.rangeIncome, 'right'),
      headerCell(dict.fund.rangeExpense, 'right'),
      headerCell(dict.fund.transfersIn, 'right'),
      headerCell(dict.fund.transfersOut, 'right'),
      headerCell(dict.fund.netChange, 'right'),
    ],
    ...report.funds.map((f): TableCell[] => [
      { text: f.code, fontSize: 8 },
      { text: displayName({ name: f.name, nameBn: f.nameBn }, locale), fontSize: 8 },
      { text: money(f.liquid), fontSize: 8, alignment: 'right' },
      { text: money(f.inventory), fontSize: 8, alignment: 'right' },
      { text: money(f.payable), fontSize: 8, alignment: 'right' },
      { text: money(f.receivable), fontSize: 8, alignment: 'right' },
      { text: money(f.netBalance), fontSize: 8, bold: true, alignment: 'right' },
      { text: money(f.rangeIncome), fontSize: 8, alignment: 'right' },
      { text: money(f.rangeExpense), fontSize: 8, alignment: 'right' },
      { text: money(f.transfersIn), fontSize: 8, alignment: 'right' },
      { text: money(f.transfersOut), fontSize: 8, alignment: 'right' },
      { text: money(f.netRangeChange), fontSize: 8, alignment: 'right' },
    ]),
    [
      totalCell(dict.meta.total),
      totalCell(''),
      totalCell(money(report.totals.liquid), 'right'),
      totalCell(money(report.totals.inventory), 'right'),
      totalCell(money(report.totals.payable), 'right'),
      totalCell(money(report.totals.receivable), 'right'),
      totalCell(money(report.totals.netBalance), 'right'),
      totalCell(money(report.totals.rangeIncome), 'right'),
      totalCell(money(report.totals.rangeExpense), 'right'),
      totalCell(money(report.totals.transfersIn), 'right'),
      totalCell(money(report.totals.transfersOut), 'right'),
      totalCell(money(report.totals.netRangeChange), 'right'),
    ],
  ];

  return [
    buildSummaryStrip([
      { label: dict.fund.netBalance, value: money(report.totals.netBalance) },
      { label: dict.fund.liquid, value: money(report.totals.liquid) },
      { label: dict.fund.rangeIncome, value: money(report.totals.rangeIncome) },
      { label: dict.fund.rangeExpense, value: money(report.totals.rangeExpense) },
    ]),
    {
      table: {
        headerRows: 1,
        widths: ['auto', '*', 'auto', 'auto', 'auto', 'auto', 'auto', 'auto', 'auto', 'auto', 'auto', 'auto'],
        body,
      },
      layout: 'lightHorizontalLines',
    },
    { text: dict.fund.transfersExcludedNote, fontSize: 8, color: '#475569', margin: [0, 8, 0, 0] },
  ];
}

function buildHeadSectionTable(
  title: string,
  rows: HeadSummaryRowDto[],
  totalAmount: number,
  locale: Locale,
  dict: ReturnType<typeof getReportExportDict>,
): Content[] {
  const money = (v: number) => formatTaka(v, locale);
  const body: TableCell[][] = [
    [
      headerCell(dict.head.code),
      headerCell(dict.head.head),
      headerCell(dict.head.entries, 'right'),
      headerCell(dict.head.amount, 'right'),
    ],
  ];

  for (const h of rows) {
    body.push([
      { text: h.code, fontSize: 8.5, bold: true },
      { text: displayName({ name: h.name, nameBn: h.nameBn }, locale), fontSize: 8.5, bold: true },
      { text: fmtNum(h.entryCount, locale), fontSize: 8.5, alignment: 'right' },
      { text: money(h.totalAmount), fontSize: 8.5, bold: true, alignment: 'right' },
    ]);
    for (const sub of h.subtypes) {
      const subLabel = sub.name
        ? displayName({ name: sub.name, nameBn: sub.nameBn }, locale)
        : dict.head.unclassified;
      body.push([
        { text: '', fontSize: 8 },
        { text: `  • ${subLabel}`, fontSize: 8, color: '#475569' },
        { text: fmtNum(sub.entryCount, locale), fontSize: 8, color: '#475569', alignment: 'right' },
        { text: money(sub.amount), fontSize: 8, color: '#475569', alignment: 'right' },
      ]);
    }
  }

  body.push([
    totalCell(dict.meta.total),
    totalCell(''),
    totalCell(''),
    totalCell(money(totalAmount), 'right'),
  ]);

  return [
    { text: title, fontSize: 10.5, bold: true, color: '#134e35', margin: [0, 8, 0, 4] },
    {
      table: {
        headerRows: 1,
        widths: ['auto', '*', 'auto', 'auto'],
        body,
      },
      layout: 'lightHorizontalLines',
    },
  ];
}

function buildHeadContent(
  report: HeadSummaryReportDto,
  locale: Locale,
  dict: ReturnType<typeof getReportExportDict>,
): Content[] {
  const money = (v: number) => formatTaka(v, locale);
  const content: Content[] = [
    buildSummaryStrip([
      { label: dict.head.totalIncome, value: money(report.totalIncome) },
      { label: dict.head.totalExpense, value: money(report.totalExpense) },
      { label: dict.head.netSurplus, value: money(report.netSurplus) },
    ]),
  ];

  if (report.incomeHeads.length > 0) {
    content.push(...buildHeadSectionTable(dict.head.incomeSection, report.incomeHeads, report.totalIncome, locale, dict));
  }
  if (report.expenseHeads.length > 0) {
    content.push(...buildHeadSectionTable(dict.head.expenseSection, report.expenseHeads, report.totalExpense, locale, dict));
  }
  if (report.incomeHeads.length === 0 && report.expenseHeads.length === 0) {
    content.push({ text: dict.meta.noData, fontSize: 10, color: '#64748b', margin: [0, 10, 0, 0] });
  }
  content.push({ text: dict.head.reconciledNote, fontSize: 8, color: '#475569', margin: [0, 8, 0, 0] });
  return content;
}

function buildCashBookContent(
  report: CashBookReportDto,
  locale: Locale,
  dict: ReturnType<typeof getReportExportDict>,
): Content[] {
  const money = (v: number) => formatTaka(v, locale);
  const content: Content[] = [
    buildSummaryStrip([
      { label: dict.cashbook.totalIncome, value: money(report.summary.totalIncome) },
      { label: dict.cashbook.totalExpense, value: money(report.summary.totalExpense) },
      { label: dict.cashbook.netSurplus, value: money(report.summary.netSurplus) },
      { label: dict.cashbook.liquidIn, value: money(report.summary.liquidInflow) },
      { label: dict.cashbook.liquidOut, value: money(report.summary.liquidOutflow) },
    ]),
  ];

  if (report.entries.length === 0) {
    content.push({ text: dict.meta.noData, fontSize: 10, color: '#64748b' });
    return content;
  }

  const body: TableCell[][] = [
    [
      headerCell(dict.cashbook.date),
      headerCell(dict.cashbook.type),
      headerCell(dict.cashbook.details),
      headerCell(dict.cashbook.fund),
      headerCell(dict.cashbook.method),
      headerCell(dict.cashbook.receiptNo),
      headerCell(dict.cashbook.amount, 'right'),
    ],
    ...report.entries.map((e): TableCell[] => {
      const head = e.headName ? displayName({ name: e.headName, nameBn: e.headNameBn }, locale) : '';
      const sub = e.subtypeName ? displayName({ name: e.subtypeName, nameBn: e.subtypeNameBn }, locale) : '';
      const detailParts = [
        head && sub ? `${head} · ${sub}` : head || e.goodsDescription || e.memo || '',
        e.goodsDescription && head ? e.goodsDescription : '',
        e.goodsQuantityMilli !== null && e.goodsUnitName
          ? `${formatQuantity(e.goodsQuantityMilli, locale)} ${displayName({ name: e.goodsUnitName, nameBn: e.goodsUnitNameBn }, locale)}`
          : '',
        e.isReversed ? `[${dict.cashbook.reversedBadge}]` : '',
      ].filter(Boolean);

      const fundLabel = e.fundName ? displayName({ name: e.fundName, nameBn: e.fundNameBn }, locale) : '—';
      const toFund = e.toFundName ? displayName({ name: e.toFundName, nameBn: e.toFundNameBn }, locale) : '';
      const methodParts = [
        e.paymentMethodLabel ?? '',
        e.donorName ?? e.payerName ?? '',
        e.creatorName ? `(${e.creatorName})` : '',
      ].filter(Boolean);

      const amountDisplay = e.isUnvaluedMemo
        ? dict.cashbook.unvaluedMemoBadge
        : money(e.amount);

      return [
        { text: e.entryDate, fontSize: 8 },
        { text: dict.cashbook.types[e.type] ?? e.type, fontSize: 8 },
        { text: detailParts.join(' · ') || '—', fontSize: 8 },
        { text: toFund ? `${fundLabel} → ${toFund}` : fundLabel, fontSize: 8 },
        { text: methodParts.join(' · ') || '—', fontSize: 8 },
        { text: e.receiptNo ?? '—', fontSize: 8 },
        { text: amountDisplay, fontSize: 8, bold: !e.isUnvaluedMemo, alignment: 'right' },
      ];
    }),
  ];

  content.push({
    table: {
      headerRows: 1,
      widths: ['auto', 'auto', '*', 'auto', 'auto', 'auto', 'auto'],
      body,
    },
    layout: 'lightHorizontalLines',
  });

  if (report.summary.hiddenPairsCount > 0) {
    content.push({
      text: `${dict.meta.hiddenPairs}: ${fmtNum(report.summary.hiddenPairsCount, locale)}`,
      fontSize: 8,
      color: '#475569',
      margin: [0, 8, 0, 0],
    });
  }

  return content;
}

function buildCollectorContent(
  report: CollectorReportDto,
  locale: Locale,
  dict: ReturnType<typeof getReportExportDict>,
): Content[] {
  const money = (v: number) => formatTaka(v, locale);
  const content: Content[] = [
    buildSummaryStrip([
      { label: dict.collector.totalCollected, value: money(report.totals.totalAmount) },
      { label: dict.collector.cashIncome, value: money(report.totals.cashIncomeAmount) },
      { label: dict.collector.valuedGoods, value: money(report.totals.valuedGoodsAmount) },
      { label: dict.collector.unvaluedMemos, value: fmtNum(report.totals.unvaluedGoodsCount, locale) },
    ]),
  ];

  if (report.collectors.length === 0) {
    content.push({ text: dict.meta.noData, fontSize: 10, color: '#64748b' });
    return content;
  }

  const body: TableCell[][] = [
    [
      headerCell(dict.collector.collector),
      headerCell(dict.collector.role),
      headerCell(dict.collector.entries, 'right'),
      headerCell(dict.collector.cashIncome, 'right'),
      headerCell(dict.collector.valuedGoods, 'right'),
      headerCell(dict.collector.unvaluedMemos, 'right'),
      headerCell(dict.collector.totalCollected, 'right'),
      headerCell(dict.collector.methodBreakdown),
    ],
    ...report.collectors.map((c): TableCell[] => {
      const breakdown = c.byPaymentMethod
        .map((m) => `${m.paymentMethodType === 'goods' ? dict.collector.goodsMethodLabel : m.label}: ${money(m.amount)}`)
        .join(', ');
      return [
        { text: c.name, fontSize: 8, bold: true },
        { text: dict.collector.roles[c.role] ?? c.role, fontSize: 8 },
        { text: fmtNum(c.entryCount, locale), fontSize: 8, alignment: 'right' },
        { text: money(c.cashIncomeAmount), fontSize: 8, alignment: 'right' },
        { text: money(c.valuedGoodsAmount), fontSize: 8, alignment: 'right' },
        { text: fmtNum(c.unvaluedGoodsCount, locale), fontSize: 8, alignment: 'right' },
        { text: money(c.totalAmount), fontSize: 8, bold: true, alignment: 'right' },
        { text: breakdown || '—', fontSize: 7.5, color: '#475569' },
      ];
    }),
    [
      totalCell(dict.meta.total),
      totalCell(''),
      totalCell(fmtNum(report.totals.entryCount, locale), 'right'),
      totalCell(money(report.totals.cashIncomeAmount), 'right'),
      totalCell(money(report.totals.valuedGoodsAmount), 'right'),
      totalCell(fmtNum(report.totals.unvaluedGoodsCount, locale), 'right'),
      totalCell(money(report.totals.totalAmount), 'right'),
      totalCell(''),
    ],
  ];

  content.push({
    table: {
      headerRows: 1,
      widths: ['auto', 'auto', 'auto', 'auto', 'auto', 'auto', 'auto', '*'],
      body,
    },
    layout: 'lightHorizontalLines',
  });
  return content;
}

function buildPledgeContent(
  report: PledgeMatrixReportDto,
  locale: Locale,
  dict: ReturnType<typeof getReportExportDict>,
): Content[] {
  const money = (v: number) => formatTaka(v, locale);
  const content: Content[] = [
    buildSummaryStrip([
      { label: dict.pledge.totalPledges, value: fmtNum(report.summary.totalPledges, locale) },
      { label: dict.pledge.totalDue, value: money(report.summary.totalDue) },
      { label: dict.pledge.totalPaid, value: money(report.summary.totalPaid) },
      { label: dict.pledge.totalArrears, value: money(report.summary.totalArrears) },
    ]),
  ];

  if (report.pledges.length === 0) {
    content.push({ text: dict.meta.noData, fontSize: 10, color: '#64748b' });
    return content;
  }

  const symbolFor = (s: string) => {
    switch (s) {
      case 'paid':
        return '✓';
      case 'partial':
        return '◐';
      case 'unpaid':
        return '✗';
      default:
        return '—';
    }
  };

  const body: TableCell[][] = [
    [
      headerCell(dict.pledge.donor),
      headerCell(dict.pledge.fund),
      headerCell(dict.pledge.pledgeAmount, 'right'),
      ...report.monthLabels.map((m) => headerCell(m.shortLabel, 'center')),
      headerCell(dict.pledge.yearDue, 'right'),
      headerCell(dict.pledge.yearPaid, 'right'),
      headerCell(dict.pledge.yearArrears, 'right'),
    ],
    ...report.pledges.map((p): TableCell[] => [
      {
        text: `${p.donorCode} · ${displayName({ name: p.donorName, nameBn: p.donorNameBn }, locale)}`,
        fontSize: 7.5,
      },
      { text: displayName({ name: p.fundName, nameBn: p.fundNameBn }, locale), fontSize: 7.5 },
      { text: money(p.amount), fontSize: 7.5, alignment: 'right' },
      ...p.cells.map((c): TableCell => ({
        text: symbolFor(c.status),
        fontSize: 8,
        alignment: 'center',
        color:
          c.status === 'paid'
            ? '#166534'
            : c.status === 'partial'
              ? '#92400e'
              : c.status === 'unpaid'
                ? '#be123c'
                : '#64748b',
      })),
      { text: money(p.yearDueAmount), fontSize: 7.5, alignment: 'right' },
      { text: money(p.yearPaidAmount), fontSize: 7.5, alignment: 'right' },
      { text: money(p.yearArrearsAmount), fontSize: 7.5, bold: p.yearArrearsAmount > 0, alignment: 'right' },
    ]),
  ];

  content.push({
    table: {
      headerRows: 1,
      widths: ['*', 'auto', 'auto', ...report.monthLabels.map(() => 'auto' as const), 'auto', 'auto', 'auto'],
      body,
    },
    layout: 'lightHorizontalLines',
  });
  return content;
}

function buildGoodsContent(
  report: GoodsRegisterReportDto,
  locale: Locale,
  dict: ReturnType<typeof getReportExportDict>,
): Content[] {
  const money = (v: number) => formatTaka(v, locale);
  const content: Content[] = [
    buildSummaryStrip([
      { label: dict.goods.totalItems, value: fmtNum(report.summary.totalItemsCount, locale) },
      { label: dict.goods.estimatedValue, value: money(report.summary.totalEstimatedValue) },
      { label: dict.goods.remainingBookValue, value: money(report.summary.totalRemainingBookValue) },
      { label: dict.goods.saleProceeds, value: money(report.summary.totalSaleProceeds) },
    ]),
  ];

  if (report.items.length === 0) {
    content.push({ text: dict.meta.noData, fontSize: 10, color: '#64748b' });
    return content;
  }

  const body: TableCell[][] = [
    [
      headerCell(dict.goods.receiptDate),
      headerCell(dict.goods.receiptNo),
      headerCell(dict.goods.description),
      headerCell(dict.goods.fund),
      headerCell(dict.goods.donor),
      headerCell(dict.goods.initialQty, 'right'),
      headerCell(dict.goods.remainingQty, 'right'),
      headerCell(dict.goods.estimatedValue, 'right'),
      headerCell(dict.goods.remainingBookValue, 'right'),
      headerCell(dict.goods.status),
    ],
    ...report.items.map((item): TableCell[] => {
      const unitLabel = displayName({ name: item.unitName, nameBn: item.unitNameBn }, locale);
      const donorDisplay = item.donorName
        ? displayName({ name: item.donorName, nameBn: item.donorNameBn }, locale)
        : (item.payerName ?? '—');
      return [
        { text: item.receiptDate, fontSize: 8 },
        { text: item.receiptNo ?? '—', fontSize: 8 },
        { text: item.description, fontSize: 8 },
        { text: displayName({ name: item.fundName, nameBn: item.fundNameBn }, locale), fontSize: 8 },
        { text: donorDisplay, fontSize: 8 },
        { text: `${formatQuantity(item.quantityMilli, locale)} ${unitLabel}`, fontSize: 8, alignment: 'right' },
        { text: `${formatQuantity(item.remainingMilli, locale)} ${unitLabel}`, fontSize: 8, alignment: 'right' },
        {
          text: item.isValued && item.estimatedValue !== null ? money(item.estimatedValue) : dict.goods.unvaluedBadge,
          fontSize: 8,
          alignment: 'right',
        },
        {
          text: item.isValued ? money(item.remainingBookValue) : '—',
          fontSize: 8,
          alignment: 'right',
        },
        {
          text: `${dict.goods.statuses[item.status] ?? item.status}${item.isReversed ? ` (${dict.goods.reversedBadge})` : ''}`,
          fontSize: 8,
        },
      ];
    }),
  ];

  content.push({
    table: {
      headerRows: 1,
      widths: ['auto', 'auto', '*', 'auto', 'auto', 'auto', 'auto', 'auto', 'auto', 'auto'],
      body,
    },
    layout: 'lightHorizontalLines',
  });
  return content;
}

function buildTransferContent(
  report: TransferRegisterReportDto,
  locale: Locale,
  dict: ReturnType<typeof getReportExportDict>,
): Content[] {
  const money = (v: number) => formatTaka(v, locale);
  const content: Content[] = [
    buildSummaryStrip([
      { label: dict.transfer.totalTransfers, value: fmtNum(report.summary.totalCount, locale) },
      { label: dict.transfer.postedAmount, value: money(report.summary.postedAmount) },
      { label: dict.transfer.pendingCount, value: fmtNum(report.summary.pendingCount, locale) },
      { label: dict.transfer.pendingAmount, value: money(report.summary.pendingAmount) },
    ]),
  ];

  if (report.transfers.length === 0) {
    content.push({ text: dict.meta.noData, fontSize: 10, color: '#64748b' });
    return content;
  }

  const body: TableCell[][] = [
    [
      headerCell(dict.transfer.date),
      headerCell(dict.transfer.fromFund),
      headerCell(dict.transfer.toFund),
      headerCell(dict.transfer.amount, 'right'),
      headerCell(dict.transfer.status),
      headerCell(dict.transfer.approvalMode),
      headerCell(dict.transfer.reason),
      headerCell(dict.transfer.requester),
    ],
    ...report.transfers.map((tr): TableCell[] => [
      { text: tr.transferDate, fontSize: 8 },
      {
        text: `${displayName({ name: tr.fromFundName, nameBn: tr.fromFundNameBn }, locale)} (${tr.fromAccountLabel})`,
        fontSize: 8,
      },
      {
        text: `${displayName({ name: tr.toFundName, nameBn: tr.toFundNameBn }, locale)} (${tr.toAccountLabel})`,
        fontSize: 8,
      },
      { text: money(tr.amount), fontSize: 8, bold: true, alignment: 'right' },
      { text: dict.transfer.statuses[tr.status] ?? tr.status, fontSize: 8 },
      { text: tr.approvalMode ? (dict.transfer.approvalModes[tr.approvalMode] ?? tr.approvalMode) : '—', fontSize: 8 },
      { text: tr.tamleekNote ? `${tr.reason} [${tr.tamleekNote}]` : tr.reason, fontSize: 8 },
      { text: tr.approverName ? `${tr.requesterName} / ${tr.approverName}` : tr.requesterName, fontSize: 8 },
    ]),
  ];

  content.push({
    table: {
      headerRows: 1,
      widths: ['auto', '*', '*', 'auto', 'auto', 'auto', '*', 'auto'],
      body,
    },
    layout: 'lightHorizontalLines',
  });
  return content;
}

function buildPnlContent(
  report: ProfitAndLossReportDto,
  locale: Locale,
  dict: ReturnType<typeof getReportExportDict>,
): Content[] {
  const money = (v: number) => formatTaka(v, locale);
  const content: Content[] = [
    buildSummaryStrip([
      { label: dict.pnl.totalIncome, value: money(report.totalIncome) },
      { label: dict.pnl.totalExpense, value: money(report.totalExpense) },
      { label: dict.pnl.netSurplusOrDeficit, value: money(report.netSurplusOrDeficit) },
    ]),
    { text: dict.pnl.excludedNote, fontSize: 8, italics: true, color: '#475569', margin: [0, 0, 0, 8] },
  ];

  const byFund = report.byFund ?? [];
  const incomeHeads = report.incomeHeads ?? [];
  const expenseHeads = report.expenseHeads ?? [];

  if (byFund.length > 0) {
    content.push(
      { text: dict.pnl.fundSection, fontSize: 10, bold: true, margin: [0, 4, 0, 4] },
      {
        table: {
          headerRows: 1,
          widths: ['auto', '*', 'auto', 'auto', 'auto'],
          body: [
            [
              headerCell(dict.pnl.code),
              headerCell(dict.pnl.fund),
              headerCell(dict.pnl.income, 'right'),
              headerCell(dict.pnl.expense, 'right'),
              headerCell(dict.pnl.net, 'right'),
            ],
            ...byFund.map((f): TableCell[] => [
              { text: f.code, fontSize: 8 },
              { text: displayName({ name: f.name, nameBn: f.nameBn }, locale), fontSize: 8 },
              { text: money(f.income), fontSize: 8, alignment: 'right' },
              { text: money(f.expense), fontSize: 8, alignment: 'right' },
              { text: money(f.netSurplusOrDeficit), fontSize: 8, bold: true, alignment: 'right' },
            ]),
          ],
        },
        layout: 'lightHorizontalLines',
        margin: [0, 0, 0, 10],
      },
    );
  }

  for (const [title, heads] of [
    [dict.pnl.incomeHeadsSection, incomeHeads],
    [dict.pnl.expenseHeadsSection, expenseHeads],
  ] as const) {
    if (heads.length === 0) continue;
    content.push(
      { text: title, fontSize: 10, bold: true, margin: [0, 4, 0, 4] },
      {
        table: {
          headerRows: 1,
          widths: ['auto', '*', 'auto', 'auto'],
          body: [
            [
              headerCell(dict.pnl.code),
              headerCell(dict.pnl.head),
              headerCell(dict.pnl.entries, 'right'),
              headerCell(dict.pnl.net, 'right'),
            ],
            ...heads.map((h): TableCell[] => [
              { text: h.code, fontSize: 8 },
              { text: displayName({ name: h.name, nameBn: h.nameBn }, locale), fontSize: 8 },
              { text: fmtNum(h.entryCount, locale), fontSize: 8, alignment: 'right' },
              { text: money(h.totalAmount), fontSize: 8, alignment: 'right' },
            ]),
          ],
        },
        layout: 'lightHorizontalLines',
        margin: [0, 0, 0, 10],
      },
    );
  }
  return content;
}

function buildPositionContent(
  report: PositionSummaryReportDto,
  locale: Locale,
  dict: ReturnType<typeof getReportExportDict>,
): Content[] {
  const money = (v: number) => formatTaka(v, locale);
  const content: Content[] = [
    buildSummaryStrip([
      { label: dict.position.liquidTotal, value: money(report.liquidTotal) },
      { label: dict.position.inventory, value: money(report.inventory) },
      { label: dict.position.receivable, value: money(report.receivable) },
      { label: dict.position.payable, value: money(report.payable) },
      { label: dict.position.netWorth, value: money(report.netWorth) },
    ]),
    {
      text: `${dict.position.cash}: ${money(report.cash)}   |   ${dict.position.bank}: ${money(report.bank)}   |   ${dict.position.mobile}: ${money(report.mobile)}   |   ${dict.position.trialBalance}: ${report.isBalanced ? dict.position.balancedYes : dict.position.balancedNo}`,
      fontSize: 8,
      color: '#475569',
      margin: [0, 0, 0, 8],
    },
  ];

  const posFunds = report.byFund ?? [];
  if (posFunds.length > 0) {
    content.push(
      { text: dict.position.fundSection, fontSize: 10, bold: true, margin: [0, 2, 0, 4] },
      {
        table: {
          headerRows: 1,
          widths: ['auto', '*', 'auto', 'auto', 'auto', 'auto', 'auto', 'auto', 'auto'],
          body: [
            [
              headerCell(dict.pnl.code),
              headerCell(dict.position.fund),
              headerCell(dict.position.cash, 'right'),
              headerCell(dict.position.bank, 'right'),
              headerCell(dict.position.mobile, 'right'),
              headerCell(dict.position.inventory, 'right'),
              headerCell(dict.position.receivable, 'right'),
              headerCell(dict.position.payable, 'right'),
              headerCell(dict.position.netWorth, 'right'),
            ],
            ...posFunds.map((f): TableCell[] => [
              { text: f.code, fontSize: 8 },
              { text: displayName({ name: f.name, nameBn: f.nameBn }, locale), fontSize: 8 },
              { text: money(f.cash), fontSize: 8, alignment: 'right' },
              { text: money(f.bank), fontSize: 8, alignment: 'right' },
              { text: money(f.mobile), fontSize: 8, alignment: 'right' },
              { text: money(f.inventory), fontSize: 8, alignment: 'right' },
              { text: money(f.receivable), fontSize: 8, alignment: 'right' },
              { text: money(f.payable), fontSize: 8, alignment: 'right' },
              { text: money(f.netWorth), fontSize: 8, bold: true, alignment: 'right' },
            ]),
          ],
        },
        layout: 'lightHorizontalLines',
      },
    );
  }
  return content;
}

function buildGenericFallbackContent(
  rawData: unknown,
  dict: ReturnType<typeof getReportExportDict>,
): Content[] {
  if (!rawData || typeof rawData !== 'object') {
    return [{ text: dict.meta.noData, fontSize: 10, color: '#64748b' }];
  }
  const entries = Object.entries(rawData as Record<string, unknown>);
  if (entries.length === 0) {
    return [{ text: dict.meta.noData, fontSize: 10, color: '#64748b' }];
  }
  const body: TableCell[][] = [
    [headerCell(dict.generic.key), headerCell(dict.generic.value)],
    ...entries.map(([k, v]): TableCell[] => [
      { text: k, fontSize: 8.5, bold: true },
      { text: typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? '—'), fontSize: 8.5 },
    ]),
  ];
  return [
    {
      table: { headerRows: 1, widths: ['auto', '*'], body },
      layout: 'lightHorizontalLines',
    },
  ];
}

/**
 * Pure `pdfmake` document definition builder for any `ReportsWorkspaceDto` payload.
 * Uses embedded `NotoSansBengali` so Bangla script renders without missing-glyph boxes.
 */
export function buildReportPdfDocDefinition(
  data: ReportsWorkspaceDto,
  opts: { locale: Locale; institutionName: string; logoImage?: string },
): TDocumentDefinitions {
  const { locale, institutionName } = opts;
  const dict = getReportExportDict(locale);
  const kind = data.payload.kind;
  const title = resolveReportTitle(kind, locale);
  const fundLabel = resolveFundFilterLabel(data, locale);
  const rangeLabel =
    kind === 'pledge'
      ? `${dict.meta.year}: ${fmtNum(data.filters.year, locale)}`
      : `${dict.meta.dateRange}: ${data.filters.dateFrom} — ${data.filters.dateTo}`;

  let bodyContent: Content[];
  switch (data.payload.kind) {
    case 'fund':
      bodyContent = buildFundContent(data.payload.data, locale, dict);
      break;
    case 'head':
      bodyContent = buildHeadContent(data.payload.data, locale, dict);
      break;
    case 'cashbook':
      bodyContent = buildCashBookContent(data.payload.data, locale, dict);
      break;
    case 'collector':
      bodyContent = buildCollectorContent(data.payload.data, locale, dict);
      break;
    case 'pledge':
      bodyContent = buildPledgeContent(data.payload.data, locale, dict);
      break;
    case 'goods':
      bodyContent = buildGoodsContent(data.payload.data, locale, dict);
      break;
    case 'transfer':
      bodyContent = buildTransferContent(data.payload.data, locale, dict);
      break;
    case 'pnl':
      bodyContent = buildPnlContent(data.payload.data, locale, dict);
      break;
    case 'position':
      bodyContent = buildPositionContent(data.payload.data, locale, dict);
      break;
    default:
      bodyContent = buildGenericFallbackContent((data.payload as { data?: unknown }).data, dict);
      break;
  }

  return {
    pageSize: 'A4',
    pageOrientation: LANDSCAPE_REPORTS.has(kind) ? 'landscape' : 'portrait',
    pageMargins: [24, 24, 24, 28],
    defaultStyle: { font: 'NotoSansBengali', fontSize: 9 },
    content: [
      ...(opts.logoImage ? [{ image: opts.logoImage, fit: [46, 46] as [number, number], margin: [0, 0, 0, 6] as [number, number, number, number] }] : []),
      { text: institutionName, fontSize: 14, bold: true, color: '#134e35', margin: [0, 0, 0, 2] },
      { text: title, fontSize: 11, bold: true, color: '#0f172a', margin: [0, 0, 0, 4] },
      {
        text: `${rangeLabel}   |   ${dict.meta.fundFilter}: ${fundLabel}   |   ${dict.meta.hideReversed}: ${
          data.filters.hideReversed ? dict.meta.yes : dict.meta.no
        }`,
        fontSize: 8.5,
        color: '#475569',
        margin: [0, 0, 0, 10],
      },
      ...bodyContent,
    ],
  };
}

let cachedFontBase64: Promise<string> | null = null;

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  }
  return btoa(chunks.join(''));
}

async function loadBengaliFontBase64(): Promise<string> {
  if (!cachedFontBase64) {
    cachedFontBase64 = fetch('/fonts/NotoSansBengali-Regular.ttf').then(async (res) => {
      if (!res.ok) throw new Error(`font fetch failed: ${res.status}`);
      return arrayBufferToBase64(await res.arrayBuffer());
    });
  }
  return cachedFontBase64;
}

/**
 * Lazy-loads `pdfmake` and embeds the subsetted Noto Sans Bengali font on click.
 * Never statically imported by any route/layout/component so JS bundle budgets stay < 150 KB gzip.
 */
export async function generateReportPdfBlob(
  data: ReportsWorkspaceDto,
  opts: { locale: Locale; institutionName: string; logoSrc?: string },
): Promise<Blob> {
  const [pdfMakeMod, fontBase64, logoImage] = await Promise.all([
    import('pdfmake/build/pdfmake'),
    loadBengaliFontBase64(),
    opts.logoSrc ? loadPdfImage(opts.logoSrc).catch(() => undefined) : undefined,
  ]);

  const pdfMake = (pdfMakeMod.default ?? pdfMakeMod) as typeof import('pdfmake');
  pdfMake.addVirtualFileSystem({ 'NotoSansBengali-Regular.ttf': fontBase64 });
  pdfMake.setFonts({
    NotoSansBengali: {
      normal: 'NotoSansBengali-Regular.ttf',
      bold: 'NotoSansBengali-Regular.ttf',
      italics: 'NotoSansBengali-Regular.ttf',
      bolditalics: 'NotoSansBengali-Regular.ttf',
    },
  });

  const def = buildReportPdfDocDefinition(data, { ...opts, logoImage });
  return pdfMake.createPdf(def).getBlob();
}

/** Generates the report PDF and triggers a browser file download. */
export async function downloadReportPdf(
  data: ReportsWorkspaceDto,
  opts: { locale: Locale; institutionName: string; slug: string; logoSrc?: string },
): Promise<Blob> {
  const blob = await generateReportPdfBlob(data, opts);
  const dateTag =
    data.payload.kind === 'pledge'
      ? String(data.filters.year)
      : `${data.filters.dateFrom}_${data.filters.dateTo}`;
  const filename = buildExportFilename(opts.slug, data.payload.kind, dateTag, 'pdf');
  triggerBlobDownload(blob, filename);
  return blob;
}
