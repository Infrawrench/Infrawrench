// Who owns a server, for FairRank: the registrable domain of its host
// (`mcp.github.com` and `api.githubcopilot.com` are two owners;
// `docs.mcp.cloudflare.com` and `bindings.mcp.cloudflare.com` are one).
//
// Without the whole Public Suffix List this is an approximation: the last
// two labels, or three under the common two-level suffixes below, and the
// whole host under shared hosting suffixes where every subdomain is a
// different person. Getting it wrong in the "too fine" direction only gives
// an owner more votes than it should have; the list covers the hosts where
// that matters most.

const TWO_LEVEL_SUFFIXES = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "me.uk",
  "ltd.uk",
  "plc.uk",
  "com.au",
  "net.au",
  "org.au",
  "edu.au",
  "gov.au",
  "co.nz",
  "org.nz",
  "co.jp",
  "ne.jp",
  "or.jp",
  "co.kr",
  "or.kr",
  "com.br",
  "net.br",
  "org.br",
  "com.cn",
  "net.cn",
  "org.cn",
  "com.mx",
  "com.ar",
  "com.tr",
  "com.tw",
  "com.hk",
  "com.sg",
  "com.my",
  "co.in",
  "net.in",
  "org.in",
  "co.za",
  "co.il",
  "com.ua",
  "co.id",
]);

/**
 * Suffixes under which each label is somebody else's site: platform hosting
 * and tunnels. A server there is owned by its full `<name>.<suffix>`.
 */
const SHARED_HOSTING = [
  "workers.dev",
  "pages.dev",
  "vercel.app",
  "netlify.app",
  "herokuapp.com",
  "fly.dev",
  "onrender.com",
  "railway.app",
  "up.railway.app",
  "deno.dev",
  "github.io",
  "gitlab.io",
  "glitch.me",
  "replit.app",
  "repl.co",
  "web.app",
  "firebaseapp.com",
  "azurewebsites.net",
  "cloudfunctions.net",
  "run.app",
  "appspot.com",
  "ngrok.app",
  "ngrok-free.app",
  "ngrok.io",
  "trycloudflare.com",
  "modal.run",
  "koyeb.app",
  "northflank.app",
  "supabase.co",
  "val.run",
  "web.val.run",
  "lovable.app",
  "pipedream.net",
  "amazonaws.com",
  "on.aws",
  "azure-api.net",
  "azurecontainerapps.io",
  // Longest first, so `web.val.run` wins over `val.run`.
].sort((a, b) => b.length - a.length);

export function ownerOf(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, "");
  for (const suffix of SHARED_HOSTING) {
    if (h === suffix) return h;
    if (h.endsWith(`.${suffix}`)) {
      const rest = h.slice(0, -(suffix.length + 1));
      const label = rest.split(".").pop() ?? rest;
      return `${label}.${suffix}`;
    }
  }
  const labels = h.split(".");
  if (labels.length <= 2) return h;
  const lastTwo = labels.slice(-2).join(".");
  return TWO_LEVEL_SUFFIXES.has(lastTwo) ? labels.slice(-3).join(".") : lastTwo;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}
