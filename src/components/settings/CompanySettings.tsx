
import React, { useImperativeHandle } from 'react';
import { Building } from 'lucide-react';
import { BrandingImageSection } from './BrandingImageSection';
import { CompanyDetailsSection } from './CompanyDetailsSection';
import { TaxRatesSection } from './TaxRatesSection';
import { type CompanySettings as CompanySettingsType } from '@/types/shared/common.types';
import { useCompanySettings } from '@/hooks/useSettings.hook';
import { useAuth } from '@/contexts/AuthContext';
import { themeClasses } from '@/utils/themeUtils.util';
import type { SettingsTabRef } from '@/types';
import { LoadError } from '@/components/ui/LoadError.cpt';

interface CompanySettingsProps {
  ref?: React.Ref<SettingsTabRef>;
}

export const CompanySettings = ({ ref }: CompanySettingsProps) => {
  const { isAdmin } = useAuth();
  const {
    settings,
    setSettings,
    saveSettings,
    isLoading,
    isLoaded,
    error
  } = useCompanySettings();

  // Expose saveSettings method to parent component
  useImperativeHandle(ref, () => ({
    saveSettings: async () => {
      try {
        await saveSettings();
      } catch (error) {
        console.error('Error saving company settings:', error);
        throw error;
      }
    }
  }), [saveSettings]);

  const handleImageUpload = (logoPath: string) => {
    setSettings(prev => ({ ...prev, brandingImage: logoPath }));
  };

  const handleImageDelete = () => {
    setSettings(prev => ({ ...prev, brandingImage: '' }));
  };

  const handleInputChange = <K extends keyof CompanySettingsType>(field: K, value: CompanySettingsType[K]) => {
    setSettings(prev => ({ ...prev, [field]: value }));
  };

  // Show loading state
  if (isLoading) {
    return (
      <div className="bg-card rounded-lg shadow-xs border border-border p-6">
        <div className="flex items-center mb-6">
          <Building className="h-5 w-5 text-primary mr-2" />
          <h3 className="text-lg font-medium text-card-foreground">Company Information</h3>
        </div>
        <div className="flex justify-center py-8">
          <div className="text-muted-foreground">Loading company settings...</div>
        </div>
      </div>
    );
  }

  // A failed save also sets `error`; the form stays, so the edits do.
  if (error && !isLoaded) return <LoadError title="Company Information" />;

  return (
    <div className="bg-card rounded-lg shadow-xs border border-border p-6">
      <div className="flex items-center mb-6">
        <Building className="h-5 w-5 text-primary mr-2" />
        <h3 className="text-lg font-medium text-card-foreground">Company Information</h3>
      </div>

      {!isAdmin && (
        <p className="mb-6 text-xs bg-yellow-100 text-yellow-800 px-2 py-1 rounded">
          Read Only - Admin access required
        </p>
      )}

      <fieldset disabled={!isAdmin} className="space-y-6">
        <BrandingImageSection
          settings={settings}
          onImageUpload={handleImageUpload}
          onImageDelete={handleImageDelete}
        />
        <CompanyDetailsSection
          settings={settings}
          onInputChange={handleInputChange}
        />
        <div className={themeClasses.divider} />
        <TaxRatesSection />
      </fieldset>
    </div>
  );
};
