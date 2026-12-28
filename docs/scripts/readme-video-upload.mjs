import { execFileSync } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";

const video = "target/readme-video.mp4";
const file = statSync(video, { throwIfNoEntry: false });
if (!file?.isFile() || !file.size) throw new Error(`Run \`just readme-video\` to create ${video} first.`);

const readme = readFileSync("README.md", "utf8");
const attachment = /^<https:\/\/github\.com\/user-attachments\/assets\/[\da-f-]{36}>$/gm;
if (readme.match(attachment)?.length !== 1)
  throw new Error("Expected one standalone GitHub video attachment in README.md.");

const api = (...args) => execFileSync("gh", ["api", ...args], { encoding: "utf8" }).trim();
const id = api("repos/{owner}/{repo}", "--jq", ".id");
if (!/^\d+$/.test(id)) throw new Error("Missing GitHub repository ID.");

const url = api(
  "https://uploads.github.com/user-attachments/assets?name=readme-video.mp4&content_type=video%2Fmp4&repository_id=" + id,
  "--method", "POST",
  "-H", "Content-Type: video/mp4",
  "-H", "Accept: application/json",
  "--input", video,
  "--jq", ".url",
);
const link = `<${url}>`;
if (link.match(attachment)?.[0] !== link)
  throw new Error("GitHub did not return an attachment URL.");
console.log(`Uploaded ${url}`);

if (readFileSync("README.md", "utf8") !== readme)
  throw new Error("README.md changed during upload. Use the URL above to update it manually.");
writeFileSync("README.md", readme.replace(attachment, link));
