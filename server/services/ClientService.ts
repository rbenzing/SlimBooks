// Client Service - Domain-specific service for client operations
// Handles all client-related business logic and database operations

import { databaseService } from '../core/DatabaseService.js';
import { keepBilledClient } from './billedClient.util.js';
import { type Client, type ServiceOptions } from '../types/index.js';
import { utcNow, utcTimestampDaysAgo } from '../utils/utcTime.util.js';
import { isValidEmail } from '../utils/email.util.js';

/**
 * Client Service
 * Manages client-related operations with proper validation and security
 */
export class ClientService {
  /**
   * Get all clients
   */
  async getAllClients(options: ServiceOptions = {}): Promise<Client[]> {
    const { limit = 100, offset = 0 } = options;

    return databaseService.getMany<Client>(`
      SELECT * FROM clients
      WHERE deleted_at IS NULL
      ORDER BY created_at DESC
      LIMIT ? OFFSET ?
    `, [limit, offset]);
  }

  /**
   * Get client by ID
   */
  async getClientById(id: number): Promise<Client | null> {
    if (!id || typeof id !== 'number') {
      throw new Error('Valid client ID is required');
    }

    return databaseService.getOne<Client>('SELECT * FROM clients WHERE id = ? AND deleted_at IS NULL', [id]);
  }

