import { useT } from '../../hooks/useT';
import { hasTemplateMarkers } from '@zplab/core/lib/fnTemplate';
import { validateEanUpc, type EanUpcType } from '@zplab/core/lib/eanUpcValidate';
import { eanPrefixKey } from '../../lib/eanPrefix';
import { DigitStatusLines } from './DigitStatusLines';
import {
  formatEan13Hri,
  formatEan8Hri,
  formatUpcaHri,
  formatUpceHri,
} from '@zplab/core/registry/hriFormatters';

// The exact printed HRI per type, so the full-code display can never drift from
// the renderer (incl. UPC-E's number-system prefix). Check digit = last char.
const FULL_HRI: Record<EanUpcType, (content: string) => string> = {
  ean13: formatEan13Hri,
  ean8: formatEan8Hri,
  upca: formatUpcaHri,
  upce: formatUpceHri,
};

/** Inline length counter + computed check digit (+ GS1 prefix hint for EAN-13)
 *  under the content field. Shows only what the renderer prints: content is the
 *  N data digits, the check digit is always computed downstream. */
export function EanInlineStatus({ type, content }: { type: EanUpcType; content: string }) {
  const t = useT();
  const tc = t.eanInline;
  // Templated content (variable or clock markers) resolves at print time; its
  // final digits are unknown, so length/check-digit validation does not apply.
  if (hasTemplateMarkers(content)) return null;
  const v = validateEanUpc(type, content);
  // Prefix hint is EAN-13 only and shows as soon as the first 3 digits exist.
  const prefix = type === 'ean13' ? eanPrefixKey(v.digits) : null;
  return (
    <DigitStatusLines v={v} fullCode={v.status === 'complete' ? FULL_HRI[type](content) : ''}>
      {prefix && (
        <span className="text-[10px] text-muted">
          {tc.prefixLabel} {v.digits.slice(0, 3)}: {tc.country[prefix]}
        </span>
      )}
    </DigitStatusLines>
  );
}
