const repos = [{ slug: "steamfield/foreman", product: "foreman" }] as const;
const surfaces = [
  "header",
  "hero",
  "footer",
  "docs",
  "blog",
  "product_block",
  "playground",
  "page",
] as const;

export type OutboundProps = {
  destination: "github";
  target_repo: (typeof repos)[number]["slug"];
  product: (typeof repos)[number]["product"];
  surface: (typeof surfaces)[number];
  link_kind: "star" | "source";
};

function linkSurface(anchor: HTMLAnchorElement): OutboundProps["surface"] {
  const marker = anchor.closest("[data-track-surface]");
  const explicit = surfaces.find(
    (surface) => surface === marker?.getAttribute("data-track-surface"),
  );
  if (explicit) return explicit;
  if (anchor.closest("header")) return "header";
  if (anchor.closest("footer")) return "footer";
  const path = anchor.ownerDocument.location?.pathname;
  if (path?.startsWith("/docs")) return "docs";
  if (path?.startsWith("/blog")) return "blog";
  return "page";
}

export function githubIntent(anchor: HTMLAnchorElement): OutboundProps | null {
  let url: URL;
  try {
    url = new URL(anchor.href);
  } catch {
    return null;
  }
  if (url.host !== "github.com" && url.host !== "www.github.com") return null;

  const [, owner = "", name = "", section, route, action] =
    url.pathname.split("/");
  const slug = `${owner.toLowerCase()}/${name.toLowerCase().replace(/\.git$/, "")}`;
  const repo = repos.find((allowed) => allowed.slug === slug);
  if (!repo) return null;
  if (
    section === "releases" &&
    (route === "download" || (route === "latest" && action === "download"))
  )
    return null;

  return {
    destination: "github",
    target_repo: repo.slug,
    product: repo.product,
    surface: linkSurface(anchor),
    link_kind: anchor.closest('[data-part="github-star"]') ? "star" : "source",
  };
}

const watched = new WeakSet<Document>();

export function watchOutboundClicks(
  doc: Document,
  send: (props: OutboundProps) => void,
): void {
  if (watched.has(doc)) return;
  watched.add(doc);

  const onClick = (event: MouseEvent) => {
    if (event.type === "auxclick" && event.button !== 1) return;
    if (!(event.target instanceof Element)) return;
    const anchor = event.target.closest("a[href]");
    if (!(anchor instanceof HTMLAnchorElement)) return;
    const props = githubIntent(anchor);
    if (props) send(props);
  };
  const options = { capture: true, passive: true };
  doc.addEventListener("click", onClick, options);
  doc.addEventListener("auxclick", onClick, options);
}
