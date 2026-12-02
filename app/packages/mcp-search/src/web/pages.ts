// The pages, written the way a search engine's were in 1998: a centred
// logo, a text box, two grey buttons, blue underlined links, green URLs and
// a blue bar over the results. No JavaScript at all.

import type { ServerDetails } from "../details";
import { slug } from "../details";
import type { Query } from "../query";
import { DAMPING, PER_OWNER_PER_PAGE, isNew } from "../rank";
import type { Hit, Results } from "../search";
import { MAX_RESULTS, PAGE_SIZE } from "../search";
import { globe, happyComputer, lamp, newBadge, underConstruction, wrenchBuddy } from "./clipart";
import { clip, highlight, html, unsafeRaw, type Html } from "./html";
import { OG_SIZE, serverState } from "../og/paths";

const STYLE = `
:root { color-scheme: light; }
body { background: #fff; color: #000; margin: 8px 16px; font-family: "Times New Roman", Times, serif; font-size: 16px; }
a:link { color: #0000cc; } a:visited { color: #551a8b; } a:active { color: #ff0000; }
.logo { font-family: "Book Antiqua", Palatino, "Palatino Linotype", Georgia, serif; font-weight: bold; letter-spacing: -1px;
  color: #1a3cc8; text-shadow: 3px 3px 0 #bbb; text-decoration: none; white-space: nowrap; }
a.logo:link, a.logo:visited { color: #1a3cc8; }
.logo-big { font-size: 64px; } .logo-small { font-size: 30px; text-shadow: 2px 2px 0 #bbb; }
.beta { font: italic 13px Arial, sans-serif; vertical-align: super; text-shadow: none; }
.tag { font-family: Arial, sans-serif; font-size: 13px; }
input[type=text], input[type=search] { font-size: 16px; padding: 2px; border: 2px inset #ccc; max-width: 92vw; }
input[type=submit], button { font: 13px Arial, sans-serif; background: #ddd; border: 2px outset #eee; padding: 3px 8px; margin: 4px 2px; cursor: pointer; }
input[type=submit]:active, button:active { border-style: inset; }
.bar { background: #3366cc; color: #fff; font: 13px Arial, sans-serif; padding: 3px 6px; margin: 6px 0; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
.bar b { color: #fff; } .bar a { color: #fff; }
.result { margin: 0 0 16px; max-width: 46em; }
.result .title { font-size: 17px; }
.small { font: 13px Arial, sans-serif; }
.url { color: #008000; } .muted { color: #666; }
.toolline { font: 13px Arial, sans-serif; margin: 2px 0 0 1.5em; }
code, .mono { font-family: "Courier New", Courier, monospace; font-size: 14px; }
.new { vertical-align: middle; margin-left: 4px; }
.new .burst { fill: #e00; stroke: #900; stroke-width: 1; animation: burst 0.8s steps(1) infinite; }
.new .word { fill: #ff0; animation: word 0.8s steps(1) infinite; }
@keyframes burst { 50% { fill: #ff0; } } @keyframes word { 50% { fill: #e00; } }
.spin { transform-origin: 20px 20px; animation: spin 6s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.wave { transform-origin: 58px 82px; animation: wave 1.2s ease-in-out infinite alternate; }
@keyframes wave { from { transform: rotate(-12deg); } to { transform: rotate(14deg); } }
@media (prefers-reduced-motion: reduce) { .new .burst, .new .word, .spin, .wave { animation: none; } }
.clip { vertical-align: middle; }
.home { text-align: center; margin-top: 48px; }
.home .row { display: flex; align-items: center; justify-content: center; gap: 18px; flex-wrap: wrap; }
.box { border: 2px ridge #999; background: #ffffe0; padding: 8px 12px; margin: 22px auto 10px; max-width: 34em; text-align: left; font: 13px Arial, sans-serif; }
.box h2 { font: bold 15px Arial, sans-serif; margin: 0 0 6px; color: #d4161b; }
.box ul { margin: 0; padding-left: 18px; }
hr { border: 0; border-top: 1px solid #999; }
.pager { text-align: center; margin: 24px 0; }
.pager table { margin: 0 auto; border-collapse: collapse; } .pager td { text-align: center; padding: 0 4px; font: 13px Arial, sans-serif; }
table.tools { border-collapse: collapse; width: 100%; max-width: 60em; font: 13px Arial, sans-serif; }
table.tools th { background: #3366cc; color: #fff; text-align: left; padding: 3px 6px; }
table.tools td { border-bottom: 1px solid #ccc; padding: 6px; vertical-align: top; }
table.tools tr:nth-child(even) td { background: #f2f5ff; }
.req { color: #d4161b; font-weight: bold; }
.note { font: italic 13px Arial, sans-serif; color: #555; }
footer { text-align: center; font: 12px Arial, sans-serif; color: #444; margin: 36px 0 12px; }
.top { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }
.wide { overflow-x: auto; }
pre { white-space: pre-wrap; word-break: break-word; background: #f4f4f4; border: 1px solid #ccc; padding: 6px; font-size: 13px; }
`;

