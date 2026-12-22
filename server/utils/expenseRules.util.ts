/** An expense that has been accepted into the books: its evidence stays. */
export const isLockedExpense = (status: string | undefined): boolean =>
  status === 'approved' || status === 'reimbursed';
