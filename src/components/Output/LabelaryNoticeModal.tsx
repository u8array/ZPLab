import { XMarkIcon } from '@heroicons/react/16/solid';
import { useLabelStore } from '../../store/labelStore';
import { useT } from '../../hooks/useT';
import { DialogShell } from '../ui/DialogShell';
import { sectionHeadingCls } from '../ui/formStyles';

const noticeButtonCls = 'px-3 py-1.5 rounded text-[10px] font-mono bg-surface-2 border border-border text-text hover:border-accent transition-colors';

interface Props {
  /** Acknowledgement is the modal's own job, so the caller only reacts. */
  onContinue: () => void;
  onClose: () => void;
}

/** Privacy notice before the first Labelary request on the public host.
 *  Shared by the preview and the print path so the disclosure reads the same. */
export function LabelaryNoticeModal({ onContinue, onClose }: Props) {
  const t = useT();
  const acknowledgeLabelaryNotice = useLabelStore((s) => s.acknowledgeLabelaryNotice);
  const setPreviewProvider = useLabelStore((s) => s.setPreviewProvider);

  const handleContinue = () => {
    acknowledgeLabelaryNotice();
    onContinue();
  };
  // Declining drops the Labelary renderer, so the action that needed it does not run.
  const handleDecline = () => {
    setPreviewProvider('none');
    onClose();
  };

  return (
    <DialogShell
      // The output dialog portals to the body, and a modal that stacks below it cannot receive clicks.
      portal
      onClose={onClose}
      labelledBy="labelary-notice-title"
      boxClassName="bg-surface border border-border-2 rounded shadow-lg flex flex-col overflow-hidden max-w-[90vw]"
    >
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-border-2 shrink-0">
        <span id="labelary-notice-title" className={sectionHeadingCls}>
          {t.output.previewNoticeTitle}
        </span>
        <button
          onClick={onClose}
          aria-label={t.app.close}
          className="p-0.5 rounded text-muted hover:text-text hover:bg-surface-2 transition-colors ml-6"
        >
          <XMarkIcon className="w-4 h-4" />
        </button>
      </div>

      <div className="flex flex-col gap-3 p-6 max-w-80 text-center font-mono text-[10px] text-muted leading-relaxed">
        <span>{t.output.previewNoticeBody}</span>
        <a
          href="https://labelary.com/service.html#pricing"
          target="_blank"
          rel="noreferrer"
          className="text-accent hover:underline"
        >
          {t.output.previewNoticePrivacyLink}
        </a>
        <div className="flex flex-wrap justify-center gap-2 mt-1">
          <button onClick={handleDecline} className={noticeButtonCls}>
            {t.output.previewNoticeDecline}
          </button>
          <button onClick={handleContinue} className={noticeButtonCls}>
            {t.output.previewNoticeAcknowledge}
          </button>
        </div>
      </div>
    </DialogShell>
  );
}
