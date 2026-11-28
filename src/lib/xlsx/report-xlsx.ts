import ExcelJS from 'exceljs';
import { displayName } from '@/lib/display-name';
import { formatQuantity } from '@/lib/goods';
import type { Locale } from '@/lib/money';
import {
  getReportExportDict,
  poishaToTakaNumber,
  resolveFundFilterLabel,
  resolveReportTitle,
  type ReportExportDictionary,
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

const TAKA_NUM_FMT = '#,##0.00';

function sanitizeSheetName(name: string): string {
  const cleaned = name.replace(/[:\\/?*\[\]]/g, ' ').trim();
  return (cleaned || 'Report').slice(0, 31);
}

function styleHeaderRow(row: ExcelJS.Row): void {
  row.font = { bold: true, size: 10, color: { argb: 'FF0F172A' } };
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
  row.alignment = { vertical: 'middle', wrapText: true };
  row.eachCell((cell) => {
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      bottom: { style: 'thin', color: { argb: 'FF94A3B8' } },
    };
  });
}

function styleTotalRow(row: ExcelJS.Row, moneyCols: readonly number[]): void {
  row.font = { bold: true, size: 10, color: { argb: 'FF0F172A' } };
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFECFDF5' } };
  row.eachCell((cell, colNumber) => {
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF10B981' } },
      bottom: { style: 'double', color: { argb: 'FF10B981' } },
    };
    if (moneyCols.includes(colNumber) && typeof cell.value === 'number') {
      cell.numFmt = TAKA_NUM_FMT;
      cell.alignment = { horizontal: 'right', vertical: 'middle' };
    }
  });
}

function applyMoneyFormat(row: ExcelJS.Row, moneyCols: readonly number[]): void {
  for (const colIdx of moneyCols) {
    const cell = row.getCell(colIdx);
    if (typeof cell.value === 'number') {
      cell.numFmt = TAKA_NUM_FMT;
      cell.alignment = { horizontal: 'right', vertical: 'middle' };
    }
  }
}

function autoFitColumns(sheet: ExcelJS.Worksheet): void {
  sheet.columns.forEach((col) => {
    let maxLen = 12;
    col.eachCell?.({ includeEmpty: false }, (cell, rowNumber) => {
      if (rowNumber <= 4) return;
      const val = cell.value;
      const text =
        val === null || val === undefined
          ? ''
          : typeof val === 'object' && 'richText' in val
            ? val.richText.map((r) => r.text).join('')
            : String(val);
      const len = Math.min(text.length + 3, 42);
      if (len > maxLen) maxLen = len;
    });
    col.width = maxLen;
  });
}

function addMetadataHeader(
  sheet: ExcelJS.Worksheet,
  data: ReportsWorkspaceDto,
  opts: { locale: Locale; institutionName: string },
  dict: ReportExportDictionary,
): void {
  const title = resolveReportTitle(data.payload.kind, opts.locale);
  const fundLabel = resolveFundFilterLabel(data, opts.locale);
  const rangeText =
    data.payload.kind === 'pledge'
      ? `${dict.meta.year}: ${data.filters.year}`
      : `${dict.meta.dateRange}: ${data.filters.dateFrom} — ${data.filters.dateTo}`;

  const r1 = sheet.addRow([opts.institutionName]);
  r1.font = { bold: true, size: 14, color: { argb: 'FF134E35' } };

  const r2 = sheet.addRow([title]);
  r2.font = { bold: true, size: 11, color: { argb: 'FF0F172A' } };

  const r3 = sheet.addRow([
    `${rangeText}  |  ${dict.meta.fundFilter}: ${fundLabel}  |  ${dict.meta.hideReversed}: ${
      data.filters.hideReversed ? dict.meta.yes : dict.meta.no
    }`,
  ]);
  r3.font = { size: 9.5, color: { argb: 'FF475569' } };

  sheet.addRow([]);
}

