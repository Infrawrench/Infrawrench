/**
 * Something shown only when asked for (a secret file's plaintext), held by
 * the component that asked and nowhere else: not in the query cache, not in
 * the address. It goes when the component does, or when what it is about
 * changes.
 */
import { useCallback, useEffect, useRef, useState } from "react";

export type Reveal<T> =
  | { readonly state: "hidden" }
  | { readonly state: "busy" }
  | { readonly state: "shown"; readonly value: T }
  | { readonly state: "failed"; readonly error: unknown };

/**
 * One reveal at a time, held by the component. A request still out when the
 * view changes or goes is dropped on arrival.
 */
export function useReveal<T>(load: () => Promise<T>, identity: string) {
  const [reveal, setReveal] = useState<Reveal<T>>({ state: "hidden" });
  const current = useRef(identity);
  useEffect(() => {
    current.current = identity;
    setReveal({ state: "hidden" });
    return () => {
      current.current = "";
    };
  }, [identity]);
  const show = useCallback(() => {
    const asked = identity;
    setReveal({ state: "busy" });
    load().then(
      (value) => {
        if (current.current === asked) setReveal({ state: "shown", value });
      },
      (error: unknown) => {
        if (current.current === asked) setReveal({ state: "failed", error });
      },
    );
  }, [load, identity]);
  const hide = useCallback(() => setReveal({ state: "hidden" }), []);
  return { reveal, show, hide };
}
