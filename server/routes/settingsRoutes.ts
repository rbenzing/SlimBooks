// Settings routes for Slimbooks
// Handles application settings and project configuration endpoints

import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { extname } from 'path';
import { randomUUID } from 'crypto';
import type { Runtime } from '../runtime/types.js';
import {
  getAllSettings,
  getSettingByKey,
  saveSetting,
  saveMultipleSettings
} from '../controllers/settingsController.js';
import { requireAuth, requireAdmin } from '../middleware/index.js';
import { isCalendarDay } from '../utils/utcTime.util.js';

const router: Router = Router();

/**
 * Turn a stored branding URL back into a storage key.
 *
 * Returns null for anything that is not one of our own upload URLs, so an
 * externally-hosted logo is left alone rather than producing a bogus key.
 */
const storageKeyFromUrl = (url: string): string | null =>
  url.startsWith('/uploads/') ? url.slice('/uploads/'.length) : null;

// Uploads are buffered and then written through the storage provider, so the
// write path and the path Express serves from are the same resolved value.
// Previously the two were computed separately and disagreed: logos were written
// to <root>/public/uploads/logos and served from server/public/uploads.
const uploadImage = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB limit for images
    files: 1
  },
  fileFilter: (req, file, cb) => {
    const allowedMimes = [
      'image/jpeg',
      'image/jpg',
      'image/png',
      'image/gif',
      'image/webp',
      'image/svg+xml'
    ];
    if (allowedMimes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only images are allowed.'));
    }
  }
});

// Public settings (no auth required)

// Get currency format settings (public for UI formatting)
router.get('/currency', async (_req: Request, res: Response): Promise<void> => {
  try {
    const { settingsService } = await import('../services/SettingsService.js');
    const result = await settingsService.getSettingByKey('general.currency_format_settings');

    if (result) {
      res.json({ success: true, value: result });
    } else {
      // Return default currency format settings
      res.json({
        success: true,
        value: {
          currency: 'USD',
          symbol: '$',
          position: 'before',
          decimal_places: 2,
          thousands_separator: ',',
          decimal_separator: '.'
        }
      });
    }
  } catch (error) {
    // Anyone may ask, so the detail goes to the log only.
    console.error('Error reading currency settings:', error);
    res.status(500).json({ success: false, error: 'Could not read the currency settings' });
  }
});

