import React, { useEffect, useState } from 'react';
import { ArrowLeft, ChevronDown, ChevronRight, Download, Printer } from 'lucide-react';
import { authenticatedFetch } from '@/utils/api';
import { themeClasses, getButtonClasses } from '@/utils/themeUtils.util';
import { StatCard, StatCardGrid } from '@/components/ui/StatCard';
import { FormattedCurrency } from '@/components/ui/FormattedCurrency';
import { ReceiptList } from '@/components/expenses/ReceiptList';
import { useFiscalSettings } from '@/hooks/useFiscalSettings.hook';
import { formatDateSync } from '@/utils/formatting';
import { FIRST_TAX_YEAR } from '@shared/scheduleC.util';
import { exportToCSV, taxTransactionRows } from '@/utils/data/import-export.util';
import type { AccountingMethod, BaseReportProps, TaxGroup, TaxTransaction, TaxYearReportData } from '@/types';

const NOT_COVERED = [
  'Depreciation and section 179 deductions (line 13)',
  'The home office deduction (line 30)',
  'Cost of goods sold and inventory (Part III)',
  'The standard mileage rate: only the vehicle costs you entered are here',
  'Self-employment tax, estimated tax and the self-employed health insurance deduction',
  '1099 forms, state and local returns, and income you did not record in SlimBooks',
  'Partnerships and corporations, which file other forms'
];

/** How each method dates money, so the reader can tell whether it is theirs. */
const METHOD_NOTES: Record<AccountingMethod, string[]> = {
  cash: [
    'Income is counted on the day it was received, and a refund on the day it was paid back.',
    'An expense is counted on its date, so date each one the day you paid it.'
  ],
  accrual: [
    'Income is every sent, overdue or paid invoice, counted on its issue date. Payments without an invoice are not counted.',
    'A refund is deducted on the day it was paid back. Cancelling the invoice instead takes the sale out of the year it was issued.',
    'An expense is counted on its date, so date each one the day you owed it.'
  ]
};

/** Filing runs to April, when the year wanted is the one that just ended. */
const filingYear = (today: Date): number =>
  today.getMonth() < 4 ? today.getFullYear() - 1 : today.getFullYear();

const INCOME_LINES = [
  { line: '1', label: 'Gross receipts', total: 'grossReceipts' },
  { line: '2', label: 'Returns and allowances', total: 'returns' }
] as const;

const Income: React.FC<{ rows: TaxTransaction[] }> = ({ rows }) => (
  <ul className="divide-y divide-border">
    {rows.map((row, index) => (
      <li key={index} className="py-2 flex flex-wrap items-baseline gap-x-4 text-sm">
        <span className={themeClasses.mutedText}>{formatDateSync(row.date)}</span>
        <span className={`font-medium ${themeClasses.bodyText}`}>{row.party || 'No client'}</span>
        <span className={`flex-1 ${themeClasses.mutedText}`}>{row.reference}</span>
        <span className={themeClasses.bodyText}><FormattedCurrency amount={Math.abs(row.counted)} /></span>
      </li>
    ))}
  </ul>
);

const Expenses: React.FC<{ group: TaxGroup; rows: TaxTransaction[] }> = ({ group, rows }) => (
  <div className="space-y-3">
    {group.categories.length > 1 && (
      <ul className={`text-sm ${themeClasses.mutedText}`}>
        {group.categories.map(({ category, amount }) => (
          <li key={category}>{category}: <FormattedCurrency amount={amount} /></li>
        ))}
      </ul>
    )}
    <ul className="divide-y divide-border">
      {rows.map(row => (
        <li key={row.expense_id} className="py-2">
          <div className="flex flex-wrap items-baseline gap-x-4 text-sm">
            <span className={themeClasses.mutedText}>{formatDateSync(row.date)}</span>
            <span className={`font-medium ${themeClasses.bodyText}`}>{row.party || 'No vendor'}</span>
            <span className={themeClasses.mutedText}>{row.category}</span>
            <span className={`flex-1 ${themeClasses.bodyText}`}>{row.description}</span>
            <span className={themeClasses.bodyText}><FormattedCurrency amount={row.amount} /></span>
          </div>
          {row.receipts > 0
            ? <ReceiptList expenseId={row.expense_id!} canRemove={false} />
            : <p className={`text-sm ${themeClasses.mutedText}`}>No receipt attached</p>}
        </li>
      ))}
    </ul>
  </div>
);

