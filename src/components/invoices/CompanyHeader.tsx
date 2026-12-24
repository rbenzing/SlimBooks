
import React from 'react';
import { Upload } from 'lucide-react';
import { useCompanySettings } from '@/hooks/useSettings.hook';
import { formatLocality } from '@/utils/formatting';
import type { CompanySettings } from '@/types';

interface CompanyHeaderProps {
  companyLogo: string | null;
  onLogoUpload?: (event: React.ChangeEvent<HTMLInputElement>) => void;
  /** Supplied where nobody is signed in to read the settings. */
  companySettings?: CompanySettings | null;
}

export const CompanyHeader: React.FC<CompanyHeaderProps> = ({ companyLogo, onLogoUpload, companySettings: provided }) => {

  const { settings, isLoading } = useCompanySettings();
  const companySettings = provided ?? settings;

  if (isLoading && !provided) {
    return <div className="flex items-center space-x-4">Loading...</div>;
  }

  const displayLogo = companyLogo || companySettings.brandingImage;

  return (
    <div className="flex items-center space-x-4">
      {onLogoUpload ? (
        <div className="w-16 h-16 bg-muted rounded-lg flex items-center justify-center border-2 border-dashed border-border hover:border-primary cursor-pointer relative overflow-hidden">
          {displayLogo ? (
            <img src={displayLogo} alt="Company Logo" className="w-full h-full object-cover" />
          ) : (
            <Upload className="h-6 w-6 text-muted-foreground" />
          )}
          <input
            type="file"
            accept="image/*"
            onChange={onLogoUpload}
            className="absolute inset-0 opacity-0 cursor-pointer"
          />
        </div>
      ) : displayLogo ? (
        <div className="w-16 h-16 rounded-lg overflow-hidden">
          <img src={displayLogo} alt="Company Logo" className="w-full h-full object-cover" />
        </div>
      ) : null}
      <div>
        <h1 className="text-2xl font-bold text-card-foreground">{companySettings.companyName}</h1>
        <p className="text-muted-foreground">{companySettings.address}</p>
        <p className="text-muted-foreground">{formatLocality(companySettings)}</p>
      </div>
    </div>
  );
};
