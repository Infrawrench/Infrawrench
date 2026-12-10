/**
 * Create a repository: where, its name, who can see it, whether to enable
 * Ombud one-click hosting, and how it starts (empty, README, or with an agent).
 */
import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  BOOTSTRAP_BRIEF_MAX_CHARS,
  BOOTSTRAP_STACK_MAX_CHARS,
  REPOSITORY_LICENSES,
  REPOSITORY_NAME_MAX_LENGTH,
  type ChatAutonomy,
  type HostingPreviewProtectionSchema,
  type NewRepoHostingConfig,
  type RepositoryLicenseId,
  type Visibility,
} from "@infrawrench/git-contract";
import { ApiError, api } from "../../api/client";
import { invalidate, queries, queryClient } from "../../api/queries";
import { AppLink, useGo } from "../../components/AppLink";
import { Button, ButtonLink, buttonClass } from "../../components/Button";
import { Checkbox, Field, Input, RadioCards, Select, Textarea } from "../../components/forms";
import { Icon } from "../../components/icons";
import { Page, PageHeader } from "../../components/Panel";
import { EmptyState, InlineError, Loading } from "../../components/states";
import { mayUseName, useNewNameAvailability } from "../../lib/name-availability";
import { paths } from "../../lib/paths";
import { signInHref, useSession } from "../../lib/session";
import { ownersOf, visibilityFor, type Owner } from "../../lib/owners";
import { readChoice } from "../chat/ModelPicker";
import { startTurn } from "../chat/live";
import { useT3EnvironmentFields } from "../review/T3Agent";

export function NewRepositoryPage({ owner: initialOwner }: { owner?: string | undefined }) {
  const session = useSession();
  if (session.data === undefined) return <Loading shape="page" width="narrow" />;
  if (session.data.user === null) {
    return (
      <Page width="narrow">
        <EmptyState
          action={
            <a href={signInHref()} className={buttonClass("primary")}>
              Sign in
            </a>
          }
        >
          Sign in to create a repository
        </EmptyState>
      </Page>
    );
  }
  const owners = ownersOf(session.data);
  if (owners.length === 0) return <Loading shape="page" width="narrow" />;
  return (
    <NewRepositoryForm
      owners={owners}
      initialOwner={initialOwner}
      unclaimed={session.data.organizations
        .filter((organization) => organization.canClaimNamespace)
        .map((organization) => organization.name)}
    />
  );
}

