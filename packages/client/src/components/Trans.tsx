import type { ReactNode } from 'react';
import { useT } from '../i18n';

interface TransProps {
  /** Untranslated English sentence; wrap emphasised segments in `*asterisks*`. */
  id: string;
  vars?: Record<string, string | number>;
  /** Classes applied to the emphasised segments. */
  emphasisClassName?: string;
}

/**
 * Renders one translatable sentence that contains inline emphasis.
 *
 * Keeping the whole sentence as a single message (instead of concatenating
 * pieces around a `<span>`) is what keeps word order natural in every language:
 * translators can move the highlighted part wherever their grammar needs it.
 *
 * Usage:
 *   <Trans id="Delete *{name}*?" vars={{ name }} />
 */
export function Trans({ id, vars, emphasisClassName = 'font-medium text-text-primary' }: TransProps): ReactNode {
  const t = useT();
  const parts = t(id, vars).split('*');
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <span key={index} className={emphasisClassName}>
            {part}
          </span>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </>
  );
}