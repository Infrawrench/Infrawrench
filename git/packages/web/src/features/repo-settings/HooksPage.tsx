import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  HOOK_TOOL_PREFIX,
  hookToolUses,
  type HookCheckView,
  type HookMode,
  type HookRuleInput,
  type HookSettings,
  type HookTool,
} from "@infrawrench/git-contract";
import { api } from "../../api/client";
import { invalidate, queries } from "../../api/queries";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { Checkbox, Field, Input, Select, Textarea } from "../../components/forms";
import { Icon } from "../../components/icons";
import { Panel, PanelHeader } from "../../components/Panel";
import { RelativeTime } from "../../components/people";
import { SettingsSection } from "../../components/SideNav";
import { EmptyState, InlineError, QueryView } from "../../components/states";
import { useRepoRef } from "../../layout/RepoLayout";
import { plural } from "../../lib/format";

/** A rule being edited: its patterns as the text areas hold them. */
interface DraftRule {
  readonly key: string;
  readonly id: string | null;
  name: string;
  uses: string;
  paths: string;
  exclude: string;
  mode: HookMode;
  enabled: boolean;
}

/** A tool being edited. */
interface DraftTool {
  readonly key: string;
  id: string;
  name: string;
  kind: "builtin" | "url";
  builtin: string;
  version: string;
  url: string;
  sha256: string;
  args: string;
}

let nextKey = 0;
const key = (): string => `k${nextKey++}`;

const lines = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

const draftRule = (rule: HookSettings["rules"][number]): DraftRule => ({
  key: key(),
  id: rule.id,
  name: rule.name ?? "",
  uses: rule.uses,
  paths: rule.paths.join("\n"),
  exclude: rule.exclude.join("\n"),
  mode: rule.mode,
  enabled: rule.enabled,
});

const draftTool = (tool: HookTool): DraftTool => ({
  key: key(),
  id: tool.id,
  name: tool.name,
  kind: tool.source.kind,
  builtin: tool.source.kind === "builtin" ? tool.source.name : "",
  version: tool.source.kind === "builtin" ? tool.source.version : "",
  url: tool.source.kind === "url" ? tool.source.url : "",
  sha256: tool.source.kind === "url" ? tool.source.sha256 : "",
  args: tool.args.join("\n"),
});

const toTool = (draft: DraftTool): HookTool => ({
  id: draft.id.trim(),
  name: draft.name.trim(),
  source:
    draft.kind === "builtin"
      ? { kind: "builtin", name: draft.builtin.trim(), version: draft.version.trim() }
      : { kind: "url", url: draft.url.trim(), sha256: draft.sha256.trim().toLowerCase() },
  abi: "wasi",
  args: lines(draft.args),
});

const toRule = (draft: DraftRule): HookRuleInput => ({
  ...(draft.id !== null ? { id: draft.id } : {}),
  name: draft.name.trim() === "" ? null : draft.name.trim(),
  uses: draft.uses,
  paths: lines(draft.paths),
  exclude: lines(draft.exclude),
  mode: draft.mode,
  enabled: draft.enabled,
});

const runtimeLabel: Record<HookCheckView["runtime"], string> = {
  wasm: "WebAssembly",
  javascript: "JavaScript",
  native: "Built in",
};

function CheckRow({ check, onAdd }: { check: HookCheckView; onAdd: () => void }) {
  return (
    <li className="flex flex-wrap items-start gap-3 border-t border-border px-3 py-2.5 first:border-t-0">
      <Icon name="listChecks" size={16} className="mt-0.5 text-on-surface-muted" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="flex flex-wrap items-center gap-2 text-xs font-medium text-on-surface">
          {check.label}
          <Badge tone="outline">{runtimeLabel[check.runtime]}</Badge>
          {check.version !== null ? <Badge tone="neutral">{check.version}</Badge> : null}
          {check.available ? null : <Badge tone="warning">Unavailable</Badge>}
        </p>
        <p className="text-xs text-on-surface-muted">{check.description}</p>
        {check.unavailableReason !== null ? (
          <p className="text-xs text-warning">{check.unavailableReason}</p>
        ) : null}
      </div>
      <Button size="sm" aria-label={`Add a rule using ${check.label}`} onClick={onAdd}>
        Add rule
      </Button>
    </li>
  );
}

