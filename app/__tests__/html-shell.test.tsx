import * as fs from "node:fs";
import * as path from "node:path";

import { APP_ORIGIN, APP_SHARE_DESCRIPTION, OG_IMAGE_URL } from "@/config/urls";

import Root from "../+html";

/**
 * The page around the web app carries the link-preview tags (D-1) and
 * nothing that would colour Safari's bars. Two copies exist by necessity:
 * app/+html.tsx (what Expo renders for a static export) and
 * public/index.html (what Expo takes for the hosted single-page export);
 * both must say the same.
 */
// react-dom ships no types in this project; only the static renderer is needed.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- untyped, test only
const { renderToStaticMarkup } = require("react-dom/server") as {
  renderToStaticMarkup(element: React.ReactElement): string;
};

jest.mock("expo-router/html", () => ({
  ScrollViewStyleReset: () => null,
  // What Expo hands the page in a static export: the app's scripts.
  useServerDocumentContext: () => ({
    bodyNodes: <script src="/_expo/static/js/web/entry.js" defer />,
  }),
}));

const rendered = renderToStaticMarkup(
  <Root>
    <div id="root" />
  </Root>,
);
const spa = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");

describe.each([
  ["app/+html.tsx (static export)", rendered],
  ["public/index.html (single-page export)", spa],
])("%s", (_name, html) => {
  it("keeps a literal <head> for the build-id stamp, and the root element", () => {
    expect(html).toContain("<head>");
    expect(html).toMatch(/<div id="root"><\/div>/);
  });

  it("carries the Open Graph and Twitter preview tags", () => {
    const tag = (attr: string, name: string, content: string) =>
      new RegExp(`<meta ${attr}="${name}" content="${content.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\\s*/?>`);
    expect(html).toMatch(tag("property", "og:title", "Bumelerze"));
    expect(html).toMatch(tag("property", "og:description", APP_SHARE_DESCRIPTION));
    expect(html).toMatch(tag("property", "og:image", OG_IMAGE_URL));
    expect(html).toMatch(tag("property", "og:url", `${APP_ORIGIN}/`));
    expect(html).toMatch(tag("name", "twitter:card", "summary_large_image"));
    expect(html).toMatch(tag("name", "twitter:image", OG_IMAGE_URL));
    expect(OG_IMAGE_URL).toBe("https://bumelerze.com/og-image.jpg");
  });

  // First-visitor walk 2026-12-21 (F-5): the install details were added only
  // while the alerts tester screen was open, so a tester adding the app to the
  // Home Screen got a page picture as its icon and Android offered no install.
  it("can be added to the Home Screen as Bumelerze, with the app's own icon", () => {
    expect(html).toMatch(/<link rel="manifest" href="\/manifest\.webmanifest"\s*\/?>/);
    expect(html).toMatch(/<link rel="apple-touch-icon" href="\/apple-touch-icon\.png"\s*\/?>/);
    expect(html).toMatch(/<meta name="apple-mobile-web-app-capable" content="yes"\s*\/?>/);
    expect(html).toMatch(/<meta name="apple-mobile-web-app-title" content="Bumelerze"\s*\/?>/);
  });

  it("sets no theme-color (the manifest decision: no red bars)", () => {
    expect(html).not.toContain("theme-color");
  });

  it("uses none of the banned wordings", () => {
    expect(html).not.toMatch(/ShakeMap|\bfree\b|did you feel it/i);
  });
});

it("[SDK 58] the static page includes the scripts Expo hands it, so the app starts", () => {
  expect(rendered).toContain('<script src="/_expo/static/js/web/entry.js" defer="">');
  expect(rendered.indexOf('<div id="root">')).toBeLessThan(rendered.indexOf("<script"));
});

it("public/index.html keeps Expo's placeholders so the CLI fills in title and language", () => {
  expect(spa).toContain("<title>%WEB_TITLE%</title>");
  expect(spa).toContain('<html lang="%LANG_ISO_CODE%">');
  expect(spa).toContain('<style id="expo-reset">');
});

it("ships the Home Screen icon and a manifest without a theme colour", () => {
  const icon = fs.readFileSync(path.join(__dirname, "../../public/apple-touch-icon.png"));
  // a PNG, 180 x 180 (width and height in the IHDR chunk)
  expect(icon.subarray(1, 4).toString("ascii")).toBe("PNG");
  expect(icon.readUInt32BE(16)).toBe(180);
  expect(icon.readUInt32BE(20)).toBe(180);
  const manifest = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../../public/manifest.webmanifest"), "utf8"),
  ) as { name: string; display: string; theme_color?: string };
  expect(manifest.name).toBe("Bumelerze");
  expect(manifest.display).toBe("standalone");
  expect(manifest.theme_color).toBeUndefined();
});
