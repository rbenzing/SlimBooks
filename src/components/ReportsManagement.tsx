
import React, { useState, useEffect } from 'react';
import { BarChart, TrendingUp, FileText, Landmark, Eye, Calendar, Trash2 } from 'lucide-react';
import { ProfitLossReport } from './reports/ProfitLossReport';
import { ExpenseReport } from './reports/ExpenseReport';
import { InvoiceReport } from './reports/InvoiceReport';
import { ClientReport } from './reports/ClientReport';
import { TaxYearReport } from './reports/TaxYearReport';
import { authenticatedFetch } from '@/utils/api';
import { useSingleFlight } from '@/hooks/useSingleFlight.hook';
import { themeClasses } from '@/utils/themeUtils.util';
import { toast } from 'sonner';
import { formatDateSync, formatDateRangeSync } from '@/utils/formatting';
import { type Report, type ReportType } from '@/types';
import { type ReportDateRange, type SavedReport } from '@/types';
import { LoadError } from '@/components/ui/LoadError.cpt';

export type { ReportType };

export const ReportsManagement: React.FC = () => {
  const [selectedReport, setSelectedReport] = useState<ReportType | 'tax-year' | null>(null);
  const [savedReports, setSavedReports] = useState<Report[]>([]);
  const [opened, setOpened] = useState<Report | null>(null);

  const [loadFailed, setLoadFailed] = useState(false);

  const loadSavedReports = async () => {
    try {
      const response = await authenticatedFetch('/api/reports');
      const result = await response.json();
      if (!result.success) throw new Error(result.error);
      setSavedReports(result.data);
      setLoadFailed(false);
    } catch (error) {
      console.error('Error loading saved reports:', error);
      setLoadFailed(true);
    }
  };

  useEffect(() => {
    // State is only set after the awaited request resolves, never synchronously in the effect body
    const loadOnMount = async () => {
      await loadSavedReports();
    };
    loadOnMount();
  }, []);

  const reportTypes = [
    {
      id: 'tax-year' as const,
      name: 'Tax Year Summary',
      description: 'Income and expenses by Schedule C line, for your tax return',
      icon: Landmark,
      color: 'bg-amber-600 dark:bg-amber-500'
    },
    {
      id: 'profit-loss' as ReportType,
      name: 'Profit & Loss',
      description: 'Revenue, expenses, and net income overview',
      icon: TrendingUp,
      color: 'bg-green-600 dark:bg-green-500'
    },
    {
      id: 'expense' as ReportType,
      name: 'Expense Report',
      description: 'Detailed breakdown of company expenses',
      icon: FileText,
      color: 'bg-red-600 dark:bg-red-500'
    },
    {
      id: 'invoice' as ReportType,
      name: 'Invoice Report',
      description: 'Invoice status and payment tracking',
      icon: BarChart,
      color: 'bg-blue-600 dark:bg-blue-500'
    },
    {
      id: 'client' as ReportType,
      name: 'Client Report',
      description: 'Client activity and revenue analysis',
      icon: FileText,
      color: 'bg-purple-600 dark:bg-purple-500'
    }
  ];

  const saveReport = async (reportData: SavedReport['data'], reportType: ReportType, dateRange: ReportDateRange) => {
    try {
      const reportName = `${reportTypes.find(r => r.id === reportType)?.name} - ${formatDateRangeSync(dateRange.start, dateRange.end)}`;
      const response = await authenticatedFetch('/api/reports', {
        method: 'POST',
        body: JSON.stringify({
          reportData: {
            name: reportName,
            type: reportType,
            date_range_start: dateRange.start,
            date_range_end: dateRange.end,
            data: reportData
          }
        })
      });
      const result = await response.json();
      if (result.success) {
        toast.success('Report saved successfully');
        await loadSavedReports();
      } else {
        toast.error('Failed to save report');
      }
    } catch (error) {
      toast.error('Failed to save report');
      console.error('Error saving report:', error);
    }
  };

  const [handleSaveReport] = useSingleFlight(saveReport);

  const handleDeleteReport = async (id: number, name: string) => {
    if (window.confirm(`Are you sure you want to delete "${name}"?`)) {
      try {
        const response = await authenticatedFetch(`/api/reports/${id}`, {
          method: 'DELETE'
        });
        const result = await response.json();
        if (result.success) {
          toast.success('Report deleted successfully');
          await loadSavedReports();
        } else {
          toast.error('Failed to delete report');
        }
      } catch (error) {
        toast.error('Failed to delete report');
        console.error('Error deleting report:', error);
      }
    }
  };

  // The list carries the figures as stored text; one report comes back parsed.
  const openReport = async (id: number) => {
    try {
      const response = await authenticatedFetch(`/api/reports/${id}`);
      const result = await response.json();
      if (!result.success) throw new Error(result.error);
      setOpened(result.data);
      setSelectedReport(result.data.type);
    } catch (error) {
      toast.error('Failed to open report');
      console.error('Error opening report:', error);
    }
  };

  const renderReport = () => {
    const view = {
      onBack: () => { setSelectedReport(null); setOpened(null); },
      onSave: handleSaveReport,
      saved: opened ?? undefined
    };
    switch (selectedReport) {
      // Worked out from the books each time, so there is nothing to save.
      case 'tax-year':
        return <TaxYearReport onBack={view.onBack} />;
      case 'profit-loss':
        return <ProfitLossReport {...view} />;
      case 'expense':
        return <ExpenseReport {...view} />;
      case 'invoice':
        return <InvoiceReport {...view} />;
      case 'client':
        return <ClientReport {...view} />;
      default:
        return null;
    }
  };

  if (selectedReport) {
    return renderReport();
  }

  return (
    <div className={themeClasses.page}>
      <div className={themeClasses.pageContainer}>
        {/* Header */}
        <div className={themeClasses.pageHeader}>
          <h1 className={themeClasses.pageTitle}>Reports</h1>
          <p className={themeClasses.pageSubtitle}>Generate insights from your business data</p>
        </div>

        {/* Report Types Grid */}
        <div className={themeClasses.cardsGrid}>
          {reportTypes.map((report) => {
            const Icon = report.icon;
            return (
              <div
                key={report.id}
                className={themeClasses.cardHover}
                onClick={() => setSelectedReport(report.id)}
              >
                <div className="flex items-start space-x-4">
                  <div className={`p-3 rounded-lg ${report.color}`}>
                    <Icon className={`${themeClasses.iconMedium} text-white`} />
                  </div>
                  <div className="flex-1">
                    <h3 className={`${themeClasses.cardTitle} mb-2`}>{report.name}</h3>
                    <p className={`${themeClasses.mutedText} mb-4`}>{report.description}</p>
                    <button className="flex items-center text-primary hover:text-primary/80 font-medium">
                      Generate Report
                      <BarChart className={`${themeClasses.iconSmall} ml-1`} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Saved Reports */}
        <div className={themeClasses.card}>
          <div className={themeClasses.cardHeader}>
            <h3 className={themeClasses.cardTitle}>Saved Reports</h3>
          </div>
          <div>
            {loadFailed ? (
              <LoadError title="Saved Reports" what="your saved reports" />
            ) : savedReports.length > 0 ? (
              <div className="space-y-4">
                {savedReports.map((report) => (
                  <div key={report.id} className="flex items-center justify-between p-4 border border-border rounded-lg">
                    <div className="flex-1">
                      <h4 className={`font-medium ${themeClasses.bodyText}`}>{report.name}</h4>
                      <p className={themeClasses.smallText}>
                        Created: {formatDateSync(report.created_at)}
                      </p>
                    </div>
                    <div className="flex space-x-2">
                      <button
                        onClick={() => openReport(report.id)}
                        aria-label={`Open ${report.name}`}
                        title="Open"
                        className="text-primary hover:text-primary/80 p-2"
                      >
                        <Eye className={themeClasses.iconSmall} />
                      </button>
                      <button
                        onClick={() => handleDeleteReport(report.id, report.name)}
                        className="text-destructive hover:text-destructive/80 p-2"
                      >
                        <Trash2 className={themeClasses.iconSmall} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-center py-8">
                <Calendar className={`${themeClasses.iconLarge} ${themeClasses.mutedText} mx-auto mb-4`} />
                <p className={themeClasses.mutedText}>No saved reports. Generate your first report above.</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
