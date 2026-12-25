
import { useState, useEffect, useMemo } from 'react';
import { DollarSign, Users, FileText, TrendingUp, Calendar, AlertCircle } from 'lucide-react';
import DashboardChart from './DashboardChart';
import { BackupWarning } from './BackupStatus';
import { DateRangeFilter } from './ui/DateRangeFilter';
import { authenticatedFetch } from '@/utils/api';
import { themeClasses, getIconColorClasses, getStatusColor } from '@/utils/themeUtils.util';
import { StatCard, StatCardGrid } from '@/components/ui/StatCard';
import { FormattedCurrency } from '@/components/ui/FormattedCurrency';
import { getInvoiceTotal } from '@/utils/business/invoice.util';
import { useFiscalSettings } from '@/hooks/useFiscalSettings.hook';
import { getDateRangeForPeriod, filterByDateRange, toCalendarDay, type DateRangePeriod } from '@/utils/data';
import { type DateRange, type Invoice, type Expense, type RevenueEntry } from '@/types';
import { PageLoadError } from '@/components/ui/LoadError.cpt';
import { isProfitCost } from '@shared/scheduleC.util';

export const DashboardOverview = () => {
  const { fiscalYearStartMonth, accountingMethod, isLoading: settingsLoading } = useFiscalSettings();
  const [revenue, setRevenue] = useState<RevenueEntry[]>([]);
  const [selectedPeriod, setSelectedPeriod] = useState<DateRangePeriod>('this_year');
  const [customRange, setCustomRange] = useState<DateRange | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadedData, setLoadedData] = useState({
    allInvoices: [] as Invoice[],
    allExpenses: [] as Expense[],
    totalClients: 0
  });

  const dateRange = useMemo(
    () => selectedPeriod === 'custom' && customRange
      ? customRange
      : getDateRangeForPeriod(selectedPeriod, fiscalYearStartMonth, new Date()),
    [selectedPeriod, customRange, fiscalYearStartMonth]
  );

  const handlePeriodChange = (period: DateRangePeriod, range?: DateRange): void => {
    setSelectedPeriod(period);
    setCustomRange(range);
  };

  const filteredInvoices = useMemo(
    () => filterByDateRange(loadedData.allInvoices, dateRange, 'issue_date'),
    [loadedData.allInvoices, dateRange]
  );

  const filteredExpenses = useMemo(
    () => filterByDateRange(loadedData.allExpenses, dateRange, 'date'),
    [loadedData.allExpenses, dateRange]
  );

  // Revenue comes from the server, so it is counted as the reports count it.
  const startDate = toCalendarDay(dateRange.start);
  const endDate = toCalendarDay(dateRange.end);
  useEffect(() => {
    if (settingsLoading) return;
    let current = true;
    const loadRevenue = async () => {
      try {
        const response = await authenticatedFetch('/api/reports/generate/revenue', {
          method: 'POST',
          body: JSON.stringify({ startDate, endDate, accountingMethod })
        });
        if (!response.ok) throw new Error('The server refused a dashboard request');
        const body = await response.json();
        if (current) setRevenue(body.data || []);
      } catch (error) {
        console.error('Error loading dashboard revenue:', error);
        if (current) setLoadFailed(true);
      }
    };
    loadRevenue();
    return () => { current = false; };
  }, [startDate, endDate, accountingMethod, settingsLoading]);

  const stats = useMemo(() => {
    const totalRevenue = revenue.reduce((sum, entry) => sum + entry.amount, 0);

    // 'pending' is not an InvoiceStatus, so this tile always read 0. It counts
    // invoices that are out with the client and still unpaid.
    const pendingInvoices = filteredInvoices.filter(
      invoice => invoice.status === 'sent' || invoice.status === 'overdue'
    ).length;
    const sentInvoices = filteredInvoices.filter(invoice => invoice.status === 'sent').length;
    const paidInvoices = filteredInvoices.filter(invoice => invoice.status === 'paid').length;
    const overdueInvoices = filteredInvoices.filter(invoice => invoice.status === 'overdue').length;
    const draftInvoices = filteredInvoices.filter(invoice => invoice.status === 'draft').length;

    const creditsRefunds = Math.abs(revenue.reduce(
      (sum, entry) => entry.amount < 0 ? sum + entry.amount : sum, 0));

    const totalExpenses = filteredExpenses.filter(isProfitCost).reduce((sum, expense) => sum + expense.amount, 0);
    const recentInvoices = filteredInvoices.slice(0, 5);

    return {
      totalRevenue,
      totalClients: loadedData.totalClients,
      totalInvoices: filteredInvoices.length,
      pendingInvoices,
      sentInvoices,
      paidInvoices,
      overdueInvoices,
      draftInvoices,
      totalExpenses,
      creditsRefunds,
      recentInvoices
    };
  }, [filteredInvoices, filteredExpenses, loadedData.totalClients, revenue]);

  useEffect(() => {
    const loadDashboardData = async () => {
      try {
        const [invoicesResponse, clientsResponse, expensesResponse] = await Promise.all([
          authenticatedFetch('/api/invoices'),
          authenticatedFetch('/api/clients'),
          authenticatedFetch('/api/expenses')
        ]);

        if (!invoicesResponse.ok || !clientsResponse.ok || !expensesResponse.ok) {
          throw new Error('The server refused a dashboard request');
        }
        const invoicesData = await invoicesResponse.json();
        const clientsData = await clientsResponse.json();
        const expensesData = await expensesResponse.json();

        const invoices = invoicesData.data?.invoices || [];
        const clients = clientsData.data || [];
        const expenses = expensesData.data?.data || [];

        setLoadedData({
          totalClients: clients.length,
          allInvoices: invoices,
          allExpenses: expenses
        });
      } catch (error) {
        console.error('Error loading dashboard data:', error);
        setLoadFailed(true);
      }
    };

    loadDashboardData();
  }, []);

  if (loadFailed) return <PageLoadError title="Dashboard" what="your figures" />;

  return (
    <div className={themeClasses.page}>
      <div className={themeClasses.pageContainer}>
        {/* Header */}
        <div className={`${themeClasses.pageHeader} flex justify-between items-start`}>
          <div>
            <h1 className={themeClasses.pageTitle}>Dashboard</h1>
            <p className={themeClasses.pageSubtitle}>Welcome back! Here's an overview of your business.</p>
          </div>
          <DateRangeFilter
            value={selectedPeriod}
            customRange={customRange}
            onChange={handlePeriodChange}
            className="max-w-xs"
          />
        </div>

        <BackupWarning />

        {/* Stats Grid */}
        <StatCardGrid className={themeClasses.statsGrid}>
          <StatCard
            label="Total Revenue"
            value={<FormattedCurrency amount={stats.totalRevenue} />}
            icon={DollarSign}
            iconColor="green"
          />

          <StatCard
            label="Total Clients"
            value={stats.totalClients}
            icon={Users}
            iconColor="blue"
          />

          <StatCard
            label="Total Invoices"
            value={stats.totalInvoices}
            icon={FileText}
            iconColor="purple"
          />

          <StatCard
            label="Total Expenses"
            value={<FormattedCurrency amount={stats.totalExpenses} />}
            icon={TrendingUp}
            iconColor="red"
          />
        </StatCardGrid>

        {/* Invoice Status Cards - 5 Column Layout */}
        <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-6">
          <div className={themeClasses.statCard}>
            <div className={themeClasses.statCardContent}>
              <div>
                <p className={themeClasses.statLabel}>Pending Invoices</p>
                <p className={themeClasses.statValueMedium} style={{color: 'hsl(var(--dashboard-stat-yellow-foreground))'}}>{stats.pendingInvoices}</p>
              </div>
              <Calendar className={`${themeClasses.iconMedium} ${getIconColorClasses('yellow')}`} />
            </div>
          </div>

          <div className={themeClasses.statCard}>
            <div className={themeClasses.statCardContent}>
              <div>
                <p className={themeClasses.statLabel}>Sent Invoices</p>
                <p className={themeClasses.statValueMedium} style={{color: 'hsl(var(--dashboard-stat-blue-foreground))'}}>{stats.sentInvoices}</p>
              </div>
              <Calendar className={`${themeClasses.iconMedium} ${getIconColorClasses('blue')}`} />
            </div>
          </div>

          <div className={themeClasses.statCard}>
            <div className={themeClasses.statCardContent}>
              <div>
                <p className={themeClasses.statLabel}>Paid Invoices</p>
                <p className={themeClasses.statValueMedium} style={{color: 'hsl(var(--dashboard-stat-green-foreground))'}}>{stats.paidInvoices}</p>
              </div>
              <FileText className={`${themeClasses.iconMedium} ${getIconColorClasses('green')}`} />
            </div>
          </div>

          <div className={themeClasses.statCard}>
            <div className={themeClasses.statCardContent}>
              <div>
                <p className={themeClasses.statLabel}>Overdue Invoices</p>
                <p className={themeClasses.statValueMedium} style={{color: 'hsl(var(--dashboard-stat-red-foreground))'}}>{stats.overdueInvoices}</p>
              </div>
              <AlertCircle className={`${themeClasses.iconMedium} ${getIconColorClasses('red')}`} />
            </div>
          </div>

          <div className={themeClasses.statCard}>
            <div className={themeClasses.statCardContent}>
              <div>
                <p className={themeClasses.statLabel}>Draft Invoices</p>
                <p className={themeClasses.statValueMedium} style={{color: 'hsl(var(--dashboard-stat-blue-foreground))'}}>{stats.draftInvoices}</p>
              </div>
              <FileText className={`${themeClasses.iconMedium} ${getIconColorClasses('blue')}`} />
            </div>
          </div>

          {stats.creditsRefunds > 0 && (
            <div className={themeClasses.statCard}>
              <div className={themeClasses.statCardContent}>
                <div>
                  <p className={themeClasses.statLabel}>Credits/Refunds</p>
                  <p className={themeClasses.statValueMedium} style={{color: 'hsl(var(--dashboard-stat-purple-foreground))'}}>
                    <FormattedCurrency amount={stats.creditsRefunds} />
                  </p>
                </div>
                <TrendingUp className={`${themeClasses.iconMedium} ${getIconColorClasses('purple')}`} />
              </div>
            </div>
          )}
        </div>

        {/* Chart and Recent Invoices */}
        <div className={themeClasses.contentGrid}>
          <div className={themeClasses.card}>
            <DashboardChart revenue={revenue} title="Revenue Trend" selectedPeriod={selectedPeriod} dateRange={dateRange} />
          </div>

          <div className={themeClasses.card}>
            <h3 className={themeClasses.cardTitle}>Recent Invoices</h3>
            <div className="space-y-3 mt-4">
              {stats.recentInvoices.map((invoice) => (
                <div key={invoice.id} className="flex items-center justify-between p-3 bg-muted/30 rounded-lg">
                  <div>
                    <p className={`font-medium ${themeClasses.bodyText}`}>{invoice.client_name}</p>
                    <p className={themeClasses.smallText}>#{invoice.invoice_number}</p>
                  </div>
                  <div className="text-right">
                    <p className={`font-medium ${themeClasses.bodyText}`}>
                      <FormattedCurrency amount={getInvoiceTotal(invoice)} />
                    </p>
                    <span className={getStatusColor(invoice.status)}>
                      {invoice.status}
                    </span>
                  </div>
                </div>
              ))}
              {stats.recentInvoices.length === 0 && (
                <p className={`${themeClasses.mutedText} text-center py-4`}>No invoices yet</p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
