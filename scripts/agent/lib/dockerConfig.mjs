// The docker CLI loads code from $DOCKER_CONFIG (default ~/.docker): cli-plugins/* are executed by `docker info` and `docker build`, credential
// helpers and contexts live in config.json. Every host docker call therefore gets a FRESH, EMPTY config directory, never the user's.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let dir = null;
export function emptyDockerConfig() {
  if (dir && fs.existsSync(dir)) return dir;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "care-hub-dockercfg-")); fs.chmodSync(dir, 0o700);
  process.once("exit", () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });
  return dir;
}
