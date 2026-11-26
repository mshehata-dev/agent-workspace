import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from './ConfirmDialog';

describe('ConfirmDialog', () => {
  it('renders native modal <dialog> semantics without redundant ARIA role/modal overrides', () => {
    const html = renderToStaticMarkup(
      <ConfirmDialog
        open
        title="Delete chat?"
        description="This permanently deletes the sandbox and message history."
        confirmLabel="Delete"
        cancelLabel="Keep"
        destructive
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(html).toContain('<dialog');
    expect(html).toContain('closedby="any"');
    expect(html).toContain('data-ui-dialog=""');
    expect(html).toContain('method="dialog"');
    expect(html).toContain('autofocus=""');
    expect(html).toContain('value="cancel"');
    expect(html).toContain('value="confirm"');
    expect(html).toContain('Delete chat?');
    expect(html).toContain('bg-destructive');
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain('aria-modal');
  });

  it('uses primary confirm styling when non-destructive', () => {
    const html = renderToStaticMarkup(
      <ConfirmDialog
        open={false}
        title="Reset workspace?"
        description="A fresh container will replace the current workspace."
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(html).toContain('bg-primary');
    expect(html).not.toContain('bg-destructive');
    expect(html).toContain('>Cancel</button>');
    expect(html).toContain('>Confirm</button>');
  });
});