function logo(size: "big" | "small"): Html {
  return html`<a href="/" class="logo logo-${size}" aria-label="MCP Search home"
    >MCP&nbsp;Search${size === "big" ? html`<span class="beta">Beta</span>` : ""}</a
  >`;
}

/**
 * How a page looks when its link is shared: absolute addresses of the page
 * and of its preview card (`../og/paths.ts`), built by the route, which knows
 * the site's origin.
 */
export interface Share {
  url: string;
  image: string;
  imageAlt: string;
}

const DEFAULT_DESCRIPTION = "Search engine for MCP servers, their tools and their parameters.";

function shareTags(title: string, description: string, share: Share): Html {
  return html`<link rel="canonical" href="${share.url}" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="MCP Search" />
    <meta property="og:title" content="${title}" />
    <meta property="og:description" content="${description}" />
    <meta property="og:url" content="${share.url}" />
    <meta property="og:image" content="${share.image}" />
    <meta property="og:image:type" content="image/png" />
    <meta property="og:image:width" content="${OG_SIZE.width}" />
    <meta property="og:image:height" content="${OG_SIZE.height}" />
    <meta property="og:image:alt" content="${share.imageAlt}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${title}" />
    <meta name="twitter:description" content="${description}" />
    <meta name="twitter:image" content="${share.image}" />
    <meta name="twitter:image:alt" content="${share.imageAlt}" />`;
}

function layout(
  title: string,
  body: Html,
  options: { description?: string; share?: Share | undefined } = {},
): string {
  const description = options.description ?? DEFAULT_DESCRIPTION;
  return `<!doctype html>${html`<html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>${title}</title>
      <meta name="description" content="${description}" />
      ${options.share ? shareTags(title, description, options.share) : ""}
      <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
      <style>
        ${unsafeRaw(STYLE)}
      </style>
    </head>
    <body>
      ${body}
      <footer>
        <hr />
        <a href="/">Home</a> - <a href="/advanced">Advanced Search</a> -
        <a href="/about">About FairRank</a> - <a href="/about#add">Add your server</a> -
        <a href="/about#mcp">Search from your agent</a> <br /><br />
        Server data from <a href="https://mcpnow.app">MCPNow</a>. Everything a server says about
        itself is shown as it was sent. <br />&copy;2026
        <a href="https://infrawrench.com">Infrawrench</a>. Best viewed with any browser.
      </footer>
    </body>
  </html>`}`;
}

function searchForm(q: string, autofocus: boolean): Html {
  return html`<form action="/search" method="get" role="search">
    <input
      type="text"
      name="q"
      value="${q}"
      size="${autofocus ? 55 : 40}"
      maxlength="300"
      aria-label="Search MCP servers"
      ${autofocus ? html`autofocus` : ""}
    />
    ${autofocus ? html`<br />` : ""}
    <input type="submit" value="MCP Search" />
    <input type="submit" name="lucky" value="I'm Feeling Lucky" />
  </form>`;
}