  /**
   * Create new client
   */
  async createClient(clientData: {
    name: string;
    first_name?: string;
    last_name?: string;
    email?: string;
    phone?: string;
    address?: string;
    city?: string;
    state?: string;
    zipCode?: string;
    country?: string;
    company?: string;
    tax_id?: string;
    notes?: string;
  }): Promise<number> {
    if (!clientData) {
      throw new Error('Client data is required');
    }

    // Validate required fields
    if (!clientData.name || typeof clientData.name !== 'string') {
      throw new Error('Client name is required');
    }

    // Validate email format if provided
    if (clientData.email && !isValidEmail(clientData.email)) {
      throw new Error('Invalid email format');
    }

    // Check if client with same email already exists (if email provided)
    if (clientData.email) {
      const existingClient = await databaseService.getOne<{id: number}>(
        'SELECT id FROM clients WHERE email = ? AND deleted_at IS NULL',
        [clientData.email]
      );
      if (existingClient) {
        throw new Error('Client with this email already exists');
      }
    }

    // Get next client ID
    const nextId = await databaseService.getNextSequence('clients');
    
    // Prepare client data
    const now = utcNow();
    const clientRecord = {
      id: nextId,
      name: clientData.name,
      first_name: clientData.first_name || null,
      last_name: clientData.last_name || null,
      email: clientData.email || null,
      phone: clientData.phone || null,
      address: clientData.address || null,
      city: clientData.city || null,
      state: clientData.state || null,
      zipCode: clientData.zipCode || null,
      country: clientData.country || null,
      company: clientData.company || null,
      tax_id: clientData.tax_id || null,
      notes: clientData.notes || null,
      created_at: now,
      updated_at: now
    };

    // Create client
    await databaseService.executeQuery(`
      INSERT INTO clients (
        id, name, first_name, last_name, email, phone, company, address, city, state,
        zipCode, country, tax_id, notes, stripe_customer_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      clientRecord.id, clientRecord.name, clientRecord.first_name, clientRecord.last_name,
      clientRecord.email, clientRecord.phone, clientRecord.company, clientRecord.address,
      clientRecord.city, clientRecord.state, clientRecord.zipCode, clientRecord.country,
      clientRecord.tax_id, clientRecord.notes, null, clientRecord.created_at, clientRecord.updated_at
    ]);

    return nextId;
  }

  /**
   * Update client
   */
  async updateClient(id: number, clientData: Partial<{
    name: string;
    first_name: string;
    last_name: string;
    email: string;
    phone: string;
    address: string;
    city: string;
    state: string;
    zipCode: string;
    country: string;
    company: string;
    tax_id: string;
    notes: string;
  }>): Promise<number> {
    if (!id || typeof id !== 'number') {
      throw new Error('Valid client ID is required');
    }

    if (!clientData || typeof clientData !== 'object') {
      throw new Error('Client data is required');
    }

    // Check if client exists
    const existingClient = await this.getClientById(id);
    if (!existingClient) {
      throw new Error('Client not found');
    }

    // Validate email if being updated
    if (clientData.email) {
      if (!isValidEmail(clientData.email)) {
        throw new Error('Invalid email format');
      }

      // Check email uniqueness if email is being changed
      if (clientData.email !== existingClient.email) {
        const emailExists = await databaseService.getOne<{id: number}>(
          'SELECT id FROM clients WHERE email = ? AND id != ? AND deleted_at IS NULL',
          [clientData.email, id]
        );
        if (emailExists) {
          throw new Error('Email is already in use by another client');
        }
      }
    }

    // Filter allowed fields.
    //
    // `tax_id` and `notes` belong here because createClient writes them and the
    // updateClient validation chain checks their length — leaving them out meant
    // the API accepted a tax ID, answered success, and changed nothing. A field
    // the contract advertises must appear in this list or in neither place.
    const allowedFields = [
      'name', 'first_name', 'last_name', 'email', 'phone', 'company', 'address', 'city', 'state',
      'zipCode', 'country', 'tax_id', 'notes', 'stripe_customer_id'
    ];
    
    const updateData: Record<string, unknown> = {};
    allowedFields.forEach(field => {
      if (clientData[field as keyof typeof clientData] !== undefined) {
        const value = clientData[field as keyof typeof clientData];
        
        updateData[field] = value;
      }
    });

    if (Object.keys(updateData).length === 0) {
      throw new Error('No valid fields to update');
    }

    return databaseService.withTransaction(async () => {
      await keepBilledClient(existingClient);
      const success = await databaseService.updateRecord('clients', id, updateData);
      return success ? 1 : 0;
    });
  }

  /**
   * Delete client
   */
  async deleteClient(id: number): Promise<number> {
    if (!id || typeof id !== 'number') {
      throw new Error('Valid client ID is required');
    }

    // Check if client exists
    const existingClient = await this.getClientById(id);
    if (!existingClient) {
      throw new Error('Client not found');
    }

    // Check if client has associated invoices
    const invoiceCount = await databaseService.getOne<{count: number}>(
      'SELECT COUNT(*) as count FROM invoices WHERE client_id = ?',
      [id]
    );

    if (invoiceCount && invoiceCount.count > 0) {
      throw new Error('Cannot delete client with existing invoices. Archive the client instead.');
    }

    // The foreign key cascades, so deleting would silently drop a live schedule;
    // soft delete would leave it billing a client who is gone.
    const activeTemplates = await databaseService.getOne<{count: number}>(
      'SELECT COUNT(*) as count FROM recurring_invoice_templates WHERE client_id = ? AND is_active = 1',
      [id]
    );

    if (activeTemplates && activeTemplates.count > 0) {
      throw new Error('Cannot delete client with active recurring templates. Deactivate or delete them first.');
    }

    // Use setting-based delete (checks data.clients_soft_delete_enabled setting)
    // Default is hard delete if setting doesn't exist
    const success = await databaseService.deleteWithSetting('clients', id, 'clients');
    return success ? 1 : 0;
  }

  /**
   * Search clients
   */
  async searchClients(searchTerm: string, options: ServiceOptions = {}): Promise<Client[]> {
    if (!searchTerm || typeof searchTerm !== 'string') {
      return [];
    }

    const { limit = 50, offset = 0 } = options;
    const searchPattern = `%${searchTerm}%`;

    return databaseService.getMany<Client>(`
      SELECT * FROM clients
      WHERE (name LIKE ? OR email LIKE ? OR company LIKE ? OR phone LIKE ?)
        AND deleted_at IS NULL
      ORDER BY 
        CASE 
          WHEN name = ? THEN 1
          WHEN email = ? THEN 2
          WHEN company = ? THEN 3
          ELSE 4
        END,
        created_at DESC
      LIMIT ? OFFSET ?
    `, [
      searchPattern, searchPattern, searchPattern, searchPattern,
      searchTerm, searchTerm, searchTerm,
      limit, offset
    ]);
  }

  /**
   * Get active clients
   */
  async getActiveClients(options: ServiceOptions = {}): Promise<Client[]> {
    const { limit = 100, offset = 0 } = options;

    return databaseService.getMany<Client>(`
      SELECT * FROM clients
      WHERE deleted_at IS NULL
      ORDER BY name ASC
      LIMIT ? OFFSET ?
    `, [limit, offset]);
  }

  /**
   * Archive/Unarchive client.
   *
   * This used to return 1 without touching the database, explaining itself with
   * "since we removed is_active column". The column was never removed: it is in
   * tables.schema.ts, carries its own index, is written by the seed data, is
   * validated on both create and update, and appears in the frontend's Client
   * type. Archiving a client reported success and did nothing.
   *
   * Stored as 0/1 rather than a boolean because SQLite has no boolean type and
   * the column is INTEGER on both backends.
   */
  async toggleClientStatus(id: number, isActive: boolean): Promise<number> {
    if (!id || typeof id !== 'number') {
      throw new Error('Valid client ID is required');
    }

    const existingClient = await this.getClientById(id);
    if (!existingClient) {
      throw new Error('Client not found');
    }

    // updateRecord stamps updated_at itself, which matters here because MySQL
    // cannot carry a trigger that updates its own table.
    const success = await databaseService.updateRecord('clients', id, {
      is_active: isActive ? 1 : 0
    });

    return success ? 1 : 0;
  }

  /**
   * Get clients by country
   */
  async getClientsByCountry(country: string, options: ServiceOptions = {}): Promise<Client[]> {
    if (!country || typeof country !== 'string') {
      throw new Error('Valid country is required');
    }

    const { limit = 100, offset = 0 } = options;

    return databaseService.getMany<Client>(`
      SELECT * FROM clients
      WHERE country = ? AND deleted_at IS NULL
      ORDER BY name ASC
      LIMIT ? OFFSET ?
    `, [country, limit, offset]);
  }

  /**
   * Get client statistics
   */
  async getClientStats(): Promise<{
    total: number;
    active: number;
    inactive: number;
    withEmail: number;
    withPhone: number;
    byCountry: Record<string, number>;
  }> {
    const total = (await databaseService.getOne<{count: number}>(
      'SELECT COUNT(*) as count FROM clients WHERE deleted_at IS NULL'
    ))?.count || 0;

    const active = total; // All clients are considered active now
    const inactive = 0;

    const withEmail = (await databaseService.getOne<{count: number}>(
      'SELECT COUNT(*) as count FROM clients WHERE email IS NOT NULL AND deleted_at IS NULL'
    ))?.count || 0;

    const withPhone = (await databaseService.getOne<{count: number}>(
      'SELECT COUNT(*) as count FROM clients WHERE phone IS NOT NULL AND deleted_at IS NULL'
    ))?.count || 0;

    // Get country distribution
    const countryData = await databaseService.getMany<{country: string; count: number}>(
      'SELECT country, COUNT(*) as count FROM clients WHERE country IS NOT NULL AND deleted_at IS NULL GROUP BY country ORDER BY count DESC'
    );

    const byCountry: Record<string, number> = {};
    countryData.forEach(row => {
      if (row.country) {
        byCountry[row.country] = row.count;
      }
    });

    return {
      total,
      active,
      inactive,
      withEmail,
      withPhone,
      byCountry
    };
  }

  /**
   * Get clients with recent invoices
   */
  async getClientsWithRecentActivity(days: number = 30, options: ServiceOptions = {}): Promise<Client[]> {
    const { limit = 50, offset = 0 } = options;

    // Bind the cutoff rather than splicing the window into the SQL: the
    // statement text stays constant (so it caches) and no caller can reach the
    // query string.
    //
    // The window used to be bound as a SQLite modifier ('-30 days') consumed by
    // datetime('now', ?). MySQL cannot express that at all — INTERVAL takes no
    // placeholder — so the cutoff is computed here and bound as a timestamp.
    // utcTimestampDaysAgo renders the same shape the column holds, so the
    // lexicographic comparison is the chronological one, and both properties
    // this used to have are preserved on both backends.
    const cutoff = utcTimestampDaysAgo(days);

    return databaseService.getMany<Client>(`
      SELECT DISTINCT c.* FROM clients c
      INNER JOIN invoices i ON c.id = i.client_id
      WHERE i.created_at > ?
        AND c.deleted_at IS NULL
      ORDER BY c.name ASC
      LIMIT ? OFFSET ?
    `, [cutoff, limit, offset]);
  }

  /**
   * Check if client exists
   */
  async clientExists(id: number): Promise<boolean> {
    if (!id || typeof id !== 'number') {
      return false;
    }

    return databaseService.exists('clients', 'id', id);
  }

  /**
   * Check if email is already in use
   */
  async emailExists(email: string, excludeId?: number): Promise<boolean> {
    if (!email || typeof email !== 'string') {
      return false;
    }

    if (excludeId) {
      const client = await databaseService.getOne<{id: number}>(
        'SELECT id FROM clients WHERE email = ? AND id != ? AND deleted_at IS NULL',
        [email, excludeId]
      );
      return !!client;
    }

    return databaseService.exists('clients', 'email', email);
  }
}

// Export singleton instance
export const clientService = new ClientService();