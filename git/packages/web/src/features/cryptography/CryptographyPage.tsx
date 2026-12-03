import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type {
  CryptoAssessmentState,
  CryptoAssessmentView,
  CryptoAssetView,
  CryptoInventory,
  CryptoScan,
} from "@infrawrench/git-contract";
import { api } from "../../api/client";
import { invalidate, queries, usePages } from "../../api/queries";
import { AppLink } from "../../components/AppLink";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/controls";
import { Field, Input, SearchInput, Select } from "../../components/forms";
import { Icon } from "../../components/icons";
import { Page, PageHeader, Panel, PanelHeader, Table, Td, Th, Tr } from "../../components/Panel";
import { RelativeTime, UserLink } from "../../components/people";
import { EmptyState, InlineError, Loading, LoadMore, QueryView } from "../../components/states";
import { useRepoRef } from "../../layout/RepoLayout";
import { showBidi } from "../../lib/bidi";
import { paths } from "../../lib/paths";
import {
  PRIORITIES,
  STATUS_ORDER,
  algorithmLabel,
  assessmentActive,
  priorityLabel,
  saveFile,
  scanGaps,
  statusLabel,
  statusTone,
  usageLabel,
  verdictLabel,
} from "./inventory";

type View = "open" | "dismissed";
/** Assets in test files are there to be found, so the list starts without them. */
type Tests = "hide" | "show";

const refresh = () => {
  void invalidate("crypto");
  void invalidate("cryptoLists");
};

function Counts({ inventory }: { inventory: CryptoInventory }) {
  const { counts } = inventory;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Panel>
        <PanelHeader>
          <h2 className="font-medium text-on-surface">By status</h2>
        </PanelHeader>
        <dl className="divide-y divide-border text-xs">
          {STATUS_ORDER.map((status) => (
            <div key={status} className="flex items-center justify-between px-3 py-1.5">
              <dt>
                <Badge tone={statusTone(status)}>{statusLabel(status)}</Badge>
              </dt>
              <dd className="font-mono tabular-nums text-on-surface">
                {(counts.byStatus[status] ?? 0).toLocaleString("en")}
              </dd>
            </div>
          ))}
        </dl>
      </Panel>
      <Panel>
        <PanelHeader>
          <h2 className="font-medium text-on-surface">By priority</h2>
        </PanelHeader>
        <dl className="divide-y divide-border text-xs">
          {PRIORITIES.map((priority) => (
            <div key={priority} className="flex items-center justify-between gap-3 px-3 py-1.5">
              <dt className="text-on-surface-secondary">
                <span className="font-mono text-on-surface-muted">{priority}</span>{" "}
                {priorityLabel(priority)}
              </dt>
              <dd className="font-mono tabular-nums text-on-surface">
                {(counts.byPriority[priority] ?? 0).toLocaleString("en")}
              </dd>
            </div>
          ))}
        </dl>
      </Panel>
    </div>
  );
}

function Timeline({ timeline }: { timeline: CryptoInventory["timeline"] }) {
  return (
    <Panel>
      <PanelHeader
        actions={
          <AppLink href={timeline.source.url} className="hover:underline">
            {timeline.source.name}
            <Icon name="externalLink" size={10} className="ml-1 inline" />
          </AppLink>
        }
      >
        <Icon name="clock" />
        <h2 className="font-medium text-on-surface">Timeline</h2>
      </PanelHeader>
      <ol className="divide-y divide-border text-xs">
        {timeline.milestones.map((milestone) => (
          <li key={`${milestone.year}-${milestone.action}`} className="flex gap-3 px-3 py-1.5">
            <span className="w-28 shrink-0 font-medium text-on-surface">
              {milestone.action === "deprecated" ? "Deprecated after" : "Disallowed after"}{" "}
              <span className="font-mono tabular-nums">{milestone.year}</span>
            </span>
            <span className="text-on-surface-secondary">{milestone.scope}</span>
          </li>
        ))}
      </ol>
      <p className="border-t border-border px-3 py-1.5 text-[11px] text-on-surface-muted">
        {timeline.source.title}, published {timeline.source.published}
      </p>
    </Panel>
  );
}

