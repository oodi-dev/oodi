import { useEffect, useState } from 'react';
import { useStore } from '../state/store';
import { Banner } from '../ui/Banner';
import { Button } from '../ui/Button';
import { CodeBlock } from '../ui/Code';
import { Dialog } from '../ui/Dialog';
import { Text } from '../ui/Text';

/** Stays until config.toml loads again; the server keeps the last good config meanwhile. */
export function ConfigErrorBanner() {
  const setOverlay = useStore((state) => state.setOverlay);
  return (
    <Banner
      status="error"
      edge
      title="Config error: config.toml was rejected"
      actions={
        <Button size="sm" onClick={() => setOverlay({ mode: 'config-error', title: 'Config error' })}>
          Show error
        </Button>
      }
    >
      oodi keeps using the last valid config, or the defaults, until the file loads.
    </Banner>
  );
}

export function ConfigErrorDialog({ onClose }: { onClose: () => void }) {
  const error = useStore((state) => state.serverConfig?.config_error ?? null);
  const [path, setPath] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/info', { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) return;
        const info = await response.json();
        if (!controller.signal.aborted && typeof info.config_file === 'string') setPath(info.config_file);
      })
      .catch(() => {}); // The diagnostic is useful even when server info is unavailable.
    return () => controller.abort();
  }, []);
  // Fixing the file clears the error.
  useEffect(() => {
    if (error === null) onClose();
  }, [error, onClose]);
  return (
    <Dialog open onClose={onClose} title="config.toml was rejected">
      <div className="flex min-w-0 flex-col gap-3">
        <Text as="p">
          Resolve the problem below, then save config.toml on the server again. oodi reloads it when it changes.
        </Text>
        {path && (
          <Text mono className="wrap-anywhere select-text">
            {path}
          </Text>
        )}
        <CodeBlock title="Original error" code={error ?? ''} wrap />
      </div>
    </Dialog>
  );
}
