import { useEffect, useState } from 'react';

/** The template chosen in Settings → Appearance, read each time `active` turns on. */
export const useInvoiceTemplate = (active: boolean): string | undefined => {
  const [template, setTemplate] = useState<string>();

  useEffect(() => {
    if (!active) return;

    const load = async () => {
      try {
        const { sqliteService } = await import('@/services/sqlite.svc');
        const saved = await sqliteService.getSetting('invoice_template', 'appearance');
        if (typeof saved === 'string') setTemplate(saved);
      } catch (error) {
        console.error('Error loading the invoice template:', error);
      }
    };
    load();
  }, [active]);

  return template;
};
