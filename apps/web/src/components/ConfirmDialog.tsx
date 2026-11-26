import { type SyntheticEvent, useEffect, useId, useRef } from 'react';
import { closeTopLayerDialog } from '@/lib/top-layer';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Accessible confirmation modal backed by native HTML `<dialog>` (`showModal()`),
 * providing inert page backing, `Esc` dismissal, top-layer stacking, focus
 * restoration, and smooth cross-browser exit animation via `closeTopLayerDialog`.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.returnValue = '';
      dialog.removeAttribute('data-closing');
      dialog.showModal();
    } else if (!open && dialog.open) {
      void closeTopLayerDialog(dialog);
    }
  }, [open]);

  const handleCancel = (event: SyntheticEvent<HTMLDialogElement>) => {
    event.preventDefault();
    const dialog = dialogRef.current;
    if (dialog) {
      dialog.returnValue = '';
      void closeTopLayerDialog(dialog);
    }
  };

  const handleClose = () => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const returnValue = dialog.returnValue;
    dialog.returnValue = '';
    if (returnValue === 'confirm') {
      onConfirm();
    } else {
      onCancel();
    }
  };

  return (
    <dialog
      ref={dialogRef}
      data-ui-dialog=""
      aria-labelledby={titleId}
      aria-describedby={descId}
      {...({ closedby: 'any' } as Record<string, unknown>)}
      onCancel={handleCancel}
      onClose={handleClose}
      className="m-auto w-[min(92vw,420px)] rounded-2xl border border-border bg-card p-6 text-card-foreground shadow-popover"
    >
      <h1 id={titleId} className="text-base font-semibold tracking-tight text-foreground">
        {title}
      </h1>
      <p id={descId} className="mt-2 text-sm leading-relaxed text-muted-foreground">
        {description}
      </p>
      <form method="dialog" className="mt-6 flex justify-end gap-2">
        <button
          type="submit"
          value="cancel"
          autoFocus
          className="inline-flex h-9 items-center justify-center rounded-lg border border-border bg-background px-4 text-sm font-medium text-foreground transition-colors hover:bg-accent"
        >
          {cancelLabel}
        </button>
        <button
          type="submit"
          value="confirm"
          className={
            destructive
              ? 'inline-flex h-9 items-center justify-center rounded-lg bg-destructive px-4 text-sm font-medium text-destructive-foreground transition-opacity hover:opacity-90'
              : 'inline-flex h-9 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90'
          }
        >
          {confirmLabel}
        </button>
      </form>
    </dialog>
  );
}
