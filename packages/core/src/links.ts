import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { cleanText } from "./text.ts";

// The server fetches URLs that strangers post, so anything that isn't the public internet is refused.
const blockedV4 = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) blockedV4.addSubnet(net, bits, "ipv4");
// For IPv6, allow only global unicast (2000::/3), minus ranges that embed or tunnel IPv4.
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const tunnelV6 = new BlockList();
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16]] as const) tunnelV6.addSubnet(net, bits, "ipv6");

export function isPublicIp(ip: string): boolean {
  if (isIP(ip) === 4) return !blockedV4.check(ip, "ipv4");
  if (isIP(ip) === 6) return globalV6.check(ip, "ipv6") && !tunnelV6.check(ip, "ipv6");
  return false;
}

// Checked while connecting, on the address actually used, so DNS can't change the answer in between.
const guardedLookup: LookupFunction = (hostname, options, cb) => {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return cb(err, "", 0);
    if (!addresses.length || !addresses.every((a) => isPublicIp(a.address))) return cb(new Error("Blocked address"), "", 0);
    if (options.all) return (cb as unknown as (e: null, a: LookupAddress[]) => void)(null, addresses);
    cb(null, addresses[0]!.address, addresses[0]!.family);
  });
};

export type Fetched = { status: number; type: string; body: string };

export async function safeFetch(url: string, accept = "text/html,application/xhtml+xml"): Promise<Fetched> {
  const maxBytes = 2_000_000;
  const signal = AbortSignal.timeout(12_000);
  let current = new URL(url);
  for (let hop = 0; hop < 5; hop++) {
    if (current.protocol !== "http:" && current.protocol !== "https:") throw new Error("Only http and https links");
    if (current.port && !["80", "443"].includes(current.port)) throw new Error("Blocked port");
    if (current.username || current.password) throw new Error("Links with a login are refused");
    const host = current.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && !isPublicIp(host)) throw new Error("Blocked address"); // the lookup is skipped for plain IPs
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      (current.protocol === "https:" ? https : http).get(current, {
        lookup: guardedLookup, signal, agent: false,
        headers: { "user-agent": "Mozilla/5.0 (compatible; LinkPreview/1.0)", accept, "accept-encoding": "identity" },
      }, resolve).on("error", reject);
    });
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400 && res.headers.location) {
      res.destroy();
      current = new URL(res.headers.location, current);
      continue;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of res as AsyncIterable<Buffer>) {
      size += chunk.length;
      chunks.push(chunk);
      if (size >= maxBytes) break;
    }
    return { status, type: res.headers["content-type"] ?? "", body: Buffer.concat(chunks).toString("utf8") };
  }
  throw new Error("Too many redirects");
}

export type LinkContent = { status: "ok" | "partial" | "failed"; title: string; text: string };

/** Reads a link. `partial` means only a title or preview was available, and must be labelled that way. */
export async function readLink(url: string, preview?: { title?: string; description?: string }, fetcher: typeof safeFetch = safeFetch): Promise<LinkContent> {
  const host = new URL(url).hostname.replace(/^(www|m|mobile)\./, "");
  const fallback = (): LinkContent => {
    const title = cleanText(preview?.title ?? "").slice(0, 200);
    const text = cleanText(preview?.description ?? "").slice(0, 500);
    return { status: title || text ? "partial" : "failed", title, text };
  };
  try {
    if (host === "youtube.com" || host === "youtu.be") {
      // YouTube blocks transcript downloads from servers, so only the title is read.
      const r = await fetcher(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, "application/json");
      if (r.status !== 200) return fallback();
      const j = JSON.parse(r.body) as { title?: string; author_name?: string };
      return { status: "partial", title: cleanText(j.title ?? "").slice(0, 200), text: j.author_name ? `YouTube video by ${cleanText(j.author_name).slice(0, 80)}` : "YouTube video" };
    }
    const tweet = /^(?:x|twitter)\.com$/.test(host) ? /^\/(\w+)\/status\/(\d+)/.exec(new URL(url).pathname) : null;
    if (tweet) {
      const r = await fetcher(`https://api.fxtwitter.com/${tweet[1]}/status/${tweet[2]}`, "application/json");
      const t = (JSON.parse(r.body) as { tweet?: { text?: string; author?: { name?: string } } }).tweet;
      return t?.text ? { status: "ok", title: `Post by ${cleanText(t.author?.name ?? tweet[1]!).slice(0, 80)}`, text: cleanText(t.text).slice(0, 4000) } : fallback();
    }
    if (/(^|\.)(linkedin|instagram|facebook)\.com$|^lnkd\.in$/.test(host)) return fallback(); // login walls
    const r = await fetcher(url);
    if (r.status !== 200 || !/html/i.test(r.type)) return fallback();
    const { document } = parseHTML(r.body);
    const meta = (q: string) => document.querySelector(q)?.getAttribute("content") ?? "";
    const title = cleanText(meta("meta[property='og:title']") || document.title || preview?.title || "").trim().slice(0, 200);
    const description = cleanText(meta("meta[name='description']") || meta("meta[property='og:description']") || preview?.description || "").slice(0, 500);
    const article = new Readability(document as unknown as ConstructorParameters<typeof Readability>[0]).parse();
    const text = cleanText(article?.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text.length > 300) return { status: "ok", title, text: text.slice(0, 15_000) };
    return title || description ? { status: "partial", title, text: description } : fallback();
  } catch {
    return fallback();
  }
}
