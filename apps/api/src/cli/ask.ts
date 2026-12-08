import { createInterface } from "node:readline/promises";

/** A new password from ADMIN_PASSWORD, or typed twice without showing it. */
export async function askPassword(min: number): Promise<string> {
  let value = process.env.ADMIN_PASSWORD;
  if (!value) {
    if (!process.stdin.isTTY) throw new Error("No terminal: set ADMIN_PASSWORD instead");
    const first = await hidden(`Password (at least ${min} characters): `);
    if (first !== (await hidden("Again: "))) throw new Error("The passwords don't match");
    value = first;
  }
  if (value.length < min) throw new Error(`Use at least ${min} characters`);
  return value;
}

async function hidden(prompt: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const answer = rl.question(prompt);
  (rl as unknown as { _writeToOutput: () => void })._writeToOutput = () => {};
  const value = await answer;
  rl.close();
  process.stdout.write("\n");
  return value;
}

export function emailArg(): string {
  const i = process.argv.indexOf("--email");
  const email = i > 0 ? process.argv[i + 1]?.trim().toLowerCase() : undefined;
  if (!email?.includes("@")) throw new Error("Usage: --email you@example.com");
  return email;
}
