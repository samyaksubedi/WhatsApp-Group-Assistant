"use client";
import Link from "next/link";
import { AuthBox, Button, Field, Input, Note } from "@/components/ui";
import { api, useAction } from "@/lib/api";
export default function Forgot() {
  const { busy, note, run } = useAction();
  return <AuthBox title="Reset your password"><form className="space-y-4" onSubmit={(e) => {
    e.preventDefault();
    const email = new FormData(e.currentTarget).get("email");
    void run(() => api("/auth/forgot", "POST", { email }), "If that account exists, we sent a link. It works for 30 minutes.");
  }}>
    <Field label="Email"><Input name="email" type="email" autoComplete="username" required /></Field>
    <Note note={note} />
    <Button type="submit" kind="main" className="w-full" disabled={busy}>Send the link</Button>
    <Link href="/login" className="block text-center text-sm text-soft hover:underline">Back to log in</Link>
  </form></AuthBox>;
}
