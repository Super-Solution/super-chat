import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ThreadMeta } from "@supersolutions/super-harness-core";
import { ThreadListView } from "./thread-list.js";
import { LabelsProvider, zhTW } from "./labels.js";

const NOW = new Date(2026, 11, 25, 15, 0, 0).getTime();
const DAY = 86_400_000;
const meta = (id: string, over: Partial<ThreadMeta> = {}): ThreadMeta => ({ id, title: id, createdAt: 1, updatedAt: NOW - 1000, messageCount: 2, ...over });
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

const threads = [
  meta("Lease review", { pinnedAt: 5 }),
  meta("NDA draft", { status: "waiting", updatedAt: NOW - DAY }),
  meta("Old matter", { status: "archived" }),
  meta("Unseen", { updatedAt: NOW - 10, readAt: 1 }),
  meta("Busy"),
];
const statuses = [{ id: "waiting", label: "Waiting for client", tone: "warning" as const }];

describe("ThreadListView", () => {
  it("groups pinned first, then by day, leaves archived out, and shows a host status as a chip", () => {
    const html = renderToStaticMarkup(<ThreadListView threads={threads} statuses={statuses} running={["Busy"]} now={NOW} />);
    expect(text(html)).toContain("Pinned Lease review");
    expect(html.indexOf("Pinned")).toBeLessThan(html.indexOf("Today"));
    expect(html.indexOf("Today")).toBeLessThan(html.indexOf("Yesterday"));
    expect(html).not.toContain("Old matter");
    expect(html).toContain('data-status="waiting"');
    expect(html).toContain("Waiting for client");
  });

  it("marks running and unread rows by dots that carry their words, and pulses the running one", () => {
    const html = renderToStaticMarkup(<ThreadListView threads={threads} running={["Busy"]} now={NOW} />);
    expect(html).toMatch(/sc-threads__dot--live[^>]*aria-label="Running"/);
    expect(html).toMatch(/data-status="unread"/);
  });

  it("offers a filter strip only for statuses some thread is in, counting hidden ones", () => {
    const html = renderToStaticMarkup(<ThreadListView threads={threads} statuses={statuses} now={NOW} />);
    const strip = html.match(/<div class="sc-threads__filters"[\s\S]*?<\/div>/)![0];
    expect(text(strip)).toBe("All Unread 1 Archived 1 Waiting for client 1");
    expect(renderToStaticMarkup(<ThreadListView threads={[meta("a")]} now={NOW} />)).not.toContain("sc-threads__filters");
  });

  it("shows the empty and no-match lines, and no menu button without a handler", () => {
    expect(text(renderToStaticMarkup(<ThreadListView threads={[]} />))).toContain("No conversations yet.");
    expect(text(renderToStaticMarkup(<ThreadListView threads={threads} query="zzz" now={NOW} />))).toContain("Nothing matches.");
    expect(renderToStaticMarkup(<ThreadListView threads={threads} now={NOW} />)).not.toContain("sc-threads__more");
    expect(renderToStaticMarkup(<ThreadListView threads={threads} now={NOW} onPin={() => {}} />)).toContain("sc-threads__more");
  });

  it("a query narrows by title; the active row is current", () => {
    const html = renderToStaticMarkup(<ThreadListView threads={threads} query="lease" activeId="Lease review" now={NOW} />);
    expect(html).toContain("Lease review");
    expect(html).not.toContain("NDA draft");
    expect(html).toContain('aria-current="true"');
  });

  it("flat and by-status layouts, and a host can drop a built-in status", () => {
    const flat = renderToStaticMarkup(<ThreadListView threads={threads} groupBy="none" now={NOW} />);
    expect(flat).not.toContain("sc-threads__groupname");
    const byStatus = renderToStaticMarkup(<ThreadListView threads={threads} statuses={statuses} groupBy="status" now={NOW} />);
    expect(text(byStatus)).toMatch(/Pinned.*Waiting for client.*No status/);
    const noUnread = renderToStaticMarkup(<ThreadListView threads={threads} statuses={statuses} omitStatuses={["unread"]} now={NOW} />);
    expect(noUnread).not.toContain('data-status="unread"');
  });

  it("speaks zh-TW through the labels, and the host's own status label wins when the table has no word for it", () => {
    const html = renderToStaticMarkup(
      <LabelsProvider labels={zhTW}>
        <ThreadListView threads={threads} statuses={[{ id: "waiting", label: "等客戶回覆" }]} running={["Busy"]} now={NOW} />
      </LabelsProvider>,
    );
    expect(text(html)).toContain("已釘選");
    expect(text(html)).toContain("今天");
    expect(html).toContain('aria-label="進行中"');
    expect(text(html)).toContain("等客戶回覆");
  });
});