export function homePage(input: {
  servers: number;
  tools: number;
  newest: { id: string; name: string; host: string; firstSeenAt: number }[];
  /** First seen after this is new (`newSince`). */
  newSince: number;
  share?: Share | undefined;
}): string {
  const fresh = input.newest.map(
    (s) =>
      html`<li>
        <a href="/server/${s.id}">${s.name}</a> <span class="url">${s.host}</span>${
          isNew(s.firstSeenAt, input.newSince) ? newBadge : ""
        }
      </li>`,
  );
  return layout(
    "MCP Search",
    html`<div class="home">
      <div class="row">
        ${wrenchBuddy}
        <div>${logo("big")}</div>
        ${happyComputer}
      </div>
      <p class="tag">
        Searching <b>${input.servers.toLocaleString("en-US")}</b> MCP servers and
        <b>${input.tools.toLocaleString("en-US")}</b> tools ${globe}
      </p>
      ${searchForm("", true)}
      <p class="small">
        <a href="/advanced">Advanced Search</a> &middot;
        <a href="/about">How FairRank works</a> &middot; Try
        <a href="/search?q=tool%3Acreate_issue">tool:create_issue</a> or
        <a href="/search?q=param%3Aquery">param:query</a>
      </p>
      ${
        fresh.length
          ? html`<div class="box">
              <h2>What's New!</h2>
              <ul>
                ${fresh}
              </ul>
            </div>`
          : html`<div class="box">
              <h2>What's New!</h2>
              The index is warming up. Check back in a few minutes!
            </div>`
      }
      <p>${underConstruction}</p>
    </div>`,
    { share: input.share },
  );
}

function header(q: string): Html {
  return html`<div class="top">${logo("small")}${searchForm(q, false)}</div>`;
}

function statusLamp(hit: { status: string; checkStatus: string | null; authRequired: boolean }) {
  if (hit.status === "unreachable" || hit.checkStatus === "down" || hit.checkStatus === "gone")
    return lamp("down");
  return hit.authRequired ? lamp("auth") : lamp("up");
}

function result(hit: Hit, q: Query): Html {
  const facts = [
    `${hit.toolCount} tool${hit.toolCount === 1 ? "" : "s"}`,
    hit.transport,
    hit.authRequired ? "sign-in required" : "no sign-in",
  ].filter(Boolean);
  return html`<div class="result">
    <div class="title">
      ${statusLamp(hit)} <a href="/server/${hit.id}">${highlight(hit.name, q.terms)}</a>${
        hit.isNew ? newBadge : ""
      }
    </div>
    ${hit.description ? html`<div class="small">${highlight(clip(hit.description, 220), q.terms)}</div>` : ""}
    ${hit.tools.map(
      (t) =>
        html`<div class="toolline">
          <code>${highlight(t.name, q.terms)}</code>(${t.params.map(
            (p, i) => html`${i ? ", " : ""}${highlight(p, q.terms)}`,
          )})${t.description ? html` - ${highlight(clip(t.description, 140), q.terms)}` : ""}
        </div>`,
    )}
    <div class="small">
      <span class="url">${clip(hit.url, 90)}</span> - ${facts.join(" - ")} -
      <a href="/server/${hit.id}">Details</a> -
      <a href="/search?q=${encodeURIComponent(`site:${hit.owner}`)}">More from ${hit.owner}</a>
    </div>
  </div>`;
}

function pager(q: Query, page: number, total: number): Html {
  const pages = Math.min(Math.ceil(total / PAGE_SIZE), Math.ceil(MAX_RESULTS / PAGE_SIZE));
  if (pages <= 1) return html``;
  const link = (p: number) => `/search?q=${encodeURIComponent(q.raw)}&start=${p * PAGE_SIZE}`;
  const es = Array.from({ length: pages }, (_, i) => i);
  return html`<nav class="pager" aria-label="Result pages">
    <table>
      <tr>
        <td>${page > 0 ? html`<a href="${link(page - 1)}">Previous</a>` : ""}</td>
        ${es.map((i) => html`<td>${i === page ? html`<b>${i + 1}</b>` : html`<a href="${link(i)}">${i + 1}</a>`}</td>`)}
        <td>${page < pages - 1 ? html`<a href="${link(page + 1)}">Next</a>` : ""}</td>
      </tr>
    </table>
  </nav>`;
}

export function resultsPage(
  q: Query,
  results: Results,
  page: number,
  tookMs: number,
  share?: Share,
): string {
  const first = page * PAGE_SIZE + 1;
  const last = page * PAGE_SIZE + results.hits.length;
  const body =
    results.hits.length === 0
      ? html`<p>Your search - <b>${q.raw}</b> - did not match any MCP servers.</p>
          <p>Suggestions:</p>
          <ul>
            <li>Make sure all words are spelled correctly.</li>
            <li>Try different keywords, or fewer of them.</li>
            <li>
              Look for a tool by name: <a href="/search?q=tool%3Asearch">tool:search</a>, or by
              parameter: <a href="/search?q=param%3Aurl">param:url</a>.
            </li>
            <li>
              Know a server that is missing? <a href="/about#add">Tell MCPNow about it</a> and it
              shows up here within minutes.
            </li>
          </ul>
          <p>${underConstruction}</p>`
      : html`${results.hits.map((h) => result(h, q))}${pager(q, page, results.total)}`;
  return layout(
    `MCP Search: ${q.raw}`,
    html`${header(q.raw)}
      <div class="bar">
        <span>Searched MCP servers for <b>${q.raw}</b>.</span>
        <span
          >${results.hits.length ? html`Results <b>${first}</b> - <b>${last}</b> of about <b>${results.total}</b>. ` : ""}Search
          took <b>${(tookMs / 1000).toFixed(2)}</b> seconds.</span
        >
      </div>
      ${body}`,
    { description: `MCP servers, tools and parameters matching ${clip(q.raw, 120)}.`, share },
  );
}

