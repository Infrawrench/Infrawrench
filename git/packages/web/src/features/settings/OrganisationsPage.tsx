/**
 * The Infrawrench organisations the signed-in person belongs to, and the name
 * each has here. An administrator (`git:admin`) of one without a name claims
 * it on this page; the app's Settings > Git does the same and also renames.
 * Under an organisation with a name, the reader's commit emails there.
 * Someone in no organisation is offered a workspace
 * (`onboarding/workspace-offer.tsx`).
 */
import { useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  NAME_MAX_LENGTH,
  SHORT_USERNAME_MAX_LENGTH,
  SITE_ORIGIN,
  nameProblemMessage,
  namespaceSlugProblem,
  orgShortNameRequiresPlan,
  suggestSlug,
  type CommitEmail,
  type SessionOrganization,
} from "@infrawrench/git-contract";
import { ApiError, api } from "../../api/client";
import { invalidate, queries } from "../../api/queries";
import { AppLink } from "../../components/AppLink";
import { Button, ButtonLink } from "../../components/Button";
import { Field, Input } from "../../components/forms";
import { Icon } from "../../components/icons";
import { Panel } from "../../components/Panel";
import { Avatar } from "../../components/people";
import { SettingsSection } from "../../components/SideNav";
import { InlineError, Loading } from "../../components/states";
import { useDebounced } from "../../lib/name-availability";
import { paths } from "../../lib/paths";
import { useSession } from "../../lib/session";
import {
  WORKSPACE_CONTINUE,
  WORKSPACE_LINE,
  WorkspaceCheckoutNotice,
  WorkspaceNameField,
  defaultWorkspaceName,
  keptWorkspaceName,
  useWorkspaceCheckout,
  workspaceNameError,
} from "../onboarding/workspace-offer";
import { CommitEmails, useCommitEmails } from "./CommitEmails";

const SITE_HOST = SITE_ORIGIN.replace(/^https?:\/\//, "");

/** The codes that are about the name typed, which the field shows under itself. */
const NAME_CODES = new Set(["namespace_taken", "name_invalid", "username_reserved"]);

function ClaimForm({
  organization,
  appUrl,
}: {
  organization: SessionOrganization;
  appUrl: string;
}) {
  const session = useSession();
  const [typed, setTyped] = useState<string | null>(null);
  // Lower case, as a URL reads; the person can type it otherwise.
  const value = typed ?? suggestSlug(organization.name).toLowerCase();
  // A platform admin may give an organisation a reserved name; the shape rules still hold.
  const reservedAllowed = session.data?.reservedNamesAllowed === true;
  const nameProblem = (slug: string) => {
    const found = namespaceSlugProblem(slug);
    return found === "reserved" && reservedAllowed ? null : found;
  };
  const problem = nameProblem(value);
  const shortNameNeedsPlan =
    value !== "" &&
    problem === null &&
    !reservedAllowed &&
    orgShortNameRequiresPlan(organization.paid ? "paid" : "free", value);
  const settled = useDebounced(value, 300);
  // A name is one list for people and organisations: this asks it.
  const availability = useQuery({
    ...queries.session.usernameAvailability({ query: { username: settled } }),
    enabled: settled !== "" && nameProblem(settled) === null && !shortNameNeedsPlan,
    staleTime: 10_000,
  });
  const checked = availability.data?.username === value ? availability.data : undefined;

  const claim = useMutation({
    mutationFn: () =>
      api.namespaces.claimForOrganization({
        params: { orgId: organization.id },
        payload: { slug: value },
      }),
    // The session lists the organisation under its name from here on, and the
    // sidebar's workspaces are read from it.
    onSuccess: () =>
      Promise.all([invalidate("session"), invalidate("namespaces"), invalidate("repositoryLists")]),
  });

  const refused =
    claim.error instanceof ApiError && NAME_CODES.has(claim.error.code ?? "") ? claim.error : null;
  const error =
    value === ""
      ? null
      : problem !== null
        ? nameProblemMessage(problem, NAME_MAX_LENGTH)
        : refused !== null
          ? refused.message
          : checked?.available === false
            ? "That name is taken"
            : null;
  const available =
    problem === null && !shortNameNeedsPlan && refused === null && checked?.available === true;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    // A name still being checked is the server's to refuse.
    if (problem === null && !shortNameNeedsPlan && checked?.available !== false) claim.mutate();
  };

  return (
    <form onSubmit={submit} noValidate className="space-y-2">
      <Field
        label={`Name for ${organization.name}`}
        error={error}
        hint={
          shortNameNeedsPlan ? (
            <span className="text-warning">
              Short names ({SHORT_USERNAME_MAX_LENGTH} characters or fewer) require Pro. Pick{" "}
              {SHORT_USERNAME_MAX_LENGTH + 1}+ characters for free, or{" "}
              <a
                href={`${appUrl}/org/${encodeURIComponent(organization.id)}/settings/billing`}
                target="_blank"
                rel="noreferrer"
                className="underline"
              >
                upgrade
              </a>
              .
            </span>
          ) : available ? (
            <span role="status" className="inline-flex items-center gap-1 text-success">
              <Icon name="check" size={12} />
              Available
            </span>
          ) : (
            `${SITE_HOST}/${value === "" ? "name" : value}`
          )
        }
      >
        {(control) => (
          <div className="flex flex-wrap items-center gap-2">
            <Input
              {...control}
              required
              autoComplete="off"
              spellCheck={false}
              maxLength={NAME_MAX_LENGTH}
              value={value}
              onChange={(event) => {
                setTyped(event.target.value);
                if (claim.error) claim.reset();
              }}
              className="max-w-xs"
            />
            <Button
              type="submit"
              variant="primary"
              busy={claim.isPending}
              disabled={
                value === "" ||
                problem !== null ||
                shortNameNeedsPlan ||
                checked?.available === false
              }
            >
              Claim
            </Button>
          </div>
        )}
      </Field>
      {refused === null ? <InlineError error={claim.error} /> : null}
    </form>
  );
}

