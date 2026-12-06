/**
 * Settings > Usernames, for the site's operators (`canReserveUsernames`): the
 * usernames kept back, each given to a person or released, and the ones
 * given so far. A reserved username reads as taken to everyone else; giving
 * it makes it the person's username at once, at no charge.
 */
import { useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  NAME_MAX_LENGTH,
  SITE_ORIGIN,
  USERNAME_RESERVATION_NOTE_MAX_LENGTH,
  nameProblemMessage,
  namespaceSlugProblem,
  type GivenUsername,
  type UsernamePerson,
  type UsernameReservation,
} from "@infrawrench/git-contract";
import { ApiError, api } from "../../api/client";
import { invalidate, queries } from "../../api/queries";
import { AppLink } from "../../components/AppLink";
import { Button } from "../../components/Button";
import { ConfirmDialog, Dialog } from "../../components/controls";
import { Field, Input, SearchInput } from "../../components/forms";
import { Icon } from "../../components/icons";
import { Panel, Table, Td, Th, Tr } from "../../components/Panel";
import { Avatar, RelativeTime } from "../../components/people";
import { SettingsSection } from "../../components/SideNav";
import { EmptyState, InlineError, Loading, QueryView } from "../../components/states";
import { useDebounced } from "../../lib/name-availability";
import { paths } from "../../lib/paths";
import { useSession } from "../../lib/session";

const SITE_HOST = SITE_ORIGIN.replace(/^https?:\/\//, "");

/** The codes that are about the name typed, which the field shows under itself. */
const NAME_CODES = new Set(["username_taken", "username_invalid", "username_reserved"]);

/** A person by their email, which everyone with an account has, and their username when they have one. */
function Person({ person }: { person: UsernamePerson | null }) {
  if (person === null) return <span className="text-on-surface-faint">Account deleted</span>;
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <Avatar name={person.displayName ?? person.email} src={person.avatarUrl} size={16} />
      <span className="min-w-0">
        <span className="block truncate text-on-surface">{person.email}</span>
        {person.username !== null ? (
          <AppLink
            href={paths.namespace(person.username)}
            className="block truncate text-on-surface-muted hover:underline"
          >
            {person.username}
          </AppLink>
        ) : null}
      </span>
    </span>
  );
}

function ReserveForm() {
  const [username, setUsername] = useState("");
  const [note, setNote] = useState("");
  const problem = username === "" ? null : namespaceSlugProblem(username);
  const settled = useDebounced(username, 300);
  // The one list of names, for people and organisations: a reserved one is on it as taken.
  const availability = useQuery({
    ...queries.session.usernameAvailability({ query: { username: settled } }),
    enabled: settled !== "" && namespaceSlugProblem(settled) === null,
    staleTime: 10_000,
  });
  const checked = availability.data?.username === username ? availability.data : undefined;

  const reserve = useMutation({
    mutationFn: () => api.usernames.reserve({ payload: { username, note } }),
    onSuccess: () => {
      setUsername("");
      setNote("");
      return Promise.all([invalidate("usernames"), invalidate("session", "usernameAvailability")]);
    },
  });

  const refused =
    reserve.error instanceof ApiError && NAME_CODES.has(reserve.error.code ?? "")
      ? reserve.error
      : null;
  const error =
    problem !== null
      ? nameProblemMessage(problem, NAME_MAX_LENGTH)
      : refused !== null
        ? refused.message
        : checked?.available === false
          ? "That username is taken"
          : null;
  const available =
    username !== "" && problem === null && refused === null && checked?.available === true;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    // A name still being checked is the server's to refuse.
    if (username !== "" && problem === null && checked?.available !== false) reserve.mutate();
  };

  return (
    <form onSubmit={submit} noValidate className="space-y-2">
      <div className="flex flex-wrap items-start gap-2">
        <div className="w-full max-w-56">
          <Field
            label="Username"
            error={error}
            hint={
              available ? (
                <span role="status" className="inline-flex items-center gap-1 text-success">
                  <Icon name="check" size={12} />
                  Available
                </span>
              ) : (
                `${SITE_HOST}/${username === "" ? "username" : username}`
              )
            }
          >
            {(control) => (
              <Input
                {...control}
                required
                autoComplete="off"
                spellCheck={false}
                maxLength={NAME_MAX_LENGTH}
                value={username}
                onChange={(event) => {
                  setUsername(event.target.value);
                  if (reserve.error) reserve.reset();
                }}
              />
            )}
          </Field>
        </div>
        <div className="w-full max-w-72">
          <Field label="Kept for" optional>
            {(control) => (
              <Input
                {...control}
                autoComplete="off"
                maxLength={USERNAME_RESERVATION_NOTE_MAX_LENGTH}
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            )}
          </Field>
        </div>
        {/* Level with the inputs, under the height of their labels. */}
        <div className="pt-5">
          <Button
            type="submit"
            variant="primary"
            busy={reserve.isPending}
            disabled={username === "" || problem !== null || checked?.available === false}
          >
            Reserve
          </Button>
        </div>
      </div>
      {refused === null ? <InlineError error={reserve.error} /> : null}
    </form>
  );
}