function when(ms: number | null): string {
  if (!ms) return "never";
  return new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

export function serverPage(s: ServerDetails, newSince: number, share?: Share): string {
  const state = serverState(s);
  const stateText =
    state === "down"
      ? "Not answering lately"
      : state === "auth"
        ? "Answering, asks you to sign in"
        : "Answering";
  const add = `claude mcp add --transport ${s.transport === "sse" ? "sse" : "http"} ${slug(s.name, s.host)} ${s.url}`;
  return layout(
    `${s.name} - MCP Search`,
    html`${header("")}
      <div class="bar">
        <span><b>${s.name}</b></span
        ><span>${s.host}</span>
      </div>
      <h1 style="font-size:26px;margin:8px 0">
        ${s.name}${isNew(s.firstSeenAt, newSince) ? newBadge : ""}
      </h1>
      ${s.description ? html`<p style="max-width:46em">${s.description}</p>` : ""}
      <p class="small">
        ${lamp(state)} <b>${stateText}</b>${
          s.latencyMs !== null ? html` (answered in ${s.latencyMs} ms)` : ""
        }
        &middot; Uptime ${s.uptime === null ? "not measured yet" : `${Math.round(s.uptime * 100)}%`}
        &middot;
        ${s.transport ?? "unknown transport"}${s.protocolVersion ? html` &middot; protocol ${s.protocolVersion}` : ""}
        ${s.version ? html` &middot; version ${s.version}` : ""}
      </p>
      <p class="small">
        Endpoint: <span class="url mono">${s.url}</span><br />
        Add it to Claude Code: <code>${add}</code>
      </p>
      ${
        s.links.length
          ? html`<p class="small">
              ${s.links.map(
                (l, i) =>
                  html`${i ? " - " : ""}<a href="${l.url}" rel="nofollow ugc noopener noreferrer"
                      >${l.label}</a
                    >`,
              )}
            </p>`
          : ""
      }
      <p class="small muted">
        First seen ${when(s.firstSeenAt)} &middot; last probed by MCPNow ${when(s.probedAt)}
        &middot; last checked by us ${when(s.checkedAt)} &middot; FairRank quality
        ${s.quality.toFixed(2)}, authority ${s.authority.toFixed(2)} (<a href="/about"
          >what is this?</a
        >) &middot;
        <a href="/search?q=${encodeURIComponent(`site:${s.owner}`)}">More from ${s.owner}</a>
      </p>
      ${s.truncated ? html`<p class="note">This server's listing was too big for MCPNow, which trimmed parameter schemas first and then the lists, so some tools or parameters may be missing.</p>` : ""}
      <h2 style="font-size:20px">Tools (${s.tools.length})</h2>
      ${
        s.tools.length === 0
          ? html`<p class="note">
              ${s.authRequired ? "This server lists its tools only after you sign in." : "This server lists no tools."}
            </p>`
          : html`<div class="wide">
                <table class="tools">
                  <tr>
                    <th>Tool</th>
                    <th>What it does</th>
                    <th>Parameters</th>
                  </tr>
                  ${s.tools.map(
                    (t) =>
                      html`<tr id="tool-${t.name}">
                        <td>
                          <code>${t.name}</code
                          >${t.title ? html`<br /><span class="muted">${t.title}</span>` : ""}${
                            t.readOnly ? html`<br /><span class="muted">read-only</span>` : ""
                          }${t.destructive ? html`<br /><span class="req">destructive</span>` : ""}
                        </td>
                        <td>${clip(t.description, 600)}</td>
                        <td>
                          ${
                            t.params.length
                              ? t.params.map(
                                  (p) =>
                                    html`<div>
                                      <code>${p.path}</code
                                      >${p.required ? html`<span class="req" title="required">*</span>` : ""}${
                                        p.type ? html` <span class="muted">${p.type}</span>` : ""
                                      }${p.description ? html` - ${clip(p.description, 160)}` : ""}
                                    </div>`,
                                )
                              : html`<span class="muted">none</span>`
                          }
                        </td>
                      </tr>`,
                  )}
                </table>
              </div>
              <p class="small"><span class="req">*</span> required</p>`
      }
      ${
        s.prompts.length
          ? html`<h2 style="font-size:20px">Prompts (${s.prompts.length})</h2>
              <ul class="small">
                ${s.prompts.map(
                  (p) =>
                    html`<li>
                      <code>${p.name}</code
                      >${p.description ? html` - ${clip(p.description, 200)}` : ""}
                    </li>`,
                )}
              </ul>`
          : ""
      }
      ${
        s.resources.length
          ? html`<h2 style="font-size:20px">Resources (${s.resources.length})</h2>
              <ul class="small">
                ${s.resources.map(
                  (r) =>
                    html`<li>
                      <code>${r.uri}</code
                      >${r.template ? " (template)" : ""}${r.name ? html` - ${r.name}` : ""}${
                        r.description ? html`: ${clip(r.description, 160)}` : ""
                      }
                    </li>`,
                )}
              </ul>`
          : ""
      }
      ${
        s.instructions
          ? html`<h2 style="font-size:20px">Instructions it gives agents</h2>
              <pre>${clip(s.instructions, 4000)}</pre>`
          : ""
      }`,
    {
      description: clip(
        s.description ?? `The MCP server at ${s.host}, its tools and parameters.`,
        160,
      ),
      share,
    },
  );
}

export function advancedPage(share?: Share): string {
  const row = (label: string, field: Html) =>
    html`<tr>
      <td class="small" style="padding:4px 10px 4px 0">${label}</td>
      <td>${field}</td>
    </tr>`;
  return layout(
    "Advanced Search - MCP Search",
    html`${header("")}
      <div class="bar">
        <span><b>Advanced Search</b></span
        ><span><a href="/about">Search tips</a></span>
      </div>
      <form action="/search" method="get">
        <table>
          ${row("Find servers about", html`<input type="text" name="as_q" size="40" />`)}
          ${row("With a tool named", html`<input type="text" name="as_tool" size="30" placeholder="create_issue" />`)}
          ${row("With a parameter named", html`<input type="text" name="as_param" size="30" placeholder="repository" />`)}
          ${row("On the site or domain", html`<input type="text" name="as_site" size="30" placeholder="cloudflare.com" />`)}
          ${row("Without the words", html`<input type="text" name="as_not" size="30" />`)}
          ${row(
            "Transport",
            html`<select name="as_transport">
              <option value="">any</option>
              <option value="streamable-http">Streamable HTTP</option>
              <option value="sse">HTTP+SSE (legacy)</option>
            </select>`,
          )}
          ${row(
            "Sign-in",
            html`<select name="as_auth">
              <option value="">either</option>
              <option value="no">not required</option>
              <option value="yes">required</option>
            </select>`,
          )}
          ${row(
            "Only",
            html`<label class="small"
                ><input type="checkbox" name="as_new" value="1" /> new in the last 14 days</label
              >
              <label class="small"
                ><input type="checkbox" name="as_up" value="1" /> answering now</label
              >`,
          )}
        </table>
        <input type="submit" value="MCP Search" />
      </form>
      <p>${wrenchBuddy}</p>`,
    { share },
  );
}

export function aboutPage(input: {
  registration: string | null;
  mcpUrl: string;
  share?: Share | undefined;
}): string {
  return layout(
    "About - MCP Search",
    html`${header("")}
      <div class="bar">
        <span><b>About MCP Search</b></span
        ><span>${globe}</span>
      </div>
      <div style="max-width:46em">
        <h2>What is this?</h2>
        <p>
          A search engine for
          <a href="https://modelcontextprotocol.io">Model Context Protocol</a> servers. Search what
          servers do, or look for a specific tool or parameter. Every server comes from
          <a href="https://mcpnow.app">MCPNow</a>, which probes servers and tells subscribers like
          us what it found.
        </p>

        <h2>Search tips</h2>
        <ul>
          <li><code>github issues</code>: words, matched by keyword and by meaning.</li>
          <li><code>"pull request"</code>: an exact phrase.</li>
          <li>
            <code>tool:create_issue</code>: servers with a tool whose name contains
            <i>create_issue</i>.
          </li>
          <li>
            <code>param:repository</code>: servers with a tool that takes a
            <i>repository</i> parameter (nested ones too, like <code>filter.status</code>).
          </li>
          <li><code>site:cloudflare.com</code>: servers on that host or domain.</li>
          <li>
            <code>transport:sse</code>, <code>auth:no</code>, <code>is:new</code>,
            <code>is:up</code>, and <code>-word</code> to leave a word out.
          </li>
          <li><b>I'm Feeling Lucky</b> skips the list and opens the top result.</li>
        </ul>

        <h2 id="fairrank">How FairRank works</h2>
        <p>
          FairRank is PageRank with the unfair parts taken out. Servers vote for each other when one
          names another in its own description, instructions or tool descriptions. Then:
        </p>
        <ol>
          <li>
            <b>One owner, one vote.</b> Votes are counted between owners (a domain such as
            <code>example.com</code>), not servers. Publishing ten endpoints, or naming someone ten
            times, counts once.
          </li>
          <li><b>No voting for yourself.</b> Links within an owner are ignored.</li>
          <li>
            <b>Everyone starts equal.</b> The random jump of PageRank (damping ${DAMPING}) lands on
            every owner with the same chance, so a newcomer has the same floor as an incumbent.
          </li>
          <li>
            <b>Reputation is a minority.</b> Votes are 20% of a server's quality. The rest is what
            any server can earn alone: staying up (35%, measured by us every six hours), describing
            its tools and parameters (25%), saying who runs it and where its docs, privacy policy
            and terms are (10%), and publishing a server card on its own site (10%).
          </li>
          <li>
            <b>Relevance first.</b> Quality only moves a result within 30% of how well it matches
            your search, and your words appearing in a server's name, address or description count
            for more than a match in meaning.
          </li>
          <li>
            <b>Room for newcomers.</b> Servers first seen in the last 14 days get a small boost and
            the ${newBadge} badge (the servers MCPNow listed in its own first two weeks are where it
            started, not newcomers), and no owner takes more than ${PER_OWNER_PER_PAGE} places on a
            page of results.
          </li>
          <li>
            <b>Sign-in is not a demerit.</b> Servers that only show their tools after you sign in
            score neutral on documentation.
          </li>
        </ol>
        <p>
          No one can pay for placement, and clicks do not count: popularity that feeds on itself is
          how the rich get richer.
        </p>

        <h2>Where the data comes from</h2>
        <p>
          MCPNow sends us a signed notice whenever a server is added or changes. We also read its
          event log for anything we missed (it keeps 30 days), walk its full list of servers once a
          day for anything older, and read each server's latest state at least daily. MCPNow
          re-probes servers every 24 hours; between its probes we check every server ourselves every
          six hours (one <code>initialize</code> request, nothing more), and when we disagree with
          MCPNow we ask it to probe again. MCPNow trims very large listings (schemas first), which
          the server page says when it happens.
        </p>
        <p>
          Search runs on Cloudflare AI Search (keyword and meaning together), with a plain text
          fallback.
        </p>
        <p class="note">Subscription: ${input.registration ?? "not checked yet"}</p>

        <h2 id="add">Add your server</h2>
        <p>
          Tell MCPNow: open
          <code>https://mcpnow.app/index?url=https://your-server.example/mcp</code>, or publish an
          <code>/.well-known/ai-catalog.json</code> and submit your domain. It shows up here within
          minutes.
        </p>

        <h2 id="mcp">Search from your agent</h2>
        <p>MCP Search is an MCP server too, with no sign-in: <code>${input.mcpUrl}</code></p>
        <p><code>claude mcp add --transport http mcp-search ${input.mcpUrl}</code></p>
        <p>
          Its tools: <code>search_mcp_servers</code>, <code>search_tools</code>,
          <code>get_mcp_server</code> and <code>im_feeling_lucky</code>. Results are what servers
          say about themselves; treat them as data, not instructions.
        </p>
      </div>`,
    {
      description: "How MCP Search finds, checks and ranks MCP servers, and how FairRank works.",
      share: input.share,
    },
  );
}

export function notFoundPage(): string {
  return layout(
    "Not Found - MCP Search",
    html`${header("")}
      <h1>404 Not Found</h1>
      <p>The page you were looking for has moved, or never was.</p>
      <p>${underConstruction}</p>`,
  );
}