function RuleEditor({
  rule,
  choices,
  sharing,
  onChange,
  onRemove,
}: {
  rule: DraftRule;
  choices: ReadonlyArray<{ value: string; label: string }>;
  sharing: number;
  onChange: (next: Partial<DraftRule>) => void;
  onRemove: () => void;
}) {
  return (
    <li className="space-y-3 border-t border-border px-3 py-3 first:border-t-0">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Runs">
          {(control) => (
            <Select
              {...control}
              value={rule.uses}
              onChange={(event) => onChange({ uses: event.target.value })}
            >
              {choices.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Name" optional>
          {(control) => (
            <Input
              {...control}
              value={rule.name}
              maxLength={80}
              placeholder={rule.uses}
              onChange={(event) => onChange({ name: event.target.value })}
              className="max-w-xs"
            />
          )}
        </Field>
        <Field label="On failure">
          {(control) => (
            <Select
              {...control}
              value={rule.mode}
              onChange={(event) => onChange({ mode: event.target.value as HookMode })}
            >
              <option value="block">Refuse the push</option>
              <option value="warn">Warn only</option>
            </Select>
          )}
        </Field>
        <Checkbox
          label="On"
          checked={rule.enabled}
          onChange={(event) => onChange({ enabled: event.target.checked })}
        />
        <div className="ml-auto">
          <Button size="sm" variant="danger" onClick={onRemove}>
            Remove
          </Button>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Paths" hint="One pattern a line, such as src/**/*.ts or *.go">
          {(control) => (
            <Textarea
              {...control}
              rows={3}
              value={rule.paths}
              spellCheck={false}
              onChange={(event) => onChange({ paths: event.target.value })}
              className="font-mono"
            />
          )}
        </Field>
        <Field label="Exclude" hint="One pattern a line" optional>
          {(control) => (
            <Textarea
              {...control}
              rows={3}
              value={rule.exclude}
              spellCheck={false}
              onChange={(event) => onChange({ exclude: event.target.value })}
              className="font-mono"
            />
          )}
        </Field>
      </div>
      {sharing > 0 ? (
        <p className="text-xs text-on-surface-muted">
          Shares one run with {plural(sharing, "other rule")}
        </p>
      ) : null}
    </li>
  );
}

function ToolEditor({
  tool,
  onChange,
  onRemove,
}: {
  tool: DraftTool;
  onChange: (next: Partial<DraftTool>) => void;
  onRemove: () => void;
}) {
  return (
    <li className="space-y-3 border-t border-border px-3 py-3 first:border-t-0">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Name">
          {(control) => (
            <Input
              {...control}
              value={tool.name}
              maxLength={80}
              onChange={(event) => onChange({ name: event.target.value })}
              className="max-w-xs"
            />
          )}
        </Field>
        <Field label="Id" hint="Lowercase letters, digits and dashes">
          {(control) => (
            <Input
              {...control}
              value={tool.id}
              maxLength={40}
              spellCheck={false}
              onChange={(event) => onChange({ id: event.target.value })}
              className="max-w-[12rem] font-mono"
            />
          )}
        </Field>
        <Field label="Module">
          {(control) => (
            <Select
              {...control}
              value={tool.kind}
              onChange={(event) => onChange({ kind: event.target.value as DraftTool["kind"] })}
            >
              <option value="builtin">CI builtin</option>
              <option value="url">From an address</option>
            </Select>
          )}
        </Field>
        <div className="ml-auto">
          <Button size="sm" variant="danger" onClick={onRemove}>
            Remove
          </Button>
        </div>
      </div>
      {tool.kind === "builtin" ? (
        <div className="flex flex-wrap gap-3">
          <Field label="Builtin">
            {(control) => (
              <Input
                {...control}
                value={tool.builtin}
                spellCheck={false}
                placeholder="gofmt"
                onChange={(event) => onChange({ builtin: event.target.value })}
                className="max-w-[12rem] font-mono"
              />
            )}
          </Field>
          <Field label="Version" hint="The newest published version that matches">
            {(control) => (
              <Input
                {...control}
                value={tool.version}
                spellCheck={false}
                placeholder="1.27"
                onChange={(event) => onChange({ version: event.target.value })}
                className="max-w-[8rem] font-mono"
              />
            )}
          </Field>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Address" hint="A public https:// address of the .wasm file">
            {(control) => (
              <Input
                {...control}
                type="url"
                value={tool.url}
                spellCheck={false}
                maxLength={500}
                onChange={(event) => onChange({ url: event.target.value })}
                className="font-mono"
              />
            )}
          </Field>
          <Field label="SHA-256" hint="Fetched once on save and checked against this">
            {(control) => (
              <Input
                {...control}
                value={tool.sha256}
                spellCheck={false}
                maxLength={64}
                onChange={(event) => onChange({ sha256: event.target.value })}
                className="font-mono"
              />
            )}
          </Field>
        </div>
      )}
      <Field
        label="Arguments"
        hint="One a line, before the files; the files are given as paths from the repository's root"
        optional
      >
        {(control) => (
          <Textarea
            {...control}
            rows={2}
            value={tool.args}
            spellCheck={false}
            onChange={(event) => onChange({ args: event.target.value })}
            className="max-w-lg font-mono"
          />
        )}
      </Field>
    </li>
  );
}

function HooksEditor({ settings }: { settings: HookSettings }) {
  const repo = useRepoRef();
  const [rules, setRules] = useState<DraftRule[]>(() => settings.rules.map(draftRule));
  const [tools, setTools] = useState<DraftTool[]>(() => settings.tools.map(draftTool));
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (dirty) return;
    setRules(settings.rules.map(draftRule));
    setTools(settings.tools.map(draftTool));
  }, [settings, dirty]);

  const save = useMutation({
    mutationFn: () =>
      api.hooks.update({
        params: repo,
        payload: { tools: tools.map(toTool), rules: rules.map(toRule) },
      }),
    onSuccess: () => {
      setDirty(false);
      void invalidate("hooks");
    },
  });

  const choices = useMemo(
    () => [
      ...settings.checks.map((check) => ({ value: check.id, label: check.label })),
      ...tools
        .filter((tool) => tool.id.trim() !== "")
        .map((tool) => ({ value: hookToolUses(tool.id.trim()), label: tool.name || tool.id })),
    ],
    [settings.checks, tools],
  );

  const editRule = (index: number, next: Partial<DraftRule>) => {
    setDirty(true);
    setRules((current) => current.map((rule, i) => (i === index ? { ...rule, ...next } : rule)));
  };
  const editTool = (index: number, next: Partial<DraftTool>) => {
    setDirty(true);
    setTools((current) => current.map((tool, i) => (i === index ? { ...tool, ...next } : tool)));
  };
  const addRule = (uses: string, paths: readonly string[]) => {
    setDirty(true);
    setRules((current) => [
      ...current,
      {
        key: key(),
        id: null,
        name: "",
        uses,
        paths: paths.join("\n"),
        exclude: "",
        mode: "block",
        enabled: true,
      },
    ]);
  };
  const addTool = () => {
    setDirty(true);
    setTools((current) => [
      ...current,
      {
        key: key(),
        id: `tool-${current.length + 1}`,
        name: "",
        kind: "builtin",
        builtin: "",
        version: "",
        url: "",
        sha256: "",
        args: "",
      },
    ]);
  };

  const usesCount = new Map<string, number>();
  for (const rule of rules) {
    if (rule.enabled) usesCount.set(rule.uses, (usesCount.get(rule.uses) ?? 0) + 1);
  }
  const knownUses = new Set(choices.map((choice) => choice.value));
  const valid =
    rules.every((rule) => lines(rule.paths).length > 0 && knownUses.has(rule.uses)) &&
    tools.every((tool) => tool.id.trim() !== "" && tool.name.trim() !== "");

  return (
    <>
      <Panel>
        <PanelHeader>Checks</PanelHeader>
        <ul>
          {settings.checks.map((check) => (
            <CheckRow
              key={check.id}
              check={check}
              onAdd={() => addRule(check.id, check.defaultPaths)}
            />
          ))}
        </ul>
      </Panel>
      <Panel>
        <PanelHeader
          actions={
            <Button
              size="sm"
              onClick={() => addRule(settings.checks[0]?.id ?? "", ["**"])}
              disabled={settings.checks.length === 0}
            >
              <Icon name="plus" size={13} /> Add rule
            </Button>
          }
        >
          Rules
        </PanelHeader>
        {rules.length === 0 ? (
          <EmptyState>No rules: pushes run no hooks</EmptyState>
        ) : (
          <ul>
            {rules.map((rule, index) => (
              <RuleEditor
                key={rule.key}
                rule={rule}
                choices={
                  knownUses.has(rule.uses)
                    ? choices
                    : [...choices, { value: rule.uses, label: rule.uses }]
                }
                sharing={rule.enabled ? (usesCount.get(rule.uses) ?? 1) - 1 : 0}
                onChange={(next) => editRule(index, next)}
                onRemove={() => {
                  setDirty(true);
                  setRules((current) => current.filter((_, i) => i !== index));
                }}
              />
            ))}
          </ul>
        )}
      </Panel>
      <Panel>
        <PanelHeader
          actions={
            <Button size="sm" onClick={addTool}>
              <Icon name="plus" size={13} /> Add tool
            </Button>
          }
        >
          Tools
        </PanelHeader>
        {tools.length === 0 ? (
          <EmptyState>No tools of this repository's own</EmptyState>
        ) : (
          <ul>
            {tools.map((tool, index) => (
              <ToolEditor
                key={tool.key}
                tool={tool}
                onChange={(next) => {
                  // A rule that used the tool follows it to its new id.
                  if (next.id !== undefined && next.id !== tool.id) {
                    const from = `${HOOK_TOOL_PREFIX}${tool.id.trim()}`;
                    const to = hookToolUses(next.id.trim());
                    setRules((current) =>
                      current.map((rule) => (rule.uses === from ? { ...rule, uses: to } : rule)),
                    );
                  }
                  editTool(index, next);
                }}
                onRemove={() => {
                  setDirty(true);
                  setTools((current) => current.filter((_, i) => i !== index));
                }}
              />
            ))}
          </ul>
        )}
      </Panel>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {settings.updatedAt !== null ? (
          <p className="mr-auto text-xs text-on-surface-muted">
            Saved <RelativeTime iso={settings.updatedAt} />
            {settings.updatedBy !== null ? ` by ${settings.updatedBy.username}` : ""}
          </p>
        ) : null}
        <InlineError error={save.error} />
        {dirty ? (
          <Button
            onClick={() => {
              setDirty(false);
              save.reset();
            }}
          >
            Discard
          </Button>
        ) : null}
        <Button
          variant="primary"
          busy={save.isPending}
          disabled={!dirty || !valid}
          onClick={() => save.mutate()}
        >
          Save hooks
        </Button>
      </div>
    </>
  );
}

/** Settings > Hooks: the checks a push runs on the files it changes, before any ref moves. */
export function HooksPage() {
  const repo = useRepoRef();
  const hooks = useQuery({ ...queries.hooks.get({ params: repo }), staleTime: 0 });
  return (
    <SettingsSection title="Hooks">
      <QueryView query={hooks}>{(settings) => <HooksEditor settings={settings} />}</QueryView>
    </SettingsSection>
  );
}
