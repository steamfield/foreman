import { beforeEach, describe, expect, it } from "vitest";
import {
  githubIntent,
  watchOutboundClicks,
  type OutboundProps,
} from "./outbound";

const repo = "https://github.com/steamfield/foreman";
const pageSource = {
  destination: "github",
  target_repo: "steamfield/foreman",
  product: "foreman",
  surface: "page",
  link_kind: "source",
} satisfies OutboundProps;

describe("GitHub intent", () => {
  let doc: Document;
  let sent: OutboundProps[];
  const record = (props: OutboundProps) => sent.push(props);

  beforeEach(() => {
    doc = document.implementation.createHTMLDocument();
    sent = [];
    watchOutboundClicks(doc, record);
  });

  function activate(selector: string, type = "click", button = 0) {
    const target = doc.querySelector(selector);
    if (!target) throw new Error(`Missing target ${selector}`);
    const event = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      button,
    });
    target.dispatchEvent(event);
    return event;
  }

  it("reports a header star activation from inside the anchor", () => {
    doc.body.innerHTML = `<header><a data-part="github-star" href="${repo}"><span>Star</span></a></header>`;
    activate("span");
    expect(sent).toEqual([
      { ...pageSource, surface: "header", link_kind: "star" },
    ]);
  });

  it("reports a footer releases page as its canonical repo", () => {
    doc.body.innerHTML = `<footer><a href="https://www.github.com/Steamfield/Foreman.git/releases?campaign=launch#readme">Releases</a></footer>`;
    activate("a");
    expect(sent).toEqual([{ ...pageSource, surface: "footer" }]);
  });

  it("lets the nearest explicit hero surface override the header fallback", () => {
    doc.body.innerHTML = `<header data-track-surface="product_block"><section data-track-surface="hero"><a href="${repo}">Source</a></section></header>`;
    activate("a");
    expect(sent).toEqual([{ ...pageSource, surface: "hero" }]);
  });

  it("uses the element fallback when the nearest explicit surface is invalid", () => {
    doc.body.innerHTML = `<footer data-track-surface="hero"><a data-track-surface="typo" href="${repo}">Source</a></footer>`;
    activate("a");
    expect(sent).toEqual([{ ...pageSource, surface: "footer" }]);
  });

  it("reports middle click on a release tag and ignores right click", () => {
    doc.body.innerHTML = `<a href="${repo}/releases/tag/v0.6.0">Release</a>`;
    activate("a", "auxclick", 2);
    expect(sent).toEqual([]);
    activate("a", "auxclick", 1);
    expect(sent).toEqual([pageSource]);
  });

  it.each([
    ["another repo", "https://github.com/steamfield/other"],
    ["a GitHub profile", "https://github.com/steamfield"],
    ["another host", "https://github.com.example.com/steamfield/foreman"],
    ["a release asset", `${repo}/releases/download/v0.6.0/foreman.zip`],
    ["a latest release asset", `${repo}/releases/latest/download/foreman.zip`],
    ["an unparsable href", "https://[broken"],
  ])("ignores %s", (_label, href) => {
    doc.body.innerHTML = `<a href="${href}">Open</a>`;
    activate("a");
    expect(sent).toEqual([]);
  });

  it("keeps the first listener when registered twice and sees links added later", () => {
    const repeated: OutboundProps[] = [];
    watchOutboundClicks(doc, (props) => repeated.push(props));
    doc.body.innerHTML = `<a href="${repo}/blob/main/README.md">README</a>`;
    activate("a");
    expect(sent).toEqual([pageSource]);
    expect(repeated).toEqual([]);
  });

  it("observes the click before a target handler stops propagation and leaves its default action enabled", () => {
    doc.body.innerHTML = `<a href="${repo}">Source</a>`;
    doc
      .querySelector("a")
      ?.addEventListener("click", (event) => event.stopPropagation());
    const event = activate("a");
    expect(sent).toEqual([pageSource]);
    expect(event.defaultPrevented).toBe(false);
  });

  it("ignores an event targeted at the document itself", () => {
    doc.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(sent).toEqual([]);
  });

  it.each([
    ["/docs/start", "docs"],
    ["/blog/launch", "blog"],
  ])(
    "uses the current document path %s for unmarked links",
    (path, surface) => {
      const previous = window.location.href;
      try {
        window.history.replaceState(null, "", path);
        const anchor = document.createElement("a");
        anchor.href = repo;
        expect(githubIntent(anchor)).toEqual({ ...pageSource, surface });
      } finally {
        window.history.replaceState(null, "", previous);
      }
    },
  );

  it("recognizes a star marker on an ancestor", () => {
    doc.body.innerHTML = `<div data-part="github-star"><a href="${repo}">Star</a></div>`;
    activate("a");
    expect(sent).toEqual([{ ...pageSource, link_kind: "star" }]);
  });
});
