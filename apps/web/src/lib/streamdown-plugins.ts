import { useEffect, useState } from 'react';
import type { PluginConfig } from 'streamdown';

const cachedPlugins: PluginConfig = {};
let coreLoaded = false;
let mathLoaded = false;
let mermaidLoaded = false;
let corePromise: Promise<void> | null = null;
let mathPromise: Promise<void> | null = null;
let mermaidPromise: Promise<void> | null = null;

function hasCodeOrCjk(text: string): boolean {
  return text.includes('```') || /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(text);
}

function hasMathSyntax(text: string): boolean {
  return text.includes('$$') || text.includes('\\[') || text.includes('\\(');
}

function hasMermaidFence(text: string): boolean {
  return text.includes('```mermaid');
}

function buildSnapshot(): PluginConfig {
  return { ...cachedPlugins };
}

/**
 * Lazily loads heavy Streamdown plugins (`code`, `cjk`, `math`, `mermaid`)
 * on demand so initial page load and plain-text messages render immediately.
 */
export function useStreamdownPlugins(content: string): PluginConfig {
  const needsCore = hasCodeOrCjk(content);
  const needsMath = hasMathSyntax(content);
  const needsMermaid = hasMermaidFence(content);

  const [snapshot, setSnapshot] = useState<PluginConfig>(() => buildSnapshot());

  useEffect(() => {
    let active = true;

    const loadMissing = async () => {
      let changed = false;

      if (needsCore && !coreLoaded) {
        corePromise ??= Promise.all([
          import('@streamdown/cjk'),
          import('@streamdown/code'),
        ]).then(([cjkMod, codeMod]) => {
          cachedPlugins.cjk = cjkMod.cjk;
          cachedPlugins.code = codeMod.code;
          coreLoaded = true;
        });
        await corePromise;
        changed = true;
      }

      if (needsMath && !mathLoaded) {
        mathPromise ??= import('@streamdown/math').then((mod) => {
          cachedPlugins.math = mod.math;
          mathLoaded = true;
        });
        await mathPromise;
        changed = true;
      }

      if (needsMermaid && !mermaidLoaded) {
        mermaidPromise ??= import('@streamdown/mermaid').then((mod) => {
          cachedPlugins.mermaid = mod.mermaid;
          mermaidLoaded = true;
        });
        await mermaidPromise;
        changed = true;
      }

      if (changed && active) {
        setSnapshot(buildSnapshot());
      }
    };

    void loadMissing();

    return () => {
      active = false;
    };
  }, [needsCore, needsMath, needsMermaid]);

  return snapshot;
}