// Get company settings. A public invoice carries its own copy of what it shows.
router.get('/company', requireAuth, async (_req: Request, res: Response): Promise<void> => {
  try {
    const { settingsService } = await import('../services/SettingsService.js');
    const result = await settingsService.getSettingByKey('company.company_settings');

    if (result) {
      res.json({ success: true, value: result });
    } else {
      // Return default company settings
      res.json({
        success: true,
        value: {
          companyName: '',
          ownerName: '',
          address: '',
          city: '',
          state: '',
          zipCode: '',
          email: '',
          phone: '',
          brandingImage: '',
          fiscalYearStartMonth: 1,
          accountingMethod: 'accrual'
        }
      });
    }
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

// Upload company logo (admin only)
router.post('/company/logo', requireAuth, requireAdmin, uploadImage.single('logo'), async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ success: false, error: 'No file uploaded' });
      return;
    }

    const { settingsService } = await import('../services/SettingsService.js');
    const runtime = req.app.locals.runtime as Runtime;

    const key = `logos/logo-${randomUUID()}${extname(req.file.originalname)}`;
    await runtime.storage.put(key, req.file.buffer, { contentType: req.file.mimetype });
    const logoPath = runtime.storage.publicUrl(key);

    // Get existing company settings
    const existingSettings = (await settingsService.getSettingByKey('company.company_settings') as Record<string, string>) || {
      companyName: '',
      ownerName: '',
      address: '',
      city: '',
      state: '',
      zipCode: '',
      email: '',
      phone: '',
      brandingImage: ''
    };

    // Replace the previous logo. Deleting an absent object succeeds, so an
    // interrupted earlier request cannot leave this path failing forever.
    const previousKey = existingSettings.brandingImage
      ? storageKeyFromUrl(existingSettings.brandingImage)
      : null;

    if (previousKey !== null) {
      try {
        await runtime.storage.delete(previousKey);
      } catch (deleteError) {
        console.warn('Could not delete old logo file:', deleteError);
      }
    }

    // Update company settings with new logo path
    const updatedSettings = {
      ...existingSettings,
      brandingImage: logoPath
    };

    await settingsService.saveSetting('company_settings', updatedSettings, 'company');

    res.json({
      success: true,
      logoPath,
      settings: updatedSettings,
      message: 'Logo uploaded and company settings updated successfully'
    });
  } catch (error) {
    console.error('Logo upload error:', error);
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

// Delete company logo (admin only)
router.delete('/company/logo', requireAuth, requireAdmin, async (req: Request, res: Response): Promise<void> => {
  try {
    const { settingsService } = await import('../services/SettingsService.js');
    const runtime = req.app.locals.runtime as Runtime;

    // Get existing company settings
    const existingSettings = (await settingsService.getSettingByKey('company.company_settings') as Record<string, string>) || {
      companyName: '',
      ownerName: '',
      address: '',
      city: '',
      state: '',
      zipCode: '',
      email: '',
      phone: '',
      brandingImage: ''
    };

    // Remove the stored object. A missing file is not an error here — the
    // setting is being cleared either way.
    const key = existingSettings.brandingImage
      ? storageKeyFromUrl(existingSettings.brandingImage)
      : null;

    if (key !== null) {
      try {
        await runtime.storage.delete(key);
      } catch (deleteError) {
        console.warn('Could not delete logo file:', deleteError);
      }
    }

    // Update company settings to remove logo path
    const updatedSettings = {
      ...existingSettings,
      brandingImage: ''
    };

    await settingsService.saveSetting('company_settings', updatedSettings, 'company');

    res.json({
      success: true,
      settings: updatedSettings,
      message: 'Logo deleted and company settings updated successfully'
    });
  } catch (error) {
    console.error('Logo delete error:', error);
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

// Save company settings (admin only)
router.post('/company', requireAuth, requireAdmin, async (req: Request, res: Response): Promise<void> => {
  try {
    const { settingsService } = await import('../services/SettingsService.js');
    const {
      companyName, ownerName, address, city, state, zipCode, email, phone, brandingImage,
      fiscalYearStartMonth, accountingMethod, booksClosedThrough
    } = req.body;

    // Validate required fields
    if (!companyName || typeof companyName !== 'string') {
      res.status(400).json({ success: false, error: 'Company name is required' });
      return;
    }

    // Same coercion the frontend applies on load (useSettings.hook.ts's
    // toFiscalMonth/toAccountingMethod), so a value entered here reads back
    // correctly and a missing or malformed one still saves something valid
    // rather than silently dropping the field.
    const fiscalMonth = Number(fiscalYearStartMonth);
    const validFiscalMonth = Number.isInteger(fiscalMonth) && fiscalMonth >= 1 && fiscalMonth <= 12
      ? fiscalMonth
      : 1;
    const validAccountingMethod = accountingMethod === 'cash' ? 'cash' : 'accrual';

    // Not coerced: a mistyped date must not silently reopen filed books.
    if (booksClosedThrough && !(typeof booksClosedThrough === 'string' && isCalendarDay(booksClosedThrough))) {
      res.status(400).json({ success: false, error: 'Books closed through must be a date (YYYY-MM-DD)' });
      return;
    }
    const stored = await settingsService.getSettingByKey('company.company_settings') as
      { booksClosedThrough?: string } | null;

    // Build company settings object
    const companySettings = {
      companyName: companyName.trim(),
      ownerName: ownerName || '',
      address: address || '',
      city: city || '',
      state: state || '',
      zipCode: zipCode || '',
      email: email || '',
      phone: phone || '',
      brandingImage: brandingImage || '',
      fiscalYearStartMonth: validFiscalMonth,
      accountingMethod: validAccountingMethod,
      booksClosedThrough: booksClosedThrough ?? stored?.booksClosedThrough ?? ''
    };

    await settingsService.saveSetting('company_settings', companySettings, 'company');
    res.json({ success: true, message: 'Company settings saved successfully' });
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

// Get appearance settings (category-based)
router.get('/appearance', requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    req.query.category = 'appearance';
    await getAllSettings(req, res, () => {});
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

// Save appearance settings (admin only: the template and PDF format apply to everyone)
router.put('/appearance', requireAuth, requireAdmin, async (req: Request, res: Response): Promise<void> => {
  try {
    const { settings } = req.body;
    
    if (!settings || typeof settings !== 'object') {
      res.status(400).json({ success: false, error: 'Settings object is required' });
      return;
    }
    
    // Only allow appearance-related settings to be saved through this endpoint.
    // A field missing from this list is dropped without complaint, so anything
    // added to the Appearance tab has to be added here too.
    const allowedSettings = [
      'theme',
      'invoice_template',
      'pdf_format',
      'show_stat_cards'
    ];
    const filteredSettings: Record<string, Record<string, unknown>> = {};
    
    for (const [key, value] of Object.entries(settings)) {
      if (allowedSettings.includes(key)) {
        filteredSettings[key] = { ...(value as Record<string, unknown>), category: 'appearance' };
      }
    }
    
    if (Object.keys(filteredSettings).length === 0) {
      res.status(400).json({ success: false, error: 'No valid appearance settings provided' });
      return;
    }
    
    await saveMultipleSettings({ body: { settings: filteredSettings } } as Request, res, () => {});
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

// Get general settings (category-based)  
router.get('/general', requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    req.query.category = 'general';
    await getAllSettings(req, res, () => {});
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

// Get notification settings (specific key)
router.get('/notification', requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const { settingsService } = await import('../services/SettingsService.js');
    const result = await settingsService.getSettingByKey('general.notification_settings');

    if (result) {
      res.json({ success: true, settings: { notification_settings: result } });
    } else {
      // Return default notification settings
      res.json({
        success: true,
        settings: {
          notification_settings: {
            showToastNotifications: true,
            showSuccessToasts: true,
            showErrorToasts: true,
            showWarningToasts: true,
            showInfoToasts: true,
            toastDuration: 4000,
            toastPosition: 'bottom-right'
          }
        }
      });
    }
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

// Settings operations (require auth)

// Get all settings or filter by category
router.get('/', requireAuth, getAllSettings);

// Get individual setting by key
router.get('/:key', requireAuth, getSettingByKey);

// Save individual setting
router.post('/', requireAuth, requireAdmin, saveSetting);

// Save multiple settings at once
router.put('/', requireAuth, requireAdmin, saveMultipleSettings);

// Note: Project settings are handled in separate routes at /api/project-settings

export default router;