function ScanLine({ scan, latest }: { scan: CryptoScan | null; latest: CryptoScan | null }) {
  const repo = useRepoRef();
  const gaps = scan === null ? [] : scanGaps(scan);
  return (
    <div className="space-y-1 text-xs text-on-surface-muted">
      {scan !== null ? (
        <p className="flex flex-wrap items-center gap-x-1.5">
          Scanned
          <AppLink href={paths.commit(repo, scan.commitOid)} className="font-mono hover:underline">
            {scan.commitOid.slice(0, 7)}
          </AppLink>
          {scan.finishedAt !== null ? <RelativeTime iso={scan.finishedAt} /> : null}
          <span>
            · {scan.filesScanned.toLocaleString("en")} files · scanner {scan.scannerVersion}
          </span>
        </p>
      ) : null}
      {latest !== null && (latest.status === "queued" || latest.status === "running") ? (
        <p role="status" className="flex items-center gap-1.5">
          <Icon name="circleDashed" size={11} />
          Scanning {latest.commitOid.slice(0, 7)}
        </p>
      ) : null}
      {latest !== null && latest.status === "failed" ? (
        <p role="status" className="text-danger">
          The last scan failed{latest.error !== null ? `: ${latest.error}` : ""}
        </p>
      ) : null}
      {gaps.map((gap) => (
        <p key={gap}>{gap}</p>
      ))}
    </div>
  );
}

/** Where the AI assessments stand: a run in progress, how the last one ended, how many assets have one. */
function AssessmentLine({ assessment }: { assessment: CryptoAssessmentState }) {
  const run = assessment.latestRun;
  if (run === null && assessment.assessedCount === 0) return null;
  return (
    <div className="space-y-1 text-xs text-on-surface-muted">
      {assessmentActive(run) ? (
        <p role="status" className="flex items-center gap-1.5">
          <Icon name="circleDashed" size={11} />
          Assessing with AI
        </p>
      ) : (
        <p className="flex flex-wrap items-center gap-x-1.5">
          <Icon name="bot" size={11} />
          AI assessed {assessment.assessedCount.toLocaleString("en")}{" "}
          {assessment.assessedCount === 1 ? "asset" : "assets"}
          {run?.finishedAt != null ? <RelativeTime iso={run.finishedAt} /> : null}
          {run !== null && run.groupsLeft > 0 ? (
            <span>· {run.groupsLeft.toLocaleString("en")} groups left for another run</span>
          ) : null}
        </p>
      )}
      {run !== null && !assessmentActive(run) && run.error !== null ? (
        <p role="status" className={run.status === "failed" ? "text-danger" : undefined}>
          {run.error}
        </p>
      ) : null}
    </div>
  );
}

/** What a model said of an asset, beside the scanner's row and marked as a model's. */
function AssessmentNote({ assessment }: { assessment: CryptoAssessmentView }) {
  return (
    <details className="mt-1 text-on-surface-secondary">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-1.5">
        <Badge tone="outline">
          <Icon name="bot" size={10} />
          AI
        </Badge>
        <span>{verdictLabel(assessment.verdict)}</span>
      </summary>
      <div className="mt-1 space-y-1 whitespace-pre-line break-words">
        <p>{showBidi(assessment.summary)}</p>
        {assessment.migrationStep !== null ? (
          <p>
            <span className="font-medium text-on-surface">Migration</span>{" "}
            {showBidi(assessment.migrationStep)}
          </p>
        ) : null}
        <p className="text-[11px] text-on-surface-muted">
          {assessment.model} · <RelativeTime iso={assessment.at} />
        </p>
      </div>
    </details>
  );
}

function DismissDialog({ asset, onClose }: { asset: CryptoAssetView; onClose: () => void }) {
  const repo = useRepoRef();
  const [reason, setReason] = useState("");
  const dismiss = useMutation({
    mutationFn: () =>
      api.crypto.dismiss({
        params: repo,
        payload: { assetKey: asset.key, ...(reason.trim() === "" ? {} : { reason }) },
      }),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Dismiss asset"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={dismiss.isPending} onClick={() => dismiss.mutate()}>
            Dismiss
          </Button>
        </>
      }
    >
      <form
        className="space-y-3 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          dismiss.mutate();
        }}
      >
        <p className="font-mono text-xs text-on-surface-secondary">
          {showBidi(asset.path)}:{asset.line}
        </p>
        <Field label="Reason" optional>
          {(control) => (
            <Input
              {...control}
              value={reason}
              maxLength={2000}
              onChange={(event) => setReason(event.target.value)}
            />
          )}
        </Field>
        <InlineError error={dismiss.error} />
      </form>
    </Dialog>
  );
}