function NewRepositoryForm({
  owners,
  initialOwner,
  unclaimed,
}: {
  owners: ReadonlyArray<Owner>;
  initialOwner: string | undefined;
  unclaimed: ReadonlyArray<string>;
}) {
  const go = useGo();
  const [ownerSlug, setOwnerSlug] = useState(
    owners.find((o) => o.slug === initialOwner)?.slug ?? owners[0]!.slug,
  );
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<Visibility | null>(null);
  const [readme, setReadme] = useState(true);
  const [touched, setTouched] = useState(false);

  // One-click Ombud hosting checkbox + compact inline configuration
  const [hostingEnabled, setHostingEnabled] = useState(false);
  const [hostingRuntime, setHostingRuntime] = useState<"auto" | "static" | "worker" | "hybrid">(
    "auto",
  );
  const [hostingDatabase, setHostingDatabase] = useState(true);
  const [hostingProtection, setHostingProtection] =
    useState<HostingPreviewProtectionSchema>("auto");

  const [agent, setAgent] = useState(false);
  const [brief, setBrief] = useState("");
  const [briefTouched, setBriefTouched] = useState(false);
  const [asked, setAsked] = useState(false);
  const [stack, setStack] = useState("");
  const [license, setLicense] = useState<RepositoryLicenseId | "">("");
  const [autonomy, setAutonomy] = useState<ChatAutonomy>("full");
  const threads = useT3EnvironmentFields({ enabled: agent, repo: null });

  const owner = owners.find((o) => o.slug === ownerSlug) ?? owners[0]!;
  const effectiveVisibility = visibilityFor(owner, visibility);
  const availability = useNewNameAvailability(owner.slug, name);

  const hostingPayload: NewRepoHostingConfig | undefined = hostingEnabled
    ? {
        enabled: true,
        runtime: hostingRuntime,
        database: hostingDatabase,
        hyperdrive: hostingDatabase,
        previewProtection: hostingProtection,
      }
    : undefined;

  const create = useMutation({
    mutationFn: async () => {
      const shared = {
        owner: owner.slug,
        name,
        visibility: effectiveVisibility,
        ...(description.trim() === "" ? {} : { description: description.trim() }),
        ...(hostingPayload ? { hosting: hostingPayload } : {}),
      };
      if (!agent) {
        const repository = await api.repositoryLists.create({
          payload: { ...shared, ...(readme ? { initialize: { readme: true } } : {}) },
        });
        return { repository, chat: null };
      }
      const chosen = threads.choice();
      const started = await api.repositoryLists.bootstrap({
        payload: {
          ...shared,
          brief: brief.trim(),
          ...(stack.trim() === "" ? {} : { stack: stack.trim() }),
          ...(license === "" ? {} : { license }),
          targets: hostingEnabled
            ? hostingDatabase
              ? ["cloudflare", "neon"]
              : ["cloudflare"]
            : [],
          autonomy,
          ...(chosen === undefined
            ? {}
            : {
                t3EnvironmentId: chosen.environmentId,
                ...(chosen.model === undefined ? {} : { t3Model: chosen.model }),
              }),
        },
      });
      return { repository: started.repository, chat: started };
    },
    onSuccess: ({ repository, chat }) => {
      void invalidate("repositoryLists");
      const repo = { owner: repository.owner.slug, repo: repository.name };
      if (chat === null) {
        go(paths.repo(repo));
        return;
      }
      queryClient.setQueryData(
        queries.chats.get({ params: { ...repo, chatId: chat.chat.id } }).queryKey,
        { ...chat.chat, items: [] },
      );
      const { model, effort } = readChoice();
      void startTurn(repo, chat.chat.id, { model, effort, message: chat.message }, []);
      go(paths.chat(repo, chat.chat.id));
    },
  });

  const nameTaken = create.error instanceof ApiError && create.error.code === "name_taken";
  const nameError =
    availability.state === "taken"
      ? availability.message
      : availability.state === "invalid"
        ? touched
          ? availability.message
          : null
        : nameTaken
          ? (create.error?.message ?? null)
          : null;

  const briefError =
    agent && briefTouched && brief.trim() === "" ? "Say what the agent is to build" : null;
  const modelMissing = agent && asked && !threads.ready;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    setBriefTouched(true);
    setAsked(true);
    if (agent && (brief.trim() === "" || !threads.ready)) return;
    if (mayUseName(availability) || availability.state === "checking") create.mutate();
  };

  return (
    <Page width="narrow">
      <PageHeader title="New repository" />
      <form onSubmit={submit} noValidate className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-[14rem_1fr]">
          <Field label="Owner">
            {(control) => (
              <Select
                {...control}
                value={owner.slug}
                onChange={(event) => setOwnerSlug(event.target.value)}
              >
                {owners.map((option) => (
                  <option key={option.slug} value={option.slug}>
                    {option.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field
            label="Name"
            error={nameError}
            hint={
              availability.state === "available" ? (
                <span role="status" className="inline-flex items-center gap-1 text-success">
                  <Icon name="check" size={12} />
                  Available
                </span>
              ) : (
                "Letters, digits, dots, dashes and underscores"
              )
            }
          >
            {(control) => (
              <Input
                {...control}
                required
                autoFocus
                autoComplete="off"
                spellCheck={false}
                maxLength={REPOSITORY_NAME_MAX_LENGTH}
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  if (create.error) create.reset();
                }}
                onBlur={() => setTouched(name !== "")}
              />
            )}
          </Field>
        </div>

        {unclaimed.length > 0 ? (
          <p className="text-xs text-on-surface-muted">
            {unclaimed.join(", ")} {unclaimed.length === 1 ? "has" : "have"} no name here yet.{" "}
            <AppLink
              href={paths.settings("organisations")}
              className="text-on-surface-secondary underline"
            >
              Claim one
            </AppLink>
          </p>
        ) : null}

        <Field label="Description" optional>
          {(control) => (
            <Textarea
              {...control}
              rows={2}
              maxLength={350}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          )}
        </Field>

        <RadioCards
          legend="Visibility"
          name="visibility"
          value={effectiveVisibility}
          onChange={setVisibility}
          options={[
            {
              value: "private",
              label: "Private",
              detail: owner.privateRepositoryRefusal ?? "Only people with access can read it",
              icon: <Icon name="lock" size={12} />,
              disabled: owner.privateRepositoryRefusal !== null,
            },
            {
              value: "public",
              label: "Public",
              detail: "Anyone can read and clone it",
              icon: <Icon name="globe" size={12} />,
            },
          ]}
        />

        <div className="space-y-2">
          {agent ? null : (
            <Checkbox
              label="Initialise with a README"
              checked={readme}
              onChange={(event) => setReadme(event.target.checked)}
            />
          )}

          {/* One-click hosting toggle: replaces multi-provider checkboxes with a compact inline setup */}
          <Checkbox
            label="Host on Ombud (one-click deploy & branch previews)"
            checked={hostingEnabled}
            onChange={(event) => setHostingEnabled(event.target.checked)}
          />
          {hostingEnabled ? (
            <div className="space-y-3 rounded border border-border bg-surface-inset/40 p-3">
              <p className="text-xs text-on-surface-muted">
                Deploys automatically to Cloudflare Workers and Neon Postgres (with Hyperdrive & AWS
                Lambda SnapStart fallback for native modules) on{" "}
                <code className="font-mono text-on-surface">*.ombudpreviews.com</code>. Eject to
                your own Infrawrench accounts anytime.
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Runtime">
                  {(control) => (
                    <Select
                      {...control}
                      value={hostingRuntime}
                      onChange={(event) =>
                        setHostingRuntime(
                          event.target.value as "auto" | "static" | "worker" | "hybrid",
                        )
                      }
                    >
                      <option value="auto">Auto-detect (.infrawrench/deploy.yml)</option>
                      <option value="worker">Cloudflare Workers</option>
                      <option value="hybrid">Hybrid (Workers + Lambda SnapStart)</option>
                      <option value="static">Static site</option>
                    </Select>
                  )}
                </Field>
                <Field label="Branch preview access">
                  {(control) => (
                    <Select
                      {...control}
                      value={hostingProtection}
                      onChange={(event) =>
                        setHostingProtection(event.target.value as HostingPreviewProtectionSchema)
                      }
                    >
                      <option value="auto">
                        Auto ({effectiveVisibility === "public" ? "public" : "repo members only"})
                      </option>
                      <option value="public">Public</option>
                      <option value="repo_members">Repository members only</option>
                      <option value="password">Password protected</option>
                    </Select>
                  )}
                </Field>
              </div>
              <Checkbox
                label="Provision Neon Postgres with Cloudflare Hyperdrive & preview DB branches"
                checked={hostingDatabase}
                onChange={(event) => setHostingDatabase(event.target.checked)}
              />
            </div>
          ) : null}

          <Checkbox
            label="Start with an agent"
            checked={agent}
            onChange={(event) => setAgent(event.target.checked)}
          />
        </div>

        {agent ? (
          <div className="space-y-4 rounded border border-border p-3">
            <Field label="What to build" error={briefError}>
              {(control) => (
                <Textarea
                  {...control}
                  required
                  rows={6}
                  maxLength={BOOTSTRAP_BRIEF_MAX_CHARS}
                  value={brief}
                  onChange={(event) => setBrief(event.target.value)}
                  onBlur={() => setBriefTouched(brief !== "")}
                />
              )}
            </Field>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Language or stack" optional hint="Left empty, the agent picks one">
                {(control) => (
                  <Input
                    {...control}
                    autoComplete="off"
                    maxLength={BOOTSTRAP_STACK_MAX_CHARS}
                    placeholder="TanStack Router"
                    value={stack}
                    onChange={(event) => setStack(event.target.value)}
                  />
                )}
              </Field>
              <Field label="Licence">
                {(control) => (
                  <Select
                    {...control}
                    value={license}
                    onChange={(event) => setLicense(event.target.value as RepositoryLicenseId | "")}
                  >
                    <option value="">None</option>
                    {REPOSITORY_LICENSES.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>

            <RadioCards
              legend="Autonomy"
              name="autonomy"
              value={autonomy}
              onChange={setAutonomy}
              options={[
                {
                  value: "full",
                  label: "Fully autonomous",
                  detail:
                    "It opens branch pages, instructs agents and merges without asking, on the owner's AI allowance",
                },
                {
                  value: "ask",
                  label: "Ask me before each action",
                  detail: "Each of those waits for your approval in the chat",
                },
              ]}
            />

            {threads.offered ? (
              <section aria-label="Threads" className="space-y-1">
                <h2 className="text-xs font-medium text-on-surface">Threads</h2>
                {threads.fields}
                {modelMissing ? (
                  <p role="alert" className="text-xs text-danger">
                    Choose the model its threads run
                  </p>
                ) : null}
              </section>
            ) : null}
          </div>
        ) : null}

        {nameTaken ? null : <InlineError error={create.error} />}

        <div className="flex items-center gap-2 border-t border-border pt-4">
          <Button type="submit" variant="primary" busy={create.isPending}>
            {agent ? "Create and start" : "Create repository"}
          </Button>
          <ButtonLink variant="ghost" href={paths.home()}>
            Cancel
          </ButtonLink>
        </div>
      </form>
    </Page>
  );
}
