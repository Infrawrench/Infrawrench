(() => {
  const rpc = async (method, args) => {
    const raw = await __host(method, JSON.stringify(args || {}));
    return raw === undefined || raw === null || raw === "" ? undefined : JSON.parse(raw);
  };

  // Minimal base64 \u2192 Uint8Array decode (QuickJS has no guaranteed atob).
  const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const b64 = (s) => {
    if (!s) return new Uint8Array(0);
    const lookup =
      b64.lookup ||
      (b64.lookup = (() => {
        const t = new Uint8Array(256);
        for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i;
        return t;
      })());
    let len = s.length;
    while (len > 0 && s[len - 1] === "=") len--;
    const out = new Uint8Array((len * 3) >> 2);
    let bits = 0,
      acc = 0,
      p = 0;
    for (let i = 0; i < len; i++) {
      acc = (acc << 6) | lookup[s.charCodeAt(i)];
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out[p++] = (acc >> bits) & 0xff;
      }
    }
    return out;
  };
  // Minimal UTF-8 decode (avoid assuming TextDecoder).
  const utf8 = (bytes) => {
    if (typeof TextDecoder !== "undefined") return new TextDecoder().decode(bytes);
    let out = "";
    for (let i = 0; i < bytes.length;) {
      const c = bytes[i++];
      if (c < 0x80) out += String.fromCharCode(c);
      else if (c < 0xe0) out += String.fromCharCode(((c & 0x1f) << 6) | (bytes[i++] & 0x3f));
      else if (c < 0xf0)
        out += String.fromCharCode(
          ((c & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f),
        );
      else {
        const cp =
          ((c & 0x07) << 18) |
          ((bytes[i++] & 0x3f) << 12) |
          ((bytes[i++] & 0x3f) << 6) |
          (bytes[i++] & 0x3f);
        const u = cp - 0x10000;
        out += String.fromCharCode(0xd800 + (u >> 10), 0xdc00 + (u & 0x3ff));
      }
    }
    return out;
  };

  // Format one log argument: strings pass through, byte buffers (Uint8Array,
  // any TypedArray/DataView, or a raw ArrayBuffer) are decoded as UTF-8 text so
  // that e.g. infra.log(await r.sftp.get(path)) prints the file, not {"0":104,\u2026}.
  const fmtPart = (p) => {
    if (typeof p === "string") return p;
    if (p instanceof Uint8Array) return utf8(p);
    if (typeof ArrayBuffer !== "undefined") {
      if (p instanceof ArrayBuffer) return utf8(new Uint8Array(p));
      if (ArrayBuffer.isView(p)) return utf8(new Uint8Array(p.buffer, p.byteOffset, p.byteLength));
    }
    return JSON.stringify(p);
  };
  const fmtParts = (parts) => parts.map(fmtPart).join(" ");

  // Minimal Uint8Array \u2192 base64 encode (QuickJS has no guaranteed btoa).
  const b64enc = (bytes) => {
    let out = "";
    for (let i = 0; i < bytes.length; i += 3) {
      const a = bytes[i];
      const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
      const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
      out += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)];
      out += i + 1 < bytes.length ? B64[((b & 15) << 2) | (c >> 6)] : "=";
      out += i + 2 < bytes.length ? B64[c & 63] : "=";
    }
    return out;
  };
  // Coerce a workflow value (string | Uint8Array) into bytes for upload.
  const toBytes = (data) => {
    if (typeof data !== "string") return data;
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(data);
    const out = [];
    for (let i = 0; i < data.length; i++) {
      let c = data.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else if (c >= 0xd800 && c <= 0xdbff) {
        const cp = 0x10000 + ((c & 0x3ff) << 10) + (data.charCodeAt(++i) & 0x3ff);
        out.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f),
        );
      } else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    return new Uint8Array(out);
  };

  // What started this run: { kind, button?, controls? }. Control values are
  // resolved from it synchronously below.
  const __ev = (() => {
    try {
      return JSON.parse(__event || "{}");
    } catch (e) {
      return {};
    }
  })();
  const state = (__ev && typeof __ev.controls === "object" && __ev.controls) || {};
  const pressed = typeof __ev.button === "string" ? __ev.button : undefined;

  // Declared controls, in declaration order \u2014 submitted with graph.render.
  const declared = [];
  const declaredIds = Object.create(null);
  const declare = (spec) => {
    if (typeof spec.id !== "string" || !spec.id) {
      throw new Error("graph.controls." + spec.kind + "(id, ...): id must be a non-empty string.");
    }
    if (declaredIds[spec.id]) {
      throw new Error("graph.controls: duplicate control id " + JSON.stringify(spec.id) + ".");
    }
    declaredIds[spec.id] = true;
    declared.push(spec);
  };

  const controls = {
    select: (id, opts) => {
      opts = opts || {};
      const raw = Array.isArray(opts.options) ? opts.options : [];
      const options = raw.map((o) =>
        typeof o === "string"
          ? { value: o, label: o }
          : { value: String(o.value), label: String(o.label ?? o.value) },
      );
      if (options.length === 0) {
        throw new Error(
          "graph.controls.select(" + JSON.stringify(id) + "): needs at least one option.",
        );
      }
      const chosen = state[id];
      const valid = (v) => options.some((o) => o.value === v);
      const value =
        typeof chosen === "string" && valid(chosen)
          ? chosen
          : typeof opts.default === "string" && valid(opts.default)
            ? opts.default
            : options[0].value;
      declare({ kind: "select", id, label: String(opts.label ?? id), options, value });
      return value;
    },
    checkbox: (id, opts) => {
      opts = opts || {};
      const chosen = state[id];
      const value = typeof chosen === "boolean" ? chosen : Boolean(opts.default);
      declare({ kind: "checkbox", id, label: String(opts.label ?? id), value });
      return value;
    },
    text: (id, opts) => {
      opts = opts || {};
      const chosen = state[id];
      const value = typeof chosen === "string" ? chosen : String(opts.default ?? "");
      declare({
        kind: "text",
        id,
        label: String(opts.label ?? id),
        value,
        placeholder: opts.placeholder === undefined ? undefined : String(opts.placeholder),
      });
      return value;
    },
    number: (id, opts) => {
      opts = opts || {};
      const chosen = state[id];
      let value =
        typeof chosen === "number" && isFinite(chosen) ? chosen : Number(opts.default ?? 0);
      if (!isFinite(value)) value = 0;
      if (typeof opts.min === "number" && value < opts.min) value = opts.min;
      if (typeof opts.max === "number" && value > opts.max) value = opts.max;
      declare({
        kind: "number",
        id,
        label: String(opts.label ?? id),
        value,
        min: opts.min,
        max: opts.max,
        step: opts.step,
      });
      return value;
    },
    // Returns true iff this very run was started by pressing this button.
    button: (id, opts) => {
      opts = opts || {};
      declare({
        kind: "button",
        id,
        label: String(opts.label ?? id),
        danger: opts.danger ? true : undefined,
      });
      return pressed === id;
    },
  };

  // The last render(...) wins; the epilogue submits it after the body settles.
  let renderSpec;
  let rendered = false;
  globalThis.__graphSubmit = async () => {
    if (!rendered) return;
    await rpc("graph.render", { spec: renderSpec, controls: declared });
  };

  const graphLog = (...parts) => rpc("log", { level: "info", message: fmtParts(parts) });

  globalThis.graph = {
    controls,
    event: Object.freeze({
      kind: typeof __ev.kind === "string" ? __ev.kind : "manual",
      button: pressed,
    }),
    costs: {
      query: (query) => rpc("graph.costs.query", { query: query || {} }),
    },
    carbon: {
      estimate: (opts) => rpc("graph.carbon.estimate", opts || {}),
    },
    resources: {
      list: (filter) => rpc("graph.resources.list", { filter: filter || {} }),
    },
    metrics: (resourceId, opts) => rpc("graph.metrics", Object.assign({ resourceId }, opts || {})),
    data: {
      // The dts promises null (not undefined) for a key that was never set.
      get: (key) => rpc("graph.data.get", { key }).then((v) => (v === undefined ? null : v)),
      set: (key, value) =>
        rpc("graph.data.set", {
          key,
          valueJson: JSON.stringify(value === undefined ? null : value),
        }),
      delete: (key) => rpc("graph.data.delete", { key }),
      list: () => rpc("graph.data.list", {}),
    },
    render: (spec) => {
      if (!spec || typeof spec !== "object") {
        throw new Error("graph.render(spec): spec must be an object with a chart.");
      }
      renderSpec = spec;
      rendered = true;
    },
    log: graphLog,
  };

  // A minimal WHATWG-ish Headers view over the plain object the host returns.
  // Names arrive lowercased; get/has lowercase what they're asked for so
  // res.headers.get("Content-Type") works like it does everywhere else.
  const makeHeaders = (raw) => {
    const map = raw || {};
    return {
      get: (name) => {
        const v = map[String(name).toLowerCase()];
        return v === undefined ? null : v;
      },
      has: (name) => Object.prototype.hasOwnProperty.call(map, String(name).toLowerCase()),
      keys: () => Object.keys(map),
      entries: () => Object.entries(map),
      forEach: (fn) => {
        for (const [k, v] of Object.entries(map)) fn(v, k);
      },
      toJSON: () => Object.assign({}, map),
    };
  };

  // Coerce a fetch body into bytes. Strings and byte buffers pass through
  // toBytes; anything else is JSON (with a content-type, unless one was set),
  // so posting an object is one call rather than a stringify + header dance.
  const fetchBody = (body, headers) => {
    if (body === undefined || body === null) return undefined;
    if (typeof body === "string" || body instanceof Uint8Array) return toBytes(body);
    if (typeof ArrayBuffer !== "undefined") {
      if (body instanceof ArrayBuffer) return new Uint8Array(body);
      if (ArrayBuffer.isView(body))
        return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    }
    if (!Object.keys(headers).some((h) => h.toLowerCase() === "content-type")) {
      headers["content-type"] = "application/json";
    }
    return toBytes(JSON.stringify(body));
  };

  // The sandbox has no sockets: fetch is an RPC the host performs on our
  // behalf. The body is fully buffered (bounded by maxBytes), so the reader
  // methods below are synchronous underneath but still return promises, and
  // await res.json() reads the same as it does anywhere else. Unlike a real
  // Response the body isn't single-use; you can read it twice.
  const fetchImpl = async (url, init) => {
    init = init || {};
    const headers = Object.assign({}, init.headers || {});
    const bytes = fetchBody(init.body, headers);
    const res = await rpc("fetch", {
      request: {
        url: typeof url === "string" ? url : String(url),
        method: init.method,
        headers,
        bodyBase64: bytes === undefined ? undefined : b64enc(bytes),
        timeoutMs: init.timeoutMs,
        maxBytes: init.maxBytes,
        redirect: init.redirect,
      },
    });
    const body = b64(res.bodyBase64 || "");
    return {
      status: res.status,
      statusText: res.statusText || "",
      ok: res.status >= 200 && res.status < 300,
      url: res.url,
      redirected: !!res.redirected,
      headers: makeHeaders(res.headers),
      text: () => Promise.resolve(utf8(body)),
      json: () => Promise.resolve(JSON.parse(utf8(body))),
      bytes: () => Promise.resolve(body),
      arrayBuffer: () =>
        Promise.resolve(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength)),
    };
  };

  globalThis.fetch = fetchImpl;

  // Route console.* to the run log as well.
  const c =
    (level) =>
    (...parts) =>
      rpc("log", { level, message: fmtParts(parts) });
  globalThis.console = {
    log: c("info"),
    info: c("info"),
    warn: c("warn"),
    error: c("error"),
    debug: c("debug"),
  };
})();
