// Wrangler supplies the PostgreSQL client through its Node compatibility layer.
import { Client } from "pg";
import { register } from "../.pog_build/index.ts";

let dispatch;
register((handler) => {
  dispatch = handler;
});

export default {
  fetch(request, env, ctx) {
    return dispatch(request, env, ctx, Client);
  },
};
