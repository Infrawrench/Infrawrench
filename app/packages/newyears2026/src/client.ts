import {
  campaign,
  phase,
  products,
  prefix,
  isProduct,
  type Status,
  type WebProduct,
} from "./campaign";

const $ = <T extends HTMLElement = HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!;
const dialog = $<HTMLDialogElement>("#dialog");
const form = $<HTMLFormElement>("#form");
const accepted = $<HTMLInputElement>("#accepted");
const email = $<HTMLInputElement>("#email");
const feedback = $<HTMLTextAreaElement>("#feedback");

const submit = $<HTMLButtonElement>("#submit");
const intro = $("#action span");
const notice = $("#notice");
const clockIds = ["days", "hours", "minutes", "seconds"];
const routes = ["start", "activity", "free"] as const;
type Action = (typeof routes)[number];
const button = (key: Action) => $<HTMLButtonElement>(`[data-action="${key}"]`);

let status: Status | undefined;
let mode: Action = "free";
let serverTime = Date.now();
let baseline = performance.now();
let saving = false;
let version = 0;
const current = () => serverTime + performance.now() - baseline;
const minutes = (ms: number) => Math.floor(ms / 60000);
const clock = (ms: number) =>
  minutes(ms) + ":" + String(Math.floor(ms / 1000) % 60).padStart(2, "0");
const message = (e: unknown) => (e instanceof Error ? e.message : "Please try again.");

