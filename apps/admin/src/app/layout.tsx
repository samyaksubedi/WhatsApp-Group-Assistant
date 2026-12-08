import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = { title: "WhatsApp Assistant", robots: { index: false } };
export default function Root({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
