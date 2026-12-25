# Payments

What you have actually been paid, as distinct from what you have invoiced.

## Recording a payment

**Payments → Add Payment.**

| Field | Notes |
|---|---|
| Invoice | Which invoice this settles |
| Date | A calendar day |
| Amount | May be partial |
| Method | See below |
| Status | See below |
| Reference | Cheque number, transfer reference, whatever helps you reconcile |

### Methods

`cash` · `check` · `bank_transfer` · `credit_card` · `paypal` · `other`

### Statuses

| Status | Means |
|---|---|
| `received` | Money is in |
| `pending` | Expected, not cleared |
| `failed` | Did not go through |
| `refunded` | Returned to the client |

Record a cheque as `received`, dated the day you got it, even if you bank it
later: on the cash method, holding a cheque does not move its income to a later
year. `pending` is for money promised but not yet in your hands.
The profit & loss report treats cash and accrual differently, so this
distinction shows up in your numbers — see [reports](reports.md).

## Money that is not a sale

Your own money put into the business, a loan, or a transfer between accounts:
tick **Not a sale** on the payment. It is kept but counted as income nowhere.
Only a payment without an invoice can be marked this way.

## Refunds

Use **Refund** on a received payment, enter how much went back and the day. The
payment stays in the year it arrived, the refund counts in the year you paid it,
and the invoice shows the balance owed again. Refunding part of a payment splits
it in two.

Refund a card payment taken through Stripe in Stripe itself. It is recorded here
for you, so there is nothing to enter.

On the accrual basis, a refund reduces the sale only when it leaves the invoice
short of its total. Handing back money paid twice reduces nothing, and if the
client pays again, the sale counts again on that day.

## What is refused

- More than an invoice still owes. Record any extra as a separate payment.
- A payment on a cancelled invoice.
- Anything that would change a figure in [closed books](reports.md#closing-a-year).

## Bulk actions

- **Import/Export** — CSV, for a bank export. An export carries each payment's
  invoice number and **Not a sale**; an import links the payment to the invoice
  with that number, which must already be there
- **Bulk delete** — for cleaning up after an import that went wrong

As with any import, try it on a test install first if you can.

## Stripe

If your install has Stripe configured, clients can pay invoices by card.

### Sending a payment link

There is no button for this yet. A link can be created through the API
(`POST /api/stripe/invoices/:id/payment-link`). It takes the client to Stripe

### Automatic reconciliation

When the client pays, Stripe notifies your install, the payment is recorded,
and the invoice is marked paid. You do nothing.

This works only when the **webhook signing secret** is configured. Without it,
clients can still pay, but invoices are not marked paid automatically — there
is no verified way to know the payment happened, and inventing one would let
anyone mark any invoice paid.

If card payments arrive but invoices stay unpaid, that is the setting to check.
Your administrator will find it in
[Settings → Stripe](settings.md#stripe) and in the
[deployment guide](../operations/deployment.md).

### Deactivating a link

Deactivating a link is also API only, and admin only:
`DELETE /api/stripe/payment-links/:linkId`.

## Reconciling

The payments list is the record of money in. Compare it against your bank
statement rather than against the invoice list — an invoice tells you what you
asked for, a payment tells you what arrived.

The **invoice report** shows what was billed; the **profit & loss** report on a
cash basis shows what was actually collected. Two different questions.

## Next

- [Reports](reports.md)
- [Invoices](invoices.md)
