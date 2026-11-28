import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { buildReportPdfDocDefinition } from '@/lib/pdf/report-pdf';
import type { ReportsWorkspaceDto } from '@/server/reports/reports';
import { buildReportWorkbookBuffer } from './report-xlsx';

function baseWorkspace(payload: ReportsWorkspaceDto['payload'], locale: 'bn' | 'en' = 'bn'): ReportsWorkspaceDto {
  return {
    isCollectorScoped: false,
    allowedReports: ['fund', 'head', 'cashbook', 'collector', 'pledge', 'goods', 'transfer'],
    today: '2026-11-27',
    currentYear: 2026,
    funds: [
      { id: 'f-gf', code: 'GF', name: 'General Fund', nameBn: 'সাধারণ তহবিল', isRestricted: false, isActive: true },
      { id: 'f-mf', code: 'MF', name: 'Miskin Fund', nameBn: 'মিসকিন তহবিল', isRestricted: true, isActive: true },
    ],
    filters: {
      report: payload.kind,
      range: 'month',
      dateFrom: '2026-11-01',
      dateTo: '2026-11-30',
      fundId: null,
      year: 2026,
      hideReversed: true,
      locale,
    },
    payload,
  };
}

async function loadSheetRows(buf: Buffer): Promise<{ sheetName: string; rows: unknown[][]; workbook: ExcelJS.Workbook }> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  const sheet = wb.worksheets[0]!;
  const rows: unknown[][] = [];
  sheet.eachRow((row) => {
    rows.push((row.values as unknown[]).slice(1));
  });
  return { sheetName: sheet.name, rows, workbook: wb };
}

