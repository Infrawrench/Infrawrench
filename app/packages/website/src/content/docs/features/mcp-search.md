---
title: MCP Search
description: Find public MCP servers by what they do, by tool name or by parameter, at mcp-search.infrawrench.com, in the browser or from your agent.
---

[MCP Search](https://mcp-search.infrawrench.com) is a free search engine for remote [Model Context Protocol](https://modelcontextprotocol.io/) servers. It indexes every server [MCPNow](https://mcpnow.app) knows about, with each server's tools, their parameters, prompts and resources, and checks the servers itself so a server that has stopped answering sinks. No account is needed.

## Search

Type what you want a server to do (`weather forecast`, `create a jira ticket`) and press **MCP Search**. **I'm Feeling Lucky** takes you straight to the top result's page. Each result shows its endpoint, whether it answered our last check (green), needs sign-in (amber) or did not answer (red), its transport and up to three of its tools that match, with their parameters.

Narrow a search with operators, alone or mixed with words:

| Operator                      | Finds servers                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| `tool:create_issue`           | with a tool of that name (or containing it)                                          |
| `param:query`                 | with a tool that takes that parameter; nested ones use dots, `param:filter.severity` |
| `site:example.com`            | on that domain                                                                       |
| `transport:streamable-http`   | that speak that transport (`streamable-http` or `sse`)                               |
| `auth:none` / `auth:required` | that do not, or do, need sign-in                                                     |
| `is:new`                      | first seen in the last 14 days (they wear a NEW! badge)                              |
| `is:up`                       | that answered our last check                                                         |
| `-word`                       | without that word                                                                    |
| `"exact phrase"`              | with that phrase                                                                     |

**Advanced Search** builds the same queries from a form.

## A server's page

Every server has a page with its status and measured uptime, endpoint, a ready-to-paste `claude mcp add` line, its provider's links, every tool with every parameter (type, whether it is required, description), its prompts, resources and the instructions it gives agents. Everything on it is what the server itself sent; read it as the server's own claims.

A link to a server's page shows a preview card with its name, description, a few of its tools and whether it answered our last check. Links to the home page and to a search show cards too.

## How results are ranked

Results are ordered by relevance, then by **FairRank**, which is built so that size and marketing do not win. Your words appearing in a server's name, address or description count for more than a match in meaning, so searching for a product finds its own server first.

- **Measured uptime counts most.** We check every server every few hours ourselves.
- **Documentation counts.** Tools and parameters with descriptions score higher. Servers that need sign-in are not marked down for the tools that could not be listed.
- **Links count per owner, not per page.** Authority is PageRank over owners (registrable domains): one vote between two owners however many servers or mentions they have, none for linking to yourself, and it is only a fifth of the score.
- **New servers get a short boost** for 14 days. Servers that were already listed when MCPNow started are not counted as new.
- **No owner gets more than two results on a page.**

The site's [About page](https://mcp-search.infrawrench.com/about) has the exact rules.

## Add your server

Submit it to [MCPNow](https://mcpnow.app). MCP Search subscribes to MCPNow's announcements and indexes new servers within minutes. To improve how your server shows up, describe your tools and their parameters, and publish an [MCP Server Card](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/seps/2127-mcp-server-cards.md).

## Search from your agent

MCP Search is an MCP server too, with no sign-in:

```
https://mcp-search.infrawrench.com/mcp
```

```sh
claude mcp add --transport http mcp-search https://mcp-search.infrawrench.com/mcp
```

It has four read-only tools: `search_mcp_servers` (the same queries and operators as the site), `search_tools` (tools across all servers), `get_mcp_server` (everything about one server) and `im_feeling_lucky`. There is also a JSON API at `https://mcp-search.infrawrench.com/api/search?q=…`.
