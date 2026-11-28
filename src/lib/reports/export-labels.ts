import { displayName } from '@/lib/display-name';
import { formatTaka, type Locale } from '@/lib/money';
import type { ReportsWorkspaceDto } from '@/server/reports/reports';

export interface ReportExportDictionary {
  meta: {
    institution: string;
    report: string;
    dateRange: string;
    year: string;
    fundFilter: string;
    allFunds: string;
    hideReversed: string;
    yes: string;
    no: string;
    total: string;
    summary: string;
    noData: string;
    entriesCount: string;
    hiddenPairs: string;
  };
  titles: Record<string, string>;
  fund: {
    code: string;
    fund: string;
    restricted: string;
    liquid: string;
    inventory: string;
    payable: string;
    receivable: string;
    netBalance: string;
    rangeIncome: string;
    rangeExpense: string;
    transfersIn: string;
    transfersOut: string;
    netChange: string;
    transfersExcludedNote: string;
  };
  head: {
    incomeSection: string;
    expenseSection: string;
    code: string;
    head: string;
    subtype: string;
    entries: string;
    amount: string;
    totalIncome: string;
    totalExpense: string;
    netSurplus: string;
    unclassified: string;
    reconciledNote: string;
  };
  cashbook: {
    totalIncome: string;
    totalExpense: string;
    netSurplus: string;
    liquidIn: string;
    liquidOut: string;
    date: string;
    type: string;
    details: string;
    fund: string;
    method: string;
    receiptNo: string;
    qty: string;
    amount: string;
    notes: string;
    excludedBadge: string;
    unvaluedMemoBadge: string;
    reversedBadge: string;
    types: Record<string, string>;
  };
  collector: {
    collector: string;
    role: string;
    entries: string;
    cashIncome: string;
    valuedGoods: string;
    unvaluedMemos: string;
    totalCollected: string;
    methodBreakdown: string;
    goodsMethodLabel: string;
    roles: Record<string, string>;
  };
  pledge: {
    totalPledges: string;
    totalDue: string;
    totalPaid: string;
    totalArrears: string;
    donorCode: string;
    donor: string;
    fund: string;
    head: string;
    frequency: string;
    pledgeAmount: string;
    status: string;
    yearDue: string;
    yearPaid: string;
    yearArrears: string;
    frequencies: Record<string, string>;
    statuses: Record<string, string>;
    cellStatuses: Record<string, string>;
  };
  goods: {
    totalItems: string;
    valuedCount: string;
    unvaluedCount: string;
    estimatedValue: string;
    remainingBookValue: string;
    disposalsOut: string;
    saleProceeds: string;
    receiptDate: string;
    receiptNo: string;
    description: string;
    fund: string;
    head: string;
    donor: string;
    initialQty: string;
    remainingQty: string;
    unit: string;
    status: string;
    location: string;
    movements: string;
    unvaluedBadge: string;
    reversedBadge: string;
    statuses: Record<string, string>;
    movementTypes: Record<string, string>;
  };
  transfer: {
    totalTransfers: string;
    postedAmount: string;
    pendingCount: string;
    pendingAmount: string;
    date: string;
    fromFund: string;
    fromAccount: string;
    toFund: string;
    toAccount: string;
    amount: string;
    status: string;
    approvalMode: string;
    reason: string;
    requester: string;
    approver: string;
    tamleekNote: string;
    statuses: Record<string, string>;
    approvalModes: Record<string, string>;
  };
  pnl: {
    totalIncome: string;
    totalExpense: string;
    netSurplusOrDeficit: string;
    fundSection: string;
    incomeHeadsSection: string;
    expenseHeadsSection: string;
    fund: string;
    code: string;
    head: string;
    income: string;
    expense: string;
    net: string;
    entries: string;
    excludedNote: string;
  };
  position: {
    cash: string;
    bank: string;
    mobile: string;
    liquidTotal: string;
    inventory: string;
    receivable: string;
    payable: string;
    netWorth: string;
    equityOpening: string;
    cumulativeSurplus: string;
    equityInterfund: string;
    trialBalance: string;
    balancedYes: string;
    balancedNo: string;
    fundSection: string;
    fund: string;
  };
  generic: {
    key: string;
    value: string;
  };
}

