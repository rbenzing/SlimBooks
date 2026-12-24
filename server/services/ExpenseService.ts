// Expense Service - Domain-specific service for expense operations
// Handles all expense-related business logic and database operations

import { databaseService } from '../core/DatabaseService.js';
import { type Expense, type ExpenseStatus, type ServiceOptions } from '../types/index.js';
import { isCalendarDay, utcNow } from '../utils/utcTime.util.js';
import { isLockedExpense } from '../utils/expenseRules.util.js';
import { toCents } from '../utils/taxYear.util.js';
import { assertOpen, expenseFigures } from './closedBooks.util.js';

const EXPENSE_STATUS_VALUES: readonly string[] = ['pending', 'approved', 'rejected', 'reimbursed'];

/** A status spelled any other way would count as a cost whatever it meant. */
const assertKnownStatus = (status: string | undefined): void => {
  if (status && !EXPENSE_STATUS_VALUES.includes(status)) {
    throw new Error(`Invalid status. Must be one of: ${EXPENSE_STATUS_VALUES.join(', ')}`);
  }
};

const RECEIPT_COUNT =
  '(SELECT COUNT(*) FROM expense_receipts r WHERE r.expense_id = expenses.id) as receipt_count';

/** Deleting an expense deletes its receipts, so an accepted one with any stays. */
const assertEvidenceStays = (expenses: Expense[]): void => {
  const held = expenses.find(expense =>
    isLockedExpense(expense.status) && Number(expense.receipt_count) > 0);
  if (held) {
    throw new Error(`Expense ${held.id} is ${held.status} and has receipts, so it cannot be deleted`);
  }
};

/**
 * Expense Service
 * Manages expense-related operations with proper validation and security
 */
export class ExpenseService {
  /**
   * Get all expenses with filtering and pagination
   */
  async getAllExpenses(filters: {
    category?: string | undefined;
    date_from?: string | undefined;
    date_to?: string | undefined;
    is_billable?: boolean | undefined;
    client_id?: number | undefined;
  } = {}, options: ServiceOptions = {}): Promise<{
    data: Expense[];
    total: number;
    page: number;
    limit: number;
  }> {
    const { limit = 50, offset = 0 } = options;
    const { category, date_from, date_to, is_billable, client_id } = filters;
    
    let query = `SELECT expenses.*, ${RECEIPT_COUNT} FROM expenses`;
    const conditions: string[] = [];
    const params: (string | number | null | boolean)[] = [];
    
    if (category) {
      conditions.push('category = ?');
      params.push(category);
    }
    
    if (date_from) {
      conditions.push('date >= ?');
      params.push(date_from);
    }
    
    if (date_to) {
      conditions.push('date <= ?');
      params.push(date_to);
    }

    if (typeof is_billable === 'boolean') {
      conditions.push('is_billable = ?');
      params.push(is_billable ? 1 : 0);
    }

    if (client_id) {
      conditions.push('client_id = ?');
      params.push(client_id);
    }
    
    if (conditions.length > 0) {
      query += ' WHERE ' + conditions.join(' AND ');
    }
    
    query += ' ORDER BY date DESC, created_at DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);
    
    const expenses = await databaseService.getMany<Expense>(query, params);

    // Get total count for pagination
    let countQuery = 'SELECT COUNT(*) as total FROM expenses';
    if (conditions.length > 0) {
      countQuery += ' WHERE ' + conditions.join(' AND ');
    }

    const totalResult = await databaseService.getOne<{total: number}>(
      countQuery,
      params.slice(0, -2) // Remove limit and offset for count
    );
    
    const total = totalResult?.total || 0;
    
    return {
      data: expenses,
      total,
      page: Math.floor(offset / limit) + 1,
      limit
    };
  }

  /**
   * Get expense by ID
   */
  async getExpenseById(id: number): Promise<Expense | null> {
    if (!id || typeof id !== 'number') {
      throw new Error('Valid expense ID is required');
    }

    return databaseService.getOne<Expense>(
      `SELECT expenses.*, ${RECEIPT_COUNT} FROM expenses WHERE id = ?`, [id]
    );
  }

