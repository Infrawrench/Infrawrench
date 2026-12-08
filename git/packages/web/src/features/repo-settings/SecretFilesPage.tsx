/**
 * Settings > Secret files: who may read the repository's secret files, and
 * the branch patterns on which CI is lent them.
 */
import { useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { SecretCiLend, SecretReader, UserRef } from "@infrawrench/git-contract";
import { api } from "../../api/client";
import { invalidate, queries } from "../../api/queries";
import { AppLink } from "../../components/AppLink";
import { Badge } from "../../components/Badge";
import { Button, buttonClass } from "../../components/Button";
import { ConfirmDialog } from "../../components/controls";
import { Field, Input } from "../../components/forms";
import { Icon } from "../../components/icons";
import { Panel, PanelHeader, Table, Td, Th, Tr } from "../../components/Panel";
import { Avatar, RelativeTime, UserLink } from "../../components/people";
import { Picker } from "../../components/Picker";
import { SettingsSection } from "../../components/SideNav";
import { EmptyState, InlineError, QueryView, errorMessage } from "../../components/states";
import { useRepoRef, useRepository } from "../../layout/RepoLayout";

export const SECRET_FILES_DOCS = "https://docs.ombud.io/security-and-automation/secret-files";

function AddReader({ existing }: { existing: ReadonlyArray<string> }) {
  const repo = useRepoRef();
  const [words, setWords] = useState("");
  const [user, setUser] = useState<UserRef | null>(null);
  const search = useQuery({
    ...queries.namespaces.searchUsers({
      query: { q: words, repository: `${repo.owner}/${repo.repo}` },
    }),
    enabled: words.trim().length > 0,
    placeholderData: (previous) => previous,
  });
  const found = (search.data?.users ?? []).filter(
    (item) => item.username !== null && !existing.includes(item.id),
  );
  const add = useMutation({
    mutationFn: (username: string) => api.secrets.addReader({ params: { ...repo, username } }),
    onSuccess: () => {
      setUser(null);
      void invalidate("secrets", "readers");
    },
  });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Picker
        label="People"
        options={
          words.trim() === ""
            ? []
            : found.map((item) => ({
                value: item.id,
                label: item.username!,
                detail: item.displayName,
                leading: (
                  <Avatar
                    name={item.displayName ?? item.username!}
                    src={item.avatarUrl}
                    size={16}
                  />
                ),
              }))
        }
        selected={user === null ? [] : [user.id]}
        onChange={([id]) => setUser(found.find((item) => item.id === id) ?? null)}
        onFilter={setWords}
        loading={search.isFetching}
        emptyText={words.trim() === "" ? "Type a username" : "Nobody by that name"}
        trigger={({ props }) => (
          <button
            {...props}
            type="button"
            aria-haspopup="listbox"
            className={buttonClass("secondary", "md", "min-w-44 justify-between")}
          >
            <span className="inline-flex items-center gap-1.5">
              <Icon name="user" size={12} />
              {user?.username ?? "Find a person"}
            </span>
            <Icon name="chevronDown" size={12} />
          </button>
        )}
      />
      <Button
        variant="primary"
        busy={add.isPending}
        disabled={user?.username == null}
        onClick={() => user?.username && add.mutate(user.username)}
      >
        Add reader
      </Button>
      <InlineError error={add.error} />
    </div>
  );
}

function Person({ user }: { user: UserRef }) {
  return (
    <>
      <UserLink user={user} avatar />
      {user.username !== null && user.displayName !== null ? (
        <span className="ml-2 text-on-surface-muted">{user.displayName}</span>
      ) : null}
    </>
  );
}

