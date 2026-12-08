"use client";
import { useRouter } from "next/navigation";
import { AuthBox, Button, Field, Input, Note } from "@/components/ui";
import { api, useAction } from "@/lib/api";
export default function Reset() {
  const router = useRouter();
  const { busy, note, run } = useAction();
  // The token is after the #, so it never reaches a server log.
  return <AuthBox title="Choose a new password"><form className="space-y-4" onSubmit={async (e) => {
    e.preventDefault();
    const password = new FormData(e.currentTarget).get("password");
    if (await run(() => api("/auth/reset", "POST", { token: location.hash.slice(1), password }), "Password saved")) router.replace("/login");
  }}>
    <Field label="New password" hint="At least 12 characters"><Input name="password" type="password" autoComplete="new-password" minLength={12} required /></Field>
    <Note note={note} />
    <Button type="submit" kind="main" className="w-full" disabled={busy}>Save</Button>
  </form></AuthBox>;
}
