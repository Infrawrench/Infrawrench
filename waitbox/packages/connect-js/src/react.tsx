import { useCallback, useState, type ButtonHTMLAttributes } from "react";
import {
  openWaitboxConnect,
  type WaitboxBoundRepo,
  type WaitboxConnectOptions,
  type WaitboxConnectOutcome,
} from "./index";

export interface UseWaitboxConnectOptions {
  readonly onConnected?: (repo: WaitboxBoundRepo) => void;
  readonly onCancelled?: () => void;
  readonly onError?: (error: string) => void;
}

export function useWaitboxConnect(callbacks: UseWaitboxConnectOptions = {}) {
  const [isOpening, setIsOpening] = useState(false);
  const [lastOutcome, setLastOutcome] = useState<WaitboxConnectOutcome | null>(null);

  const launch = useCallback(
    async (options: WaitboxConnectOptions): Promise<WaitboxConnectOutcome> => {
      setIsOpening(true);
      try {
        const outcome = await openWaitboxConnect(options);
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

export interface WaitboxConnectButtonProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "onClick" | "onError"
> {
  readonly sessionUrl: string;
  readonly embedToken?: string;
  readonly onConnected?: (repo: WaitboxBoundRepo) => void;
  readonly onCancelled?: () => void;
  readonly onError?: (error: string) => void;
}

export function WaitboxConnectButton({
  sessionUrl,
  embedToken,
  onConnected,
  onCancelled,
  onError,
  children,
  disabled,
  ...rest
}: WaitboxConnectButtonProps) {
  const { launch, isOpening } = useWaitboxConnect({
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
