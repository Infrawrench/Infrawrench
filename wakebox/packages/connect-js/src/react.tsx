import { useCallback, useState, type ButtonHTMLAttributes } from "react";
import {
  openWakeboxConnect,
  type WakeboxBoundRepo,
  type WakeboxConnectOptions,
  type WakeboxConnectOutcome,
} from "./index";

export interface UseWakeboxConnectOptions {
  readonly onConnected?: (repo: WakeboxBoundRepo) => void;
  readonly onCancelled?: () => void;
  readonly onError?: (error: string) => void;
}

export function useWakeboxConnect(callbacks: UseWakeboxConnectOptions = {}) {
  const [isOpening, setIsOpening] = useState(false);
  const [lastOutcome, setLastOutcome] = useState<WakeboxConnectOutcome | null>(null);

  const launch = useCallback(
    async (options: WakeboxConnectOptions): Promise<WakeboxConnectOutcome> => {
      setIsOpening(true);
      try {
        const outcome = await openWakeboxConnect(options);
        setLastOutcome(outcome);
        if (outcome.status === "connected") callbacks.onConnected?.(outcome.repo);
        else if (outcome.status === "cancelled") callbacks.onCancelled?.();
        else callbacks.onError?.(outcome.error);
        return outcome;
      } finally {
        setIsOpening(false);
      }
    },
    [callbacks],
  );

  return { launch, isOpening, lastOutcome };
}

export interface WakeboxConnectButtonProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "onClick" | "onError"
> {
  readonly sessionUrl: string;
  readonly embedToken?: string;
  readonly onConnected?: (repo: WakeboxBoundRepo) => void;
  readonly onCancelled?: () => void;
  readonly onError?: (error: string) => void;
}

export function WakeboxConnectButton({
  sessionUrl,
  embedToken,
  onConnected,
  onCancelled,
  onError,
  children,
  disabled,
  ...rest
}: WakeboxConnectButtonProps) {
  const { launch, isOpening } = useWakeboxConnect({
    ...(onConnected ? { onConnected } : {}),
    ...(onCancelled ? { onCancelled } : {}),
    ...(onError ? { onError } : {}),
  });

  return (
    <button
      type="button"
      disabled={disabled || isOpening}
      onClick={() => void launch({ sessionUrl, ...(embedToken ? { embedToken } : {}) })}
      {...rest}
    >
      {children ?? (isOpening ? "Connecting..." : "Connect repository")}
    </button>
  );
}