function AssetRow({
  asset,
  commitOid,
  canWrite,
}: {
  asset: CryptoAssetView;
  commitOid: string;
  canWrite: boolean;
}) {
  const repo = useRepoRef();
  const [dismissing, setDismissing] = useState(false);
  const restore = useMutation({
    mutationFn: () => api.crypto.restore({ params: { ...repo, assetKey: asset.key } }),
    onSuccess: refresh,
  });
  return (
    <Tr>
      <Td className="max-w-[28rem]">
        <AppLink
          href={paths.blob(repo, commitOid, asset.path, `L${asset.line}`)}
          className="block truncate font-mono text-[11px] hover:underline"
        >
          {showBidi(asset.path)}:{asset.line}
        </AppLink>
        <span className="block truncate text-on-surface-muted">{asset.title}</span>
        {asset.dismissal !== null ? (
          <span className="flex flex-wrap items-center gap-x-1 text-on-surface-muted">
            Dismissed
            {asset.dismissal.by !== null ? (
              <>
                by <UserLink user={asset.dismissal.by} />
              </>
            ) : null}
            {asset.dismissal.reason !== "" ? `: ${asset.dismissal.reason}` : null}
          </span>
        ) : null}
        {asset.assessment !== null ? <AssessmentNote assessment={asset.assessment} /> : null}
      </Td>
      <Td className="whitespace-nowrap font-medium text-on-surface">
        {algorithmLabel(asset)}
        {asset.leakedPrivateKey ? (
          <Badge tone="danger" className="ml-1.5">
            <Icon name="key" size={10} />
            Private key
          </Badge>
        ) : null}
      </Td>
      <Td className="whitespace-nowrap text-on-surface-secondary">{usageLabel(asset.usage)}</Td>
      <Td>
        <Badge tone={statusTone(asset.status)}>{statusLabel(asset.status)}</Badge>
      </Td>
      <Td className="font-mono tabular-nums" title={priorityLabel(asset.priority)}>
        {asset.priority}
      </Td>
      <Td className="whitespace-nowrap text-on-surface-muted">{asset.confidence}</Td>
      <Td className="text-right">
        {canWrite && asset.dismissal === null ? (
          <Button size="sm" variant="ghost" onClick={() => setDismissing(true)}>
            Dismiss
          </Button>
        ) : null}
        {canWrite && asset.dismissal !== null ? (
          <Button
            size="sm"
            variant="ghost"
            busy={restore.isPending}
            onClick={() => restore.mutate()}
          >
            Restore
          </Button>
        ) : null}
        <InlineError error={restore.error} />
        {dismissing ? <DismissDialog asset={asset} onClose={() => setDismissing(false)} /> : null}
      </Td>
    </Tr>
  );
}

