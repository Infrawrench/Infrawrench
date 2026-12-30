export const campaign = {
  origin: "https://newyears2026.infrawrench.com",
  closes: Date.parse("2027-01-07T00:00:00Z"),
  draw: Date.parse("2027-01-07T16:00:00Z"),
  erase: Date.parse("2027-04-07T00:00:00Z"),
  targetMs: 30 * 60_000,
  rules: "ny26-v1",
} as const;

export const products = {
  infrawrench: "https://app.infrawrench.com",
  ombud: "https://ombud.io",
} as const;

export type WebProduct = keyof typeof products;
export type Product = WebProduct | "desktop";
export const prefix = "/_iw/newyears2026/";
export const isProduct = (value: unknown): value is WebProduct =>
  value === "infrawrench" || value === "ombud";

export function phase(now: number) {
  if (now >= campaign.closes) return "closed";
  return "open";
}

export type Status = {
  now: number;
  phase: ReturnType<typeof phase>;
  started: boolean;
  signedIn: boolean;
  email: string;
  entered: boolean;
  receipt: string;
  activeMs: number;
  infrawrenchMs: number;
  desktopMs: number;
  ombudMs: number;
  linked: Product[];
};
