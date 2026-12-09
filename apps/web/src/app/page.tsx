import { PACKAGE_NAME } from "@warren/core";

export default function Home() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-2 p-8">
      <h1 className="text-3xl font-semibold">Warren</h1>
      <p className="text-neutral-500">What you have left to spend, after everything you owe.</p>
      <p className="text-xs text-neutral-400">Scaffold running with {PACKAGE_NAME}.</p>
    </main>
  );
}
