// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { api } from "@/api";
import type { SiteCount } from "@/api/types";
import { ProductSiteViews } from "@/components/products";
import { WebsiteViewsPage } from "@/components/siteViews";

/** a product's page shows its website's views per day, yesterday first, the same counts as Every site. */
const site = (host: string, name: string, vals: [string, number][]): SiteCount => ({
  host,
  label: host,
  what: name,
  name,
  url: `https://${host}/`,
  note: "",
  visits: vals.map(([date, value]) => ({ date, value })),
  signups: [],
  testVisitsToday: 0,
  testSignupsToday: 0,
  source: "",
});

describe("website views on a product's page", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows its own site only, a month by default, one column per day with yesterday and the total", async () => {
    vi.spyOn(api as Required<typeof api>, "getMe").mockResolvedValue({ tenant: { id: "acme" } } as never);
    vi.spyOn(api, "getSiteKpis").mockResolvedValue({
      tenantId: "acme",
      shown: true,
      today: "2026-11-26",
      series: [],
      sites: [
        site("beta.example.com", "Beta", [["2026-11-19", 5], ["2026-11-24", 16], ["2026-11-25", 19], ["2026-11-26", 6]]),
        site("gamma.example.com", "Gamma", [["2026-11-25", 16]]),
      ],
    } as never);
    render(
      <MemoryRouter initialEntries={["/products/beta"]}>
        <ProductSiteViews name="Beta" />
      </MemoryRouter>,
    );
    const box = await screen.findByTestId("site-views");
    expect(box.getAttribute("data-site")).toBe("beta.example.com");
    expect(within(box).getByTestId("site-views-total").textContent).toBe("40 views");
    expect(within(box).getByTestId("site-views-days").textContent).toContain("in 29 days · 19 yesterday · best 19 on 25 Nov");
    const days = within(box).getAllByTestId("site-views-day");
    expect(days).toHaveLength(30);
    expect(days[29].getAttribute("data-day")).toBe("2026-11-26");
    expect(within(box).getByTestId("site-views-picked").textContent).toContain("19 views");
    expect(screen.queryByText(/gamma\.example\.com/)).toBeNull();
    fireEvent.click(screen.getByTestId("views-range-7"));
    expect(within(screen.getByTestId("site-views")).getAllByTestId("site-views-day")).toHaveLength(7);
    fireEvent.click(screen.getByTestId("views-range-all"));
    expect(within(screen.getByTestId("site-views")).getAllByTestId("site-views-day")[0].getAttribute("data-day")).toBe("2026-11-19");
    expect(screen.getByTestId("product-site-views-all").getAttribute("href")).toBe("/website-views?range=all");
  });

  it("the Website views page shows every site with one range and yesterday's total first", async () => {
    vi.spyOn(api as Required<typeof api>, "getMe").mockResolvedValue({ tenant: { id: "acme" } } as never);
    vi.spyOn(api, "getSiteKpis").mockResolvedValue({
      tenantId: "acme",
      shown: true,
      today: "2026-11-26",
      series: [],
      sites: [site("beta.example.com", "Beta", [["2026-11-25", 19]]), site("gamma.example.com", "Gamma", [["2026-11-25", 16]])],
    } as never);
    vi.spyOn(api, "getSiteSources").mockResolvedValue({ tenantId: "acme", shown: true, today: "2026-11-26", sites: [], note: "" } as never);
    render(
      <MemoryRouter initialEntries={["/website-views?range=7"]}>
        <WebsiteViewsPage />
      </MemoryRouter>,
    );
    expect((await screen.findByTestId("website-views-line")).textContent).toBe("35 views yesterday on every product website, 35 in the range below, 0 of them from our posts.");
    expect(screen.getAllByTestId("site-views").map((b) => b.getAttribute("data-site"))).toEqual(["beta.example.com", "gamma.example.com"]);
    expect(screen.getByTestId("views-range-7").getAttribute("aria-pressed")).toBe("true");
  });

  it("under each chart, the posts that sent its views first, linked to the live post, then sites, then direct", async () => {
    vi.spyOn(api as Required<typeof api>, "getMe").mockResolvedValue({ tenant: { id: "acme" } } as never);
    vi.spyOn(api, "getSiteKpis").mockResolvedValue({
      tenantId: "acme",
      shown: true,
      today: "2026-11-26",
      series: [],
      sites: [site("beta.example.com", "Beta", [["2026-11-24", 8], ["2026-11-25", 19], ["2026-11-26", 3]])],
    } as never);
    const post = (id: string, n: number, link: string | null, d = "2026-11-25") => ({
      source: id,
      kind: "post",
      label: `Post title ${id}`,
      days: [[d, n], ["2026-11-26", 1]],
      via: [{ host: "Reddit app", n }],
      post: { id, title: `Post title ${id}`, channel: "Reddit r/secondbrain", link, date: "2026-11-20", repo: "beta-social" },
    });
    vi.spyOn(api, "getSiteSources").mockResolvedValue({
      tenantId: "acme",
      shown: true,
      today: "2026-11-26",
      note: "",
      sites: [
        {
          host: "beta.example.com",
          sources: [
            post("P-0002", 9, "https://www.reddit.com/r/secondbrain/comments/x/"),
            ...Array.from({ length: 6 }, (_, i) => post(`P-01${i}`, 1, null)),
            post("P-0999", 4, null, "2026-10-01"),
            { source: "google.com", kind: "site", label: "google.com", days: [["2026-11-24", 2]] },
            { source: "direct", kind: "direct", label: "Direct or unknown", days: [["2026-11-25", 10]] },
          ],
        },
      ],
    } as never);
    render(
      <MemoryRouter initialEntries={["/website-views?range=7"]}>
        <WebsiteViewsPage />
      </MemoryRouter>,
    );
    const list = await screen.findByTestId("site-sources");
    expect(list.id).toBe("sources-beta.example.com");
    // the same days as the chart's total (today left out); a post with no views in the range is not listed
    expect(list.textContent).toContain("15 of 27 from 7 posts of ours");
    const posts = within(screen.getByTestId("site-sources-posts")).getAllByTestId("site-source");
    expect(posts).toHaveLength(6);
    expect(posts[0].getAttribute("data-n")).toBe("9");
    expect(within(posts[0]).getByRole("link").getAttribute("href")).toBe("https://www.reddit.com/r/secondbrain/comments/x/");
    expect(posts[0].textContent).toContain("Reddit r/secondbrain · P-0002 · through Reddit app");
    fireEvent.click(screen.getByTestId("site-sources-more"));
    expect(within(screen.getByTestId("site-sources-posts")).getAllByTestId("site-source")).toHaveLength(7);
    expect(within(screen.getByTestId("site-sources-other")).getAllByTestId("site-source").map((r) => r.getAttribute("data-source"))).toEqual(["google.com", "direct"]);
    expect(screen.getByTestId("website-views-line").textContent).toContain("15 of them from our posts");
  });

  it("each app's sign-in page views sit under its site, and the answer line counts them", async () => {
    vi.spyOn(api as Required<typeof api>, "getMe").mockResolvedValue({ tenant: { id: "acme" } } as never);
    const beta = { ...site("beta.example.com", "Beta", [["2026-11-25", 19]]), app: { host: "cloud.beta.example.com", url: "https://cloud.beta.example.com/login", views: [{ date: "2026-11-25", value: 11 }, { date: "2026-11-26", value: 6 }] } };
    vi.spyOn(api, "getSiteKpis").mockResolvedValue({
      tenantId: "acme",
      shown: true,
      today: "2026-11-26",
      series: [],
      sites: [beta, site("gamma.example.com", "Gamma", [["2026-11-25", 16]])],
    } as never);
    render(
      <MemoryRouter initialEntries={["/website-views?range=7"]}>
        <WebsiteViewsPage />
      </MemoryRouter>,
    );
    expect((await screen.findByTestId("website-views-line")).textContent).toContain("35 views yesterday on every product website, 35 in the range below");
    expect(screen.getByTestId("website-views-line").textContent).toContain(", and 11 yesterday on the apps' sign-in pages.");
    const apps = screen.getAllByTestId("app-signin-views");
    expect(apps.map((b) => b.getAttribute("data-site"))).toEqual(["cloud.beta.example.com"]);
    expect(within(apps[0]).getByTestId("site-views-total").textContent).toBe("11 views");
    expect(within(apps[0]).getByRole("link").getAttribute("href")).toBe("https://cloud.beta.example.com/login");
  });

  it("shows nothing for a product with no counted site", async () => {
    vi.spyOn(api as Required<typeof api>, "getMe").mockResolvedValue({ tenant: { id: "acme" } } as never);
    vi.spyOn(api, "getSiteKpis").mockResolvedValue({ tenantId: "acme", shown: true, today: "2026-11-26", series: [], sites: [] } as never);
    const { container } = render(
      <MemoryRouter>
        <ProductSiteViews name="Delta" />
      </MemoryRouter>,
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe("");
  });
});
