import { useEffect } from 'react';
import { useStore } from '../state/store';
import { getTerminalFontFamily, getTerminalFontWeight } from '../state/configDefaults';
import { isInstalled } from '../lib/installedFont';

export function useFontLoader() {
  const config = useStore((s) => (s.settingsOpen ? (s.configPreview ?? s.config) : s.config));
  const fontFamily = getTerminalFontFamily(config);
  const fontWeight = getTerminalFontWeight(config);
  const showToast = useStore((s) => s.showToast);

  useEffect(() => {
    let cancelled = false;
    const boldWeight = Math.min(fontWeight + 200, 900);
    const spec = (w: number) => `${w} 16px "${fontFamily}"`;

    Promise.allSettled([document.fonts.load(spec(fontWeight)), document.fonts.load(spec(boldWeight))]).then(
      ([regular, bold]) => {
        // Navigation can cancel a download. Only warn when neither weight matched a face.
        if (cancelled || regular.status === 'rejected' || bold.status === 'rejected') return;
        if (!regular.value.length && !bold.value.length && !isInstalled(fontFamily)) {
          showToast(`Font "${fontFamily}" not found — using fallback`);
        }
      },
    );

    return () => {
      cancelled = true;
    };
  }, [fontFamily, fontWeight, showToast]);
}
