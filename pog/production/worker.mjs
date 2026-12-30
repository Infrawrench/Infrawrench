// Cloudflare's module entry point. Pog owns all request and response handling.
import { register } from "../dist/infrawrench__pog-api-app/src/edge.ts";

export let dispatch;
register((handle) => {
  dispatch = handle;
});

export default {
  fetch(request, env) {
    return dispatch(request, env, (outgoing) => fetch(outgoing));
  },
};