function populateFundSheet(
  sheet: ExcelJS.Worksheet,
  report: FundSummaryReportDto,
  locale: Locale,
  dict: ReportExportDictionary,
): void {
  const moneyCols = [4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
  const header = sheet.addRow([
    dict.fund.code,
    dict.fund.fund,
    dict.fund.restricted,
    dict.fund.liquid,
    dict.fund.inventory,
    dict.fund.payable,
    dict.fund.receivable,
    dict.fund.netBalance,
    dict.fund.rangeIncome,
    dict.fund.rangeExpense,
    dict.fund.transfersIn,
    dict.fund.transfersOut,
    dict.fund.netChange,
  ]);
  styleHeaderRow(header);

  for (const f of report.funds) {
    const row = sheet.addRow([
      f.code,
      displayName({ name: f.name, nameBn: f.nameBn }, locale),
      f.isRestricted ? dict.meta.yes : dict.meta.no,
      poishaToTakaNumber(f.liquid),
      poishaToTakaNumber(f.inventory),
      poishaToTakaNumber(f.payable),
      poishaToTakaNumber(f.receivable),
      poishaToTakaNumber(f.netBalance),
      poishaToTakaNumber(f.rangeIncome),
      poishaToTakaNumber(f.rangeExpense),
      poishaToTakaNumber(f.transfersIn),
      poishaToTakaNumber(f.transfersOut),
      poishaToTakaNumber(f.netRangeChange),
    ]);
    applyMoneyFormat(row, moneyCols);
  }

  const totalsRow = sheet.addRow([
    dict.meta.total,
    '',
    '',
    poishaToTakaNumber(report.totals.liquid),
    poishaToTakaNumber(report.totals.inventory),
    poishaToTakaNumber(report.totals.payable),
    poishaToTakaNumber(report.totals.receivable),
    poishaToTakaNumber(report.totals.netBalance),
    poishaToTakaNumber(report.totals.rangeIncome),
    poishaToTakaNumber(report.totals.rangeExpense),
    poishaToTakaNumber(report.totals.transfersIn),
    poishaToTakaNumber(report.totals.transfersOut),
    poishaToTakaNumber(report.totals.netRangeChange),
  ]);
  styleTotalRow(totalsRow, moneyCols);

  sheet.addRow([]);
  const note = sheet.addRow([dict.fund.transfersExcludedNote]);
  note.font = { italic: true, size: 9, color: { argb: 'FF475569' } };
}

function appendHeadRows(
  sheet: ExcelJS.Worksheet,
  sectionLabel: string,
  heads: HeadSummaryRowDto[],
  totalAmount: number,
  locale: Locale,
  dict: ReportExportDictionary,
): void {
  const sectionRow = sheet.addRow([sectionLabel]);
  sectionRow.font = { bold: true, size: 11, color: { argb: 'FF134E35' } };

  const header = sheet.addRow([
    dict.head.code,
    dict.head.head,
    dict.head.subtype,
    dict.head.entries,
    dict.head.amount,
  ]);
  styleHeaderRow(header);

  for (const h of heads) {
    const row = sheet.addRow([
      h.code,
      displayName({ name: h.name, nameBn: h.nameBn }, locale),
      '',
      h.entryCount,
      poishaToTakaNumber(h.totalAmount),
    ]);
    row.font = { bold: true, size: 10 };
    applyMoneyFormat(row, [5]);

    for (const sub of h.subtypes) {
      const subLabel = sub.name
        ? displayName({ name: sub.name, nameBn: sub.nameBn }, locale)
        : dict.head.unclassified;
      const subRow = sheet.addRow([
        '',
        '',
        subLabel,
        sub.entryCount,
        poishaToTakaNumber(sub.amount),
      ]);
      subRow.font = { size: 9.5, color: { argb: 'FF475569' } };
      applyMoneyFormat(subRow, [5]);
    }
  }

  const totalRow = sheet.addRow([
    dict.meta.total,
    sectionLabel,
    '',
    '',
    poishaToTakaNumber(totalAmount),
  ]);
  styleTotalRow(totalRow, [5]);
  sheet.addRow([]);
}

function populateHeadSheet(
  sheet: ExcelJS.Worksheet,
  report: HeadSummaryReportDto,
  locale: Locale,
  dict: ReportExportDictionary,
): void {
  const s1 = sheet.addRow([dict.head.totalIncome, poishaToTakaNumber(report.totalIncome)]);
  applyMoneyFormat(s1, [2]);
  const s2 = sheet.addRow([dict.head.totalExpense, poishaToTakaNumber(report.totalExpense)]);
  applyMoneyFormat(s2, [2]);
  const s3 = sheet.addRow([dict.head.netSurplus, poishaToTakaNumber(report.netSurplus)]);
  s3.font = { bold: true };
  applyMoneyFormat(s3, [2]);
  sheet.addRow([]);

  if (report.incomeHeads.length > 0) {
    appendHeadRows(sheet, dict.head.incomeSection, report.incomeHeads, report.totalIncome, locale, dict);
  }
  if (report.expenseHeads.length > 0) {
    appendHeadRows(sheet, dict.head.expenseSection, report.expenseHeads, report.totalExpense, locale, dict);
  }

  const note = sheet.addRow([dict.head.reconciledNote]);
  note.font = { italic: true, size: 9, color: { argb: 'FF475569' } };
}

function populateCashBookSheet(
  sheet: ExcelJS.Worksheet,
  report: CashBookReportDto,
  locale: Locale,
  dict: ReportExportDictionary,
): void {
  const summaryRows: [string, number][] = [
    [dict.cashbook.totalIncome, report.summary.totalIncome],
    [dict.cashbook.totalExpense, report.summary.totalExpense],
    [dict.cashbook.netSurplus, report.summary.netSurplus],
    [dict.cashbook.liquidIn, report.summary.liquidInflow],
    [dict.cashbook.liquidOut, report.summary.liquidOutflow],
  ];
  for (const [label, val] of summaryRows) {
    const sr = sheet.addRow([label, poishaToTakaNumber(val)]);
    applyMoneyFormat(sr, [2]);
  }
  sheet.addRow([dict.meta.entriesCount, report.summary.entryCount]);
  sheet.addRow([]);

  const header = sheet.addRow([
    dict.cashbook.date,
    dict.cashbook.type,
    dict.cashbook.details,
    dict.cashbook.fund,
    dict.cashbook.method,
    dict.cashbook.receiptNo,
    dict.cashbook.qty,
    dict.cashbook.amount,
    dict.cashbook.notes,
  ]);
  styleHeaderRow(header);

  for (const e of report.entries) {
    const head = e.headName ? displayName({ name: e.headName, nameBn: e.headNameBn }, locale) : '';
    const sub = e.subtypeName ? displayName({ name: e.subtypeName, nameBn: e.subtypeNameBn }, locale) : '';
    const detail = [
      head && sub ? `${head} · ${sub}` : head || e.goodsDescription || e.memo || '',
      e.goodsDescription && head ? e.goodsDescription : '',
    ]
      .filter(Boolean)
      .join(' · ');

    const fundLabel = e.fundName ? displayName({ name: e.fundName, nameBn: e.fundNameBn }, locale) : '';
    const toFundLabel = e.toFundName ? displayName({ name: e.toFundName, nameBn: e.toFundNameBn }, locale) : '';
    const fundDisplay = toFundLabel ? `${fundLabel} → ${toFundLabel}` : fundLabel || '—';

    const methodDisplay = [e.paymentMethodLabel, e.donorName ?? e.payerName, e.creatorName]
      .filter(Boolean)
      .join(' · ');

    const qtyDisplay =
      e.goodsQuantityMilli !== null && e.goodsUnitName
        ? `${formatQuantity(e.goodsQuantityMilli, locale)} ${displayName({ name: e.goodsUnitName, nameBn: e.goodsUnitNameBn }, locale)}`
        : '';

    const notes = [
      !e.countsInIncomeExpense ? dict.cashbook.excludedBadge : '',
      e.isUnvaluedMemo ? dict.cashbook.unvaluedMemoBadge : '',
      e.isReversed ? dict.cashbook.reversedBadge : '',
      e.reversalReason ?? '',
      e.memo && detail !== e.memo ? e.memo : '',
    ]
      .filter(Boolean)
      .join(' | ');

    const row = sheet.addRow([
      e.entryDate,
      dict.cashbook.types[e.type] ?? e.type,
      detail || '—',
      fundDisplay,
      methodDisplay || '—',
      e.receiptNo ?? '',
      qtyDisplay,
      e.isUnvaluedMemo ? dict.cashbook.unvaluedMemoBadge : poishaToTakaNumber(e.amount),
      notes,
    ]);
    if (!e.isUnvaluedMemo) applyMoneyFormat(row, [8]);
  }

  if (report.summary.hiddenPairsCount > 0) {
    sheet.addRow([]);
    sheet.addRow([`${dict.meta.hiddenPairs}: ${report.summary.hiddenPairsCount}`]);
  }
}

function populateCollectorSheet(
  sheet: ExcelJS.Worksheet,
  report: CollectorReportDto,
  locale: Locale,
  dict: ReportExportDictionary,
): void {
  const moneyCols = [4, 5, 7];
  const header = sheet.addRow([
    dict.collector.collector,
    dict.collector.role,
    dict.collector.entries,
    dict.collector.cashIncome,
    dict.collector.valuedGoods,
    dict.collector.unvaluedMemos,
    dict.collector.totalCollected,
    dict.collector.methodBreakdown,
  ]);
  styleHeaderRow(header);

  for (const c of report.collectors) {
    const breakdown = c.byPaymentMethod
      .map(
        (m) =>
          `${m.paymentMethodType === 'goods' ? dict.collector.goodsMethodLabel : m.label}: ${poishaToTakaNumber(m.amount).toFixed(2)}`,
      )
      .join('; ');
    const row = sheet.addRow([
      c.name,
      dict.collector.roles[c.role] ?? c.role,
      c.entryCount,
      poishaToTakaNumber(c.cashIncomeAmount),
      poishaToTakaNumber(c.valuedGoodsAmount),
      c.unvaluedGoodsCount,
      poishaToTakaNumber(c.totalAmount),
      breakdown,
    ]);
    applyMoneyFormat(row, moneyCols);
  }

  const totalRow = sheet.addRow([
    dict.meta.total,
    '',
    report.totals.entryCount,
    poishaToTakaNumber(report.totals.cashIncomeAmount),
    poishaToTakaNumber(report.totals.valuedGoodsAmount),
    report.totals.unvaluedGoodsCount,
    poishaToTakaNumber(report.totals.totalAmount),
    '',
  ]);
  styleTotalRow(totalRow, moneyCols);
}

function populatePledgeSheet(
  sheet: ExcelJS.Worksheet,
  report: PledgeMatrixReportDto,
  locale: Locale,
  dict: ReportExportDictionary,
): void {
  sheet.addRow([dict.pledge.totalPledges, report.summary.totalPledges]);
  const rDue = sheet.addRow([dict.pledge.totalDue, poishaToTakaNumber(report.summary.totalDue)]);
  applyMoneyFormat(rDue, [2]);
  const rPaid = sheet.addRow([dict.pledge.totalPaid, poishaToTakaNumber(report.summary.totalPaid)]);
  applyMoneyFormat(rPaid, [2]);
  const rArr = sheet.addRow([dict.pledge.totalArrears, poishaToTakaNumber(report.summary.totalArrears)]);
  applyMoneyFormat(rArr, [2]);
  sheet.addRow([]);

  const monthHeaders = report.monthLabels.map((m) => m.shortLabel);
  const dueCol = 8 + monthHeaders.length;
  const paidCol = dueCol + 1;
  const arrCol = dueCol + 2;
  const moneyCols = [6, dueCol, paidCol, arrCol];

  const header = sheet.addRow([
    dict.pledge.donorCode,
    dict.pledge.donor,
    dict.pledge.fund,
    dict.pledge.head,
    dict.pledge.frequency,
    dict.pledge.pledgeAmount,
    dict.pledge.status,
    ...monthHeaders,
    dict.pledge.yearDue,
    dict.pledge.yearPaid,
    dict.pledge.yearArrears,
  ]);
  styleHeaderRow(header);

  for (const p of report.pledges) {
    const cellValues = p.cells.map((c) => {
      const st = dict.pledge.cellStatuses[c.status] ?? c.status;
      return c.paidAmount > 0 ? `${st} (${poishaToTakaNumber(c.paidAmount).toFixed(2)})` : st;
    });
    const row = sheet.addRow([
      p.donorCode,
      displayName({ name: p.donorName, nameBn: p.donorNameBn }, locale),
      displayName({ name: p.fundName, nameBn: p.fundNameBn }, locale),
      displayName({ name: p.headName, nameBn: p.headNameBn }, locale),
      dict.pledge.frequencies[p.frequency] ?? p.frequency,
      poishaToTakaNumber(p.amount),
      dict.pledge.statuses[p.status] ?? p.status,
      ...cellValues,
      poishaToTakaNumber(p.yearDueAmount),
      poishaToTakaNumber(p.yearPaidAmount),
      poishaToTakaNumber(p.yearArrearsAmount),
    ]);
    applyMoneyFormat(row, moneyCols);
  }
}

function populateGoodsSheet(
  sheet: ExcelJS.Worksheet,
  report: GoodsRegisterReportDto,
  locale: Locale,
  dict: ReportExportDictionary,
): void {
  sheet.addRow([dict.goods.totalItems, report.summary.totalItemsCount]);
  const est = sheet.addRow([dict.goods.estimatedValue, poishaToTakaNumber(report.summary.totalEstimatedValue)]);
  applyMoneyFormat(est, [2]);
  const rem = sheet.addRow([dict.goods.remainingBookValue, poishaToTakaNumber(report.summary.totalRemainingBookValue)]);
  applyMoneyFormat(rem, [2]);
  const proc = sheet.addRow([dict.goods.saleProceeds, poishaToTakaNumber(report.summary.totalSaleProceeds)]);
  applyMoneyFormat(proc, [2]);
  sheet.addRow([]);

  const header = sheet.addRow([
    dict.goods.receiptDate,
    dict.goods.receiptNo,
    dict.goods.description,
    dict.goods.fund,
    dict.goods.head,
    dict.goods.donor,
    dict.goods.initialQty,
    dict.goods.remainingQty,
    dict.goods.unit,
    `${dict.goods.estimatedValue} (৳)`,
    `${dict.goods.remainingBookValue} (৳)`,
    dict.goods.status,
    dict.goods.location,
    dict.goods.movements,
  ]);
  styleHeaderRow(header);

  for (const item of report.items) {
    const donorDisplay = item.donorName
      ? displayName({ name: item.donorName, nameBn: item.donorNameBn }, locale)
      : (item.payerName ?? '');
    const unitLabel = displayName({ name: item.unitName, nameBn: item.unitNameBn }, locale);
    const movementsText = item.movementsInRange
      .map(
        (m) =>
          `${m.date} ${dict.goods.movementTypes[m.type] ?? m.type} (${formatQuantity(m.quantityMilli, locale)} ${unitLabel})`,
      )
      .join('; ');
    const statusLabel = `${dict.goods.statuses[item.status] ?? item.status}${
      item.isReversed ? ` (${dict.goods.reversedBadge})` : ''
    }`;

    const row = sheet.addRow([
      item.receiptDate,
      item.receiptNo ?? '',
      item.description,
      displayName({ name: item.fundName, nameBn: item.fundNameBn }, locale),
      displayName({ name: item.headName, nameBn: item.headNameBn }, locale),
      donorDisplay || '—',
      formatQuantity(item.quantityMilli, locale),
      formatQuantity(item.remainingMilli, locale),
      unitLabel,
      item.isValued && item.estimatedValue !== null
        ? poishaToTakaNumber(item.estimatedValue)
        : dict.goods.unvaluedBadge,
      item.isValued ? poishaToTakaNumber(item.remainingBookValue) : '—',
      statusLabel,
      item.location ?? '',
      movementsText,
    ]);
    if (item.isValued) applyMoneyFormat(row, [10, 11]);
  }
}

function populateTransferSheet(
  sheet: ExcelJS.Worksheet,
  report: TransferRegisterReportDto,
  locale: Locale,
  dict: ReportExportDictionary,
): void {
  sheet.addRow([dict.transfer.totalTransfers, report.summary.totalCount]);
  const rPosted = sheet.addRow([dict.transfer.postedAmount, poishaToTakaNumber(report.summary.postedAmount)]);
  applyMoneyFormat(rPosted, [2]);
  sheet.addRow([dict.transfer.pendingCount, report.summary.pendingCount]);
  const rPend = sheet.addRow([dict.transfer.pendingAmount, poishaToTakaNumber(report.summary.pendingAmount)]);
  applyMoneyFormat(rPend, [2]);
  sheet.addRow([]);

  const header = sheet.addRow([
    dict.transfer.date,
    dict.transfer.fromFund,
    dict.transfer.fromAccount,
    dict.transfer.toFund,
    dict.transfer.toAccount,
    dict.transfer.amount,
    dict.transfer.status,
    dict.transfer.approvalMode,
    dict.transfer.reason,
    dict.transfer.requester,
    dict.transfer.approver,
    dict.transfer.tamleekNote,
  ]);
  styleHeaderRow(header);

  for (const tr of report.transfers) {
    const row = sheet.addRow([
      tr.transferDate,
      displayName({ name: tr.fromFundName, nameBn: tr.fromFundNameBn }, locale),
      tr.fromAccountLabel,
      displayName({ name: tr.toFundName, nameBn: tr.toFundNameBn }, locale),
      tr.toAccountLabel,
      poishaToTakaNumber(tr.amount),
      dict.transfer.statuses[tr.status] ?? tr.status,
      tr.approvalMode ? (dict.transfer.approvalModes[tr.approvalMode] ?? tr.approvalMode) : '',
      tr.reason,
      tr.requesterName,
      tr.approverName ?? '',
      tr.tamleekNote ?? '',
    ]);
    applyMoneyFormat(row, [6]);
  }
}

function populatePnlSheet(
  sheet: ExcelJS.Worksheet,
  report: ProfitAndLossReportDto,
  locale: Locale,
  dict: ReportExportDictionary,
): void {
  const noteRow = sheet.addRow([dict.pnl.excludedNote]);
  noteRow.font = { italic: true, size: 9, color: { argb: 'FF475569' } };
  const s1 = sheet.addRow([dict.pnl.totalIncome, poishaToTakaNumber(report.totalIncome)]);
  const s2 = sheet.addRow([dict.pnl.totalExpense, poishaToTakaNumber(report.totalExpense)]);
  const s3 = sheet.addRow([dict.pnl.netSurplusOrDeficit, poishaToTakaNumber(report.netSurplusOrDeficit)]);
  applyMoneyFormat(s1, [2]);
  applyMoneyFormat(s2, [2]);
  applyMoneyFormat(s3, [2]);
  sheet.addRow([]);

  const fundSectionRow = sheet.addRow([dict.pnl.fundSection]);
  fundSectionRow.font = { bold: true, size: 11 };
  const fHead = sheet.addRow([dict.pnl.code, dict.pnl.fund, dict.pnl.income, dict.pnl.expense, dict.pnl.net]);
  styleHeaderRow(fHead);
  for (const f of report.byFund ?? []) {
    const row = sheet.addRow([
      f.code,
      displayName({ name: f.name, nameBn: f.nameBn }, locale),
      poishaToTakaNumber(f.income),
      poishaToTakaNumber(f.expense),
      poishaToTakaNumber(f.netSurplusOrDeficit),
    ]);
    applyMoneyFormat(row, [3, 4, 5]);
  }
  sheet.addRow([]);

  const incTitle = sheet.addRow([dict.pnl.incomeHeadsSection]);
  incTitle.font = { bold: true, size: 11 };
  const incHead = sheet.addRow([dict.pnl.code, dict.pnl.head, dict.pnl.entries, dict.pnl.income]);
  styleHeaderRow(incHead);
  for (const h of report.incomeHeads ?? []) {
    const row = sheet.addRow([
      h.code,
      displayName({ name: h.name, nameBn: h.nameBn }, locale),
      h.entryCount,
      poishaToTakaNumber(h.totalAmount),
    ]);
    applyMoneyFormat(row, [4]);
  }
  sheet.addRow([]);

  const expTitle = sheet.addRow([dict.pnl.expenseHeadsSection]);
  expTitle.font = { bold: true, size: 11 };
  const expHead = sheet.addRow([dict.pnl.code, dict.pnl.head, dict.pnl.entries, dict.pnl.expense]);
  styleHeaderRow(expHead);
  for (const h of report.expenseHeads ?? []) {
    const row = sheet.addRow([
      h.code,
      displayName({ name: h.name, nameBn: h.nameBn }, locale),
      h.entryCount,
      poishaToTakaNumber(h.totalAmount),
    ]);
    applyMoneyFormat(row, [4]);
  }
}

function populatePositionSheet(
  sheet: ExcelJS.Worksheet,
  report: PositionSummaryReportDto,
  locale: Locale,
  dict: ReportExportDictionary,
): void {
  const summaryRows: [string, number][] = [
    [dict.position.cash, report.cash],
    [dict.position.bank, report.bank],
    [dict.position.mobile, report.mobile],
    [dict.position.liquidTotal, report.liquidTotal],
    [dict.position.inventory, report.inventory],
    [dict.position.receivable, report.receivable],
    [dict.position.payable, report.payable],
    [dict.position.netWorth, report.netWorth],
    [dict.position.equityOpening, report.equityOpening],
    [dict.position.cumulativeSurplus, report.cumulativeSurplus],
  ];
  for (const [label, val] of summaryRows) {
    const row = sheet.addRow([label, poishaToTakaNumber(val)]);
    applyMoneyFormat(row, [2]);
  }
  sheet.addRow([dict.position.trialBalance, report.isBalanced ? dict.position.balancedYes : dict.position.balancedNo]);
  sheet.addRow([]);

  const fundTitle = sheet.addRow([dict.position.fundSection]);
  fundTitle.font = { bold: true, size: 11 };
  const header = sheet.addRow([
    dict.pnl.code,
    dict.position.fund,
    dict.position.cash,
    dict.position.bank,
    dict.position.mobile,
    dict.position.liquidTotal,
    dict.position.inventory,
    dict.position.receivable,
    dict.position.payable,
    dict.position.netWorth,
  ]);
  styleHeaderRow(header);
  for (const f of report.byFund ?? []) {
    const row = sheet.addRow([
      f.code,
      displayName({ name: f.name, nameBn: f.nameBn }, locale),
      poishaToTakaNumber(f.cash),
      poishaToTakaNumber(f.bank),
      poishaToTakaNumber(f.mobile),
      poishaToTakaNumber(f.liquidTotal),
      poishaToTakaNumber(f.inventory),
      poishaToTakaNumber(f.receivable),
      poishaToTakaNumber(f.payable),
      poishaToTakaNumber(f.netWorth),
    ]);
    applyMoneyFormat(row, [3, 4, 5, 6, 7, 8, 9, 10]);
  }
}

function populateGenericFallbackSheet(
  sheet: ExcelJS.Worksheet,
  rawData: unknown,
  dict: ReportExportDictionary,
): void {
  const header = sheet.addRow([dict.generic.key, dict.generic.value]);
  styleHeaderRow(header);

  if (!rawData || typeof rawData !== 'object') {
    sheet.addRow([dict.meta.noData, '']);
    return;
  }
  for (const [k, v] of Object.entries(rawData as Record<string, unknown>)) {
    sheet.addRow([
      k,
      typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? ''),
    ]);
  }
}

