import type { ReactNode } from 'react';
import { useT } from '../../hooks/useT';
import type { Translations } from '../../locales';
import type { EanUpcStatus, EanUpcValidation } from '@zplab/core/lib/eanUpcValidate';

const STATUS_COLOR: Record<EanUpcStatus, string> = {
  empty: 'text-muted',
  short: 'text-info',
  complete: 'text-ok',
  badCheck: 'text-error',
  tooLong: 'text-error',
};

function statusLine(tc: Translations['eanInline'], v: EanUpcValidation): string {
  switch (v.status) {
    case 'empty': return tc.enterDigitsFmt.replaceAll('{n}', String(v.fieldLen));
    case 'short': return tc.remainingFmt.replaceAll('{k}', String(v.remaining));
    case 'complete': return tc.checkAppendedFmt.replaceAll('{d}', v.checkDigit ?? '');
    case 'badCheck': return tc.badCheckFmt.replaceAll('{x}', v.expected ?? '').replaceAll('{y}', v.got ?? '');
    case 'tooLong': return tc.tooLongFmt.replaceAll('{n}', String(v.fieldLen));
  }
}

/** Digit counter, status line and full code of a field with a check digit.
 *  `fullCode` is the printed line of a complete code, its last digit the check digit.
 *  `message` takes the place of the status line of a check digit the printer appends. */
export function DigitStatusLines({ v, message, fullCode, children }: {
  v: EanUpcValidation;
  message?: string;
  fullCode: string;
  children?: ReactNode;
}) {
  const tc = useT().eanInline;
  const color = STATUS_COLOR[v.status];
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
        <span className="text-muted">{tc.dataLabel}</span>
        <span className={color}>{v.digits.length}/{v.fieldLen}</span>
      </div>
      <span className={`text-[10px] ${color}`} role="status" aria-live="polite">{message ?? statusLine(tc, v)}</span>
      {v.status === 'complete' && (
        <div className="flex flex-col gap-0.5">
          <span className="text-[10px] text-muted">{tc.fullCodeLabel}</span>
          <code className="font-mono text-xs bg-surface-2 rounded px-2 py-1 text-text break-all">
            {fullCode.slice(0, -1)}
            <span className="text-ok font-semibold">{fullCode.slice(-1)}</span>
          </code>
        </div>
      )}
      {children}
    </div>
  );
}
