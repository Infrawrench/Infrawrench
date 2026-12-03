import type { CryptoAssetDetail, CryptoConfidence } from "../asset";
import type { CryptoListOrder, CryptoUsage } from "../classify";

/**
 * What a rule or a parser found in one file, before it is classified and
 * given a line and column. Every producer in `scan/` returns these and
 * `scanCryptoFile` turns them into assets in one place.
 */
export interface CryptoFinding {
  /** Offset of the match in the file's text. */
  offset: number;
  ruleId: string;
  /** The algorithm's name as found; the classifier normalises it. */
  algorithm: string;
  keySize?: number;
  curve?: string;
  usage: CryptoUsage;
  confidence: CryptoConfidence;
  lifetime?: "long";
  /** Text that identifies the match, normalised into `detail.match` and so into the key. */
  match: string;
  /** A preference list, classified as one asset in place of `algorithm`. */
  list?: { names: readonly string[]; order: CryptoListOrder };
  /** Drop the finding when nothing recognises its algorithm. */
  skipUnrecognised?: boolean;
  /** Overrides the classifier's status with `unknown`, with the reason in `detail.note`. */
  forceUnknown?: boolean;
  detail?: CryptoAssetDetail;
}
