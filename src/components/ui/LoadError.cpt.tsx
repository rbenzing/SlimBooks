import { themeClasses } from '@/utils/themeUtils.util';

interface LoadErrorProps {
  title: string;
  /** What could not be read, to finish "Could not load ...". */
  what?: string;
}

/**
 * Shown in place of content that could not be read. An empty list or a zero
 * reads as a fact about the books, and a form of defaults invites saving them.
 */
export const LoadError = ({ title, what = 'these settings' }: LoadErrorProps) => (
  <div role="alert" className="bg-card rounded-lg shadow-xs border border-border p-6">
    <h3 className={themeClasses.cardTitle}>{title}</h3>
    <p className="mt-4 text-destructive">Could not load {what}.</p>
    <p className="text-sm text-muted-foreground">
      Nothing has been changed. Reload the page to try again.
    </p>
  </div>
);

/** For a whole screen rather than a panel within one. */
export const PageLoadError = (props: LoadErrorProps) => (
  <div className={themeClasses.page}>
    <div className={themeClasses.pageContainer}>
      <LoadError {...props} />
    </div>
  </div>
);
