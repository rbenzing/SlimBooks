import { useState, useEffect } from 'react';
import { Plus, Edit, Trash2, Ban, Eye, DollarSign, Calendar, User, Search, LayoutGrid, Table, FileText } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { authenticatedFetch, apiDelete } from '@/utils/api';
import { InvoiceViewModal } from './InvoiceViewModal';
import { PaginationControls } from '../ui/PaginationControls';
import { DateRangeFilter } from '../ui/DateRangeFilter';
import { usePagination } from '@/hooks/usePagination';
import { getStatusColor } from '@/utils/themeUtils.util';
import { filterByDateRange, getDateRangeForPeriod } from '@/utils/data';
import { formatDateSync } from '@/components/ui/FormattedDate';
import { FormattedCurrency } from '@/components/ui/FormattedCurrency';
import { getInvoiceTotal, isBillableInvoice } from '@/utils/business/invoice.util';
import { markInvoicePaid } from '@/utils/payment.util';
import { useFiscalSettings } from '@/hooks/useFiscalSettings.hook';
import { useRememberedPeriod } from '@/hooks/useRememberedPeriod.hook';
import { toast } from 'sonner';
import { type Invoice } from '@/types';
import { LoadError } from '@/components/ui/LoadError.cpt';

export const InvoicesTab = () => {
  const navigate = useNavigate();
  const { fiscalYearStartMonth } = useFiscalSettings();
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [viewingInvoice, setViewingInvoice] = useState<Invoice | null>(null);
  const [isViewModalOpen, setIsViewModalOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [clientFilter, setClientFilter] = useState('all');
  const [dateFilter, customDateRange, setDateFilter] = useRememberedPeriod('invoices');
  const [viewMode, setViewMode] = useState<'panel' | 'table'>('panel');

  const [loadFailed, setLoadFailed] = useState(false);

  const loadInvoices = async () => {
    try {
      const response = await authenticatedFetch('/api/invoices');
      if (response.ok) {
        const data = await response.json();
        // Invoice service returns { invoices: [...], pagination: {...} }
        setInvoices(data.data?.invoices || []);
        setLoadFailed(false);
      } else {
        throw new Error('Failed to load invoices');
      }
    } catch (error) {
      console.error('Error loading invoices:', error);
      setLoadFailed(true);
    }
  };

  useEffect(() => {
    // State is only set after the awaited request resolves, never synchronously in the effect body
    const loadOnMount = async () => {
      await loadInvoices();
    };
    loadOnMount();
  }, []);

  const filteredInvoices = invoices.filter(invoice => {
    const matchesSearch = (invoice.invoice_number || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
                         (invoice.client_name || '').toLowerCase().includes(searchTerm.toLowerCase());
    const matchesStatus = statusFilter === 'all' || invoice.status === statusFilter;
    const matchesClient = clientFilter === 'all' || invoice.client_name === clientFilter;
    
    return matchesSearch && matchesStatus && matchesClient;
  });

  // Apply date filtering
  const dateFilteredInvoices = (() => {
    if (dateFilter === 'custom' && customDateRange) {
      return filterByDateRange(filteredInvoices, customDateRange, 'issue_date');
    } else {
      const dateRange = getDateRangeForPeriod(dateFilter, fiscalYearStartMonth, new Date());
      return filterByDateRange(filteredInvoices, dateRange, 'issue_date');
    }
  })();

  const uniqueClients = [...new Set(invoices.map(invoice => invoice.client_name).filter(Boolean))];

  // Use pagination hook
  const pagination = usePagination({
    data: dateFilteredInvoices,
    searchTerm,
    filters: { statusFilter, clientFilter, dateFilter }
  });

  const totalInvoices = dateFilteredInvoices.length;
  const totalAmount = dateFilteredInvoices.filter(isBillableInvoice).reduce((sum, invoice) => sum + getInvoiceTotal(invoice), 0);
  const paidAmount = dateFilteredInvoices
    .filter(invoice => invoice.status === 'paid')
    .reduce((sum, invoice) => sum + getInvoiceTotal(invoice), 0);
  const pendingAmount = dateFilteredInvoices
    .filter(invoice => invoice.status === 'sent' || invoice.status === 'overdue')
    .reduce((sum, invoice) => sum + getInvoiceTotal(invoice), 0);

  const handleDelete = async (id: number) => {
    if (confirm('Are you sure you want to delete this invoice?')) {
      try {
        const response = await apiDelete(`/api/invoices/${id}`);
        if (response.success) {
          await loadInvoices();
          toast.success('Invoice deleted successfully');
        } else {
          throw new Error(response.error || 'Failed to delete invoice');
        }
      } catch (error) {
        console.error('Error deleting invoice:', error);
        toast.error(error instanceof Error ? error.message : 'Failed to delete invoice');
      }
    }
  };

  const handleCancel = async (id: number) => {
    if (!confirm('Cancel this invoice? It stays in your records but no longer counts.')) return;
    try {
      const response = await authenticatedFetch(`/api/invoices/${id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'cancelled' })
      });
      const result = await response.json();
      if (!result.success) throw new Error(result.error || 'Failed to cancel invoice');
      await loadInvoices();
      toast.success('Invoice cancelled');
    } catch (error) {
      console.error('Error cancelling invoice:', error);
      toast.error(error instanceof Error ? error.message : 'Failed to cancel invoice');
    }
  };

  /** A draft is deleted; an issued invoice is cancelled; a paid one is neither. */
  const removeButton = (invoice: Invoice) => {
    if (invoice.status === 'paid' || invoice.status === 'cancelled') return null;
    const isDraft = invoice.status === 'draft';
    return (
      <button
        onClick={() => (isDraft ? handleDelete(invoice.id) : handleCancel(invoice.id))}
        className="p-1 text-muted-foreground hover:text-red-600"
        title={isDraft ? 'Delete draft' : 'Cancel invoice'}
      >
        {isDraft ? <Trash2 className="h-4 w-4" /> : <Ban className="h-4 w-4" />}
      </button>
    );
  };

  const handleEdit = (invoice: Invoice) => {
    navigate(`/invoices/edit/${invoice.id}`);
  };

  const handleView = (invoice: Invoice) => {
    setViewingInvoice(invoice);
    setIsViewModalOpen(true);
  };

  const handleCreateNew = () => {
    // Route through the router; window.location.href forces a full reload,
    // discarding app state and re-downloading the bundle.
    navigate('/invoices/create');
  };

  const handleMarkAsPaid = async (invoice: Invoice) => {
    try {
      const success = await markInvoicePaid(invoice);
      
      if (success) {
        // Reload invoices to show updated status
        await loadInvoices();
        
        // Close the modal
        setIsViewModalOpen(false);
        setViewingInvoice(null);
      }
    } catch (error) {
      console.error('Error marking invoice as paid:', error);
      toast.error(error instanceof Error ? error.message : 'Failed to mark invoice as paid');
    }
  };

  const renderPanelView = () => (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
      {pagination.paginatedData.map((invoice) => (
        <div key={invoice.id} className="bg-card rounded-lg shadow-xs border border-border p-6">
          <div className="flex justify-between items-start mb-4">
            <div>
              <h3 className="font-semibold text-foreground">{invoice.invoice_number || `Invoice #${invoice.id}`}</h3>
              <p className="text-sm text-muted-foreground">{invoice.client_name}</p>
            </div>
            <div className="flex space-x-2">
              <button
                onClick={() => handleView(invoice)}
                className="p-1 text-muted-foreground hover:text-white"
                title="View Invoice"
              >
                <Eye className="h-4 w-4" />
              </button>
              <button
                onClick={() => handleEdit(invoice)}
                className="p-1 text-muted-foreground hover:text-blue-600"
              >
                <Edit className="h-4 w-4" />
              </button>
              {removeButton(invoice)}
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex items-center text-sm text-muted-foreground">
              <DollarSign className="h-4 w-4 mr-2" />
              <span><FormattedCurrency amount={getInvoiceTotal(invoice)} /></span>
            </div>

            <div className="flex items-center text-sm text-muted-foreground">
              <Calendar className="h-4 w-4 mr-2" />
              <span>{formatDateSync(invoice.issue_date)}</span>
            </div>

            <div className="flex items-center text-sm text-muted-foreground">
              <User className="h-4 w-4 mr-2" />
              <span>{invoice.client_name}</span>
            </div>
          </div>

          <div className="mt-4 pt-4 border-t border-border">
            <div className="flex justify-between items-center">
              <span className="text-xs text-muted-foreground">
                Created {formatDateSync(invoice.created_at)}
              </span>
              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${getStatusColor(invoice.status || 'draft')}`}>
                {invoice.status ? invoice.status.charAt(0).toUpperCase() + invoice.status.slice(1) : 'Draft'}
              </span>
            </div>
          </div>
        </div>
      ))}
    </div>
  );

  const renderTableView = () => (
    <div className="bg-card rounded-lg shadow-xs border border-border overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left py-3 px-6 text-xs font-medium text-muted-foreground uppercase">Invoice #</th>
              <th className="text-left py-3 px-6 text-xs font-medium text-muted-foreground uppercase">Client</th>
              <th className="text-left py-3 px-6 text-xs font-medium text-muted-foreground uppercase">Amount</th>
              <th className="text-left py-3 px-6 text-xs font-medium text-muted-foreground uppercase">Status</th>
              <th className="text-left py-3 px-6 text-xs font-medium text-muted-foreground uppercase">Issued</th>
              <th className="text-left py-3 px-6 text-xs font-medium text-muted-foreground uppercase">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {pagination.paginatedData.map((invoice) => (
              <tr key={invoice.id}>
                <td className="py-4 px-6 text-sm font-medium text-card-foreground">
                  {invoice.invoice_number || `Invoice #${invoice.id}`}
                </td>
                <td className="py-4 px-6 text-sm text-card-foreground">{invoice.client_name}</td>
                <td className="py-4 px-6 text-sm font-medium text-card-foreground">
                  <FormattedCurrency amount={getInvoiceTotal(invoice)} />
                </td>
                <td className="py-4 px-6 text-sm">
                  <span className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${getStatusColor(invoice.status || 'draft')}`}>
                    {invoice.status ? invoice.status.charAt(0).toUpperCase() + invoice.status.slice(1) : 'Draft'}
                  </span>
                </td>
                <td className="py-4 px-6 text-sm text-card-foreground">
                  {formatDateSync(invoice.issue_date)}
                </td>
                <td className="py-4 px-6 text-sm">
                  <div className="flex space-x-2">
                    <button
                      onClick={() => handleView(invoice)}
                      className="p-1 text-muted-foreground hover:text-white"
                      title="View Invoice"
                    >
                      <Eye className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => handleEdit(invoice)}
                      className="p-1 text-muted-foreground hover:text-blue-600"
                    >
                      <Edit className="h-4 w-4" />
                    </button>
                    {removeButton(invoice)}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );

  if (loadFailed) return <LoadError title="Invoices" what="your invoices" />;

  return (
    <div>


      {/* Statistics Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-6 mb-6">
        <div className="bg-card p-6 rounded-lg shadow-xs border border-border">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-muted-foreground">Total Invoices</p>
              <p className="text-2xl font-bold text-blue-600">{totalInvoices}</p>
            </div>
            <FileText className="h-8 w-8 text-blue-600" />
          </div>
        </div>
        <div className="bg-card p-6 rounded-lg shadow-xs border border-border">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-muted-foreground">Total Amount</p>
              <p className="text-2xl font-bold text-foreground">
                <FormattedCurrency amount={totalAmount} />
              </p>
            </div>
            <Calendar className="h-8 w-8 text-green-600" />
          </div>
        </div>
        <div className="bg-card p-6 rounded-lg shadow-xs border border-border">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-muted-foreground">Paid Amount</p>
              <p className="text-2xl font-bold text-green-600">
                <FormattedCurrency amount={paidAmount} />
              </p>
            </div>
            <User className="h-8 w-8 text-orange-600" />
          </div>
        </div>
        <div className="bg-card p-6 rounded-lg shadow-xs border border-border">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-muted-foreground">Pending Amount</p>
              <p className="text-2xl font-bold text-yellow-600">
                <FormattedCurrency amount={pendingAmount} />
              </p>
            </div>
            <DollarSign className="h-8 w-8 text-yellow-600" />
          </div>
        </div>
      </div>

      {/* Search, Filters and View Toggle */}
      <div className="bg-card p-6 rounded-lg shadow-xs border border-border mb-6">
        <div className="flex justify-between items-center">
          {/* Left section - Search and Filters (80%) */}
          <div className="flex space-x-4 flex-1 mr-6">
            <div className="flex-1 relative max-w-md">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <input
                type="text"
                placeholder="Search invoices..."
                className="w-full pl-10 pr-4 py-2 bg-background border border-input rounded-lg text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-2 focus:ring-ring focus:border-transparent"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
            <select
              className="px-4 py-2 bg-background border border-input rounded-lg text-foreground focus:outline-hidden focus:ring-2 focus:ring-ring focus:border-transparent"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="all">All Status</option>
              <option value="draft">Draft</option>
              <option value="sent">Sent</option>
              <option value="paid">Paid</option>
            </select>
            <select
              className="px-4 py-2 bg-background border border-input rounded-lg text-foreground focus:outline-hidden focus:ring-2 focus:ring-ring focus:border-transparent"
              value={clientFilter}
              onChange={(e) => setClientFilter(e.target.value)}
            >
              <option value="all">All Clients</option>
              {uniqueClients.map(client => (
                <option key={client} value={client}>{client}</option>
              ))}
            </select>
            <DateRangeFilter
              value={dateFilter}
              customRange={customDateRange}
              onChange={setDateFilter}
              className="max-w-xs"
            />
          </div>
          
          {/* Right section - View Toggle (20%) */}
          <div className="flex space-x-2">
            <button
              onClick={() => setViewMode('panel')}
              className={`p-2 rounded-lg border ${
                viewMode === 'panel'
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-background text-muted-foreground border-input hover:bg-accent hover:text-accent-foreground'
              }`}
              title="Panel View"
            >
              <LayoutGrid className="h-4 w-4" />
            </button>
            <button
              onClick={() => setViewMode('table')}
              className={`p-2 rounded-lg border ${
                viewMode === 'table'
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-background text-muted-foreground border-input hover:bg-accent hover:text-accent-foreground'
              }`}
              title="Table View"
            >
              <Table className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Invoices Display */}
      {viewMode === 'panel' ? renderPanelView() : renderTableView()}

      {/* Pagination Controls */}
      <PaginationControls
        currentPage={pagination.currentPage}
        totalPages={pagination.totalPages}
        itemsPerPage={pagination.itemsPerPage}
        totalItems={pagination.totalItems}
        displayStart={pagination.displayStart}
        displayEnd={pagination.displayEnd}
        pageNumbers={pagination.pageNumbers}
        paginationSettings={pagination.paginationSettings}
        onPageChange={pagination.setCurrentPage}
        onItemsPerPageChange={pagination.setItemsPerPage}
        onNextPage={pagination.goToNextPage}
        onPrevPage={pagination.goToPrevPage}
        canGoNext={pagination.canGoNext}
        canGoPrev={pagination.canGoPrev}
        className="mt-6"
        itemType="invoices"
      />

      {dateFilteredInvoices.length === 0 && (
        <div className="col-span-full text-center py-12">
          <DollarSign className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
          <h3 className="text-lg font-medium text-foreground mb-2">No invoices found</h3>
          <p className="text-muted-foreground mb-4">
            {searchTerm || statusFilter !== 'all' || clientFilter !== 'all' || dateFilter !== 'this_year'
              ? 'Try adjusting your search or filters'
              : 'Create your first invoice to get started'
            }
          </p>
          {!searchTerm && statusFilter === 'all' && clientFilter === 'all' && dateFilter === 'this_year' && (
            <button
              onClick={handleCreateNew}
              className="inline-flex items-center px-4 py-2 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90"
            >
              <Plus className="h-4 w-4 mr-2" />
              Create Invoice
            </button>
          )}
        </div>
      )}

      {/* Invoice View Modal */}
      <InvoiceViewModal
        invoice={viewingInvoice}
        isOpen={isViewModalOpen}
        onClose={() => {
          setIsViewModalOpen(false);
          setViewingInvoice(null);
        }}
        onMarkAsPaid={handleMarkAsPaid}
      />
    </div>
  );
};