export const TaxYearReport: React.FC<BaseReportProps> = ({ onBack }) => {
  const { accountingMethod: defaultMethod } = useFiscalSettings();
  const [year, setYear] = useState(() => filingYear(new Date()));
  // Null until a person picks one, so the setting applies when it loads.
  const [chosenMethod, setChosenMethod] = useState<AccountingMethod | null>(null);
  const method = chosenMethod ?? defaultMethod;
  const [open, setOpen] = useState<string | null>(null);
  const [result, setResult] = useState<{ request: string; data?: TaxYearReportData; error?: string } | null>(null);
  const request = `${year}-${method}`;

  useEffect(() => {
    let current = true;
    const load = async () => {
      try {
        const body = await (await authenticatedFetch('/api/reports/generate/tax-year', {
          method: 'POST',
          body: JSON.stringify({ year, accountingMethod: method })
        })).json();
        if (!body.success) throw new Error(body.error);
        if (current) setResult({ request, data: body.data });
      } catch (error) {
        console.error('Error generating tax year report:', error);
        if (current) setResult({ request, error: error instanceof Error ? error.message : 'Failed to generate the report' });
      }
    };
    load();
    return () => { current = false; };
  }, [year, method, request]);

  const loading = result?.request !== request;
  const report = loading ? undefined : result?.data;
  const thisYear = new Date().getFullYear();

  const groups = report
    ? [...report.lines, report.notDeductible, report.undecided].filter(group => group.count > 0)
    : [];

  return (
    <div className={themeClasses.page}>
      <div className={themeClasses.pageContainer}>
        <div className="flex items-center justify-between">
          <div className="flex items-center">
            <button onClick={onBack} className={`flex items-center ${themeClasses.mutedText} hover:text-foreground mr-4 print:hidden`}>
              <ArrowLeft className={`${themeClasses.iconSmall} mr-1`} />
              Back to Reports
            </button>
            <div>
              <h1 className={themeClasses.pageTitle}>Tax Year Summary</h1>
              <p className={themeClasses.pageSubtitle}>
                Schedule C figures for calendar year {year}, {method} method
              </p>
            </div>
          </div>
          <div className="flex space-x-3 print:hidden">
            <button
              onClick={() => exportToCSV(taxTransactionRows(report!.transactions), `tax-transactions-${year}-${method}.csv`)}
              disabled={!report || report.transactions.length === 0}
              className={getButtonClasses('primary')}
            >
              <Download className={themeClasses.iconButton} />
              Download CSV
            </button>
            <button onClick={() => window.print()} className={getButtonClasses('secondary')}>
              <Printer className={themeClasses.iconButton} />
              Export PDF
            </button>
          </div>
        </div>

        <div className={`${themeClasses.card} print:hidden`}>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label htmlFor="tax-year" className={`block text-sm font-medium ${themeClasses.bodyText} mb-2`}>
                Tax year
              </label>
              <select id="tax-year" className={`w-full ${themeClasses.select}`} value={year}
                onChange={(e) => setYear(Number(e.target.value))}>
                {Array.from({ length: thisYear - FIRST_TAX_YEAR + 1 }, (_, back) => thisYear - back).map(option => (
                  <option key={option} value={option}>{option}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="tax-method" className={`block text-sm font-medium ${themeClasses.bodyText} mb-2`}>
                Accounting method
              </label>
              <select id="tax-method" className={`w-full ${themeClasses.select}`} value={method}
                onChange={(e) => setChosenMethod(e.target.value as AccountingMethod)}>
                <option value="cash">Cash</option>
                <option value="accrual">Accrual</option>
              </select>
            </div>
          </div>
        </div>

        {loading && <p className={themeClasses.mutedText}>Working out the year...</p>}
        {!loading && result?.error && <p role="alert" className="text-destructive">{result.error}</p>}

        {report && (
          <>
            <StatCardGrid className={themeClasses.statsGrid}>
              <StatCard label="Gross receipts (line 1)" valueColor="green"
                value={<FormattedCurrency amount={report.income.grossReceipts} />} />
              <StatCard label="Returns and allowances (line 2)"
                value={<FormattedCurrency amount={report.income.returns} />} />
              <StatCard label="Deductible expenses" valueColor="red"
                value={<FormattedCurrency amount={report.totalDeductible} />} />
              <StatCard label="Income less these expenses"
                value={<FormattedCurrency amount={report.incomeLessExpenses} />} />
            </StatCardGrid>

            <div className={themeClasses.card}>
              <h3 className={`${themeClasses.cardTitle} mb-3`}>Income by Schedule C line</h3>
              {INCOME_LINES.map(({ line, label, total }) => {
                const key = `income-${line}`;
                const isOpen = open === key;
                const Chevron = isOpen ? ChevronDown : ChevronRight;
                return (
                  <div key={line}>
                    <button type="button" aria-expanded={isOpen}
                      className={`flex w-full items-center py-2 text-left ${themeClasses.bodyText}`}
                      onClick={() => setOpen(isOpen ? null : key)}>
                      <Chevron className={`${themeClasses.iconSmall} mr-2 print:hidden`} />
                      <span className="flex-1">Line {line} · {label}</span>
                      <FormattedCurrency amount={report.income[total]} />
                    </button>
                    {isOpen && <Income rows={report.transactions.filter(row => row.line === line && row.kind !== 'expense')} />}
                  </div>
                );
              })}
            </div>

            <div className={themeClasses.card}>
              <div className={themeClasses.cardHeader}>
                <h3 className={themeClasses.cardTitle}>Expenses by Schedule C line</h3>
              </div>
              {groups.length === 0 ? (
                <p className={themeClasses.mutedText}>No expenses dated in {year}.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead className={themeClasses.tableHeader}>
                      <tr>
                        <th className={`${themeClasses.tableHeaderCell} text-left`}>Line</th>
                        <th className={`${themeClasses.tableHeaderCell} text-right`}>Expenses</th>
                        <th className={`${themeClasses.tableHeaderCell} text-right`}>Spent</th>
                        <th className={`${themeClasses.tableHeaderCell} text-right`}>Deductible</th>
                        <th className={`${themeClasses.tableHeaderCell} text-right`}>Without receipt</th>
                      </tr>
                    </thead>
                    <tbody>
                      {groups.map(group => {
                        const isOpen = open === group.key;
                        const Chevron = isOpen ? ChevronDown : ChevronRight;
                        return (
                          <React.Fragment key={group.key}>
                            <tr className={themeClasses.tableRow}>
                              <td className={themeClasses.tableCell}>
                                <button type="button" aria-expanded={isOpen} className="flex items-center text-left"
                                  onClick={() => setOpen(isOpen ? null : group.key)}>
                                  <Chevron className={`${themeClasses.iconSmall} mr-2 print:hidden`} />
                                  {group.line ? `${group.line} · ${group.label}` : group.label}
                                </button>
                              </td>
                              <td className={`${themeClasses.tableCell} text-right`}>{group.count}</td>
                              <td className={`${themeClasses.tableCell} text-right`}><FormattedCurrency amount={group.amount} /></td>
                              <td className={`${themeClasses.tableCell} text-right font-medium`}>
                                {group.line ? <FormattedCurrency amount={group.deductible} /> : '—'}
                              </td>
                              <td className={`${themeClasses.tableCell} text-right`}>{group.withoutReceipt}</td>
                            </tr>
                            {isOpen && (
                              <tr>
                                <td colSpan={5} className={themeClasses.tableCell}>
                                  <Expenses group={group} rows={report.transactions.filter(row => row.group === group.key)} />
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {report.undecided.count > 0 && (
                <p className={`mt-3 text-sm ${themeClasses.mutedText}`}>
                  "Needs a decision" is in no total. Ask your preparer where equipment goes, and give
                  other expenses one of the listed categories.
                </p>
              )}
            </div>

            <div className={themeClasses.card}>
              <h3 className={`${themeClasses.cardTitle} mb-3`}>How these figures are worked out</h3>
              <ul className={`list-disc pl-5 text-sm space-y-1 ${themeClasses.bodyText}`}>
                {METHOD_NOTES[report.accountingMethod].map(note => <li key={note}>{note}</li>)}
                <li>
                  Sales tax (<FormattedCurrency amount={report.income.salesTax} /> this year) is left out of income,
                  so record paying it over as Sales Tax Remitted, which is not deducted. This assumes the tax is
                  charged to your buyer; if it is charged to you, ask your preparer.
                </li>
                <li>Rejected expenses are not counted. Expenses still awaiting approval are.</li>
                <li>Meals count at 50%. Entertainment does not count.</li>
              </ul>
              <h3 className={`${themeClasses.cardTitle} mt-4 mb-3`}>What this report does not cover</h3>
              <ul className={`list-disc pl-5 text-sm space-y-1 ${themeClasses.bodyText}`}>
                {NOT_COVERED.map(item => <li key={item}>{item}</li>)}
              </ul>
              <p className={`mt-3 text-sm ${themeClasses.mutedText}`}>
                These are figures from your records, not tax advice or a completed return.
              </p>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