  /**
   * Create new expense
   */
  async createExpense(expenseData: {
    amount: number;
    description?: string;
    category?: string;
    date: string;
    vendor?: string;
    status?: ExpenseStatus;
    notes?: string;
    receipt_url?: string;
    is_billable: boolean | undefined;
    client_id: number | undefined;
    project?: string;
  }): Promise<number> {
    if (!expenseData) {
      throw new Error('Expense data is required');
    }

    // Validate required fields
    if (!expenseData.amount || typeof expenseData.amount !== 'number' || toCents(expenseData.amount) <= 0) {
      throw new Error('Valid expense amount is required');
    }

    if (!expenseData.date || typeof expenseData.date !== 'string') {
      throw new Error('Expense date is required');
    }

    assertKnownStatus(expenseData.status);

    // Validate date format
    if (!this.isValidDate(expenseData.date)) {
      throw new Error('Invalid date format');
    }

    // Validate client exists if client_id provided
    if (expenseData.client_id && !(await this.clientExists(expenseData.client_id))) {
      throw new Error('Specified client does not exist');
    }

    await assertOpen([], expenseFigures(expenseData));

    // Get next expense ID
    const nextId = await databaseService.getNextSequence('expenses');
    
    // Prepare expense data
    const now = utcNow();
    const expenseRecord = {
      id: nextId,
      amount: toCents(expenseData.amount),
      description: expenseData.description || '',
      category: expenseData.category || null,
      date: expenseData.date,
      vendor: expenseData.vendor || null,
      status: expenseData.status || 'pending',
      notes: expenseData.notes || null,
      receipt_url: expenseData.receipt_url || null,
      is_billable: expenseData.is_billable ? 1 : 0,
      client_id: expenseData.client_id || null,
      project: expenseData.project || null,
      created_at: now,
      updated_at: now
    };

    // Create expense
    await databaseService.executeQuery(`
      INSERT INTO expenses (
        id, amount, description, category, date, vendor, status, notes, receipt_url,
        is_billable, client_id, project, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      expenseRecord.id, expenseRecord.amount, expenseRecord.description,
      expenseRecord.category, expenseRecord.date, expenseRecord.vendor,
      expenseRecord.status, expenseRecord.notes, expenseRecord.receipt_url,
      expenseRecord.is_billable, expenseRecord.client_id, expenseRecord.project,
      expenseRecord.created_at, expenseRecord.updated_at
    ]);

    return nextId;
  }

  /**
   * Update expense
   */
  async updateExpense(id: number, expenseData: Partial<{
    amount: number;
    description: string;
    category: string;
    date: string;
    vendor: string;
    status: ExpenseStatus;
    notes: string;
    receipt_url: string;
    is_billable: boolean;
    client_id: number;
    project: string;
  }>): Promise<number> {
    if (!id || typeof id !== 'number') {
      throw new Error('Valid expense ID is required');
    }

    if (!expenseData || typeof expenseData !== 'object') {
      throw new Error('Expense data is required');
    }

    // Check if expense exists
    const existingExpense = await this.getExpenseById(id);
    if (!existingExpense) {
      throw new Error('Expense not found');
    }

    // Validate amount if provided
    if (expenseData.amount !== undefined && 
        (typeof expenseData.amount !== 'number' || toCents(expenseData.amount) <= 0)) {
      throw new Error('Valid expense amount is required');
    }
    assertKnownStatus(expenseData.status);

    // Validate date if provided
    if (expenseData.date && !this.isValidDate(expenseData.date)) {
      throw new Error('Invalid date format');
    }

    // Validate client exists if client_id provided
    if (expenseData.client_id && !(await this.clientExists(expenseData.client_id))) {
      throw new Error('Specified client does not exist');
    }

    // Filter allowed fields
    const allowedFields = [
      'amount', 'description', 'category', 'date', 'vendor', 'status', 'notes',
      'receipt_url', 'is_billable', 'client_id', 'project'
    ];
    
    const updateData: Record<string, unknown> = {};
    allowedFields.forEach(field => {
      if (expenseData[field as keyof typeof expenseData] !== undefined) {
        let value = expenseData[field as keyof typeof expenseData];
        
        // Handle boolean conversion for is_billable
        if (field === 'is_billable' && typeof value === 'boolean') {
          value = value ? 1 : 0;
        }
        
        updateData[field] = value;
      }
    });
    if (expenseData.amount !== undefined) updateData.amount = toCents(expenseData.amount);

    if (Object.keys(updateData).length === 0) {
      throw new Error('No valid fields to update');
    }

    await assertOpen(expenseFigures(existingExpense), expenseFigures({ ...existingExpense, ...updateData }));

    const success = await databaseService.updateRecord('expenses', id, updateData);
    return success ? 1 : 0;
  }

  /**
   * Delete expense
   */
  async deleteExpense(id: number): Promise<number> {
    if (!id || typeof id !== 'number') {
      throw new Error('Valid expense ID is required');
    }

    // Check if expense exists
    const existingExpense = await this.getExpenseById(id);
    if (!existingExpense) {
      throw new Error('Expense not found');
    }

    assertEvidenceStays([existingExpense]);
    await assertOpen(expenseFigures(existingExpense), []);

    const success = await databaseService.deleteById('expenses', id);
    return success ? 1 : 0;
  }

  /**
   * Delete several expenses
   */
  async bulkDeleteExpenses(expenseIds: number[]): Promise<number> {
    const placeholders = await this.requireExpenses(expenseIds);
    const doomed = await databaseService.getMany<Expense>(
      `SELECT expenses.*, ${RECEIPT_COUNT} FROM expenses WHERE id IN (${placeholders})`,
      expenseIds
    );
    assertEvidenceStays(doomed);
    await assertOpen(doomed.flatMap(expenseFigures), []);
    const result = await databaseService.executeQuery(
      `DELETE FROM expenses WHERE id IN (${placeholders})`,
      expenseIds
    );
    return result.changes;
  }

  /**
   * Set the category and/or vendor of several expenses
   */
  async bulkUpdateExpenses(expenseIds: number[], updates: { category?: string; vendor?: string }): Promise<number> {
    const fields = Object.entries(updates ?? {});
    const allowed = fields.every(([field, value]) =>
      (field === 'category' || field === 'vendor') && typeof value === 'string' && value !== '');
    if (fields.length === 0 || !allowed) {
      throw new Error('updates must set a category or a vendor');
    }

    const placeholders = await this.requireExpenses(expenseIds);
    const current = await databaseService.getMany<Expense>(
      `SELECT * FROM expenses WHERE id IN (${placeholders})`, expenseIds
    );
    await assertOpen(
      current.flatMap(expenseFigures),
      current.flatMap(expense => expenseFigures({ ...expense, ...updates }))
    );
    const result = await databaseService.executeQuery(
      `UPDATE expenses SET ${fields.map(([field]) => `${field} = ?`).join(', ')}, ` +
        `updated_at = ${databaseService.dialect.now()} WHERE id IN (${placeholders})`,
      [...fields.map(([, value]) => value), ...expenseIds]
    );
    return result.changes;
  }

  /** The placeholder list for a bulk statement, once every id is known to exist. */
  private async requireExpenses(expenseIds: number[]): Promise<string> {
    if (!Array.isArray(expenseIds) || expenseIds.length === 0) {
      throw new Error('expenseIds must be a non-empty array');
    }
    if (expenseIds.length > 500) {
      throw new Error('Maximum 500 expenses can be changed at once');
    }
    if (!expenseIds.every(id => Number.isInteger(id) && id > 0)) {
      throw new Error('All expense IDs must be valid numbers');
    }

    const placeholders = expenseIds.map(() => '?').join(',');
    const existing = await databaseService.getMany<{ id: number }>(
      `SELECT id FROM expenses WHERE id IN (${placeholders})`,
      expenseIds
    );
    if (existing.length !== expenseIds.length) {
      throw new Error('One or more expense IDs not found');
    }

    return placeholders;
  }

  /**
   * Get expenses by category
   */
  async getExpensesByCategory(category: string, options: ServiceOptions = {}): Promise<Expense[]> {
    if (!category || typeof category !== 'string') {
      throw new Error('Valid category is required');
    }

    const { limit = 100, offset = 0 } = options;

    return databaseService.getMany<Expense>(`
      SELECT * FROM expenses 
      WHERE category = ?
      ORDER BY date DESC
      LIMIT ? OFFSET ?
    `, [category, limit, offset]);
  }

  /**
   * Get billable expenses
   */
  async getBillableExpenses(clientId?: number, options: ServiceOptions = {}): Promise<Expense[]> {
    const { limit = 100, offset = 0 } = options;
    
    let query = 'SELECT * FROM expenses WHERE is_billable = 1';
    const params: (string | number | null | boolean)[] = [];

    if (clientId) {
      query += ' AND client_id = ?';
      params.push(clientId);
    }

    query += ' ORDER BY date DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);

    return databaseService.getMany<Expense>(query, params);
  }

  /**
   * Get expenses by date range
   */
  async getExpensesByDateRange(
    startDate: string, 
    endDate: string, 
    options: ServiceOptions = {}
  ): Promise<Expense[]> {
    if (!startDate || !endDate) {
      throw new Error('Start date and end date are required');
    }

    const { limit = 100, offset = 0 } = options;

    return databaseService.getMany<Expense>(`
      SELECT * FROM expenses 
      WHERE date >= ? AND date <= ?
      ORDER BY date DESC
      LIMIT ? OFFSET ?
    `, [startDate, endDate, limit, offset]);
  }

  /**
   * Get expense categories
   */
  async getExpenseCategories(): Promise<Array<{category: string; count: number; total: number}>> {
    return databaseService.getMany<{category: string; count: number; total: number}>(`
      SELECT 
        category,
        COUNT(*) as count,
        SUM(amount) as total
      FROM expenses 
      WHERE category IS NOT NULL
      GROUP BY category
      ORDER BY total DESC
    `);
  }

  /**
   * Get expense statistics
   */
  async getExpenseStats(filters: {
    date_from?: string;
    date_to?: string;
  } = {}): Promise<{
    total: number;
    totalAmount: number;
    billableAmount: number;
    nonBillableAmount: number;
    byCategory: Record<string, {count: number; amount: number}>;
    monthlyTrend: Array<{month: string; count: number; amount: number}>;
  }> {
    const { date_from, date_to } = filters;
    
    let baseCondition = '';
    const params: (string | number | null | boolean)[] = [];

    if (date_from || date_to) {
      const conditions: string[] = [];
      
      if (date_from) {
        conditions.push('date >= ?');
        params.push(date_from);
      }
      
      if (date_to) {
        conditions.push('date <= ?');
        params.push(date_to);
      }
      
      baseCondition = ' WHERE ' + conditions.join(' AND ');
    }

    // SQLite's strftime has no MySQL counterpart, and the two spell relative
    // dates differently. Both come from the dialect so the monthly buckets carry
    // identical keys on either backend — the frontend indexes the payload by them.
    const monthOf = databaseService.dialect.formatMonth('date');
    const lastYear = databaseService.dialect.todayMinus(12, 'month');

    // Get basic stats, category breakdown, and monthly trend concurrently (independent reads)
    const [basicStats, categoryData, monthlyTrend] = await Promise.all([
      databaseService.getOne<{
        total: number;
        totalAmount: number;
        billableAmount: number;
        nonBillableAmount: number;
      }>(`
        SELECT
          COUNT(*) as total,
          SUM(amount) as totalAmount,
          SUM(CASE WHEN is_billable = 1 THEN amount ELSE 0 END) as billableAmount,
          SUM(CASE WHEN is_billable = 0 THEN amount ELSE 0 END) as nonBillableAmount
        FROM expenses${baseCondition}
      `, params),
      databaseService.getMany<{category: string; count: number; amount: number}>(`
        SELECT
          category,
          COUNT(*) as count,
          SUM(amount) as amount
        FROM expenses${baseCondition}
          ${baseCondition ? ' AND' : ' WHERE'} category IS NOT NULL
        GROUP BY category
        ORDER BY amount DESC
      `, params),
      databaseService.getMany<{month: string; count: number; amount: number}>(`
        SELECT
          ${monthOf} as month,
          COUNT(*) as count,
          SUM(amount) as amount
        FROM expenses
        WHERE date >= ${lastYear}${baseCondition ? ' AND ' + baseCondition.substring(7) : ''}
        GROUP BY ${monthOf}
        ORDER BY month DESC
        LIMIT 12
      `, params)
    ]);

    const byCategory: Record<string, {count: number; amount: number}> = {};
    categoryData.forEach(row => {
      if (row.category) {
        byCategory[row.category] = {
          count: row.count,
          amount: row.amount
        };
      }
    });

    return {
      total: basicStats?.total || 0,
      totalAmount: basicStats?.totalAmount || 0,
      billableAmount: basicStats?.billableAmount || 0,
      nonBillableAmount: basicStats?.nonBillableAmount || 0,
      byCategory,
      monthlyTrend
    };
  }

  /**
   * Search expenses
   */
  async searchExpenses(searchTerm: string, options: ServiceOptions = {}): Promise<Expense[]> {
    if (!searchTerm || typeof searchTerm !== 'string') {
      return [];
    }

    const { limit = 50, offset = 0 } = options;
    const searchPattern = `%${searchTerm}%`;

    return databaseService.getMany<Expense>(`
      SELECT * FROM expenses
      WHERE (description LIKE ? OR vendor LIKE ? OR notes LIKE ? OR category LIKE ?)
      ORDER BY 
        CASE 
          WHEN description = ? THEN 1
          WHEN vendor = ? THEN 2
          ELSE 3
        END,
        date DESC
      LIMIT ? OFFSET ?
    `, [
      searchPattern, searchPattern, searchPattern, searchPattern,
      searchTerm, searchTerm,
      limit, offset
    ]);
  }

  /**
   * Check if expense exists
   */
  async expenseExists(id: number): Promise<boolean> {
    if (!id || typeof id !== 'number') {
      return false;
    }

    return databaseService.exists('expenses', 'id', id);
  }

  /**
   * Check if client exists (helper method)
   */
  private async clientExists(clientId: number): Promise<boolean> {
    if (!clientId || typeof clientId !== 'number') {
      return false;
    }

    return databaseService.exists('clients', 'id', clientId);
  }

  /**
   * Validate date format
   */
  private isValidDate(dateString: string): boolean {
    return isCalendarDay(dateString);
  }
}

// Export singleton instance
export const expenseService = new ExpenseService();