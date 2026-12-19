// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";

vi.mock("@/components/ui/SignedImage", () => ({
  default: ({ src, alt, ...rest }) => <img src={src} alt={alt} {...rest} />,
}));

import ZoomablePhoto from "../ZoomablePhoto";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

async function mount(el) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(el); });
  return host;
}

describe("ZoomablePhoto", () => {
  it("renders nothing without a source", async () => {
    const host = await mount(<ZoomablePhoto src="" alt="x" />);
    expect(host.firstChild).toBeNull();
  });
  it("opens a larger copy on click and closes with the X", async () => {
    const host = await mount(<ZoomablePhoto src="https://x/p.jpg" alt="Jane Doe"><img src="https://x/p.jpg" alt="Jane Doe" /></ZoomablePhoto>);
    expect(document.querySelectorAll("img")).toHaveLength(1);
    await act(async () => { host.querySelector("button").click(); });
    expect(document.querySelectorAll("img").length).toBe(2);
    const close = [...document.querySelectorAll("button")].find((b) => /close/i.test(b.textContent));
    await act(async () => { close.click(); });
    expect(document.querySelectorAll("img")).toHaveLength(1);
  });
});
