// One call per backend kind. `validate.ts` refused anything else before the
// bundle was stored, so an unknown kind here is a bug, answered as 502.

import { callBearer } from "./bearer";
import { callLambda } from "./lambda";
import { callOrigin } from "./origin";
import { serveStatic } from "./static";
import { BackendError, type BackendCall, type BackendDeps } from "./types";
import { callWorker } from "./worker";

export function callBackend(call: BackendCall, deps: BackendDeps): Promise<Response> {
  const backend = call.target.backend;
  switch (backend.kind) {
    case "worker":
      return callWorker(call, deps);
    case "static":
      return serveStatic(call, deps);
    case "vm":
    case "http":
      return callOrigin(call, deps);
    case "invoke":
      if (backend.protocol === "aws-lambda") return callLambda(call, deps);
      if (backend.protocol === "bearer-http") return callBearer(call, deps);
      return Promise.reject(
        new BackendError(502, `invoke protocol ${backend.protocol} is not implemented`),
      );
    default:
      return Promise.reject(new BackendError(502, "unknown backend"));
  }
}

export { BackendError, isSwitchingProtocols, isUpgrade } from "./types";
export type { BackendCall, BackendDeps } from "./types";
