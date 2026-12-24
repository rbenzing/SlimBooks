// Where each expense category goes on a sole proprietor's Schedule C.
//
// Shared with the browser, so this file imports nothing. Line numbers and labels
// are those printed on the 2026 form; check them when a new year's form is out,
// as numbering moves (other expenses has been 27a and is now 27b).

export const SCHEDULE_C_LINES = {
  '8': 'Advertising',
  '9': 'Car and truck expenses',
  '10': 'Commissions and fees',
  '11': 'Contract labor',
  '15': 'Insurance (other than health)',
  '16c': 'Interest: other',
  '17': 'Legal and professional services',
  '18': 'Office expense',
  '20a': 'Rent or lease: vehicles, machinery, and equipment',
  '20b': 'Rent or lease: other business property',
  '21': 'Repairs and maintenance',
  '22': 'Supplies',
  '23': 'Taxes and licenses',
  '24a': 'Travel',
  '24b': 'Deductible meals',
  '25': 'Utilities',
  '26': 'Wages',
  '27b': 'Other expenses'
} as const;

export type ScheduleCLine = keyof typeof SCHEDULE_C_LINES;

export interface TaxTreatment {
  /** Null when nothing goes on the form, or a person has to decide where. */
  line: ScheduleCLine | null;
  /** The part of the amount that is deductible; null until a person decides. */
  deductibleShare: number | null;
  note?: string;
}

const on = (line: ScheduleCLine, note?: string): TaxTreatment =>
  ({ line, deductibleShare: 1, ...(note && { note }) });

/** Passing on collected sales tax, which was never counted as income. */
const SALES_TAX_REMITTED = 'Sales Tax Remitted';

const TREATMENTS = {
  'Car & Truck': on('9', 'Claim actual costs or the mileage rate for a vehicle, not both.'),
  'Commissions & Fees': on('10'),
  'Contract Labor': on('11'),
  'Entertainment': { line: null, deductibleShare: 0 },
  'Equipment': {
    line: null,
    deductibleShare: null,
    note: 'Your preparer decides whether to depreciate it (line 13) or deduct it as an expense.'
  },
  'Equipment Rental': on('20a'),
  'Insurance': on('15', 'Your own health insurance does not go on Schedule C.'),
  'Interest': on('16c', 'Mortgage and vehicle loan interest have their own lines, 16a and 16b.'),
  'Marketing': on('8'),
  'Meals': { line: '24b', deductibleShare: 0.5 },
  'Office Supplies': on('18'),
  'Professional Services': on('17'),
  'Rent': on('20b'),
  'Repairs & Maintenance': on('21'),
  'Software & Subscriptions': on('27b'),
  'Supplies': on('22', 'Materials used up in the work; office stationery is Office Supplies.'),
  'Taxes & Licenses': on('23', `Sales tax you added to invoices and paid over goes in ${SALES_TAX_REMITTED}. Federal income tax is not deductible.`),
  [SALES_TAX_REMITTED]: {
    line: null,
    deductibleShare: 0,
    note: 'The sales tax you collected is left out of income, so paying it over is not an expense.'
  },
  'Travel': on('24a'),
  'Utilities': on('25'),
  'Wages': on('26'),
  'Other': on('27b')
} satisfies Record<string, TaxTreatment>;

export type ExpenseCategory = keyof typeof TREATMENTS;

export const EXPENSE_CATEGORIES = Object.keys(TREATMENTS) as ExpenseCategory[];

/** Any category, including one typed into an import or kept from an older version. */
export const taxTreatmentOf = (category: string | undefined): TaxTreatment => {
  if (category && Object.hasOwn(TREATMENTS, category)) return TREATMENTS[category as ExpenseCategory];

  return {
    line: null,
    deductibleShare: null,
    note: category === 'Meals & Entertainment'
      ? 'Change it to Meals or Entertainment: only meals are deductible.'
      : 'Pick one of the listed categories to give it a line.'
  };
};

/** Whether an expense counts against profit. Rejected ones were never a cost. */
export const isProfitCost = (expense: { status?: string | null | undefined; category?: string | null | undefined }): boolean =>
  expense.status !== 'rejected' && expense.category !== SALES_TAX_REMITTED;

export const describeTaxTreatment = (category: string | undefined): string => {
  const { line, deductibleShare, note } = taxTreatmentOf(category);
  const sentences = [
    line && `Schedule C line ${line}, ${SCHEDULE_C_LINES[line]}.`,
    deductibleShare === 0 && 'Not deductible.',
    deductibleShare !== null && deductibleShare > 0 && deductibleShare < 1 && `${deductibleShare * 100}% deductible.`,
    note
  ];
  return sentences.filter(Boolean).join(' ');
};
