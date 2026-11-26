import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// get-communication-attachment-url used to answer anyone who knew an attachment id with a PUBLIC url.
// These checks pin the fix in the committed source: login required, signed link, no public url.
const root = path.resolve(__dirname, "../../..");
const src = fs.readFileSync(
  path.join(root, "supabase/functions/get-communication-attachment-url/index.ts"),
  "utf8",
);
const code = src.replace(/\/\/.*$/gm, ""); // ignore comments

describe("get-communication-attachment-url", () => {
  it("requires a signed-in user and refuses the anon and service keys", () => {
    expect(code).toMatch(/auth\.getUser\(/);
    expect(code).toMatch(/jwt === ANON \|\| jwt === SVC/);
    expect(code).toMatch(/error: "unauthorized" \}, 401/);
  });

  it("checks the login BEFORE reading the request body or touching the database", () => {
    const authAt = code.indexOf("auth.getUser(");
    expect(authAt).toBeGreaterThan(-1);
    expect(authAt).toBeLessThan(code.indexOf("req.json()"));
    expect(authAt).toBeLessThan(code.indexOf('.from("communication_attachment")'));
  });

  it("returns a signed url and never a public one", () => {
    expect(code).toMatch(/createSignedUrl\(/);
    expect(code).not.toMatch(/getPublicUrl/);
    expect(code).not.toMatch(/object\/public/);
  });

  it("keeps the 1-hour lifetime and the response key the thread view reads", () => {
    expect(code).toMatch(/SIGNED_URL_SECONDS = 60 \* 60/);
    expect(code).toMatch(/signed_url: signed\.signedUrl/);
  });

  it("is not declared in config.toml (a merge must not deploy it)", () => {
    const toml = fs.readFileSync(path.join(root, "supabase/config.toml"), "utf8");
    expect(toml).not.toMatch(/get-communication-attachment-url/);
  });
});