function RenameForm({
  organization,
  currentSlug,
  appUrl,
  onDone,
}: {
  organization: SessionOrganization;
  currentSlug: string;
  appUrl: string;
  onDone: () => void;
}) {
  const session = useSession();
  const [value, setValue] = useState(currentSlug);
  const reservedAllowed = session.data?.reservedNamesAllowed === true;
  const nameProblem = (slug: string) => {
    const found = namespaceSlugProblem(slug);
    return found === "reserved" && reservedAllowed ? null : found;
  };
  const trimmed = value.trim();
  const unchanged = trimmed === currentSlug;
  const caseOnly = trimmed.toLowerCase() === currentSlug.toLowerCase();
  const problem = trimmed === "" ? null : nameProblem(trimmed);
  const shortNameNeedsPlan =
    trimmed !== "" &&
    problem === null &&
    !reservedAllowed &&
    orgShortNameRequiresPlan(organization.paid ? "paid" : "free", trimmed, currentSlug);
  const settled = useDebounced(trimmed, 300);
  const availability = useQuery({
    ...queries.session.usernameAvailability({ query: { username: settled } }),
    enabled: settled !== "" && !caseOnly && nameProblem(settled) === null && !shortNameNeedsPlan,
    staleTime: 10_000,
  });
  const checked = availability.data?.username === trimmed ? availability.data : undefined;

  const rename = useMutation({
    mutationFn: () =>
      api.namespaces.renameForOrganization({
        params: { orgId: organization.id },
        payload: { slug: trimmed },
      }),
    onSuccess: async () => {
      await Promise.all([
        invalidate("session"),
        invalidate("namespaces"),
        invalidate("repositoryLists"),
      ]);
      onDone();
    },
  });

  const refused =
    rename.error instanceof ApiError && NAME_CODES.has(rename.error.code ?? "")
      ? rename.error
      : null;
  const error =
    trimmed === ""
      ? null
      : problem !== null
        ? nameProblemMessage(problem, NAME_MAX_LENGTH)
        : refused !== null
          ? refused.message
          : !caseOnly && checked?.available === false
            ? "That name is taken"
            : null;
  const available =
    !unchanged &&
    problem === null &&
    !shortNameNeedsPlan &&
    refused === null &&
    (caseOnly || checked?.available === true);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (
      !unchanged &&
      trimmed !== "" &&
      problem === null &&
      !shortNameNeedsPlan &&
      (caseOnly || checked?.available !== false)
    ) {
      rename.mutate();
    }
  };

  return (
    <form
      onSubmit={submit}
      noValidate
      className="space-y-2 rounded-lg border border-border bg-surface-raised p-3"
    >
      <Field
        label={`Rename ${currentSlug}`}
        error={error}
        hint={
          shortNameNeedsPlan ? (
            <span className="text-warning">
              Short names ({SHORT_USERNAME_MAX_LENGTH} characters or fewer) require Pro. Pick{" "}
              {SHORT_USERNAME_MAX_LENGTH + 1}+ characters for free, or{" "}
              <a
                href={`${appUrl}/org/${encodeURIComponent(organization.id)}/settings/billing`}
                target="_blank"
                rel="noreferrer"
                className="underline"
              >
                upgrade
              </a>
              .
            </span>
          ) : available ? (
            <span role="status" className="inline-flex items-center gap-1 text-success">
              <Icon name="check" size={12} />
              Available
            </span>
          ) : (
            `${SITE_HOST}/${trimmed === "" ? currentSlug : trimmed}`
          )
        }
      >
        {(control) => (
          <div className="flex flex-wrap items-center gap-2">
            <Input
              {...control}
              required
              autoComplete="off"
              spellCheck={false}
              maxLength={NAME_MAX_LENGTH}
              value={value}
              onChange={(event) => {
                setValue(event.target.value);
                if (rename.error) rename.reset();
              }}
              className="max-w-xs font-mono"
            />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              busy={rename.isPending}
              disabled={
                unchanged ||
                trimmed === "" ||
                problem !== null ||
                shortNameNeedsPlan ||
                (!caseOnly && checked?.available === false)
              }
            >
              Save name
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onDone}>
              Cancel
            </Button>
          </div>
        )}
      </Field>
      {!unchanged && !caseOnly && problem === null && !shortNameNeedsPlan ? (
        <p className="text-[11px] text-warning">
          Renaming changes every repository URL under this organisation. Old URLs stop resolving.
        </p>
      ) : null}
      {refused === null ? <InlineError error={rename.error} /> : null}
    </form>
  );
}

