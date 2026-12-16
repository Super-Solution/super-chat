// Compile the pages once before any test starts: a cold `next dev` route can take a minute on Windows, and that
// minute would otherwise be charged to whichever test happens to open the page first.
export default async function warm() {
  const base = `http://127.0.0.1:${process.env.VISUAL_PORT ?? 3317}`;
  for (const path of ["/cards", "/run"]) {
    const res = await fetch(base + path, { signal: AbortSignal.timeout(300_000) });
    if (!res.ok) throw new Error(`warming ${path}: HTTP ${res.status}`);
    await res.text();
  }
}