describe('buildReportWorkbookBuffer & buildReportPdfDocDefinition', () => {
  it('exports fund report in Bangla with numeric Taka formatting and transfer exclusion note', async () => {
    const ws = baseWorkspace({
      kind: 'fund',
      data: {
        funds: [
          {
            fundId: 'f-gf',
            code: 'GF',
            name: 'General Fund',
            nameBn: 'সাধারণ তহবিল',
            isRestricted: false,
            isActive: true,
            liquid: 125050,
            inventory: 50000,
            payable: 0,
            receivable: 10000,
            netBalance: 185050,
            rangeIncome: 200000,
            rangeExpense: 74950,
            transfersIn: 0,
            transfersOut: 30000,
            netRangeChange: 95050,
          },
        ],
        totals: {
          liquid: 125050,
          inventory: 50000,
          payable: 0,
          receivable: 10000,
          netBalance: 185050,
          rangeIncome: 200000,
          rangeExpense: 74950,
          transfersIn: 0,
          transfersOut: 30000,
          netRangeChange: 95050,
        },
      },
    });

    const buf = await buildReportWorkbookBuffer(ws, { locale: 'bn', institutionName: 'জামিয়া টেস্ট' });
    expect(buf.subarray(0, 2).toString('utf8')).toBe('PK');

    const { sheetName, rows, workbook } = await loadSheetRows(buf);
    expect(sheetName).toContain('তহবিলভিত্তিক');
    expect(rows[0]).toEqual(['জামিয়া টেস্ট']);
    expect(rows[3]).toContain('তহবিল');
    expect(rows[3]).toContain('নগদ ও ব্যাংক (৳)');
    expect(rows[4]).toContain('সাধারণ তহবিল');
    expect(rows[4]).toContain(1250.5);
    expect(rows[4]).toContain(1850.5);

    const sheet = workbook.worksheets[0]!;
    expect(sheet.getRow(6).getCell(4).numFmt).toBe('#,##0.00');
    expect(rows.flat().join(' ')).toContain('তহবিল স্থানান্তর');

    const pdfDef = buildReportPdfDocDefinition(ws, { locale: 'bn', institutionName: 'জামিয়া টেস্ট' });
    expect(pdfDef.pageOrientation).toBe('landscape');
    expect(pdfDef.defaultStyle?.font).toBe('NotoSansBengali');
  });

  it('exports head report in English and Bangla with subtypes and reconciled note', async () => {
    const ws = baseWorkspace(
      {
        kind: 'head',
        data: {
          incomeHeads: [
            {
              headId: 'h-don',
              code: 'DONATION',
              name: 'Donation',
              nameBn: 'দান',
              kind: 'income',
              isSystem: false,
              totalAmount: 150000,
              entryCount: 2,
              subtypes: [
                { subtypeId: 's-zak', name: 'Zakat', nameBn: 'যাকাত', amount: 100000, entryCount: 1 },
                { subtypeId: null, name: null, nameBn: null, amount: 50000, entryCount: 1 },
              ],
            },
          ],
          expenseHeads: [
            {
              headId: 'h-sal',
              code: 'SALARY',
              name: 'Salary',
              nameBn: 'বেতন',
              kind: 'expense',
              isSystem: false,
              totalAmount: 40000,
              entryCount: 1,
              subtypes: [],
            },
          ],
          totalIncome: 150000,
          totalExpense: 40000,
          netSurplus: 110000,
          hiddenPairsCount: 1,
        },
      },
      'en',
    );

    const buf = await buildReportWorkbookBuffer(ws, { locale: 'en', institutionName: 'Test Madrasa' });
    const { rows } = await loadSheetRows(buf);
    const flat = rows.flat().join(' | ');
    expect(flat).toContain('Income Heads');
    expect(flat).toContain('Zakat');
    expect(flat).toContain('General / Other');
    expect(flat).toContain('Expense Heads');
    expect(flat).toContain('Salary');
    expect(flat).toContain('Head totals reconcile with fund income & expense');

    const pdfDef = buildReportPdfDocDefinition(ws, { locale: 'en', institutionName: 'Test Madrasa' });
    expect(pdfDef.pageOrientation).toBe('portrait');
  });

  it('exports cashbook, collector, pledge, goods, and transfer reports accurately', async () => {
    const cashbookWs = baseWorkspace({
      kind: 'cashbook',
      data: {
        entries: [
          {
            id: 'e-1',
            entryDate: '2026-11-27',
            postedAtIso: '2026-11-27T06:00:00.000Z',
            type: 'income',
            category: 'income',
            countsInIncomeExpense: true,
            amount: 50000,
            fundId: 'f-gf',
            fundName: 'General Fund',
            fundNameBn: 'সাধারণ তহবিল',
            toFundName: null,
            toFundNameBn: null,
            headName: 'Donation',
            headNameBn: 'দান',
            subtypeName: null,
            subtypeNameBn: null,
            paymentMethodLabel: 'নগদ',
            donorName: 'করিম সাহেব',
            payerName: null,
            creatorName: 'আদায়কারী ১',
            receiptId: 'r-1',
            receiptNo: 'AQ-2026-0001',
            isInKind: false,
            isUnvaluedMemo: false,
            goodsDescription: null,
            goodsQuantityMilli: null,
            goodsUnitName: null,
            goodsUnitNameBn: null,
            isReversed: false,
            reversesEntryId: null,
            reversalReason: null,
            memo: null,
          },
          {
            id: 'e-2',
            entryDate: '2026-11-27',
            postedAtIso: '2026-11-27T07:00:00.000Z',
            type: 'goods_receipt',
            category: 'goods',
            countsInIncomeExpense: false,
            amount: 0,
            fundId: 'f-gf',
            fundName: 'General Fund',
            fundNameBn: 'সাধারণ তহবিল',
            toFundName: null,
            toFundNameBn: null,
            headName: 'Donation',
            headNameBn: 'দান',
            subtypeName: null,
            subtypeNameBn: null,
            paymentMethodLabel: null,
            donorName: null,
            payerName: 'রহিম',
            creatorName: 'আদায়কারী ১',
            receiptId: 'r-2',
            receiptNo: 'AQ-2026-0002',
            isInKind: true,
            isUnvaluedMemo: true,
            goodsDescription: 'চাল',
            goodsQuantityMilli: 25000,
            goodsUnitName: 'Kilogram',
            goodsUnitNameBn: 'কেজি',
            isReversed: false,
            reversesEntryId: null,
            reversalReason: null,
            memo: null,
          },
        ],
        summary: {
          totalIncome: 50000,
          totalExpense: 0,
          netSurplus: 50000,
          liquidInflow: 50000,
          liquidOutflow: 0,
          entryCount: 2,
          hiddenPairsCount: 2,
        },
      },
    });
    const cbRes = await loadSheetRows(await buildReportWorkbookBuffer(cashbookWs, { locale: 'bn', institutionName: 'জামিয়া' }));
    const cbFlat = cbRes.rows.flat().join(' | ');
    expect(cbFlat).toContain('AQ-2026-0001');
    expect(cbFlat).toContain('অমূল্যায়িত মেমো');
    expect(cbFlat).toContain('লুকানো উল্টানো জোড়া: 2');

    const collectorWs = baseWorkspace({
      kind: 'collector',
      data: {
        collectors: [
          {
            userId: 'u-1',
            name: 'আদায়কারী ১',
            role: 'collector',
            totalAmount: 50000,
            cashIncomeAmount: 50000,
            valuedGoodsAmount: 0,
            unvaluedGoodsCount: 1,
            entryCount: 2,
            byPaymentMethod: [{ paymentMethodId: 'pm-1', paymentMethodType: 'cash', label: 'নগদ', amount: 50000, count: 1 }],
          },
        ],
        totals: {
          totalAmount: 50000,
          cashIncomeAmount: 50000,
          valuedGoodsAmount: 0,
          unvaluedGoodsCount: 1,
          entryCount: 2,
          byPaymentMethod: [{ paymentMethodId: 'pm-1', paymentMethodType: 'cash', label: 'নগদ', amount: 50000, count: 1 }],
        },
        hiddenPairsCount: 0,
      },
    });
    const colRes = await loadSheetRows(await buildReportWorkbookBuffer(collectorWs, { locale: 'bn', institutionName: 'জামিয়া' }));
    expect(colRes.rows.flat().join(' ')).toContain('আদায়কারী ১');

    const pledgeWs = baseWorkspace({
      kind: 'pledge',
      data: {
        year: 2026,
        monthLabels: Array.from({ length: 12 }, (_, i) => ({
          month: String(i + 1).padStart(2, '0'),
          period: `2026-${String(i + 1).padStart(2, '0')}`,
          shortLabel: `M${i + 1}`,
          longLabel: `Month ${i + 1}`,
        })),
        pledges: [
          {
            pledgeId: 'p-1',
            donorId: 'd-1',
            donorCode: 'D-001',
            donorName: 'Abdul Karim',
            donorNameBn: 'আব্দুল করিম',
            fundId: 'f-gf',
            fundName: 'General Fund',
            fundNameBn: 'সাধারণ তহবিল',
            headName: 'Donation',
            headNameBn: 'দান',
            subtypeName: null,
            subtypeNameBn: null,
            frequency: 'monthly',
            amount: 100000,
            startPeriod: '2026-01',
            endPeriod: null,
            status: 'active',
            yearDueAmount: 1200000,
            yearPaidAmount: 100000,
            yearArrearsAmount: 1100000,
            yearArrearsCount: 11,
            cells: Array.from({ length: 12 }, (_, i) => ({
              period: `2026-${String(i + 1).padStart(2, '0')}`,
              dueAmount: 100000,
              paidAmount: i === 0 ? 100000 : 0,
              status: i === 0 ? ('paid' as const) : ('unpaid' as const),
            })),
          },
        ],
        summary: {
          totalPledges: 1,
          totalDue: 1200000,
          totalPaid: 100000,
          totalArrears: 1100000,
          arrearsPeriodsCount: 11,
        },
      },
    });
    const plRes = await loadSheetRows(await buildReportWorkbookBuffer(pledgeWs, { locale: 'bn', institutionName: 'জামিয়া' }));
    expect(plRes.rows.flat().join(' ')).toContain('D-001');
    expect(plRes.rows.flat().join(' ')).toContain('আব্দুল করিম');

    const goodsWs = baseWorkspace({
      kind: 'goods',
      data: {
        items: [
          {
            id: 'g-1',
            description: 'কম্বল',
            fundId: 'f-mf',
            fundCode: 'MF',
            fundName: 'Miskin Fund',
            fundNameBn: 'মিসকিন তহবিল',
            headName: 'Donation',
            headNameBn: 'দান',
            donorName: 'রহিম',
            donorNameBn: 'রহিম',
            payerName: null,
            receiptEntryId: 'e-g1',
            receiptDate: '2026-11-20',
            receiptNo: 'AQ-2026-0010',
            quantityMilli: 10000,
            remainingMilli: 4000,
            unitCode: 'pcs',
            unitName: 'Piece',
            unitNameBn: 'টি',
            isValued: true,
            estimatedValue: 500000,
            remainingBookValue: 200000,
            status: 'partially_disposed',
            location: 'গুদাম ১',
            isReversed: false,
            movementsInRange: [
              { id: 'mv-1', type: 'distribute', date: '2026-11-22', quantityMilli: 6000, bookValueOut: 300000, proceeds: 0, note: null },
            ],
          },
        ],
        summary: {
          totalItemsCount: 1,
          valuedItemsCount: 1,
          unvaluedMemoCount: 0,
          totalEstimatedValue: 500000,
          totalRemainingBookValue: 200000,
          totalDisposalsBookValueOut: 300000,
          totalSaleProceeds: 0,
          hiddenPairsCount: 0,
        },
      },
    });
    const gdRes = await loadSheetRows(await buildReportWorkbookBuffer(goodsWs, { locale: 'bn', institutionName: 'জামিয়া' }));
    expect(gdRes.rows.flat().join(' ')).toContain('কম্বল');

    const transferWs = baseWorkspace({
      kind: 'transfer',
      data: {
        transfers: [
          {
            id: 'tr-1',
            transferDate: '2026-11-25',
            fromFundId: 'f-gf',
            fromFundCode: 'GF',
            fromFundName: 'General Fund',
            fromFundNameBn: 'সাধারণ তহবিল',
            fromFundRestricted: false,
            toFundId: 'f-mf',
            toFundCode: 'MF',
            toFundName: 'Miskin Fund',
            toFundNameBn: 'মিসকিন তহবিল',
            fromAccountLabel: 'নগদ',
            toAccountLabel: 'নগদ',
            amount: 30000,
            status: 'posted',
            approvalMode: 'direct',
            hasTamleekNote: true,
            tamleekNote: 'তামলীক সম্পন্ন',
            hasTamleekAttachment: false,
            reason: 'মিসকিন সহায়তা',
            requesterName: 'অ্যাডমিন',
            approverName: 'অ্যাডমিন',
            decisionNote: null,
          },
        ],
        summary: {
          totalCount: 1,
          postedCount: 1,
          pendingCount: 0,
          rejectedCount: 0,
          cancelledCount: 0,
          postedAmount: 30000,
          pendingAmount: 0,
        },
      },
    });
    const trRes = await loadSheetRows(await buildReportWorkbookBuffer(transferWs, { locale: 'bn', institutionName: 'জামিয়া' }));
    expect(trRes.rows.flat().join(' ')).toContain('তামলীক সম্পন্ন');
  });

  it('exports structured pnl and position reports plus unknown future fallback without crashing', async () => {
    const pnlWs = baseWorkspace({
      kind: 'pnl',
      data: {
        dateFrom: '2026-11-01',
        dateTo: '2026-11-30',
        fundId: null,
        totalIncome: 500000,
        totalExpense: 250000,
        netSurplusOrDeficit: 250000,
        byFund: [
          {
            fundId: 'f1',
            code: 'GF',
            name: 'General',
            nameBn: 'সাধারণ',
            isRestricted: false,
            isActive: true,
            income: 500000,
            expense: 250000,
            netSurplusOrDeficit: 250000,
          },
        ],
        incomeHeads: [],
        expenseHeads: [],
        hiddenPairsCount: 0,
      },
    });

    const pnlBuf = await buildReportWorkbookBuffer(pnlWs, { locale: 'bn', institutionName: 'জামিয়া' });
    const pnlParsed = await loadSheetRows(pnlBuf);
    expect(pnlParsed.sheetName).toContain('লাভ-ক্ষতি');
    expect(pnlParsed.rows.flat().join(' ')).toContain('সাধারণ');

    const pnlPdfDef = buildReportPdfDocDefinition(pnlWs, { locale: 'bn', institutionName: 'জামিয়া' });
    expect(pnlPdfDef.defaultStyle?.font).toBe('NotoSansBengali');

    const posWs = baseWorkspace({
      kind: 'position',
      data: {
        fundId: null,
        cash: 250000,
        bank: 100000,
        mobile: 50000,
        liquidTotal: 400000,
        inventory: 0,
        receivable: 20000,
        payable: 10000,
        totalAssets: 420000,
        totalLiabilities: 10000,
        netWorth: 410000,
        equityOpening: 160000,
        cumulativeIncome: 500000,
        cumulativeExpense: 250000,
        cumulativeSurplus: 250000,
        equityInterfund: 0,
        totalEquity: 410000,
        trialBalanceSum: 0,
        isBalanced: true,
        byFund: [],
        liquidAccounts: [],
        partyLoans: [],
      },
    });
    const posBuf = await buildReportWorkbookBuffer(posWs, { locale: 'bn', institutionName: 'জামিয়া' });
    const posParsed = await loadSheetRows(posBuf);
    expect(posParsed.sheetName).toContain('আর্থিক অবস্থা');

    const futureWs = baseWorkspace({
      kind: 'future_custom' as unknown as ReportsWorkspaceDto['payload']['kind'],
      data: { customMetric: 12345 },
    } as unknown as ReportsWorkspaceDto['payload']);
    const futureParsed = await loadSheetRows(
      await buildReportWorkbookBuffer(futureWs, { locale: 'bn', institutionName: 'জামিয়া' }),
    );
    expect(futureParsed.rows.flat().join(' ')).toContain('customMetric');
  });
});
