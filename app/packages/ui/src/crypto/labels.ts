import { useMemo } from "react";
import { useGT } from "gt-react";
import { cryptoLabels, type CryptoLabels } from "./presentation.js";
export * from "./presentation.js";

/** Every enum the panel prints, translated. One hook so the sections agree. */
export function useCryptoLabels(): CryptoLabels {
  const gt = useGT();
  return useMemo(() => cryptoLabels(gt), [gt]);
}
