/**
 * What someone types to name the thread another one waits on, as the API
 * takes it (`ThreadBlockCreate`): `#12` or `12` here, `owner/name#12`
 * elsewhere, the address of an issue or a branch page (this site's, with or
 * without its origin), or a branch of this repository by its name, which is
 * how a branch page is named since its number is never shown.
 */
export interface BlockerInput {
  readonly repository?: string;
  readonly number?: number;
  readonly branch?: string;
}

const NUMBER = /^#?(\d{1,9})$/;
const ELSEWHERE = /^([\w.-]+)\/([\w.-]+)#(\d{1,9})$/;
const ADDRESS = /^\/([\w.-]+)\/([\w.-]+)\/(issues|branches)\/(.+)$/;

/** The thread a text names, or null when it names none. */
export const parseBlockerInput = (text: string): BlockerInput | null => {
  let value = text.trim();
  if (value === "") return null;
  const number = NUMBER.exec(value);
  if (number) return { number: Number(number[1]) };
  const elsewhere = ELSEWHERE.exec(value);
  if (elsewhere) {
    return { repository: `${elsewhere[1]}/${elsewhere[2]}`, number: Number(elsewhere[3]) };
  }
  // An address: the path is what names it, whichever host it was copied from.
  if (/^https?:\/\//i.test(value)) {
    try {
      value = new URL(value).pathname;
    } catch {
      return null;
    }
  }
  if (value.startsWith("/")) {
    const address = ADDRESS.exec(value.replace(/[?#].*$/, "").replace(/\/+$/, ""));
    if (!address) return null;
    const [, owner, name, kind, rest] = address;
    const repository = `${owner}/${name}`;
    if (kind === "issues") {
      const issue = /^(\d{1,9})$/.exec(rest!);
      return issue ? { repository, number: Number(issue[1]) } : null;
    }
    let branch: string;
    try {
      branch = rest!.split("/").map(decodeURIComponent).join("/");
    } catch {
      return null;
    }
    return { repository, branch };
  }
  // Anything else with no space in it is a branch of this repository.
  return /\s/.test(value) ? null : { branch: value };
};
