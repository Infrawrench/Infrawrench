import type { CryptoRule } from "../rule-types";
import { CONFIG_RULES } from "./config";
import { GO_RULES } from "./go";
import { JS_RULES } from "./js";
import { JVM_RULES } from "./jvm";
import { C_RULES, CSHARP_RULES, SWIFT_RULES } from "./native";
import { PYTHON_RULES } from "./python";
import { RUST_RULES } from "./rust";
import { PHP_RULES, RUBY_RULES } from "./scripting";
import { SHELL_RULES } from "./shell";

/** Every pattern rule the scanner runs, in a fixed order. */
export const CRYPTO_RULES: readonly CryptoRule[] = [
  ...JS_RULES,
  ...PYTHON_RULES,
  ...GO_RULES,
  ...JVM_RULES,
  ...RUST_RULES,
  ...C_RULES,
  ...CSHARP_RULES,
  ...RUBY_RULES,
  ...PHP_RULES,
  ...SWIFT_RULES,
  ...SHELL_RULES,
  ...CONFIG_RULES,
];
