// MCPNow payloads shaped like the documented ones (https://mcpnow.app,
// "mcp.server.updated data"), for made-up servers on reserved names.

export function probeData(overrides: Record<string, unknown> = {}) {
  return {
    url: "https://mcp.weather.example.org/mcp",
    status: "ok",
    era: "legacy-streamable-http",
    transport: "streamable-http",
    protocol_version: "2025-11-25",
    supported_versions: ["2025-11-25"],
    server_info: { name: "weather", version: "1.2.0" },
    capabilities: { tools: {} },
    instructions:
      "Use get_forecast for forecasts. Pairs well with https://maps.example.net for places.",
    tools: [
      {
        name: "get_forecast",
        description: "Get the weather forecast for a city, up to ten days ahead.",
        inputSchema: {
          type: "object",
          properties: {
            city: { type: "string", description: "City name" },
            days: { type: "integer", description: "How many days" },
            units: { type: "string", enum: ["metric", "imperial"] },
            filter: {
              type: "object",
              properties: { severity: { type: "string", description: "Only alerts this severe" } },
            },
          },
          required: ["city"],
        },
        annotations: { readOnlyHint: true },
      },
      {
        name: "list_alerts",
        description: "Severe weather alerts in effect for a region.",
        inputSchema: { type: "object", properties: { region: { type: "string" } } },
      },
    ],
    prompts: [{ name: "plan_picnic", description: "Plan a picnic around the weather." }],
    resources: null,
    resource_templates: null,
    truncated: false,
    auth: { required: false },
    server_card: {
      url: "https://mcp.weather.example.org/mcp/server-card",
      via: "server-card-path",
      same_origin: true,
      card: { name: "org.example.weather/weather", websiteUrl: "https://weather.example.org" },
    },
    provider: {
      name: "weather",
      title: "Example Weather",
      description: "Forecasts and alerts.",
      version: "1.2.0",
      icons: [],
      website_url: "https://weather.example.org",
      documentation_url: "https://weather.example.org/docs",
      privacy_policy_url: "https://weather.example.org/privacy",
      terms_of_service_url: null,
      support_url: null,
      support_email: null,
      sources: {},
    },
    probed_at: "2026-11-30T10:00:00.000Z",
    changed: true,
    previous_status: null,
    ...overrides,
  };
}

export function updatedEvent(
  seq: number,
  data: Record<string, unknown> = probeData(),
  id = `evt_${seq}`,
) {
  return {
    version: "1",
    id,
    type: "mcp.server.updated",
    time: "2026-11-30T10:00:01.000Z",
    seq,
    source: { kind: "http", submitted_at: "2026-11-30T09:59:59.000Z" },
    data,
  };
}

export function statusEvent(
  seq: number,
  type: "mcp.server.unreachable" | "mcp.server.removed",
  url: string,
) {
  return {
    version: "1",
    id: `evt_${type}_${seq}`,
    type,
    time: "2026-11-30T11:00:00.000Z",
    seq,
    source: { kind: "recrawl" },
    data: {
      url,
      error: "timed out",
      last_ok_at: "2026-11-29T00:00:00.000Z",
      reason: "atproto_record_deleted",
    },
  };
}

export const mapsProbe = () =>
  probeData({
    url: "https://mcp.maps.example.net/mcp",
    server_info: { name: "maps", version: "0.3.0" },
    instructions: "Geocode places.",
    tools: [
      {
        name: "geocode",
        description: "Turn a place name into coordinates.",
        inputSchema: {
          type: "object",
          properties: { query: { type: "string", description: "Place" } },
        },
      },
    ],
    prompts: null,
    server_card: null,
    provider: { name: "maps", title: "Example Maps", website_url: "https://maps.example.net" },
  });
