import type { Key } from "./i18n";

type T = (key: Key, vars?: Record<string, string | number>) => string;

export function timeAgo(iso: string, t: T, locale: string): string {
  if (!iso) return "";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return t("time.now");
  if (s < 3600) return t("time.min", { n: Math.floor(s / 60) });
  if (s < 86400) return t("time.hour", { n: Math.floor(s / 3600) });
  return new Date(iso).toLocaleDateString(locale);
}

export const money = (usd: number) => (usd ? `$${usd.toFixed(2)}` : "—");

export const agentColor = (i: number) => ["#8f7dff", "#3cc6b4", "#f0a35e", "#6aa8ff", "#e879a8"][i % 5]!;
