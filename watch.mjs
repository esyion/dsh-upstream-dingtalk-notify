// 轮询 deepseek-ai/deepseek-harness 上游更新并推送钉钉自定义机器人。
// 盯两件事:master 新提交、新 Release(附官方更新说明,只取中文段)。
// 失败一律抛错退出,由 Actions 标红,不做任何降级。
import { readFileSync, writeFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { execSync } from "node:child_process";

const REPO = "deepseek-ai/deepseek-harness";
const BRANCH = "master"; // 上游默认分支
const SHA_FILE = "last-sha.txt";
const RELEASE_FILE = "last-release.txt"; // 已见过的最大 Release id
const PER_PAGE = 20;
const RELEASES_PER_PAGE = 10;
const RELEASE_TAG_PREFIX = "dsh"; // 只推该前缀的版本(vendor 等其余频道不推)
const RELEASE_BODY_MAX_BYTES = 13000; // 单条更新说明的 UTF-8 字节上限(防超钉钉消息限制)
const MAX_RELEASE_SECTIONS = 2; // 单条消息最多展开几个版本说明

const webhook = process.env.DINGTALK_WEBHOOK;
if (!webhook) throw new Error("DINGTALK_WEBHOOK 未设置");
const secret = process.env.DINGTALK_SECRET || "";
const forceNotify = process.env.FORCE_NOTIFY === "true";
const ghToken = process.env.GH_TOKEN || "";

function ghHeaders() {
  return {
    "User-Agent": "upstream-watch",
    Accept: "application/vnd.github+json",
    ...(ghToken ? { Authorization: `Bearer ${ghToken}` } : {}),
  };
}

function readBaseline(file) {
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

async function fetchCommits() {
  const res = await fetch(
    `https://api.github.com/repos/${REPO}/commits?sha=${BRANCH}&per_page=${PER_PAGE}`,
    { headers: ghHeaders() },
  );
  if (!res.ok) throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
  const list = await res.json();
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error("GitHub API 应答异常:commits 为空");
  }
  return list;
}

async function fetchReleases() {
  const res = await fetch(
    `https://api.github.com/repos/${REPO}/releases?per_page=${RELEASES_PER_PAGE}`,
    { headers: ghHeaders() },
  );
  if (!res.ok) {
    throw new Error(`GitHub Releases API ${res.status}: ${await res.text()}`);
  }
  const list = await res.json();
  if (!Array.isArray(list)) throw new Error("GitHub Releases API 应答异常:非数组");
  return list;
}

function signedWebhook() {
  if (!secret) return webhook;
  const ts = Date.now();
  const sign = createHmac("sha256", secret)
    .update(`${ts}\n${secret}`)
    .digest("base64");
  return `${webhook}&timestamp=${ts}&sign=${encodeURIComponent(sign)}`;
}

async function sendDingtalk(text, title) {
  const body = { msgtype: "markdown", markdown: { title, text } };
  const res = await fetch(signedWebhook(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`钉钉 HTTP ${res.status}: ${await res.text()}`);
  const out = await res.json();
  if (out.errcode !== 0) {
    throw new Error(`钉钉发送失败 errcode=${out.errcode}: ${out.errmsg}`);
  }
}

function persist(sha, releaseId) {
  writeFileSync(SHA_FILE, sha + "\n");
  writeFileSync(RELEASE_FILE, String(releaseId) + "\n");
  execSync("git config user.name upstream-watch-bot", { stdio: "inherit" });
  execSync("git config user.email actions@github.com", { stdio: "inherit" });
  execSync(`git add ${SHA_FILE} ${RELEASE_FILE}`, { stdio: "inherit" });
  execSync(
    `git commit -m "chore: upstream baseline ${sha.slice(0, 10)} (release ${releaseId})"`,
    { stdio: "inherit" },
  );
  execSync("git push", { stdio: "inherit" });
}

// 整理更新说明:去双语导航行、只留中文段、HTML 标题转 markdown、按字节截断
function releaseBody(r) {
  let body = (r.body || "").replace(/\r\n/g, "\n");
  body = body.replace(/^\s*\[中文\]\(#[^)]*\)\s*\|.*$/m, "");
  const enIdx = body.indexOf('<h3 id="en-');
  if (enIdx !== -1) body = body.slice(0, enIdx);
  body = body.replace(/<h3[^>]*>(.*?)<\/h3>/g, "#### $1");
  body = body.replace(/<\/?[a-zA-Z][^>]*>/g, "");
  body = body.replace(/\n{3,}/g, "\n\n").trim();
  if (!body) return "(该版本没有填写更新说明)";
  if (Buffer.byteLength(body) > RELEASE_BODY_MAX_BYTES) {
    while (body.length > 500 && Buffer.byteLength(body) > RELEASE_BODY_MAX_BYTES) {
      body = body.slice(0, body.length - 500);
    }
    body += "\n\n……(说明过长已截断,完整内容见发布页链接)";
  }
  return body;
}

function releaseSection(r) {
  const flag = r.prerelease ? "(预发布)" : "";
  const date = (r.published_at || "").slice(0, 10);
  return [
    `### 新版本 ${r.name || r.tag_name}${flag}`,
    date ? `发布于 ${date}\n` : "",
    releaseBody(r),
    `\n[查看完整更新说明](https://github.com/${REPO}/releases/tag/${r.tag_name})`,
  ].join("\n");
}

function commitsSection(fresh, truncated) {
  const items = [...fresh]
    .reverse()
    .map((c) => {
      const msg = c.commit.message.split("\n")[0].slice(0, 120);
      const author = c.commit.author?.name || "unknown";
      return `- [\`${c.sha.slice(0, 10)}\`](https://github.com/${REPO}/commit/${c.sha}) ${msg} — ${author}`;
    });
  const more = truncated
    ? `\n\n(新提交超过 ${PER_PAGE} 条,仅显示最新 ${PER_PAGE} 条)`
    : "";
  return `### master 新提交 ${fresh.length} 个\n\n${items.join("\n")}${more}`;
}

// —— 主流程 ——
const commits = await fetchCommits();
const releases = await fetchReleases();
const headSha = commits[0].sha;
const maxReleaseId = releases.reduce((m, r) => Math.max(m, r.id), 0);

const prevSha = readBaseline(SHA_FILE);
const prevReleaseRaw = readBaseline(RELEASE_FILE);
const firstRun = !prevSha || prevReleaseRaw === "";

// 首次运行(或基线文件缺失):只记录基线,不通知
if (firstRun) {
  persist(headSha, maxReleaseId);
  console.log(`基线已记录: sha=${headSha.slice(0, 10)} release=${maxReleaseId}`);
  process.exit(0);
}

const idx = commits.findIndex((c) => c.sha === prevSha);
const fresh = idx === -1 ? commits : commits.slice(0, idx);
const truncated = idx === -1;
const newReleases = releases
  .filter(
    (r) =>
      r.id > Number(prevReleaseRaw) &&
      r.tag_name.startsWith(RELEASE_TAG_PREFIX),
  )
  .sort((a, b) => a.id - b.id);

const sections = [];
const shownReleases = newReleases.slice(-MAX_RELEASE_SECTIONS);
if (newReleases.length > MAX_RELEASE_SECTIONS) {
  sections.push(
    `> 另有 ${newReleases.length - MAX_RELEASE_SECTIONS} 个更早的新版本,完整列表见仓库 Releases 页`,
  );
}
for (const r of shownReleases) sections.push(releaseSection(r));
if (fresh.length > 0) sections.push(commitsSection(fresh, truncated));

if (sections.length === 0) {
  if (!forceNotify) {
    console.log("无更新");
    process.exit(0);
  }
  const sampleRel =
    releases.find((r) => r.tag_name.startsWith(RELEASE_TAG_PREFIX)) ||
    releases[0];
  const sample = sampleRel
    ? `\n\n以下为**格式示例**:当前最新版本 ${sampleRel.tag_name} 的更新说明(非新版本通知):\n\n${releaseSection(sampleRel)}`
    : "";
  await sendDingtalk(
    `### DeepSeek Harness 上游监听\n\n当前无新提交、无新版本,这是一条**通道测试**消息。${sample}`,
    "DeepSeek Harness 上游监听 · 通道测试",
  );
  console.log("测试消息已发送");
  process.exit(0);
}

const title = newReleases.length
  ? `DeepSeek Harness 新版本:${shownReleases.map((r) => r.tag_name).join("、")}`
  : "DeepSeek Harness 上游更新";
await sendDingtalk(sections.join("\n\n"), title);
persist(headSha, maxReleaseId);
console.log(
  `已推送: ${fresh.length} 个新提交、${newReleases.length} 个新版本,基线更新为 ${headSha.slice(0, 10)} / release ${maxReleaseId}`,
);
