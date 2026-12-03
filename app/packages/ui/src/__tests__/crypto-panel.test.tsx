import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  CNSA_2_0_TIMELINE,
  NIST_IR_8547_TIMELINE,
  US_FEDERAL_PQC_DEADLINES,
  type CryptoAssetFilters,
  type CryptoAssetListResponse,
  type CryptoAssetRow,
  type CryptoEndpoint,
  type CryptoEndpointListResponse,
  type CryptoInventoryCounts,
  type CryptoSummaryResponse,
} from "@infrawrench/client-core";
import { CryptoPanel } from "../crypto/CryptoPanel.js";
import type { CryptoClient } from "../crypto/client.js";

const KEY_A = `ca1_${"a".repeat(40)}`;
const KEY_B = `ca1_${"b".repeat(40)}`;
const KEY_C = `ca1_${"c".repeat(40)}`;

function counts(overrides: Partial<CryptoInventoryCounts> = {}): CryptoInventoryCounts {
  return {
    total: 3,
    byStatus: { vulnerable: 1, hybrid: 0, pq: 0, "not-affected": 0, unknown: 2 },
    byPriority: { 1: 1, 2: 2, 3: 0, 4: 0 },
    bySource: { infrastructure: 1, endpoint: 1, "held-key": 1 },
    ...overrides,
  };
}

function summary(): CryptoSummaryResponse {
  return {
    counts: counts(),
    dismissedCount: 0,
    endpoints: {
      total: 1,
      byStatus: { vulnerable: 0, unknown: 0, hybrid: 0, pq: 0, unreachable: 1, "not-probed": 0 },
      discoveredOmitted: 0,
    },
    probingEnabled: true,
    timeline: {
      nist: {
        source: { ...NIST_IR_8547_TIMELINE.source },
        deprecatedAfter: NIST_IR_8547_TIMELINE.deprecatedAfter,
        disallowedAfter: NIST_IR_8547_TIMELINE.disallowedAfter,
        milestones: NIST_IR_8547_TIMELINE.milestones.map((m) => ({ ...m })),
      },
      usFederal: US_FEDERAL_PQC_DEADLINES,
      cnsa: CNSA_2_0_TIMELINE,
    },
    generatedAt: "2026-12-03T00:00:00.000Z",
  };
}

const infrastructure: CryptoAssetRow = {
  key: KEY_A,
  label: "RSA-2048",
  source: "infrastructure",
  location: {
    kind: "resource",
    pluginId: "aws",
    accountId: "acc-1",
    resourceTypeId: "aws-acm-certificate",
    resourceId: "cert-1",
    field: "keyAlgorithm",
    displayName: "api.example.com",
  },
  algorithm: "RSA",
  keySize: 2048,
  usage: "certificate",
  status: "vulnerable",
  priority: 2,
  confidence: "confirmed",
  ruleId: "infrastructure.certificate",
  detail: { accountName: "Production", pluginName: "AWS", resourceTypeName: "Certificate" },
};

const endpointAsset: CryptoAssetRow = {
  key: KEY_B,
  label: "unknown",
  source: "endpoint",
  location: { kind: "endpoint", host: "edge.example.com", port: 443, protocol: "tls" },
  algorithm: "unknown",
  usage: "key-exchange",
  status: "unknown",
  priority: 1,
  confidence: "possible",
  ruleId: "endpoint.tls-key-exchange",
  detail: { tlsVersion: "TLSv1.3" },
};

const heldKey: CryptoAssetRow = {
  key: KEY_C,
  label: "unknown",
  source: "held-key",
  location: { kind: "held-key", store: "ssh-tunnels", id: "t1", label: "bastion.example.com:22" },
  algorithm: "unknown",
  usage: "ssh-user-key",
  status: "unknown",
  priority: 2,
  confidence: "possible",
  ruleId: "held-key.ssh-tunnels",
  detail: {},
};

const endpoint: CryptoEndpoint = {
  id: "11111111-1111-4111-8111-111111111111",
  host: "edge.example.com",
  port: 443,
  protocol: "tls",
  origin: "manual",
  enabled: true,
  resource: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  createdBy: null,
  status: "unreachable",
  latestProbe: {
    checkedAt: "2026-12-02T10:00:00.000Z",
    tlsVersion: null,
    negotiatedGroup: null,
    hybridSupported: null,
    pqOnlySupported: null,
    certificate: null,
    ssh: null,
    errorClass: "timeout",
  },
};

function endpointList(): CryptoEndpointListResponse {
  return {
    endpoints: [endpoint],
    probingEnabled: true,
    discoveredOmitted: 0,
    limits: {
      manualPerOrganization: 100,
      discoveredPerOrganization: 500,
      probeIntervalHours: 24,
      probeNowCooldownSeconds: 60,
    },
  };
}