function Assets({ inventory, scan }: { inventory: CryptoInventory; scan: CryptoScan }) {
  const repo = useRepoRef();
  const [view, setView] = useState<View>("open");
  const [status, setStatus] = useState("");
  const [path, setPath] = useState("");
  const [tests, setTests] = useState<Tests>("hide");
  const request = {
    params: repo,
    query: {
      view,
      ...(status === "" ? {} : { status }),
      ...(path.trim() === "" ? {} : { path: path.trim() }),
      tests,
      limit: 100,
    },
  };
  const assets = usePages(
    // Read again when an assessment run ends: its assessments are on the assets.
    ["crypto", "listAssets", request, scan.id, inventory.assessment.latestRun?.finishedAt ?? null],
    (cursor) =>
      api.crypto.listAssets({
        ...request,
        query: { ...request.query, ...(cursor === undefined ? {} : { cursor }) },
      }),
  );
  return (
    <Panel>
      <PanelHeader
        actions={
          <>
            <SearchInput
              label="Filter by path"
              placeholder="Path"
              className="w-44"
              value={path}
              onChange={(event) => setPath(event.target.value)}
            />
            <Select
              aria-label="Status"
              className="w-32"
              value={status}
              onChange={(event) => setStatus(event.target.value)}
            >
              <option value="">Any status</option>
              {STATUS_ORDER.map((each) => (
                <option key={each} value={each}>
                  {statusLabel(each)}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Tests"
              className="w-32"
              value={tests}
              onChange={(event) => setTests(event.target.value as Tests)}
            >
              <option value="hide">Hide tests</option>
              <option value="show">Show tests</option>
            </Select>
            <Select
              aria-label="Show"
              className="w-32"
              value={view}
              onChange={(event) => setView(event.target.value as View)}
            >
              <option value="open">Open</option>
              <option value="dismissed">
                Dismissed ({inventory.dismissedCount.toLocaleString("en")})
              </option>
            </Select>
          </>
        }
      >
        <Icon name="key" />
        <h2 className="font-medium text-on-surface">Assets</h2>
        <Badge tone="outline">Static scan</Badge>
      </PanelHeader>
      {assets.isLoading ? (
        <Loading shape="table" />
      ) : assets.error !== null ? (
        <div className="px-3 py-2">
          <InlineError error={assets.error} />
        </div>
      ) : assets.items.length === 0 ? (
        <EmptyState>{view === "dismissed" ? "Nothing dismissed" : "No assets"}</EmptyState>
      ) : (
        <Table caption="Cryptography assets by path">
          <thead>
            <tr>
              <Th>Where</Th>
              <Th>Algorithm</Th>
              <Th>Usage</Th>
              <Th>Status</Th>
              <Th>Priority</Th>
              <Th>Confidence</Th>
              <Th>
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {assets.items.map((asset) => (
              <AssetRow
                key={`${asset.key}:${asset.line}`}
                asset={asset}
                commitOid={scan.commitOid}
                canWrite={inventory.viewerCanWrite}
              />
            ))}
          </tbody>
        </Table>
      )}
      <LoadMore pages={assets} />
    </Panel>
  );
}

/** A repository's cryptography inventory: what the static scanner found on its default branch. */
export function CryptographyPage() {
  const repo = useRepoRef();
  const query = queries.crypto.get({ params: repo });
  const inventory = useQuery({
    ...query,
    // A scan or an assessment in progress is watched until it ends.
    refetchInterval: (current) => {
      const latest = current.state.data?.latestScan;
      return (latest && (latest.status === "queued" || latest.status === "running")) ||
        assessmentActive(current.state.data?.assessment.latestRun)
        ? 4_000
        : false;
    },
  });
  const assess = useMutation({
    mutationFn: () => api.crypto.assess({ params: repo }),
    onSuccess: refresh,
  });
  const scanNow = useMutation({
    mutationFn: () => api.crypto.scan({ params: repo }),
    onSuccess: refresh,
  });
  const download = useMutation({
    mutationFn: () => api.crypto.cbom({ params: repo }),
    onSuccess: (bom) =>
      saveFile(
        `${repo.owner}-${repo.repo}.cbom.json`,
        `${JSON.stringify(bom, null, 2)}\n`,
        "application/vnd.cyclonedx+json",
      ),
  });
  const data = inventory.data;
  const scanning =
    data?.latestScan != null &&
    (data.latestScan.status === "queued" || data.latestScan.status === "running");
  // The list is of the scan that finished: when a new one lands, read it again.
  const scanId = data?.scan?.id;
  return (
    <Page>
      <PageHeader
        title="Cryptography"
        actions={
          data !== undefined ? (
            <>
              {data.scan !== null ? (
                <Button size="sm" busy={download.isPending} onClick={() => download.mutate()}>
                  <Icon name="download" size={11} />
                  CBOM
                </Button>
              ) : null}
              {data.viewerCanWrite && data.scan !== null ? (
                <Button
                  size="sm"
                  busy={assess.isPending || assessmentActive(data.assessment.latestRun)}
                  disabled={!data.assessment.available}
                  onClick={() => assess.mutate()}
                >
                  <Icon name="bot" size={11} />
                  Assess with AI
                </Button>
              ) : null}
              {data.viewerCanWrite ? (
                <Button
                  size="sm"
                  busy={scanNow.isPending || scanning}
                  onClick={() => scanNow.mutate()}
                >
                  <Icon name="refresh" size={11} />
                  Scan now
                </Button>
              ) : null}
            </>
          ) : undefined
        }
      >
        {data !== undefined ? <ScanLine scan={data.scan} latest={data.latestScan} /> : null}
        {data !== undefined ? <AssessmentLine assessment={data.assessment} /> : null}
        {data !== undefined &&
        data.viewerCanWrite &&
        data.scan !== null &&
        data.assessment.unavailableReason !== null ? (
          <p className="text-xs text-on-surface-muted">{data.assessment.unavailableReason}</p>
        ) : null}
        <InlineError error={scanNow.error ?? download.error ?? assess.error} />
      </PageHeader>
      <QueryView query={inventory} shape="page">
        {(current) =>
          current.scan === null ? (
            <Panel>
              <EmptyState>
                {scanning ? "Scanning" : `Nothing scanned on ${current.defaultBranch} yet`}
              </EmptyState>
            </Panel>
          ) : (
            <div className="space-y-4">
              <Counts inventory={current} />
              <Timeline timeline={current.timeline} />
              <Assets key={scanId} inventory={current} scan={current.scan} />
            </div>
          )
        }
      </QueryView>
    </Page>
  );
}
