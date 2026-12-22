// Who an issued invoice was billed to.
//
// An invoice reads its client's details from the client record, so editing that
// record would rewrite documents already sent. Just before a client changes, the
// details are kept on each of their issued invoices.

import { databaseService } from '../core/DatabaseService.js';
import type { Client } from '../types/index.js';

/**
 * Keep a client's details, as they are now, on the issued invoices that do not
 * already hold earlier ones. Email is left out: it is where mail goes today.
 */
export const keepBilledClient = async (client: Client): Promise<void> => {
  const billed = {
    client_name: client.name,
    client_company: client.company,
    client_phone: client.phone,
    client_address: client.address,
    client_city: client.city,
    client_state: client.state,
    client_zip: client.zipCode,
    client_country: client.country
  };

  await databaseService.executeQuery(
    `UPDATE invoices SET billed_to = ?
     WHERE client_id = ? AND status != 'draft' AND billed_to IS NULL`,
    [JSON.stringify(billed), client.id]
  );
};

type Billable = object & { billed_to?: string | null };

/** An invoice as its document reads, with every kept detail restored. */
export const asDocument = <T extends Billable>(row: T): T => {
  const { billed_to, ...invoice } = row;
  return (billed_to ? { ...invoice, ...(JSON.parse(billed_to) as object) } : invoice) as T;
};

/**
 * A list row. Only the name is restored: the other columns a list carries are
 * already the invoice's own.
 */
export const asListed = <T extends Billable>(row: T): T => {
  const { billed_to, ...invoice } = row;
  if (!billed_to) return invoice as T;
  const { client_name } = JSON.parse(billed_to) as { client_name: string };
  return { ...invoice, client_name } as unknown as T;
};
