// This module is loaded only when the participant has explicitly linked this
// product. It is independent of analytics consent. No input value, page name,
// key, pointer position or scroll position is sent to the giveaway.
const end = Date.parse("2027-01-07T00:00:00Z");
const target = 30 * 60_000;
const base = "/_iw/newyears2026/";
const site = "https://newyears2026.infrawrench.com/";
const marker = "__Host-ny26-active";

export function startGiveaway() {
  if (window.top !== window || document.getElementById("iw-ny26")) return;
  if (!document.body) {
    document.addEventListener("DOMContentLoaded", startGiveaway, { once: true });
    return;
  }
  const abort = new AbortController();
  const node = document.createElement("aside");
  node.id = "iw-ny26";
  node.setAttribute("aria-label", "New Year’s giveaway");
  node.setAttribute("data-ph-no-capture", "");
  node.className = "ph-no-capture";
  node.style.cssText =
    "position:fixed;bottom:16px;right:16px;z-index:1000;display:flex;align-items:center;gap:8px;padding:5px 6px 5px 14px;color:white;background:#18162b;border:1px solid #ffffff45;border-radius:24px;box-shadow:0 4px 28px #0003;font:600 13px/1.2 system-ui,sans-serif;max-width:calc(100vw - 32px);box-sizing:border-box";
  const link = document.createElement("a");
  link.href = site + "#entry";
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.style.cssText = "color:#e4ff92;text-decoration:none;white-space:normal;text-align:left";
  link.textContent = "✳ Giveaway · use this tab to start ↗";
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "×";
  close.style.cssText =
    "cursor:pointer;font:18px/28px system-ui;width:30px;border-radius:50%;background:#ffffff10;color:white;border:0;padding:0";
  close.title = "Stop counting activity on this site";
  close.setAttribute("aria-label", close.title);
  node.appendChild(link);
  node.appendChild(close);
  document.body.appendChild(node);

  let pending = false;
  let finished = false;
  let lastSignal = -Infinity;
  let lastSent = -Infinity;
  let resume = true;
  const signal = abort.signal;
  const clock = (ms: number) =>
    Math.floor(ms / 60000) + ":" + String(Math.floor(ms / 1000) % 60).padStart(2, "0");
  function stop() {
    abort.abort();
    clearInterval(timer);
    node.remove();
    document.cookie = marker + "=; Max-Age=0; Path=/; Secure; SameSite=Lax";
  }

  async function tick() {
    const now = Date.now();
    if (now >= end) return stop();
    if (
      document.visibilityState !== "visible" ||
      !document.hasFocus() ||
      now - lastSignal >= 30_000
    ) {
      resume = true;
      return;
    }
    if (finished || pending || signal.aborted || now - lastSent < 10_000) return;
    pending = true;
    lastSent = now;
    const begin = resume;
    resume = false;
    try {
      const response = await fetch(base + "pulse", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resume: begin }),
        signal,
      });
      if (response.status === 409) {
        link.textContent = "Giveaway · check the linked account ↗";
        finished = true;
        return;
      }
      if (!response.ok) throw new Error();
      const result = (await response.json()) as { state: string; activeMs?: number };
      if (result.state === "off") return stop();
      if (result.state === "sign-in") {
        resume = true;
        link.textContent = "Giveaway · sign in to count time ↗";
      } else if (result.state === "ready" || Number(result.activeMs) >= target) {
        finished = true;
        link.textContent = "✳ 30 min complete · finish entry ↗";
      } else if (result.state === "active" && typeof result.activeMs === "number") {
        link.textContent = "✳ Giveaway · " + clock(result.activeMs) + " / 30:00 ↗";
      } else throw new Error();
    } catch {
      if (!signal.aborted) link.textContent = "Giveaway · reconnecting…";
      resume = true;
    } finally {
      pending = false;
    }
  }
  function active(event: Event) {
    if (!event.isTrusted || document.visibilityState !== "visible" || !document.hasFocus()) return;
    const now = Date.now();
    if (now - lastSignal > 30_000) resume = true;
    lastSignal = now;
    if (now - lastSent >= 10_000) void tick();
  }
  function pause() {
    resume = true;
    lastSignal = -Infinity;
  }
  const timer = window.setInterval(() => void tick(), 1000);
  for (const name of [
    "pointerdown",
    "pointermove",
    "keydown",
    "wheel",
    "touchstart",
    "touchmove",
  ]) {
    document.addEventListener(name, active, { capture: true, passive: true, signal });
  }
  window.addEventListener("blur", pause, { signal });
  document.addEventListener("visibilitychange", pause, { signal });
  close.addEventListener(
    "click",
    () => {
      stop();
      void fetch(base + "stop", {
        method: "POST",
        credentials: "same-origin",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        keepalive: true,
      }).catch(() => {});
    },
    { signal },
  );
}
