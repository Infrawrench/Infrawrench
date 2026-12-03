import { Effect, Layer } from "effect";
import { LocalCryptoRpcs } from "../../../shared/rpc/groups/local-crypto";
import { LocalCrypto } from "../../local-crypto";

export const LocalCryptoHandlers = LocalCryptoRpcs.toLayer(
  Effect.gen(function* () {
    const crypto = yield* LocalCrypto;
    return LocalCryptoRpcs.of({
      LocalCryptoInventory: () => crypto.inventory,
      LocalCryptoDismiss: ({ assetKey, reason }) => crypto.dismiss(assetKey, reason),
      LocalCryptoRestore: ({ assetKey }) => crypto.restore(assetKey),
    });
  }),
).pipe(Layer.provide(LocalCrypto.layer));
