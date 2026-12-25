/**
 * Where each expense category goes on Schedule C. Line numbers and labels are
 * those printed on the 2026 form (irs.gov/pub/irs-pdf/f1040sc.pdf).
 */
import { describe, it, expect } from 'vitest';
import {
  EXPENSE_CATEGORIES,
  SCHEDULE_C_LINES,
  describeTaxTreatment,
  taxTreatmentOf
} from './scheduleC.util';

describe('Schedule C treatment of a category', () => {
  it.each([
    ['Marketing', '8'],
    ['Car & Truck', '9'],
    ['Commissions & Fees', '10'],
    ['Contract Labor', '11'],
    ['Insurance', '15'],
    ['Interest', '16c'],
    ['Professional Services', '17'],
    ['Office Supplies', '18'],
    ['Equipment Rental', '20a'],
    ['Rent', '20b'],
    ['Repairs & Maintenance', '21'],
    ['Supplies', '22'],
    ['Taxes & Licenses', '23'],
    ['Travel', '24a'],
    ['Meals', '24b'],
    ['Utilities', '25'],
    ['Wages', '26'],
    ['Software & Subscriptions', '27b'],
    ['Other', '27b']
  ])('puts %s on line %s', (category, line) => {
    expect(taxTreatmentOf(category).line).toBe(line);
  });

  it('never deducts sales tax that was passed on to the state', () => {
    expect(EXPENSE_CATEGORIES).toContain('Sales Tax Remitted');
    expect(taxTreatmentOf('Sales Tax Remitted')).toMatchObject({ line: null, deductibleShare: 0 });
    expect(describeTaxTreatment('Taxes & Licenses')).toContain('Sales Tax Remitted');
  });

  it('labels the lines as the form does', () => {
    expect(SCHEDULE_C_LINES['16c']).toBe('Interest: other');
    expect(SCHEDULE_C_LINES['24b']).toBe('Deductible meals');
    expect(SCHEDULE_C_LINES['27b']).toBe('Other expenses');
  });

  it('deducts half of meals, none of entertainment and all of the rest', () => {
    expect(taxTreatmentOf('Meals').deductibleShare).toBe(0.5);
    expect(taxTreatmentOf('Entertainment')).toMatchObject({ line: null, deductibleShare: 0 });
    expect(taxTreatmentOf('Travel').deductibleShare).toBe(1);
  });

  it.each(['Equipment', 'Meals & Entertainment', 'Something imported', '', undefined, 'toString'])(
    'leaves %j for a person to decide',
    category => {
      expect(taxTreatmentOf(category)).toMatchObject({ line: null, deductibleShare: null });
    }
  );

  it('gives every offered category a settled answer except equipment', () => {
    const undecided = EXPENSE_CATEGORIES.filter(category => taxTreatmentOf(category).deductibleShare === null);

    expect(undecided).toEqual(['Equipment']);
  });

  // IRS prior-year forms: f1040sc--2023.pdf to f1040sc--2025.pdf.
  it.each([[2023, '27b'], [2024, '27a'], [2025, '27a'], [2026, '27b']])(
    'prints other expenses for %i on line %s', (year, line) => {
      expect(describeTaxTreatment('Other', year)).toContain(`line ${line}, Other expenses`);
    });

  it('warns where people tend to record what is not deductible', () => {
    expect(describeTaxTreatment('Wages')).toContain("Owner's Draw");
    expect(describeTaxTreatment('Rent')).toContain('home');
    expect(describeTaxTreatment('Utilities')).toContain('home');
  });

  it('says it in words', () => {
    expect(describeTaxTreatment('Travel')).toBe('Schedule C line 24a, Travel.');
    expect(describeTaxTreatment('Meals')).toBe('Schedule C line 24b, Deductible meals. 50% deductible.');
    expect(describeTaxTreatment('Entertainment')).toBe('Not deductible.');
    expect(describeTaxTreatment('Insurance')).toContain('Your own health insurance');
    expect(describeTaxTreatment('Equipment')).toContain('line 13');
    expect(describeTaxTreatment('Meals & Entertainment')).toContain('Meals or Entertainment');
  });
});
