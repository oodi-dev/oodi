import { useEffect, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { dialogSize } from '../lib/dialogSize';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { useStore } from '../state/store';

/** Stays until config.toml loads again; the server keeps the last good config meanwhile. */
export function ConfigErrorBanner() {
  const setOverlay = useStore((state) => state.setOverlay);
  return (
    <Banner
      status="error"
      container="section"
      title="Config error: config.toml was rejected"
      description="oodi keeps using the last valid config, or the defaults, until the file loads."
      endContent={
        <Button
          label="Show error"
          size="sm"
          onClick={() => setOverlay({ mode: 'config-error', title: 'Config error' })}
        />
      }
    />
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
  const changeOpen = (open: boolean) => {
    if (!open) onClose();
  };
  return (
    <Dialog isOpen onOpenChange={changeOpen} {...dialogSize('M')}>
      <Layout
        header={<DialogHeader title="config.toml was rejected" onOpenChange={changeOpen} />}
        content={
          <LayoutContent padding={4}>
            <div className="flex min-w-0 flex-col gap-3">
              <Text>
                Resolve the problem below, then save config.toml on the server again. oodi reloads it when it changes.
              </Text>
              {path && (
                <Text type="code" className="select-text break-all">
                  {path}
                </Text>
              )}
              <Text color="secondary">Original error</Text>
              <Text type="code" className="whitespace-pre-wrap [overflow-wrap:anywhere] select-text">
                {error}
              </Text>
            </div>
          </LayoutContent>
        }
      />
    </Dialog>
  );
}