/** Find the person, then give them the name: said in full before it is done. */
function GiveDialog({
  reservation,
  onClose,
}: {
  reservation: UsernameReservation;
  onClose: () => void;
}) {
  const [words, setWords] = useState("");
  const [person, setPerson] = useState<UsernamePerson | null>(null);
  const asked = useDebounced(words.trim(), 200);
  const search = useQuery({
    ...queries.usernames.searchPeople({ query: { q: asked } }),
    enabled: asked !== "",
    placeholderData: (previous) => previous,
  });
  const found = asked === "" ? [] : (search.data?.people ?? []);
  const give = useMutation({
    mutationFn: (userId: string) =>
      api.usernames.give({ params: { id: reservation.id }, payload: { userId } }),
    onSuccess: async () => {
      // The admin may have given it to themselves: the session names them by it.
      await Promise.all([invalidate("usernames"), invalidate("session"), invalidate("namespaces")]);
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Give ${reservation.username}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            busy={give.isPending}
            disabled={person === null}
            onClick={() => (person === null ? undefined : give.mutate(person.id))}
          >
            Give username
          </Button>
        </>
      }
    >
      {/* In the dialog itself, not a popover under a button: a modal clips what hangs out of it. */}
      <SearchInput
        label="Find a person"
        placeholder="Email or username"
        autoFocus
        autoComplete="off"
        spellCheck={false}
        value={words}
        onChange={(event) => {
          setWords(event.target.value);
          setPerson(null);
          if (give.error) give.reset();
        }}
      />
      {words.trim() === "" ? null : found.length === 0 ? (
        <p className="text-on-surface-muted">
          {search.isFetching || asked !== words.trim() ? "Searching" : "Nobody found"}
        </p>
      ) : (
        <ul aria-label="People" className="max-h-56 space-y-1 overflow-y-auto">
          {found.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                aria-pressed={person?.id === item.id}
                onClick={() => {
                  setPerson(item);
                  if (give.error) give.reset();
                }}
                className={`flex w-full items-center gap-2 rounded border px-2 py-1.5 text-left ${
                  person?.id === item.id
                    ? "border-border-strong bg-surface-sunken"
                    : "border-transparent hover:bg-surface-sunken"
                }`}
              >
                <Avatar name={item.displayName ?? item.email} src={item.avatarUrl} size={16} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-on-surface">{item.email}</span>
                  <span className="block truncate text-on-surface-muted">
                    {item.username ?? "No username"}
                  </span>
                </span>
                {person?.id === item.id ? <Icon name="check" size={12} /> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
      {person === null ? null : person.username === null ? (
        <p className="text-on-surface-secondary">
          {reservation.username} becomes their username. They are not charged.
        </p>
      ) : (
        <p className="text-on-surface-secondary">
          Their username changes from {person.username} to {reservation.username}, and links to{" "}
          {SITE_HOST}/{person.username} stop working. They are not charged.
        </p>
      )}
      <InlineError error={give.error} />
    </Dialog>
  );
}

function Reserved({ reservations }: { reservations: ReadonlyArray<UsernameReservation> }) {
  const [giving, setGiving] = useState<UsernameReservation | null>(null);
  const [releasing, setReleasing] = useState<UsernameReservation | null>(null);
  const release = useMutation({
    mutationFn: (id: string) => api.usernames.release({ params: { id } }),
    onSuccess: () => {
      setReleasing(null);
      return Promise.all([invalidate("usernames"), invalidate("session", "usernameAvailability")]);
    },
  });
  return (
    <>
      <Panel>
        {reservations.length === 0 ? (
          <EmptyState>No reserved usernames</EmptyState>
        ) : (
          <Table caption="Reserved usernames">
            <thead>
              <tr>
                <Th>Username</Th>
                <Th>Kept for</Th>
                <Th>Reserved</Th>
                <Th>
                  <span className="sr-only">Actions</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {reservations.map((reservation) => (
                <Tr key={reservation.id}>
                  <Td className="font-medium text-on-surface">{reservation.username}</Td>
                  <Td className="text-on-surface-secondary">{reservation.note ?? ""}</Td>
                  <Td className="text-on-surface-muted">
                    <RelativeTime iso={reservation.createdAt} />
                    {reservation.reservedBy !== null ? ` by ${reservation.reservedBy.email}` : null}
                  </Td>
                  <Td>
                    <div className="flex justify-end gap-2">
                      <Button size="sm" onClick={() => setGiving(reservation)}>
                        <Icon name="user" size={12} />
                        Give to a person
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Release ${reservation.username}`}
                        onClick={() => {
                          release.reset();
                          setReleasing(reservation);
                        }}
                      >
                        Release
                      </Button>
                    </div>
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Panel>
      {giving !== null ? (
        <GiveDialog key={giving.id} reservation={giving} onClose={() => setGiving(null)} />
      ) : null}
      <ConfirmDialog
        open={releasing !== null}
        onClose={() => setReleasing(null)}
        onConfirm={() => (releasing === null ? undefined : release.mutate(releasing.id))}
        title={`Release ${releasing?.username ?? ""}`}
        confirmLabel="Release"
        busy={release.isPending}
      >
        <p>Anyone can claim {releasing?.username} once it is released.</p>
        <InlineError error={release.error} />
      </ConfirmDialog>
    </>
  );
}

function Given({ given }: { given: ReadonlyArray<GivenUsername> }) {
  return (
    <Panel>
      {given.length === 0 ? (
        <EmptyState>No usernames given yet</EmptyState>
      ) : (
        <Table caption="Given usernames">
          <thead>
            <tr>
              <Th>Username</Th>
              <Th>Person</Th>
              <Th>Given</Th>
            </tr>
          </thead>
          <tbody>
            {given.map((item) => (
              <Tr key={item.id}>
                <Td className="font-medium text-on-surface">{item.username}</Td>
                <Td>
                  <Person person={item.givenTo} />
                </Td>
                <Td className="text-on-surface-muted">
                  <RelativeTime iso={item.givenAt} />
                  {item.givenBy !== null ? ` by ${item.givenBy.email}` : null}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
    </Panel>
  );
}

export function UsernamesPage() {
  const session = useSession();
  const allowed = session.data?.canReserveUsernames === true;
  const list = useQuery({ ...queries.usernames.list(), enabled: allowed });
  if (session.data === undefined) return <Loading shape="rows" count={3} />;
  // Not one of the site's operators: there is nothing here, as for any address that is not a page.
  if (!allowed) return <EmptyState>Page not found</EmptyState>;
  return (
    <QueryView query={list}>
      {({ reservations, given }) => (
        <>
          <SettingsSection title="Reserved usernames">
            <ReserveForm />
            <Reserved reservations={reservations} />
          </SettingsSection>
          <SettingsSection title="Given">
            <Given given={given} />
          </SettingsSection>
        </>
      )}
    </QueryView>
  );
}
