"use client";
import "@/components/article.css";
export default function Failed() {
  return <div className="article-page"><main className="article-wrap article-state"><h1>The summary didn&apos;t load</h1><p>The server isn&apos;t answering. Your link is fine, so try again in a minute.</p><button onClick={() => location.reload()}>Try again</button></main></div>;
}
