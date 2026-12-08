import type { NextConfig } from "next";

const api = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4100";
if (process.env.VERCEL && !process.env.NEXT_PUBLIC_API_URL) throw new Error("Set NEXT_PUBLIC_API_URL in Vercel, e.g. https://api-wa.samyaklabs.com");
const dev = process.env.NODE_ENV === "development";

const csp = ["default-src 'self'", `connect-src 'self' ${new URL(api).origin}${dev ? " ws:" : ""}`, `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`, "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'"].join("; ");

const config: NextConfig = {
  poweredByHeader: false,
  headers: async () => [{ source: "/:path*", headers: [
    { key: "Content-Security-Policy", value: csp },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Referrer-Policy", value: "no-referrer" },
    { key: "X-Robots-Tag", value: "noindex" },
    ...(dev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=31536000" }]),
  ] }],
};
export default config;
