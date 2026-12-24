// The looks an invoice can be given in Settings → Appearance. The preview and
// the public page (which the PDF is made from) share them.

/** The classes for one template; an unknown or missing name is modern blue. */
export const getTemplateStyles = (template?: string) => {
  const baseStyles = {
    invoiceHeader: '',
    companySection: '',
    title: 'text-foreground',
    accent: 'text-muted-foreground',
    tableHeader: 'bg-muted/30 border-border',
    totalSection: 'bg-card',
    contentText: 'text-foreground',
    clientSection: 'bg-muted/20 border border-border',
    clientText: 'text-foreground',
    tableText: 'text-foreground',
    tableBorder: 'border-border',
  };

  switch (template) {
    case 'classic-white':
      return {
        ...baseStyles,
        invoiceHeader: 'bg-gray-100 dark:bg-gray-700 border-b-2 border-gray-400 dark:border-gray-500 rounded-t-lg',
        companySection: 'bg-white dark:bg-gray-800',
        title: 'text-gray-900 dark:text-gray-100',
        accent: 'text-gray-700 dark:text-gray-300',
        tableHeader: 'bg-gray-200 dark:bg-gray-700 border-gray-400 dark:border-gray-500',
        totalSection: 'bg-gray-50 dark:bg-gray-700 rounded-lg border border-gray-300 dark:border-gray-600',
        contentText: 'text-gray-900 dark:text-gray-100',
        clientSection: 'bg-gray-50 dark:bg-gray-700 border border-gray-300 dark:border-gray-600',
        clientText: 'text-gray-900 dark:text-gray-100',
        tableText: 'text-gray-900 dark:text-gray-100',
        tableBorder: 'border-gray-300 dark:border-gray-600',
      };
    case 'professional-gray':
      return {
        ...baseStyles,
        invoiceHeader: 'bg-linear-to-r from-slate-700 to-slate-800 dark:from-slate-600 dark:to-slate-700 text-white border-b-2 border-slate-600 dark:border-slate-500 rounded-t-lg',
        companySection: 'bg-white dark:bg-gray-800',
        title: 'text-white',
        accent: 'text-slate-200 dark:text-slate-300',
        tableHeader: 'bg-slate-200 dark:bg-slate-700 border-slate-400 dark:border-slate-500',
        totalSection: 'bg-slate-100 dark:bg-slate-700 rounded-lg border border-slate-400 dark:border-slate-600',
        contentText: 'text-slate-900 dark:text-slate-100',
        clientSection: 'bg-slate-50 dark:bg-slate-700 border border-slate-300 dark:border-slate-600',
        clientText: 'text-slate-900 dark:text-slate-100',
        tableText: 'text-slate-900 dark:text-slate-100',
        tableBorder: 'border-slate-300 dark:border-slate-600',
      };
    default: // modern-blue
      return {
        ...baseStyles,
        invoiceHeader: 'bg-linear-to-r from-blue-600 to-blue-700 dark:from-blue-700 dark:to-blue-800 text-white border-b-2 border-blue-500 dark:border-blue-600 rounded-t-lg',
        companySection: 'bg-white dark:bg-gray-800',
        title: 'text-white',
        accent: 'text-blue-100 dark:text-blue-200',
        tableHeader: 'bg-blue-100 dark:bg-blue-900/30 border-blue-300 dark:border-blue-600',
        totalSection: 'bg-blue-50 dark:bg-blue-900/20 rounded-lg border border-blue-300 dark:border-blue-600',
        contentText: 'text-blue-900 dark:text-blue-100',
        clientSection: 'bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-600',
        clientText: 'text-blue-900 dark:text-blue-100',
        tableText: 'text-blue-900 dark:text-blue-100',
        tableBorder: 'border-blue-200 dark:border-blue-600',
      };
  }
};
