import { useT } from '../../hooks/useT';
import { validateItf14 } from '@zplab/core/lib/itf14';
import { formatInterleaved2of5Hri } from '@zplab/core/registry/hriFormatters';
import { DigitStatusLines } from './DigitStatusLines';

/** The EAN status lines for an ITF-14 field. A typed check digit counts as a digit of the field. */
export function Itf14InlineStatus({ content, printerAddsCheck }: { content: string; printerAddsCheck: boolean }) {
  const tc = useT().eanInline;
  const v = validateItf14(content, printerAddsCheck);
  if (!v) return null;
  const typedLine = v.status === 'short' ? tc.enterDigitsFmt.replaceAll('{n}', String(v.fieldLen)) : v.status === 'complete' ? '' : undefined;
  return (
    <DigitStatusLines
      v={v}
      message={printerAddsCheck ? undefined : typedLine}
      fullCode={v.status === 'complete' ? formatInterleaved2of5Hri(content, { checkDigit: printerAddsCheck }) : ''}
    />
  );
}