const BN_DICT: ReportExportDictionary = {
  meta: {
    institution: 'প্রতিষ্ঠান',
    report: 'প্রতিবেদন',
    dateRange: 'সময়সীমা',
    year: 'বছর',
    fundFilter: 'তহবিল ফিল্টার',
    allFunds: 'সব তহবিল',
    hideReversed: 'উল্টানো এন্ট্রি লুকানো',
    yes: 'হ্যাঁ',
    no: 'না',
    total: 'মোট',
    summary: 'সারসংক্ষেপ',
    noData: 'এই সময়সীমায় কোনো তথ্য নেই',
    entriesCount: 'এন্ট্রি সংখ্যা',
    hiddenPairs: 'লুকানো উল্টানো জোড়া',
  },
  titles: {
    fund: 'তহবিলভিত্তিক প্রতিবেদন',
    head: 'খাতভিত্তিক আয়-ব্যয় প্রতিবেদন',
    cashbook: 'দৈনিক ক্যাশ বই',
    collector: 'আদায়কারীভিত্তিক প্রতিবেদন',
    pledge: 'প্রতিশ্রুতি (প্লেইজ) ম্যাট্রিক্স',
    goods: 'পণ্য (ইন-কাইন্ড) নিবন্ধন',
    transfer: 'তহবিল স্থানান্তর নিবন্ধন',
    pnl: 'লাভ-ক্ষতি (আয়-ব্যয়) বিবরণী',
    position: 'আর্থিক অবস্থা (ব্যালেন্স শিট)',
  },
  fund: {
    code: 'কোড',
    fund: 'তহবিল',
    restricted: 'সংরক্ষিত',
    liquid: 'নগদ ও ব্যাংক (৳)',
    inventory: 'পণ্য মজুদ (৳)',
    payable: 'ঋণ দায় (৳)',
    receivable: 'ঋণ পাওনা (৳)',
    netBalance: 'নিট ব্যালেন্স (৳)',
    rangeIncome: 'সময়সীমার আয় (৳)',
    rangeExpense: 'সময়সীমার ব্যয় (৳)',
    transfersIn: 'স্থানান্তর আগত (৳)',
    transfersOut: 'স্থানান্তর বহির্গামী (৳)',
    netChange: 'নিট পরিবর্তন (৳)',
    transfersExcludedNote: 'তহবিল স্থানান্তর (আগত/বহির্গামী) আলাদাভাবে দেখানো হয়েছে এবং আয়-ব্যয়ের হিসাবে যোগ হয়নি।',
  },
  head: {
    incomeSection: 'আয় খাত',
    expenseSection: 'ব্যয় খাত',
    code: 'কোড',
    head: 'খাত',
    subtype: 'উপখাত',
    entries: 'এন্ট্রি',
    amount: 'টাকা (৳)',
    totalIncome: 'মোট আয়',
    totalExpense: 'মোট ব্যয়',
    netSurplus: 'নিট উদ্বৃত্ত',
    unclassified: 'সাধারণ / অন্যান্য',
    reconciledNote: 'খাতভিত্তিক মোট তহবিলের আয়-ব্যয়ের সাথে মিলানো (স্থানান্তর, ঋণ, প্রারম্ভিক জের ও নগদ/ব্যাংক রূপান্তর বাদে)।',
  },
  cashbook: {
    totalIncome: 'মোট আয়',
    totalExpense: 'মোট ব্যয়',
    netSurplus: 'নিট উদ্বৃত্ত',
    liquidIn: 'নগদ/ব্যাংক আগমন',
    liquidOut: 'নগদ/ব্যাংক নির্গমন',
    date: 'তারিখ',
    type: 'ধরন',
    details: 'বিবরণ',
    fund: 'তহবিল',
    method: 'মাধ্যম / দাতা',
    receiptNo: 'রসিদ নং',
    qty: 'পরিমাণ',
    amount: 'টাকা (৳)',
    notes: 'মন্তব্য / অবস্থা',
    excludedBadge: 'আয়/ব্যয় নয়',
    unvaluedMemoBadge: 'অমূল্যায়িত মেমো',
    reversedBadge: 'উল্টানো/বাতিল',
    types: {
      income: 'আয়',
      expense: 'ব্যয়',
      transfer: 'তহবিল স্থানান্তর',
      cash_move: 'নগদ/ব্যাংক রূপান্তর',
      loan_receive: 'ঋণ গ্রহণ',
      loan_repay: 'ঋণ পরিশোধ',
      loan_give: 'ঋণ প্রদান',
      loan_collect: 'ঋণ আদায়',
      goods_receipt: 'পণ্য গ্রহণ',
      goods_sale: 'পণ্য বিক্রয়',
      goods_distribution: 'পণ্য বিতরণ',
      goods_writeoff: 'পণ্য বিনষ্ট/বাদ',
      opening_balance: 'প্রারম্ভিক জের',
      reversal: 'উল্টানো এন্ট্রি',
    },
  },
  collector: {
    collector: 'আদায়কারী',
    role: 'পদবি',
    entries: 'এন্ট্রি',
    cashIncome: 'নগদ ও ব্যাংক (৳)',
    valuedGoods: 'মূল্যায়িত পণ্য (৳)',
    unvaluedMemos: 'অমূল্যায়িত মেমো',
    totalCollected: 'মোট আদায় (৳)',
    methodBreakdown: 'মাধ্যমভিত্তিক বিভাজন',
    goodsMethodLabel: 'পণ্য দান (মূল্যায়িত)',
    roles: {
      inst_admin: 'প্রতিষ্ঠান অ্যাডমিন',
      cashier: 'ক্যাশিয়ার',
      collector: 'আদায়কারী',
    },
  },
  pledge: {
    totalPledges: 'মোট প্রতিশ্রুতি',
    totalDue: 'প্রাপ্য',
    totalPaid: 'পরিশোধিত',
    totalArrears: 'বকেয়া',
    donorCode: 'দাতা কোড',
    donor: 'দাতা',
    fund: 'তহবিল',
    head: 'খাত',
    frequency: 'ধরন',
    pledgeAmount: 'প্রতিশ্রুত টাকা (৳)',
    status: 'অবস্থা',
    yearDue: 'বার্ষিক প্রাপ্য (৳)',
    yearPaid: 'বার্ষিক পরিশোধ (৳)',
    yearArrears: 'বার্ষিক বকেয়া (৳)',
    frequencies: {
      monthly: 'মাসিক',
      yearly: 'বার্ষিক',
    },
    statuses: {
      active: 'সক্রিয়',
      paused: 'বিরতি',
      cancelled: 'বাতিল',
      completed: 'সম্পন্ন',
    },
    cellStatuses: {
      paid: 'পরিশোধিত',
      partial: 'আংশিক',
      unpaid: 'বকেয়া',
      waived: 'মওকুফ',
      none: '—',
    },
  },
  goods: {
    totalItems: 'মোট পণ্য',
    valuedCount: 'মূল্যায়িত',
    unvaluedCount: 'অমূল্যায়িত মেমো',
    estimatedValue: 'প্রারম্ভিক মূল্য',
    remainingBookValue: 'অবশিষ্ট বই মূল্য',
    disposalsOut: 'নিষ্পত্তিকৃত বই মূল্য',
    saleProceeds: 'বিক্রয়লব্ধ টাকা',
    receiptDate: 'গ্রহণের তারিখ',
    receiptNo: 'রসিদ নং',
    description: 'পণ্যের বিবরণ',
    fund: 'তহবিল',
    head: 'খাত',
    donor: 'দাতা / প্রেরক',
    initialQty: 'মূল পরিমাণ',
    remainingQty: 'অবশিষ্ট পরিমাণ',
    unit: 'একক',
    status: 'অবস্থা',
    location: 'অবস্থান',
    movements: 'সময়সীমার কার্যক্রম',
    unvaluedBadge: 'অমূল্যায়িত মেমো',
    reversedBadge: 'উল্টানো',
    statuses: {
      received: 'গৃহীত',
      stored: 'সংরক্ষিত',
      partially_disposed: 'আংশিক নিষ্পত্তি',
      sold: 'বিক্রিত',
      distributed: 'বিতরণকৃত',
      written_off: 'বিনষ্ট/বাদ',
    },
    movementTypes: {
      store: 'সংরক্ষণ',
      sell: 'বিক্রয়',
      distribute: 'বিতরণ',
      write_off: 'বিনষ্ট/বাদ',
    },
  },
  transfer: {
    totalTransfers: 'মোট স্থানান্তর',
    postedAmount: 'অনুমোদিত মোট',
    pendingCount: 'অপেক্ষমাণ সংখ্যা',
    pendingAmount: 'অপেক্ষমাণ টাকা',
    date: 'তারিখ',
    fromFund: 'প্রেরক তহবিল',
    fromAccount: 'প্রেরক হিসাব',
    toFund: 'গ্রাহক তহবিল',
    toAccount: 'গ্রাহক হিসাব',
    amount: 'টাকা (৳)',
    status: 'অবস্থা',
    approvalMode: 'অনুমোদন ধরন',
    reason: 'কারণ',
    requester: 'আবেদনকারী',
    approver: 'অনুমোদনকারী',
    tamleekNote: 'তামলীক নোট',
    statuses: {
      pending_approval: 'অপেক্ষমাণ',
      posted: 'সম্পন্ন',
      rejected: 'প্রত্যাখ্যাত',
      cancelled: 'বাতিল',
    },
    approvalModes: {
      direct: 'সরাসরি',
      maker_checker: 'মেকার-চেকার',
      solo_admin: 'একক অ্যাডমিন',
    },
  },
  pnl: {
    totalIncome: 'মোট আয় (৳)',
    totalExpense: 'মোট ব্যয় (৳)',
    netSurplusOrDeficit: 'নিট উদ্বৃত্ত / ঘাটতি (৳)',
    fundSection: 'তহবিলভিত্তিক লাভ-ক্ষতি',
    incomeHeadsSection: 'আয়ের খাতসমূহ',
    expenseHeadsSection: 'ব্যয়ের খাতসমূহ',
    fund: 'তহবিল',
    code: 'কোড',
    head: 'খাত',
    income: 'আয় (৳)',
    expense: 'ব্যয় (৳)',
    net: 'উদ্বৃত্ত / ঘাটতি (৳)',
    entries: 'এন্ট্রি',
    excludedNote: 'ঋণ লেনদেন, নগদ/ব্যাংক রূপান্তর, তহবিল স্থানান্তর এবং প্রারম্ভিক জের লাভ-ক্ষতির হিসাবে যুক্ত হয় না।',
  },
  position: {
    cash: 'হাতে নগদ (৳)',
    bank: 'ব্যাংক জমা (৳)',
    mobile: 'মোবাইল ওয়ালেট (৳)',
    liquidTotal: 'মোট নগদ ও ব্যাংক (৳)',
    inventory: 'পণ্য মজুদ (৳)',
    receivable: 'প্রাপ্য / প্রদত্ত ঋণ (৳)',
    payable: 'দেয় / গৃহীত ঋণ (৳)',
    netWorth: 'নিট সম্পদ (৳)',
    equityOpening: 'প্রারম্ভিক মূলধন (৳)',
    cumulativeSurplus: 'ক্রমপুঞ্জিত উদ্বৃত্ত (৳)',
    equityInterfund: 'তহবিল স্থানান্তর জের (৳)',
    trialBalance: 'ট্রায়াল ব্যালেন্স যাচাই',
    balancedYes: 'মিলেছে (০)',
    balancedNo: 'গরমিল',
    fundSection: 'তহবিলভিত্তিক আর্থিক অবস্থান',
    fund: 'তহবিল',
  },
  generic: {
    key: 'বিবরণ',
    value: 'মান',
  },
};

