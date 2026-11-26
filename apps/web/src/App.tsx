import { useTheme } from './lib/theme';

export function App() {
  const { preference, resolvedTheme, toggleTheme } = useTheme();

  return (
    <div className="flex h-full items-center justify-center bg-background text-foreground">
      <div className="rounded-xl border border-border bg-card p-6 shadow-composer">
        <h1 className="text-base font-semibold">Agent Workspace</h1>
        <p className="mt-1 text-xs text-muted-foreground">
          Theme: {preference} ({resolvedTheme})
        </p>
        <button
          type="button"
          onClick={toggleTheme}
          className="mt-4 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground"
        >
          Toggle theme
        </button>
      </div>
    </div>
  );
}
