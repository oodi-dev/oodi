import { useEffect, useRef } from 'react';
import { Breadcrumbs, Breadcrumb as BreadcrumbItem } from '@/ui/Breadcrumbs';
import { pathRoot } from '@/lib/utils';
import { useFileStore } from '@/state/fileStore';

interface BreadcrumbProps {
  onNavigate: (path: string, focusTarget?: string) => void;
  /** One line that scrolls sideways, showing the current directory. */
  singleLine?: boolean;
}

export function Breadcrumb({ onNavigate, singleLine = false }: BreadcrumbProps) {
  const currentPath = useFileStore((s) => s.currentPath);
  const root = pathRoot(currentPath);
  const parts = currentPath.slice(root.length).split('/').filter(Boolean);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = scrollRef.current;
    if (!singleLine || !element) return;
    const showEnd = () => {
      element.scrollLeft = element.scrollWidth;
    };
    showEnd();
    // The header's other controls come and go, and the font size can change.
    const observer = new ResizeObserver(showEnd);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, [singleLine, currentPath]);

  const crumbs = (
    <Breadcrumbs label="Current directory" wrap={!singleLine} className={singleLine ? 'w-max' : undefined}>
      <BreadcrumbItem current={parts.length === 0} onClick={() => onNavigate(root, parts[0])}>
        {root === '/' ? '/' : root.slice(0, 2)}
      </BreadcrumbItem>
      {parts.map((part, i) => {
        const path = root + parts.slice(0, i + 1).join('/');
        const isLast = i === parts.length - 1;
        return (
          <BreadcrumbItem
            key={path}
            current={isLast}
            onClick={isLast ? undefined : () => onNavigate(path, parts[i + 1])}
          >
            {part}
          </BreadcrumbItem>
        );
      })}
    </Breadcrumbs>
  );
  if (!singleLine) return crumbs;
  return (
    <div ref={scrollRef} className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none]">
      {crumbs}
    </div>
  );
}
