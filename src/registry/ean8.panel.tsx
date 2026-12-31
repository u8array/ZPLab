import { createBarcode1DPanel } from './barcode1d.panel';
import { EanInlineStatus } from '../components/Properties/EanInlineStatus';

export const ean8Panel = createBarcode1DPanel({
  zplCommand: '^B8',
  locale: (t) => t.registry.ean8,
  hasCheckDigit: false,
  hriAboveConfigurable: true,
  valueStatus: (_props, value) => <EanInlineStatus type="ean8" content={value} />,
});
