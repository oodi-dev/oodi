import type { ReactNode } from 'react';
import { LoadingText } from '@/ui/LoadingText';
import { StateDot } from '@/ui/StateDot';
import { Text } from '@/ui/Text';

/** Centered loading, empty, or error message for a file browser region. */
export function Placeholder({
  children,
  isLoading = false,
  isError = false,
}: {
  children: ReactNode;
  isLoading?: boolean;
  isError?: boolean;
}) {
  return (
    <div className="relative flex min-h-0 min-w-0 flex-auto flex-col items-center justify-center-safe overflow-auto p-4 text-center">
      {isLoading && typeof children === 'string' ? (
        <LoadingText size="lg">{children}</LoadingText>
      ) : (
        <Text
          role={isError ? 'status' : undefined}
          color={isError ? 'error' : 'secondary'}
          className="min-w-0 max-w-full wrap-anywhere"
        >
          {isError && <StateDot shape="error" className="me-1.5 align-middle" />}
          {children}
        </Text>
      )}
    </div>
  );
}
