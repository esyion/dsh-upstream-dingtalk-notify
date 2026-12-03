# upstream-watch

每 20 分钟检查一次 [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的 `master` 分支,有新提交时把提交列表推送到钉钉群。

## 工作方式

- GitHub Actions 定时轮询(`watch.yml`,cron 为 UTC,错开整点高峰)
- `watch.mjs` 拉取最近 20 条提交,与上次记录的基线(`last-sha.txt`)比对
- 有新提交 → 推钉钉 markdown 消息(短 SHA 链接 + 提交首行 + 作者),并把基线 commit 回本仓库
- 首次运行只记录基线,不发通知
- 钉钉机器人安全设置为**加签**时,脚本自动计算 `timestamp + sign`(HMAC-SHA256)

## 所需 Secrets(Settings → Secrets and variables → Actions)

| 名称 | 内容 |
| --- | --- |
| `DINGTALK_WEBHOOK` | 钉钉自定义机器人的 webhook 地址(含 access_token) |
| `DINGTALK_SECRET` | 机器人「加签」密钥(SEC 开头);安全设置为关键词/IP 白名单时可不配 |

## 手动测试

Actions → upstream-watch → Run workflow,勾选 `force-notify` 可在无更新时也发一条测试消息。

## 调整

- 频率:改 `watch.yml` 里的 cron(注意是 UTC,北京时间 = UTC + 8)
- 盯其他分支/仓库:改 `watch.mjs` 顶部的 `REPO` / `BRANCH`