const EN_DICT: ReportExportDictionary = {
  meta: {
    institution: 'Institution',
    report: 'Report',
    dateRange: 'Date range',
    year: 'Year',
    fundFilter: 'Fund filter',
    allFunds: 'All funds',
    hideReversed: 'Hide reversed pairs',
    yes: 'Yes',
    no: 'No',
    total: 'Total',
    summary: 'Summary',
    noData: 'No records in this range',
    entriesCount: 'Entries',
    hiddenPairs: 'Hidden reversed pairs',
  },
  titles: {
    fund: 'Fund-wise Summary Report',
    head: 'Head-wise Income & Expense Report',
    cashbook: 'Daily Cash Book',
    collector: 'Collector Summary Report',
    pledge: 'Pledge Matrix Report',
    goods: 'Goods (In-kind) Register',
    transfer: 'Inter-fund Transfer Register',
    pnl: 'Income & Expenditure Statement (P&L)',
    position: 'Statement of Financial Position',
  },
  fund: {
    code: 'Code',
    fund: 'Fund',
    restricted: 'Restricted',
    liquid: 'Cash & Bank (৳)',
    inventory: 'Goods Stock (৳)',
    payable: 'Loan Payable (৳)',
    receivable: 'Loan Receivable (৳)',
    netBalance: 'Net Balance (৳)',
    rangeIncome: 'Range Income (৳)',
    rangeExpense: 'Range Expense (৳)',
    transfersIn: 'Transfer In (৳)',
    transfersOut: 'Transfer Out (৳)',
    netChange: 'Net Change (৳)',
    transfersExcludedNote: 'Inter-fund transfers are shown separately and excluded from income and expense.',
  },
  head: {
    incomeSection: 'Income Heads',
    expenseSection: 'Expense Heads',
    code: 'Code',
    head: 'Head',
    subtype: 'Sub-type',
    entries: 'Entries',
    amount: 'Amount (৳)',
    totalIncome: 'Total Income',
    totalExpense: 'Total Expense',
    netSurplus: 'Net Surplus',
    unclassified: 'General / Other',
    reconciledNote: 'Head totals reconcile with fund income & expense (transfers, loans, opening balances, and cash moves excluded).',
  },
  cashbook: {
    totalIncome: 'Total Income',
    totalExpense: 'Total Expense',
    netSurplus: 'Net Surplus',
    liquidIn: 'Cash/Bank In',
    liquidOut: 'Cash/Bank Out',
    date: 'Date',
    type: 'Type',
    details: 'Details',
    fund: 'Fund',
    method: 'Method / Payer',
    receiptNo: 'Receipt No',
    qty: 'Quantity',
    amount: 'Amount (৳)',
    notes: 'Notes / Status',
    excludedBadge: 'Non-income/expense',
    unvaluedMemoBadge: 'Unvalued memo',
    reversedBadge: 'Reversed',
    types: {
      income: 'Income',
      expense: 'Expense',
      transfer: 'Transfer',
      cash_move: 'Cash move',
      loan_receive: 'Loan borrowed',
      loan_repay: 'Loan repaid',
      loan_give: 'Loan given',
      loan_collect: 'Loan collected',
      goods_receipt: 'Goods receipt',
      goods_sale: 'Goods sale',
      goods_distribution: 'Goods distribution',
      goods_writeoff: 'Goods write-off',
      opening_balance: 'Opening balance',
      reversal: 'Reversal',
    },
  },
  collector: {
    collector: 'Collector',
    role: 'Role',
    entries: 'Entries',
    cashIncome: 'Cash & Bank (৳)',
    valuedGoods: 'Valued Goods (৳)',
    unvaluedMemos: 'Unvalued Memos',
    totalCollected: 'Total Collected (৳)',
    methodBreakdown: 'By Payment Method',
    goodsMethodLabel: 'In-kind goods (valued)',
    roles: {
      inst_admin: 'Institution Admin',
      cashier: 'Cashier',
      collector: 'Collector',
    },
  },
  pledge: {
    totalPledges: 'Total Pledges',
    totalDue: 'Total Due',
    totalPaid: 'Total Paid',
    totalArrears: 'Total Arrears',
    donorCode: 'Donor Code',
    donor: 'Donor',
    fund: 'Fund',
    head: 'Head',
    frequency: 'Frequency',
    pledgeAmount: 'Pledge Amount (৳)',
    status: 'Status',
    yearDue: 'Year Due (৳)',
    yearPaid: 'Year Paid (৳)',
    yearArrears: 'Year Arrears (৳)',
    frequencies: {
      monthly: 'Monthly',
      yearly: 'Yearly',
    },
    statuses: {
      active: 'Active',
      paused: 'Paused',
      cancelled: 'Cancelled',
      completed: 'Completed',
    },
    cellStatuses: {
      paid: 'Paid',
      partial: 'Partial',
      unpaid: 'Unpaid',
      waived: 'Waived',
      none: '—',
    },
  },
  goods: {
    totalItems: 'Total Items',
    valuedCount: 'Valued',
    unvaluedCount: 'Unvalued Memos',
    estimatedValue: 'Initial Value',
    remainingBookValue: 'Remaining Book Value',
    disposalsOut: 'Disposals Book Out',
    saleProceeds: 'Sale Proceeds',
    receiptDate: 'Receipt Date',
    receiptNo: 'Receipt No',
    description: 'Description',
    fund: 'Fund',
    head: 'Head',
    donor: 'Donor / Payer',
    initialQty: 'Initial Qty',
    remainingQty: 'Remaining Qty',
    unit: 'Unit',
    status: 'Status',
    location: 'Location',
    movements: 'Movements in Range',
    unvaluedBadge: 'Unvalued memo',
    reversedBadge: 'Reversed',
    statuses: {
      received: 'Received',
      stored: 'Stored',
      partially_disposed: 'Partial',
      sold: 'Sold',
      distributed: 'Distributed',
      written_off: 'Written off',
    },
    movementTypes: {
      store: 'Stored',
      sell: 'Sold',
      distribute: 'Distributed',
      write_off: 'Written off',
    },
  },
  transfer: {
    totalTransfers: 'Total Transfers',
    postedAmount: 'Posted Amount',
    pendingCount: 'Pending Count',
    pendingAmount: 'Pending Amount',
    date: 'Date',
    fromFund: 'From Fund',
    fromAccount: 'From Account',
    toFund: 'To Fund',
    toAccount: 'To Account',
    amount: 'Amount (৳)',
    status: 'Status',
    approvalMode: 'Approval Mode',
    reason: 'Reason',
    requester: 'Requested By',
    approver: 'Approved By',
    tamleekNote: 'Tamleek Note',
    statuses: {
      pending_approval: 'Pending approval',
      posted: 'Posted',
      rejected: 'Rejected',
      cancelled: 'Cancelled',
    },
    approvalModes: {
      direct: 'Direct',
      maker_checker: 'Maker-Checker',
      solo_admin: 'Solo Admin',
    },
  },
  pnl: {
    totalIncome: 'Total Income (৳)',
    totalExpense: 'Total Expense (৳)',
    netSurplusOrDeficit: 'Net Surplus / Deficit (৳)',
    fundSection: 'Profit & Loss by Fund',
    incomeHeadsSection: 'Income Heads',
    expenseHeadsSection: 'Expense Heads',
    fund: 'Fund',
    code: 'Code',
    head: 'Head',
    income: 'Income (৳)',
    expense: 'Expense (৳)',
    net: 'Net Surplus (৳)',
    entries: 'Entries',
    excludedNote: 'Loans, cash/bank moves, inter-fund transfers, and opening balances are excluded from Profit & Loss.',
  },
  position: {
    cash: 'Cash in Hand (৳)',
    bank: 'Bank Balance (৳)',
    mobile: 'Mobile Wallets (৳)',
    liquidTotal: 'Total Liquid (৳)',
    inventory: 'Inventory / Goods (৳)',
    receivable: 'Receivable / Loans Given (৳)',
    payable: 'Payable / Loans Taken (৳)',
    netWorth: 'Net Worth (৳)',
    equityOpening: 'Opening Equity (৳)',
    cumulativeSurplus: 'Cumulative Surplus (৳)',
    equityInterfund: 'Interfund Equity (৳)',
    trialBalance: 'Trial Balance',
    balancedYes: 'Balanced (0)',
    balancedNo: 'Mismatch',
    fundSection: 'Position by Fund',
    fund: 'Fund',
  },
  generic: {
    key: 'Item',
    value: 'Value',
  },
};