function listOf(assets: CryptoAssetRow[]): CryptoAssetListResponse {
  return { assets, totalCount: assets.length, counts: counts(), generatedAt: "" };
}

/** A client over the three fixture assets, answering by `source` and `dismissed`. */
function fakeClient(overrides: Partial<CryptoClient> = {}): CryptoClient {
  return {
    summary: vi.fn(async () => summary()),
    assets: vi.fn(async (filters: CryptoAssetFilters = {}) => {
      if (filters.dismissed) return listOf([]);
      const all = [infrastructure, endpointAsset, heldKey];
      return listOf(all.filter((asset) => asset.source === filters.source));
    }),
    cbom: vi.fn(async () => "{}"),
    ...overrides,
  };
}

function sectionOf(heading: string): HTMLElement {
  const section = screen
    .getByRole("heading", { name: new RegExp(`^${heading}`) })
    .closest("section");
  if (!section) throw new Error(`no section for ${heading}`);
  return section;
}

describe("CryptoPanel", () => {
  it("counts unknown as its own status and prints each timeline with its source", async () => {
    const openExternal = vi.fn();
    render(<CryptoPanel client={fakeClient()} openExternal={openExternal} />);

    const chips = await screen.findByRole("region", { name: "Summary" });
    // Two unknown assets, shown as unknown and not folded into another bucket.
    expect(within(chips).getByText("Unknown")).toHaveTextContent("2Unknown");
    expect(within(chips).getByText("Not affected")).toHaveTextContent("0Not affected");

    expect(screen.getByText("Deprecated after 2030")).toBeInTheDocument();
    expect(screen.getByText("Disallowed after 2035")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: NIST_IR_8547_TIMELINE.source.name }));
    expect(openExternal).toHaveBeenCalledWith(NIST_IR_8547_TIMELINE.source.url);
    expect(screen.getByRole("button", { name: CNSA_2_0_TIMELINE.source.name })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: US_FEDERAL_PQC_DEADLINES.source.name }),
    ).toBeInTheDocument();
  });

  it("keeps the sources apart, labels each row and links a resource", async () => {
    const onOpenResource = vi.fn();
    const client = fakeClient();
    render(<CryptoPanel client={client} openExternal={vi.fn()} onOpenResource={onOpenResource} />);

    // Local mode shape: no endpoints client, so only infrastructure is asked for.
    const infra = sectionOf("Infrastructure assets");
    await within(infra).findByText("RSA-2048");
    expect(within(infra).getByText("Synced resource")).toBeInTheDocument();
    expect(within(infra).queryByText("edge.example.com:443")).not.toBeInTheDocument();
    fireEvent.click(within(infra).getByRole("button", { name: "api.example.com" }));
    expect(onOpenResource).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: "acc-1", resourceId: "cert-1", pluginId: "aws" }),
    );

    const held = sectionOf("Held keys");
    await within(held).findByText("bastion.example.com:22");
    expect(within(held).getByText("SSH tunnels")).toBeInTheDocument();
    expect(within(held).getByText("Held key")).toBeInTheDocument();

    // No endpoints, settings or forge client: none of those sections is drawn.
    expect(screen.queryByRole("heading", { name: /^Endpoints/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Settings" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Repositories" })).not.toBeInTheDocument();
  });

  it("offers dismiss only when the client can, and sends the note", async () => {
    const readOnly = render(<CryptoPanel client={fakeClient()} openExternal={vi.fn()} />);
    await within(sectionOf("Infrastructure assets")).findByText("RSA-2048");
    expect(screen.queryByRole("button", { name: "Dismiss" })).not.toBeInTheDocument();
    readOnly.unmount();

    const dismiss = vi.fn(async () => {});
    const client = fakeClient({ dismiss, restore: vi.fn(async () => {}) });
    render(<CryptoPanel client={client} openExternal={vi.fn()} />);
    const infra = sectionOf("Infrastructure assets");
    await within(infra).findByText("RSA-2048");
    fireEvent.click(within(infra).getByRole("button", { name: "Dismiss" }));
    fireEvent.change(within(infra).getByPlaceholderText("Why is this acceptable? (optional)"), {
      target: { value: "rotates in March" },
    });
    fireEvent.click(within(infra).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(dismiss).toHaveBeenCalledWith(KEY_A, "rotates in March"));
    // The write refreshes the counts as well as the list.
    await waitFor(() => expect(client.summary).toHaveBeenCalledTimes(2));
  });

  it("shows an unreachable endpoint as unreachable and follows the client's controls", async () => {
    const probe = vi.fn(async () => ({ ...endpoint, status: "hybrid" as const }));
    const client = fakeClient({
      endpoints: { list: vi.fn(async () => endpointList()), probe },
    });
    render(<CryptoPanel client={client} openExternal={vi.fn()} />);

    const section = sectionOf("Endpoints");
    await within(section).findByText("edge.example.com:443");
    expect(within(section).getByText("Unreachable")).toBeInTheDocument();
    expect(within(section).getByText("Timed out")).toBeInTheDocument();
    expect(within(section).queryByText("Vulnerable")).not.toBeInTheDocument();
    // `probe` only: no add, edit or remove without the settings permission.
    expect(within(section).queryByRole("button", { name: "Add endpoint" })).not.toBeInTheDocument();
    expect(within(section).queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();

    fireEvent.click(within(section).getByRole("button", { name: "Probe now" }));
    await waitFor(() => expect(probe).toHaveBeenCalledWith(endpoint.id));
    await within(section).findByText("Hybrid");
    // The cooldown holds the button until the server would accept another.
    expect(within(section).getByRole("button", { name: "Probe now" })).toBeDisabled();

    // With endpoints, the infrastructure table asks for both of its sources.
    const infra = sectionOf("Infrastructure assets");
    await within(infra).findByText("edge.example.com:443");
    expect(within(infra).getByText("Endpoint probe", { selector: "td span" })).toBeInTheDocument();
  });

  it("shows a refused probe as the server's sentence", async () => {
    const client = fakeClient({
      endpoints: {
        list: vi.fn(async () => endpointList()),
        probe: vi.fn(async () => {
          throw new Error("Probing is turned off for this organization");
        }),
      },
    });
    render(<CryptoPanel client={client} openExternal={vi.fn()} />);
    const section = sectionOf("Endpoints");
    fireEvent.click(await within(section).findByRole("button", { name: "Probe now" }));
    expect(
      await within(section).findByText("Probing is turned off for this organization"),
    ).toBeInTheDocument();
  });

  it("validates a manual endpoint before sending it", async () => {
    const create = vi.fn(async () => endpoint);
    const client = fakeClient({
      endpoints: { list: vi.fn(async () => endpointList()), create },
    });
    render(<CryptoPanel client={client} openExternal={vi.fn()} />);
    const section = sectionOf("Endpoints");
    fireEvent.click(await within(section).findByRole("button", { name: "Add endpoint" }));

    fireEvent.change(within(section).getByLabelText("Host"), {
      target: { value: "*.example.com" },
    });
    fireEvent.click(within(section).getByRole("button", { name: "Add" }));
    expect(await within(section).findByText(/Wildcards are not probed/)).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();

    fireEvent.change(within(section).getByLabelText("Host"), {
      target: { value: "bastion.example.com" },
    });
    fireEvent.change(within(section).getByLabelText("Port"), { target: { value: "70000" } });
    fireEvent.click(within(section).getByRole("button", { name: "Add" }));
    expect(await within(section).findByText(/1 to 65535/)).toBeInTheDocument();

    fireEvent.change(within(section).getByLabelText("Port"), { target: { value: "2222" } });
    fireEvent.change(within(section).getByLabelText("Protocol"), { target: { value: "ssh" } });
    fireEvent.click(within(section).getByRole("button", { name: "Add" }));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({
        host: "bastion.example.com",
        protocol: "ssh",
        port: 2222,
      }),
    );
  });

  it("links out to the forge only when connected, and saves settings on change", async () => {
    const openExternal = vi.fn();
    const update = vi.fn(async () => ({
      probingEnabled: false,
      defaultNewClassicalSeverity: "should-fix" as const,
    }));
    const client = fakeClient({
      forge: vi.fn(async () => ({
        connected: true,
        url: "https://git.infrawrench.com/acme/-/cryptography",
      })),
      settings: {
        get: vi.fn(async () => ({
          probingEnabled: true,
          defaultNewClassicalSeverity: "should-fix" as const,
        })),
        update,
      },
    });
    render(
      <CryptoPanel
        client={client}
        openExternal={openExternal}
        githubRepositories={<p>github slot</p>}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Open Cryptography on git.infrawrench.com" }),
    );
    expect(openExternal).toHaveBeenCalledWith("https://git.infrawrench.com/acme/-/cryptography");
    expect(screen.getByText("github slot")).toBeInTheDocument();

    fireEvent.click(await screen.findByLabelText("Probe endpoints"));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ probingEnabled: false }));

    const unconnected = fakeClient({ forge: vi.fn(async () => ({ connected: false, url: null })) });
    render(<CryptoPanel client={unconnected} openExternal={vi.fn()} />);
    await waitFor(() => expect(unconnected.forge).toHaveBeenCalled());
    expect(screen.getAllByRole("heading", { name: "Repositories" })).toHaveLength(1);
  });
});