/**
 * Builds an `.xlsx` Buffer using `exceljs` for any `ReportsWorkspaceDto` payload.
 * Server-only: never import from `'use client'` modules.
 */
export async function buildReportWorkbookBuffer(
  data: ReportsWorkspaceDto,
  opts: { locale: Locale; institutionName: string },
): Promise<Buffer> {
  const dict = getReportExportDict(opts.locale);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'ArqamiQ';
  workbook.created = new Date();

  const sheetTitle = sanitizeSheetName(resolveReportTitle(data.payload.kind, opts.locale));
  const sheet = workbook.addWorksheet(sheetTitle, {
    views: [{ state: 'frozen', ySplit: 5 }],
  });

  addMetadataHeader(sheet, data, opts, dict);

  switch (data.payload.kind) {
    case 'fund':
      populateFundSheet(sheet, data.payload.data, opts.locale, dict);
      break;
    case 'head':
      populateHeadSheet(sheet, data.payload.data, opts.locale, dict);
      break;
    case 'cashbook':
      populateCashBookSheet(sheet, data.payload.data, opts.locale, dict);
      break;
    case 'collector':
      populateCollectorSheet(sheet, data.payload.data, opts.locale, dict);
      break;
    case 'pledge':
      populatePledgeSheet(sheet, data.payload.data, opts.locale, dict);
      break;
    case 'goods':
      populateGoodsSheet(sheet, data.payload.data, opts.locale, dict);
      break;
    case 'transfer':
      populateTransferSheet(sheet, data.payload.data, opts.locale, dict);
      break;
    case 'pnl':
      populatePnlSheet(sheet, data.payload.data, opts.locale, dict);
      break;
    case 'position':
      populatePositionSheet(sheet, data.payload.data, opts.locale, dict);
      break;
    default:
      populateGenericFallbackSheet(sheet, (data.payload as { data?: unknown }).data, dict);
      break;
  }

  autoFitColumns(sheet);

  const out = await workbook.xlsx.writeBuffer();
  return Buffer.from(out);
}