async function request<T>(endpoint: string, payload?: object): Promise<T> {
  const response = await fetch("/api/" + endpoint, {
    method: payload ? "POST" : "GET",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: payload ? JSON.stringify(payload) : null,
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Please try again.");
  return data as T;
}

function notify(text: string) {
  notice.textContent = text;
  notice.hidden = !text;
}

function tick() {
  const now = current();
  const next = phase(now);
  if (status && next !== status.phase) {
    status.phase = next;
    render();
    if (dialog.open) dialog.close();
    void refresh();
  }
  if (next === "closed") return;
  const left = Math.max(0, Math.ceil((campaign.closes - now) / 1000));
  [
    Math.floor(left / 86400),
    Math.floor(left / 3600) % 24,
    Math.floor(left / 60) % 60,
    left % 60,
  ].forEach((n, i) => {
    const el = $("#" + clockIds[i]);
    const str = String(n).padStart(2, "0");
    if (el.textContent !== str) el.textContent = str;
  });
}

function render() {
  const next = status?.phase ?? phase(current());
  const closed = next === "closed";
  const entered = !!status?.entered;
  const signedIn = !!status?.signedIn;
  const ready = (status?.activeMs ?? 0) >= campaign.targetMs;
  const started = !!status?.started;
  document.body.dataset.phase = next;
  $("#clock-title").textContent = closed ? "Entries are closed" : "Giveaway closes in";
  $("#digits").hidden = closed;
  $("#ended").hidden = !closed;
  intro.textContent = entered
    ? "View my entry"
    : closed
      ? "See draw details"
      : ready
        ? "Finish my entry"
        : started
          ? "View my progress"
          : "See how to enter";
  $("#action").setAttribute("href", closed && !entered ? "/rules" : "#entry");
  $("#receipt").hidden = !entered;
  $("#receipt-id").textContent = status?.receipt ?? "";
  $("#routes").hidden = entered || closed;
  $("#route-hint").textContent = entered
    ? "Your confirmation is saved in this browser."
    : closed
      ? "The draw is scheduled for January 7, 2027 at 16:00 UTC."
      : "Entries close at 23:59 UTC on January 6, 2027.";
  $("#disconnect").hidden = !signedIn;
  $("#login").hidden = signedIn;
  $("#challenge-title").textContent = ready
    ? "You’ve reached 30 minutes"
    : started
      ? "Your challenge"
      : signedIn
        ? "You’re signed in"
        : "Join the challenge";
  $("#challenge-copy").textContent = signedIn
    ? `Signed in as ${status!.email}`
    : "Sign in to save your progress across apps. You choose when to start counting time.";
  $("#meter").hidden = !signedIn || !started;
  button("start").hidden = !signedIn || started || ready;
  button("activity").hidden = !signedIn || !ready;
  button("free").hidden = closed || entered;
  $("#link-buttons").hidden = !started || ready || entered;
  $("#desktop-note").hidden = !started || ready || entered;
  if (status) {
    $<HTMLProgressElement>("#progress").value = status.activeMs;
    $("#time").textContent = clock(status.activeMs) + " / 30:00";
    $("#breakdown").textContent = ready
      ? "All done. Submit your entry below."
      : status.activeMs || status.linked.length
        ? `Web ${clock(status.infrawrenchMs)} · Desktop ${clock(status.desktopMs)} · Ombud ${clock(status.ombudMs)}`
        : "Open an app below or join from Desktop v3.";
  }
}

async function signIn(returning = false) {
  if (saving) return;
  saving = true;
  const login = $<HTMLButtonElement>("#login");
  login.disabled = true;
  $("#login span").textContent = "Signing in…";
  notify("");
  try {
    // Same-site fetch to the *app* host so its WorkOS cookie stays there.
    const response = await fetch(products.infrawrench + prefix + "session", {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      redirect: "error",
      body: "",
      headers: { "Content-Type": "text/plain" },
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 401) {
      if (returning)
        throw new Error("We couldn’t verify your WorkOS sign-in. Please sign in again.");
      sessionStorage.setItem("ny26-signing-in", "yes");
      location.assign(
        products.infrawrench +
          "/api/auth/sign-in?return_to=" +
          encodeURIComponent(prefix + "return"),
      );
      return;
    }
    if (!response.ok) throw new Error();
    const { proof } = await response.json();
    update(await request<Status>("sign-in", { proof }));
    $("#entry").scrollIntoView({ block: "center" });
  } catch (e) {
    notify(
      returning && e instanceof Error && e.message.startsWith("We couldn’t")
        ? e.message
        : "WorkOS sign-in is unavailable. Please try again.",
    );
  } finally {
    login.disabled = false;
    $("#login span").textContent = "Sign in with WorkOS";
    saving = false;
  }
}
function update(next: Status) {
  status = next;
  serverTime = next.now;
  baseline = performance.now();
  version++;
  render();
  tick();
}
async function refresh() {
  if (saving || document.hidden) return;
  const before = version;
  try {
    const next = await request<Status>("status");
    if (before === version && !saving) {
      update(next);
      if (notice.textContent?.startsWith("We couldn’t refresh")) notify("");
    }
  } catch {
    if (status?.started || phase(current()) === "open")
      notify("We couldn’t refresh your entry. Check your connection and reload.");
  }
}

function openForm(chosen: Action) {
  if (status?.entered || phase(current()) === "closed" || saving) return;
  mode = chosen;
  const start = mode === "start";
  $("#form-title").textContent = start
    ? "Start the challenge"
    : chosen === "activity"
      ? "Finish your entry"
      : "Enter for free";
  $("#form-help").textContent = start
    ? "Link a web app here, or join from Desktop v3. We’ll count active time only while you’re signed in."
    : "One entry per person. We’ll use your email to contact you if you win.";
  $("#email-field").hidden = start;
  $("#feedback-field").hidden = start;
  email.required = !start;
  email.disabled = start;
  feedback.disabled = start;
  email.readOnly = !!status?.signedIn;
  email.value = status?.email ?? "";
  $("#length").textContent = feedback.value.length.toLocaleString("en-US") + " / 1,200";
  accepted.checked = false;
  $("#consent-extra").textContent = start
    ? " I agree to active time being counted in the apps I link."
    : "";
  $("#form-error").hidden = true;
  submit.disabled = false;
  submit.textContent = start ? "Continue to apps" : "Submit entry";
  dialog.showModal();
  dialog.scrollTop = 0;
}

async function openProduct(product: WebProduct) {
  if (saving || !status?.started) return;
  saving = true;
  try {
    const { code } = await request<{ code: string }>("connect", { product });
    // One-time code in a POST body, never in history, query strings or referrers.
    const link = document.createElement("form");
    link.action = products[product] + prefix + "link";
    link.method = "post";
    const secret = document.createElement("input");
    secret.type = "hidden";
    secret.name = "code";
    secret.value = code;
    link.append(secret);
    document.body.append(link);
    link.submit();
    link.remove();
  } catch (e) {
    notify(message(e));
  } finally {
    saving = false;
  }
}

for (const key of routes) button(key).addEventListener("click", () => openForm(key));
for (const el of document.querySelectorAll<HTMLButtonElement>("[data-product]")) {
  const product = el.dataset.product;
  if (isProduct(product)) el.addEventListener("click", () => void openProduct(product));
}
$("#close").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (e) => {
  if (e.target === dialog) dialog.close();
});
feedback.addEventListener("input", () => {
  $("#length").textContent = feedback.value.length.toLocaleString("en-US") + " / 1,200";
});
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (saving || phase(current()) !== "open") return;
  saving = true;
  submit.disabled = true;
  const old = submit.textContent;
  submit.textContent = "Saving…";
  const error = $("#form-error");
  error.hidden = true;
  try {
    const base = { accepted: accepted.checked, website: $<HTMLInputElement>("#website").value };
    const result =
      mode === "start"
        ? await request<Status>("start", base)
        : await request<Status>("enter", {
            ...base,
            route: mode,
            email: email.value,
            feedback: feedback.value,
          });
    update(result);
    dialog.close();
    form.reset();
    notify("");
    const target = result.entered ? $("#receipt") : $("#link-buttons");
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "center" });
  } catch (e) {
    error.textContent = message(e);
    error.hidden = false;
    if (!dialog.open) notify(message(e));
  } finally {
    saving = false;
    submit.disabled = false;
    submit.textContent = old;
  }
});
$("#disconnect").addEventListener("click", async () => {
  if (saving) return;
  saving = true;
  try {
    await request("disconnect", {});
    form.reset();
    version++;
    notify("This session is disconnected. Sign in with WorkOS to resume your progress.");
    status = undefined;
    render();
  } catch (e) {
    notify(message(e));
  } finally {
    saving = false;
  }
});
$("#login").addEventListener("click", () => void signIn());
window.addEventListener("pageshow", () => {
  if (location.hash === "#signed-in" && sessionStorage.getItem("ny26-signing-in") === "yes") {
    sessionStorage.removeItem("ny26-signing-in");
    history.replaceState(null, "", "#entry");
    $("#entry").scrollIntoView({ block: "center" });
    void signIn(true);
  } else void refresh();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void refresh();
});
setInterval(() => {
  if (status?.signedIn && !status.entered && status.phase === "open" && !dialog.open)
    void refresh();
}, 15_000);
setInterval(tick, 1000);
render();
tick();
