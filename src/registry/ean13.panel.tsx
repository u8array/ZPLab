import { createBarcode1DPanel } from './barcode1d.panel';
import { EanInlineStatus } from '../components/Properties/EanInlineStatus';

export const ean13Panel = createBarcode1DPanel({
  zplCommand: '^BE',
  locale: (t) => t.registry.ean13,
  hasCheckDigit: false,
  hriAboveConfigurable: true,
  valueStatus: (_props, value) => <EanInlineStatus type="ean13" content={value} />,
});