/**
 * Why nobody is asked for a name: the reader is not the organisation's
 * administrator, or its plan does not include a namespace.
 */
function Unclaimable({
  organization,
  appUrl,
}: {
  organization: SessionOrganization;
  appUrl: string;
}) {
  if (!organization.permissions.includes("git:admin")) {
    return (
      <p className="text-xs text-on-surface-muted">
        Ask an administrator of {organization.name} to claim its name
      </p>
    );
  }
  if (organization.namespacePlanRefusal === null) return null;
  return (
    <p className="text-xs text-on-surface-muted">
      {organization.namespacePlanRefusal}.{" "}
      <a
        href={`${appUrl}/org/${encodeURIComponent(organization.id)}/settings/billing`}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 text-on-surface-secondary underline"
      >
        Open billing
        <Icon name="externalLink" size={11} />
      </a>
    </p>
  );
}

function OrganisationRow({
  organization,
  appUrl,
  emails,
}: {
  organization: SessionOrganization;
  appUrl: string;
  /** The reader's commit emails there; undefined until they are known. */
  emails: ReadonlyArray<CommitEmail> | undefined;
}) {
  const slug = organization.namespace;
  const [renaming, setRenaming] = useState(false);
  const canAdmin = organization.permissions.includes("git:admin");

  return (
    <li className="space-y-2.5 px-3 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <Avatar name={organization.name} src={null} size={24} square />
          <div className="min-w-0">
            <div className="truncate text-xs font-medium text-on-surface">{organization.name}</div>
            {slug !== null ? (
              <AppLink
                href={paths.namespace(slug)}
                className="text-xs text-on-surface-secondary hover:underline"
              >
                {SITE_HOST}/{slug}
              </AppLink>
            ) : organization.canClaimNamespace ? null : (
              <Unclaimable organization={organization} appUrl={appUrl} />
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {slug !== null && canAdmin && !renaming ? (
            <Button type="button" size="sm" variant="secondary" onClick={() => setRenaming(true)}>
              Rename
            </Button>
          ) : null}
          {slug !== null && organization.permissions.includes("git:write") ? (
            <ButtonLink size="sm" href={paths.newRepository(slug)}>
              <Icon name="plus" size={12} />
              Create a repository
            </ButtonLink>
          ) : null}
        </div>
      </div>
      {organization.canClaimNamespace ? (
        <ClaimForm organization={organization} appUrl={appUrl} />
      ) : null}
      {slug !== null && canAdmin && renaming ? (
        <RenameForm
          organization={organization}
          currentSlug={slug}
          appUrl={appUrl}
          onDone={() => setRenaming(false)}
        />
      ) : null}
      {/* An address counts in the organisation's repositories: one with no name has none. Under the name, in line with it. */}
      {slug !== null && emails !== undefined ? (
        <div className="sm:pl-[34px]">
          <CommitEmails organization={organization} emails={emails} />
        </div>
      ) : null}
    </li>
  );
}

/** For someone in no organisation: name one and pay for it, without leaving for the app. */
function WorkspaceOffer({ displayName }: { displayName: string | null }) {
  const [typed, setTyped] = useState<string | null>(() => keptWorkspaceName());
  const name = typed ?? defaultWorkspaceName(displayName);
  const checkout = useWorkspaceCheckout({ from: "settings" });
  const unusable = name.trim() === "" || workspaceNameError(name) !== null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!unusable) checkout.mutate(name);
  };
  return (
    <form onSubmit={submit} noValidate className="space-y-2.5 px-3 py-3">
      <p className="text-xs text-on-surface-muted">You are not in an organisation</p>
      <div>
        <h3 className="text-xs font-medium text-on-surface">Set up a workspace</h3>
        <p className="text-xs text-on-surface-muted">{WORKSPACE_LINE}</p>
      </div>
      <WorkspaceNameField
        value={name}
        onChange={(next) => {
          setTyped(next);
          if (checkout.error) checkout.reset();
        }}
      >
        {(input) => (
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-full max-w-xs">{input}</div>
            <Button
              type="submit"
              variant="primary"
              busy={checkout.isPending || checkout.isSuccess}
              disabled={unusable}
            >
              {WORKSPACE_CONTINUE}
            </Button>
          </div>
        )}
      </WorkspaceNameField>
      <InlineError error={checkout.error} />
    </form>
  );
}

export function OrganisationsPage({
  returned,
}: {
  /** Set when the browser came back from paying for a workspace: how (`?workspace=`). */
  returned?: string | undefined;
} = {}) {
  const session = useSession();
  const signedIn = session.data !== undefined && session.data.user !== null;
  const commitEmails = useCommitEmails(signedIn);
  if (session.data === undefined) return <Loading shape="rows" count={3} />;
  if (session.data.user === null) return null;
  const organizations = session.data.organizations;
  return (
    <SettingsSection title="Organisations">
      {returned === undefined ? null : <WorkspaceCheckoutNotice state={returned} />}
      <Panel>
        {organizations.length === 0 ? (
          <WorkspaceOffer displayName={session.data.user.displayName} />
        ) : (
          <ul aria-label="Organisations" className="divide-y divide-border">
            {organizations.map((organization) => (
              <OrganisationRow
                key={organization.id}
                organization={organization}
                appUrl={session.data.appUrl}
                emails={commitEmails.data?.emails.filter(
                  (email) => email.organizationId === organization.id,
                )}
              />
            ))}
          </ul>
        )}
      </Panel>
    </SettingsSection>
  );
}
