"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AuthBox, Button, Field, Input, Note } from "@/components/ui";
import { api, useAction } from "@/lib/api";
export default function Login() {
  const router = useRouter();
  const { busy, note, run } = useAction();
  return <AuthBox title="Log in"><form className="space-y-4" onSubmit={async (e) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (await run(() => api("/auth/login", "POST", { email: f.get("email"), password: f.get("password") }), "Welcome back")) router.replace("/");
  }}>
    <Field label="Email"><Input name="email" type="email" autoComplete="username" required /></Field>
    <Field label="Password"><Input name="password" type="password" autoComplete="current-password" required /></Field>
    <Note note={note} />
    <Button type="submit" kind="main" className="w-full" disabled={busy}>Log in</Button>
    <Link href="/forgot" className="block text-center text-sm text-soft hover:underline">Forgot your password?</Link>
  </form></AuthBox>;
}
