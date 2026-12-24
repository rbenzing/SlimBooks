
import { useState, useEffect } from 'react';
import { Plus, Edit2, Trash2 } from 'lucide-react';
import { themeClasses, getButtonClasses } from '@/utils/themeUtils.util';
import { type TaxRate, validateTaxRateArray } from '@/types';
import { toast } from 'sonner';
import { LoadError } from '@/components/ui/LoadError.cpt';

/**
 * Tax rate management, formerly its own "Tax Rates" tab — now a section of
 * the Company & Tax tab (see `CompanySettings.tsx`). It manages its own
 * state and saves each change immediately, same as before the merge, so it
 * needs no `SettingsTabRef`: `CompanySettings`'s own ref covers the company
 * profile fields, which is the only part of this tab with a batched save.
 *
 * Stored as `tax.tax_rates`. The tab moved; the storage category did not —
 * migration 002 back-filled `category = 'tax'` onto exactly these rows, so
 * every read/write here keeps passing `'tax'` rather than the new tab's
 * `'company'`, or every upgrading install would read a key nothing ever
 * wrote and silently lose its configured rates.
 */
export const TaxRatesSection: React.FC = () => {
  const [taxRates, setTaxRates] = useState<TaxRate[]>([]);
  const [isEditing, setIsEditing] = useState<string | null>(null);
  const [editForm, setEditForm] = useState({ name: '', rate: 0 });
  // Until the stored list is read, writing this one would replace it.
  const [isLoaded, setIsLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    const loadTaxRates = async () => {
      try {
        // Use dynamic import to avoid circular dependencies
        const { sqliteService } = await import('@/services/sqlite.svc');

        if (!sqliteService.isReady()) {
          await sqliteService.initialize();
        }

        // Stored as `tax.tax_rates`, so the category has to be given here too
        // or the read looks for a key that was never written.
        const saved = await sqliteService.getSetting('tax_rates', 'tax');
        if (saved) {
          setTaxRates(validateTaxRateArray(saved));
        } else {
          // Default tax rates
          const defaultRates = [
            { id: '1', name: 'No Tax', rate: 0, isDefault: true },
            { id: '2', name: 'State Tax', rate: 8.25, isDefault: false },
            { id: '3', name: 'City Tax', rate: 2.5, isDefault: false }
          ];
          setTaxRates(defaultRates);
          try {
            await sqliteService.setSetting('tax_rates', defaultRates, 'tax');
          } catch (error) {
            // Only an admin may write. The list was still read.
            console.warn('Could not store the starting tax rates:', error);
          }
        }
        setIsLoaded(true);
      } catch (error) {
        console.error('Error loading tax rates:', error);
        setLoadFailed(true);
      }
    };

    loadTaxRates();
  }, []);

  const saveTaxRates = async (rates: TaxRate[]) => {
    const stored = taxRates;
    setTaxRates(rates);
    try {
      // Use dynamic import to avoid circular dependencies
      const { sqliteService } = await import('@/services/sqlite.svc');
      await sqliteService.setSetting('tax_rates', rates, 'tax');
    } catch (error) {
      console.error('Error saving tax rates:', error);
      setTaxRates(stored);
      toast.error(`Failed to save tax rates: ${(error as Error).message}`);
    }
  };

  const addTaxRate = () => {
    const newRate: TaxRate = {
      id: Date.now().toString(),
      name: 'New Tax Rate',
      rate: 0,
      isDefault: false
    };
    const updated = [...taxRates, newRate];
    saveTaxRates(updated);
    setIsEditing(newRate.id);
    setEditForm({ name: newRate.name, rate: newRate.rate });
  };

  const startEdit = (rate: TaxRate) => {
    setIsEditing(rate.id);
    setEditForm({ name: rate.name, rate: rate.rate });
  };

  const saveEdit = () => {
    if (!isEditing) return;

    const updated = taxRates.map(rate =>
      rate.id === isEditing
        ? { ...rate, name: editForm.name, rate: editForm.rate }
        : rate
    );
    saveTaxRates(updated);
    setIsEditing(null);
  };

  const deleteTaxRate = (id: string) => {
    const updated = taxRates.filter(rate => rate.id !== id);
    saveTaxRates(updated);
  };

  const setDefault = (id: string) => {
    const updated = taxRates.map(rate => ({
      ...rate,
      isDefault: rate.id === id
    }));
    saveTaxRates(updated);
  };

  if (loadFailed) return <LoadError title="Tax Rates" />;

  return (
    <div>
      <div className="flex justify-between items-center mb-4">
        <h4 className={themeClasses.cardTitle}>Tax Rates</h4>
        <button
          onClick={addTaxRate}
          disabled={!isLoaded}
          className={getButtonClasses('primary')}
        >
          <Plus className={themeClasses.iconButton} />
          Add Tax Rate
        </button>
      </div>

      <div className="space-y-3">
        {taxRates.map((rate) => (
          <div key={rate.id} className="flex items-center justify-between p-4 border border-border rounded-lg">
            {isEditing === rate.id ? (
              <div className="flex items-center space-x-3 flex-1">
                <input
                  type="text"
                  value={editForm.name}
                  onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                  className={themeClasses.input.replace('w-full', '')}
                />
                <input
                  type="number"
                  step="0.01"
                  value={editForm.rate}
                  onChange={(e) => setEditForm({ ...editForm, rate: parseFloat(e.target.value) || 0 })}
                  className={`${themeClasses.input.replace('w-full', '')} w-20`}
                />
                <span className="text-sm text-muted-foreground">%</span>
                <button
                  onClick={saveEdit}
                  className="px-3 py-1 bg-green-600 text-white rounded text-sm hover:bg-green-700"
                >
                  Save
                </button>
                <button
                  onClick={() => setIsEditing(null)}
                  className="px-3 py-1 bg-muted text-muted-foreground rounded text-sm hover:bg-muted/80"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <>
                <div className="flex items-center space-x-3">
                  <div>
                    <span className="font-medium text-card-foreground">{rate.name}</span>
                    {rate.isDefault && (
                      <span className="ml-2 px-2 py-1 bg-primary/10 text-primary text-xs rounded">
                        Default
                      </span>
                    )}
                  </div>
                  <span className="text-muted-foreground">{rate.rate}%</span>
                </div>
                <div className="flex items-center space-x-2">
                  {!rate.isDefault && (
                    <button
                      onClick={() => setDefault(rate.id)}
                      className="px-2 py-1 text-primary hover:bg-accent hover:text-accent-foreground rounded text-sm"
                    >
                      Set Default
                    </button>
                  )}
                  <button
                    onClick={() => startEdit(rate)}
                    title="Edit tax rate"
                    className="p-1 text-muted-foreground hover:text-foreground"
                  >
                    <Edit2 className="h-4 w-4" />
                  </button>
                  {rate.id !== '1' && (
                    <button
                      onClick={() => deleteTaxRate(rate.id)}
                      title="Delete tax rate"
                      className="p-1 text-destructive hover:text-destructive/80"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};
