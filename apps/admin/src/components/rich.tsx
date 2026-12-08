import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** The text comes from a group chat, so a link always shows where it really goes. */
export function SafeLink({ href, children }: { href?: string | undefined; children?: React.ReactNode }) {
  const url = href && URL.canParse(href) ? new URL(href) : null;
  if (!url || !["http:", "https:"].includes(url.protocol)) return <>{children}</>;
  const bare = String(children).replace(/^https?:\/\//, "").startsWith(url.host);
  return <a href={url.href} target="_blank" rel="noopener noreferrer nofollow">{children}{!bare && <span className="host"> ({url.hostname.replace(/^www\./, "")})</span>}</a>;
}

/** Shows an answer whether it was written for WhatsApp (*bold*) or for a web page (Markdown). */
export function Rich({ text }: { text: string }) {
  const md = text.replace(/(^|[\s(>-])\*(?![\s*])([^*\n]+?)\*(?!\*)/gm, "$1**$2**").replace(/([^\n|])\n(?=[^\n|#-])/g, "$1  \n");
  return <div className="rich text-sm" dir="auto"><Markdown remarkPlugins={[remarkGfm]} disallowedElements={["img"]} components={{ a: ({ href, children }) => <SafeLink href={href}>{children}</SafeLink> }}>{md}</Markdown></div>;
}
