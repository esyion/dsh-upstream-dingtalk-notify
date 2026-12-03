// 轮询 deepseek-ai/deepseek-harness 上游更新并推送钉钉自定义机器人。
// 失败一律抛错退出,由 Actions 标红,不做任何降级。
import { readFileSync, writeFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { execSync } from "node:child_process";

const REPO = "deepseek-ai/deepseek-harness";
const BRANCH = "master"; // 上游默认分支
const STATE_FILE = "last-sha.txt";
const PER_PAGE = 20;

const webhook = process.env.DINGTALK_WEBHOOK;
if (!webhook) throw new Error("DINGTALK_WEBHOOK 未设置");
const secret = process.env.DINGTALK_SECRET || "";
const forceNotify = process.env.FORCE_NOTIFY === "true";
const ghToken = process.env.GH_TOKEN || "";

function lastSha() {
  try {
    return readFileSync(STATE_FILE, "utf8").trim();
  } catch {
    return "";
  }
}

async function fetchCommits() {
  const headers = {
    "User-Agent": "upstream-watch",
    Accept: "application/vnd.github+json",
    ...(ghToken ? { Authorization: `Bearer ${ghToken}` } : {}),
  };
  const res = await fetch(
    `https://api.github.com/repos/${REPO}/commits?sha=${BRANCH}&per_page=${PER_PAGE}`,
    { headers },
  );
  if (!res.ok) throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
  const list = await res.json();
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error("GitHub API 应答异常:commits 为空");
  }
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

async function sendDingtalk(text) {
  const body = {
    msgtype: "markdown",
    markdown: { title: "DeepSeek Harness 上游更新", text },
  };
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

function commitAndPush(sha) {
  writeFileSync(STATE_FILE, sha + "\n");
  execSync("git config user.name upstream-watch-bot", { stdio: "inherit" });
  execSync("git config user.email actions@github.com", { stdio: "inherit" });
  execSync(`git add ${STATE_FILE}`, { stdio: "inherit" });
  execSync(`git commit -m "chore: upstream baseline ${sha.slice(0, 10)}"`, {
    stdio: "inherit",
  });
  execSync("git push", { stdio: "inherit" });
}

// —— 主流程 ——
const commits = await fetchCommits();
const headSha = commits[0].sha;
const prev = lastSha();

// 首次运行:只记录基线,不通知
if (!prev) {
  commitAndPush(headSha);
  console.log(`基线已记录: ${headSha.slice(0, 10)}`);
  process.exit(0);
}

// 基线之后的新提交(列表 newest-first)
const idx = commits.findIndex((c) => c.sha === prev);
const fresh = idx === -1 ? commits : commits.slice(0, idx);

if (fresh.length === 0) {
  if (!forceNotify) {
    console.log("无更新");
    process.exit(0);
  }
  await sendDingtalk(
    "### DeepSeek Harness 上游监听\n\n当前无新提交,这是一条**通道测试**消息。",
  );
  console.log("测试消息已发送");
  process.exit(0);
}

const items = [...fresh]
  .reverse()
  .map((c) => {
    const msg = c.commit.message.split("\n")[0].slice(0, 120);
    const author = c.commit.author?.name || "unknown";
    return `- [\`${c.sha.slice(0, 10)}\`](https://github.com/${REPO}/commit/${c.sha}) ${msg} — ${author}`;
  });
const more =
  idx === -1 ? "\n\n(新提交超过 20 条,仅显示最新 20 条)" : "";
const text = [
  "### DeepSeek Harness 上游更新",
  "",
  `**${REPO}** 的 \`${BRANCH}\` 有 **${fresh.length}** 个新提交:`,
  "",
  ...items,
  more,
  "",
  `[查看仓库](https://github.com/${REPO})`,
].join("\n");

await sendDingtalk(text);
commitAndPush(headSha);
console.log(`已推送 ${fresh.length} 条新提交通知,基线更新为 ${headSha.slice(0, 10)}`);
