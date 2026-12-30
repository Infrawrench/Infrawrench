// Cloudflare's module entry point. Inject fetch so tests can isolate the network.
import { register } from "../.pog_build/index.ts";

let dispatch;
register((handler) => {
  dispatch = handler;
});

export default {
  fetch(request, env) {
    return dispatch(request, env, (url, init) => fetch(url, init));
  },
};