/** Lend secret files to CI: the branch patterns a trusted run may be lent them on. */
function CiLends() {
  const repo = useRepoRef();
  const repository = useRepository();
  const lends = useQuery(queries.secrets.ciLends({ params: repo }));
  const [pattern, setPattern] = useState("");
  const [removing, setRemoving] = useState<SecretCiLend | null>(null);
  const add = useMutation({
    mutationFn: (value: string) =>
      api.secrets.addCiLend({ params: repo, payload: { pattern: value } }),
    onSuccess: () => {
      setPattern("");
      void invalidate("secrets", "ciLends");
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.secrets.removeCiLend({ params: { ...repo, id } }),
    onSuccess: () => {
      setRemoving(null);
      void invalidate("secrets", "ciLends");
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = pattern.trim();
    if (value !== "") add.mutate(value);
  };

  return (
    <SettingsSection title="Lend secret files to CI">
      <p className="text-xs text-on-surface-muted">
        A trusted CI run on a matching branch gets the secret files its jobs name; a run from a fork
        never does.
      </p>
      <QueryView query={lends}>
        {({ lends: listed, limit }) => {
          const full = listed.length >= limit;
          return (
            <>
              {repository.archived ? null : (
                <form onSubmit={submit}>
                  <Field
                    label="Branch pattern"
                    hint={
                      full
                        ? `At most ${limit} patterns`
                        : "A name or a glob: main, release/*, deploy/**"
                    }
                    error={add.error ? errorMessage(add.error) : null}
                  >
                    {(control) => (
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          {...control}
                          value={pattern}
                          maxLength={200}
                          spellCheck={false}
                          disabled={full}
                          onChange={(event) => {
                            setPattern(event.target.value);
                            if (add.error) add.reset();
                          }}
                          className="max-w-xs font-mono"
                        />
                        <Button
                          type="submit"
                          variant="primary"
                          busy={add.isPending}
                          disabled={full || pattern.trim() === ""}
                        >
                          Add pattern
                        </Button>
                      </div>
                    )}
                  </Field>
                </form>
              )}
              <Panel>
                <PanelHeader>
                  <h3 className="font-medium text-on-surface-secondary">Branch patterns</h3>
                  <span>
                    {listed.length} of {limit}
                  </span>
                </PanelHeader>
                {listed.length === 0 ? (
                  <EmptyState>Off: CI is lent no secret files</EmptyState>
                ) : (
                  <Table caption="Branch patterns CI is lent the secret files on">
                    <thead>
                      <tr>
                        <Th>Pattern</Th>
                        <Th>Added</Th>
                        <Th>
                          <span className="sr-only">Actions</span>
                        </Th>
                      </tr>
                    </thead>
                    <tbody>
                      {listed.map((item) => (
                        <Tr key={item.id}>
                          <Td className="font-mono text-on-surface">{item.pattern}</Td>
                          <Td className="text-on-surface-muted">
                            <RelativeTime iso={item.addedAt} />
                            {item.addedBy?.username ? ` by ${item.addedBy.username}` : ""}
                          </Td>
                          <Td className="w-px text-right">
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`Remove ${item.pattern}`}
                              onClick={() => setRemoving(item)}
                            >
                              Remove
                            </Button>
                          </Td>
                        </Tr>
                      ))}
                    </tbody>
                  </Table>
                )}
              </Panel>
            </>
          );
        }}
      </QueryView>
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title="Stop lending secret files to CI"
        confirmLabel="Remove"
        busy={remove.isPending}
        onConfirm={() => removing && remove.mutate(removing.id)}
      >
        <p>
          From the next run, CI on branches matching{" "}
          <span className="font-mono">{removing?.pattern}</span> is not lent the secret files.
        </p>
        <InlineError error={remove.error} />
      </ConfirmDialog>
    </SettingsSection>
  );
}

export function SecretFilesPage() {
  const repo = useRepoRef();
  const repository = useRepository();
  const readers = useQuery(queries.secrets.readers({ params: repo }));
  const [removing, setRemoving] = useState<SecretReader | null>(null);
  const remove = useMutation({
    mutationFn: (username: string) => api.secrets.removeReader({ params: { ...repo, username } }),
    onSuccess: () => {
      setRemoving(null);
      void invalidate("secrets", "readers");
    },
  });

  return (
    <>
      <SettingsSection title="Secret files">
        <p className="text-xs text-on-surface-muted">
          <AppLink
            href={SECRET_FILES_DOCS}
            target="_blank"
            className="inline-flex items-center gap-1 text-on-surface-secondary hover:underline"
          >
            Secret files in the docs
            <Icon name="externalLink" size={11} />
          </AppLink>
        </p>
        <QueryView query={readers}>
          {({ readers: listed, administrators }) => (
            <>
              {repository.archived ? null : (
                <AddReader
                  existing={[
                    ...listed.map((item) => item.user.id),
                    ...administrators.map((item) => item.id),
                  ]}
                />
              )}
              <Panel>
                <PanelHeader>
                  <h3 className="font-medium text-on-surface-secondary">Readers</h3>
                </PanelHeader>
                {listed.length === 0 ? (
                  <EmptyState>No readers besides the administrators</EmptyState>
                ) : (
                  <Table caption="Secret readers">
                    <thead>
                      <tr>
                        <Th>Person</Th>
                        <Th>Added</Th>
                        <Th>
                          <span className="sr-only">Actions</span>
                        </Th>
                      </tr>
                    </thead>
                    <tbody>
                      {listed.map((item) => (
                        <Tr key={item.user.id}>
                          <Td>
                            <Person user={item.user} />
                          </Td>
                          <Td className="text-on-surface-muted">
                            <RelativeTime iso={item.addedAt} />
                            {item.addedBy?.username ? ` by ${item.addedBy.username}` : ""}
                          </Td>
                          <Td className="w-px text-right">
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`Remove ${item.user.username ?? "reader"}`}
                              onClick={() => setRemoving(item)}
                            >
                              Remove
                            </Button>
                          </Td>
                        </Tr>
                      ))}
                    </tbody>
                  </Table>
                )}
              </Panel>
              <Panel>
                <PanelHeader>
                  <h3 className="font-medium text-on-surface-secondary">Administrators</h3>
                  <span>Always read</span>
                </PanelHeader>
                {administrators.length === 0 ? (
                  <EmptyState>No administrators</EmptyState>
                ) : (
                  <Table caption="Administrators, who always read the secret files">
                    <thead>
                      <tr>
                        <Th>Person</Th>
                        <Th>Access</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {administrators.map((user) => (
                        <Tr key={user.id}>
                          <Td>
                            <Person user={user} />
                          </Td>
                          <Td>
                            <Badge tone="outline">Admin</Badge>
                          </Td>
                        </Tr>
                      ))}
                    </tbody>
                  </Table>
                )}
              </Panel>
            </>
          )}
        </QueryView>
        <ConfirmDialog
          open={removing !== null}
          onClose={() => setRemoving(null)}
          title="Remove secret reader"
          confirmLabel="Remove"
          busy={remove.isPending}
          onConfirm={() => removing && remove.mutate(removing.user.username ?? "")}
        >
          <p>
            <span className="font-medium">{removing?.user.username}</span> can no longer read the
            secret files. What their checkout already has stays there.
          </p>
          <InlineError error={remove.error} />
        </ConfirmDialog>
      </SettingsSection>
      <CiLends />
    </>
  );
}