export function getReportExportDict(locale: Locale): ReportExportDictionary {
  return locale === 'en' ? EN_DICT : BN_DICT;
}

export function resolveReportTitle(kind: string, locale: Locale): string {
  const dict = getReportExportDict(locale);
  return dict.titles[kind] ?? `${dict.meta.report}: ${kind.toUpperCase()}`;
}

export function resolveFundFilterLabel(data: ReportsWorkspaceDto, locale: Locale): string {
  const dict = getReportExportDict(locale);
  if (!data.filters.fundId) return dict.meta.allFunds;
  const f = data.funds.find((item) => item.id === data.filters.fundId);
  return f ? displayName({ name: f.name, nameBn: f.nameBn }, locale) : data.filters.fundId;
}

/**
 * Exact conversion from integer poisha to Taka decimal number without float multiplication drift.
 */
export function poishaToTakaNumber(poisha: number): number {
  if (!Number.isSafeInteger(poisha)) return 0;
  const neg = poisha < 0;
  const abs = Math.abs(poisha);
  const paisa = abs % 100;
  const taka = (abs - paisa) / 100;
  return Number(`${neg ? '-' : ''}${taka}.${String(paisa).padStart(2, '0')}`);
}

export function formatMoneyText(poisha: number, locale: Locale): string {
  return formatTaka(poisha, locale);
}

export function buildExportFilename(slug: string, report: string, dateTag: string, ext: 'xlsx' | 'pdf'): string {
  const clean = (s: string, fallback: string) => {
    const cleaned = s.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
    return cleaned || fallback;
  };
  return `arqamiq-${clean(slug, 'org')}-${clean(report, 'report')}-${clean(dateTag, 'export')}.${ext}`;
}
