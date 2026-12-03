import { api } from "../../api/client";
import { usePages } from "../../api/queries";
import { AppLink } from "../../components/AppLink";
import { Badge, VisibilityBadge } from "../../components/Badge";
import { Panel, Table, Td, Th, Tr } from "../../components/Panel";
import { RelativeTime } from "../../components/people";
import { EmptyState, InlineError, Loading, LoadMore } from "../../components/states";
import { paths } from "../../lib/paths";
import { STATUS_ORDER, statusLabel, statusTone } from "./inventory";

/**
 * A namespace's repositories with their cryptography inventories. Only the
 * repositories the reader can read are in the list the server sends, and
 * nothing is said of any other: no total, no count of what is hidden.
 */
export function NamespaceCryptography({ slug }: { slug: string }) {
  const request = { params: { namespace: slug }, query: { limit: 50 } };
  const repositories = usePages(["cryptoLists", "listForNamespace", request], (cursor) =>
    api.cryptoLists.listForNamespace({
      ...request,
      query: { ...request.query, ...(cursor === undefined ? {} : { cursor }) },
    }),
  );
  if (repositories.isLoading) return <Loading shape="table" />;
  if (repositories.error !== null) return <InlineError error={repositories.error} />;
  return (
    <Panel>
      {repositories.items.length === 0 ? (
        <EmptyState>No repositories</EmptyState>
      ) : (
        <Table caption="Cryptography by repository">
          <thead>
            <tr>
              <Th>Repository</Th>
              {STATUS_ORDER.map((status) => (
                <Th key={status} className="text-right">
                  {statusLabel(status)}
                </Th>
              ))}
              <Th>Scanned</Th>
            </tr>
          </thead>
          <tbody>
            {repositories.items.map(({ repository, scan, counts }) => {
              const repo = { owner: repository.owner, repo: repository.name };
              return (
                <Tr key={repository.id}>
                  <Td>
                    <span className="flex items-center gap-2">
                      <AppLink
                        href={paths.cryptography(repo)}
                        className="font-medium text-on-surface hover:underline"
                      >
                        {repository.name}
                      </AppLink>
                      <VisibilityBadge visibility={repository.visibility} />
                    </span>
                  </Td>
                  {STATUS_ORDER.map((status) => {
                    const count = counts.byStatus[status] ?? 0;
                    return (
                      <Td key={status} className="text-right font-mono tabular-nums">
                        {scan === null ? (
                          ""
                        ) : count > 0 && (status === "vulnerable" || status === "unknown") ? (
                          <Badge tone={statusTone(status)}>{count.toLocaleString("en")}</Badge>
                        ) : (
                          count.toLocaleString("en")
                        )}
                      </Td>
                    );
                  })}
                  <Td className="whitespace-nowrap text-on-surface-muted">
                    {scan?.finishedAt != null ? (
                      <RelativeTime iso={scan.finishedAt} />
                    ) : (
                      "Not scanned"
                    )}
                  </Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      )}
      <LoadMore pages={repositories} />
    </Panel>
  );
}
