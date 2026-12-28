import type { CallWatchStatus } from "../../plugins/callPlugin";
import type { PushHealth } from "../../plugins/chatPushPlugin";
import type { NativeSocketState } from "../../plugins/chatSocketPlugin";
import type { BusEvent } from "./chatBus";
import type { BusDiagnosticsRow } from "./chatService";

/** What the copied diagnostic of the buses is made of; a part that could not be read is null. */
export interface BusReportInput {
  now: number;
  /** Whether the app is in the foreground; null when unknown. */
  appActive: boolean | null;
  rows: BusDiagnosticsRow[];
  sockets: NativeSocketState | null;
  push: PushHealth | null;
  /** The native call watch; left out of the text when absent. */
  watch?: CallWatchStatus | null;
}

/** A duration in whole seconds under two minutes, minutes under two hours, hours beyond. */
export function durationParts(ms: number): { n: number; unit: "s" | "min" | "h" } {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 120) return { n: s, unit: "s" };
  if (s < 7200) return { n: Math.round(s / 60), unit: "min" };
  return { n: Math.round(s / 3600), unit: "h" };
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Scheme then authority of a url, unless the authority is already a placeholder. */
const URL_AUTHORITY = /\b([a-z][a-z0-9+.-]*:\/\/)(?!server-\d+(?:[/:?#\s"']|$))[^/\s?#"']+/gi;
const IPV6 = /\[?(?<![\w.:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![\w:])\]?/gi;
/** An IPv6 candidate counts when it has a hex letter, a "::" or all eight groups; "10:20:30" stays. */
const isIpv6 = (m: string): boolean => /[a-f]/i.test(m) || m.includes("::") || (m.match(/:/g)?.length ?? 0) === 7;
/** An email address outside a url (not right after a "/"): its local part names a person too. */
const EMAIL = /(?<![\w.+/-])[\w.+-]+@(?:[a-z0-9-]+\.)*[a-z0-9-]+\b/gi;
const IPV4 = /\b\d{1,3}(?:\.\d{1,3}){3}\b/g;
const HOST_NAME = /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\b/gi;

/**
 * A function that takes every server address out of a text: each config
 * id of `accounts` becomes "account N" (its url, login and database go
 * with it), any other email address "<email>", each host of `urls`
 * "server-N" (with or without its port), then any other url authority,
 * IPv6 or IPv4 literal and dotted host name "<host>" or "<ip>". Numbers
 * follow the order of first appearance; the literals are replaced longest
 * first, so an id or a host that begins with another one (databases "db"
 * and "db_test" on one server and login) keeps its own number.
 */
export function serverMasker(urls: string[], accounts: string[] = []): (text: string) => string {
  const longestFirst = (pairs: [string, string][], flags: string): [RegExp, string][] =>
    [...pairs].sort((a, b) => b[0].length - a[0].length).map(([literal, placeholder]) => [new RegExp(escape(literal), flags), placeholder]);
  const accountPairs = longestFirst(accounts.map((id, i) => [id, `account ${i + 1}`]), "g");
  const hostPairs: [string, string][] = [];
  const hosts: string[] = [];
  for (const url of urls) {
    try {
      const { host, hostname } = new URL(url);
      if (hostname && !hosts.includes(hostname)) hosts.push(hostname);
      if (host !== hostname && host) hostPairs.push([host, `server-${hosts.indexOf(hostname) + 1}${host.slice(hostname.length)}`]);
    } catch {
      // Not a url: the generic patterns below still apply
    }
  }
  hosts.forEach((hostname, i) => hostPairs.push([hostname, `server-${i + 1}`]));
  const serverPairs = longestFirst(hostPairs, "gi");
  return (text: string): string => {
    let out = text;
    for (const [re, placeholder] of accountPairs) out = out.replace(re, placeholder);
    out = out.replace(EMAIL, "<email>");
    for (const [re, placeholder] of serverPairs) out = out.replace(re, placeholder);
    return out
      .replace(URL_AUTHORITY, "$1<host>")
      .replace(IPV6, (m) => (isIpv6(m) ? "<ip>" : m))
      .replace(IPV4, "<ip>")
      .replace(HOST_NAME, "<host>");
  };
}

/**
 * The text « Copier le diagnostic » puts on the clipboard: the app state,
 * one block per account (state, why kept, url, open since, last frame,
 * counters, last close, next attempt, stop reason, events newest first),
 * the native sockets, the native call watch when given, and the health of
 * the chat's push service. Times are
 * ages relative to `now`. Every value that may hold an address goes
 * through serverMasker; labels, which name the server, are left out. Plain
 * English, like a log line, whatever the app's language.
 */
export function busReportText(input: BusReportInput): string {
  const { now, rows, sockets, push } = input;
  const ids: string[] = [];
  const see = (id: string) => {
    if (!ids.includes(id)) ids.push(id);
  };
  rows.forEach((r) => see(r.configId));
  sockets?.routed.forEach(see);
  sockets?.native?.forEach((s) => see(s.id));
  push?.accounts.forEach((a) => see(a.configId));
  push?.ntfys.forEach((n) => n.configIds.forEach(see));
  input.watch?.accounts.forEach((a) => see(a.configId));
  const urls = [...ids.map((id) => id.split("|")[0]), ...rows.map((r) => r.diag.url), ...(push?.ntfys.map((n) => n.url) ?? [])];
  const mask = serverMasker(urls, ids);
  const name = (id: string) => mask(id);
  const ago = (at: number | null) => {
    if (at === null || at <= 0) return "-";
    const { n, unit } = durationParts(now - at);
    return `${n} ${unit} ago`;
  };
  const event = (e: BusEvent) => `    ${ago(e.at)} ${e.kind}${e.detail ? " " + mask(e.detail) : ""}`;

  const lines = ["Realtime buses", `app: ${input.appActive === null ? "unknown" : input.appActive ? "foreground" : "background"}`];
  for (const r of rows) {
    const d = r.diag;
    lines.push(`${name(r.configId)}: ${d.state}, kept ${r.kept ?? "no"}`);
    lines.push(`  url: ${d.url ? mask(d.url) : "-"}`);
    lines.push(`  open since: ${ago(d.openedAt)}`);
    lines.push(`  last frame: ${d.lastFrameAt === null ? "-" : `${ago(d.lastFrameAt)}, id ${d.lastFrameId}`}`);
    lines.push(`  frames: ${d.frames}, reconnects: ${d.reconnects}`);
    lines.push(`  last close: ${d.lastClose ? `${d.lastClose.code} ${mask(d.lastClose.reason)}`.trim() + `, ${ago(d.lastClose.at)}` : "-"}`);
    lines.push(`  next attempt: ${d.nextAttemptAt === null ? "-" : `in ${durationParts(d.nextAttemptAt - now).n} ${durationParts(d.nextAttemptAt - now).unit}`}`);
    lines.push(`  stopped: ${d.stoppedReason ? mask(d.stoppedReason) : "-"}`);
    lines.push("  events (newest first):");
    if (!d.events.length) lines.push("    -");
    for (const e of [...d.events].reverse()) lines.push(event(e));
  }

  if (!sockets) lines.push("native sockets: unreadable");
  else {
    const plugin = sockets.native === null
      ? "unreadable"
      : sockets.native.map((s) => `${name(s.id)} ${s.open ? "open" : "opening"} queue ${s.queueSize}`).join(", ") || "none";
    lines.push(`native sockets: listeners ${sockets.listeners}; routed ${sockets.routed.map(name).join(", ") || "none"}; plugin ${plugin}`);
  }

  if (input.watch === null) lines.push("call watch: unreadable");
  else if (input.watch) {
    lines.push(`call watch: ${input.watch.handedOver ? "handed over" : "not handed over yet"}`);
    for (const a of input.watch.accounts) {
      lines.push(`  ${name(a.configId)}: ${a.state}, socket ${a.socket}, bus id ${a.floor}, ringing ${a.ringing}`);
    }
  }

  if (!push) lines.push("push: unreadable");
  else {
    lines.push(
      `push: level ${push.level} (effective ${push.effectiveLevel}, ${push.mode}), service ${push.serviceAlive ? "alive" : "stopped"}, `
      + `notifications ${push.notificationsAllowed ? "allowed" : "blocked"}, battery ${push.batteryExempt ? "exempt" : "optimised"}, `
      + `faults ${push.faults}, undecryptable ${push.undecryptable}`,
    );
    for (const n of push.ntfys) {
      lines.push(`  ntfy ${mask(n.url)}: ${n.state}${n.reason ? ` (${mask(n.reason)})` : ""}, last contact ${ago(n.lastContactAt)}`);
    }
    for (const a of push.accounts) {
      lines.push(`  ${name(a.configId)} via ${a.via}: ${a.state}${a.reason ? ` (${mask(a.reason)})` : ""}, last check ${ago(a.lastCheckAt)}`);
    }
  }
  return lines.join("\n") + "\n";
}
