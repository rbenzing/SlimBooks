# Expenses

What you spend, categorised, so the profit & loss report has a cost side.

## Recording one

**Expenses → Add Expense.**

| Field | Notes |
|---|---|
| Date | A calendar day |
| Amount | In your configured currency |
| Vendor | Who you paid — "Office Depot", "Starbucks" |
| Category | From the list below |
| Description | Brief note of what it was |
| Status | See below |

The payee field is **vendor** everywhere — in the interface, in exports and in
the API. Never "merchant".

## Receipts

Attach one or more JPEG, PNG or PDF files to an expense, up to 10 MB each. An
iPhone photo copied to a computer may be HEIC; save it as JPEG first.

Receipts are stored in the database and can only be downloaded by someone who
is signed in. Once an expense is **approved** or **reimbursed**, receipts can be
added to it but not removed, and the expense cannot be deleted while it has any.
Changing the status back is recorded in the audit trail.

## Categories

Each category belongs to a line of **Schedule C**, the return a US sole
proprietor files. The form shows the line under the category as you choose it.
The numbers are from the 2026 form. "Other expenses" was 27a on the 2024 and
2025 forms, and the report prints the number for the year you pick.

| Category | Schedule C line |
|---|---|
| Marketing | 8, Advertising |
| Car & Truck | 9 (actual costs or the mileage rate, not both) |
| Commissions & Fees | 10 |
| Contract Labor | 11 |
| Insurance | 15 (not your own health insurance) |
| Interest | 16c (mortgage and vehicle loans are 16a and 16b) |
| Professional Services | 17 |
| Office Supplies | 18, Office expense |
| Equipment Rental | 20a |
| Rent | 20b |
| Repairs & Maintenance | 21 |
| Supplies | 22 (materials used up in the work) |
| Taxes & Licenses | 23 |
| Travel | 24a |
| Meals | 24b, **50% deductible** |
| Utilities | 25 |
| Wages | 26 |
| Software & Subscriptions | 27b, Other expenses |
| Other | 27b |
| Entertainment | **Not deductible** |
| Sales Tax Remitted | **Not deductible**, and left out of profit |
| Owner's Draw / Personal | **Not deductible**, and left out of profit |
| Income Tax Payment | **Not deductible**, and left out of profit |
| Equipment | Your preparer decides: depreciate (line 13) or deduct |

**Paying sales tax to your state:** use **Sales Tax Remitted**. The tax on your
invoices is never counted as income, so deducting the payment would count it
twice. Earlier entries filed under Taxes & Licenses should be changed to it.

**Paying yourself or your taxes:** money you take for yourself is **Owner's
Draw / Personal**, not Wages, and federal or state income tax is **Income Tax
Payment**, not Taxes & Licenses. Your home's rent and utilities do not go here
either; ask your preparer about business use of your home (line 30).

This is record-keeping, not tax advice. Confirm the treatment with whoever
prepares your return.

Expenses recorded as **Meals & Entertainment** by an earlier version have no
line, because only the meals part is deductible. Filter by that category and
change each to Meals or Entertainment. A category brought in by an import that
is not in this list has no line either. A blank category imports as **Other**,
so check what landed there.

## Statuses

| Status | Means |
|---|---|
| `pending` | Recorded, not yet approved |
| `approved` | Approved |
| `rejected` | Declined |
| `reimbursed` | Paid back to whoever spent it |

If you are a sole trader, `approved` for everything is a reasonable habit. The
statuses exist for anyone who needs an approval step.

## Finding expenses

Filter by date range, category or status. The date-range filter is the same
notion of a day used everywhere else: both ends inclusive.

## Importing from a spreadsheet

**Import/Export** reads and writes CSV — useful for a bank or card export. An
export carries status, notes and the billable flag, so it can be read back in.
Receipt files are not in it.

- Some legacy column spellings are accepted, so exports from older software
  often work unchanged.
- Check the currency and date columns before importing a large file.
- **Import into a test install first if you can.**

A bank export writes money going out as negative, a list of expenses as
positive. When a file has both, **Money spent is written as** chooses which rows
are expenses; it starts on whichever sign most rows carry. The other rows are
listed as not imported.

### After importing

The import shows a result panel rather than closing silently — including
when every row failed. It reports:

- **Imported** and **Failed** counts.
- **Why rows failed**, one line per failed row, in the API's own words —
  copyable in one click.
- The **date span** the imported rows cover, if any landed.
- **Show all imported**, when the rows you just added fall outside the
  list's current date filter — it widens the filter to a custom range
  covering that span so you can see them immediately, instead of leaving you
  to wonder why an import that reported success shows nothing on screen.

Payment and client imports show the same panel.

## Statistics

The expenses screen shows totals for the current filter, and the
[expense report](reports.md) breaks spending down by category over a period.

## Next

- [Reports](reports.md) — where expenses meet income
- [Payments](payments.md)
