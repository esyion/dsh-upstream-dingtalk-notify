# dsh-upstream-dingtalk-notify

每 20 分钟检查一次 [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness),有新提交或新版本时推送到钉钉群。

## 工作方式

- GitHub Actions 定时轮询(`watch.yml`,cron 为 UTC,错开整点高峰)
- 每次轮询盯两件事:
  - **master 新提交**:与 `last-sha.txt` 基线比对
  - **新 Release**:与 `last-release.txt`(已见最大 Release id)比对,只认 `dsh` 前缀的 tag
- 通知消息:**版本更新说明在前**(官方中文段,HTML 标题转 markdown,超长按字节截断并给发布页链接),提交列表在后
- 首次运行(或基线文件缺失时)只记录基线,不发通知
- 钉钉机器人安全设置为**加签**,脚本自动计算 `timestamp + sign`(HMAC-SHA256)

## 所需 Secrets(Settings → Secrets and variables → Actions)

| 名称 | 内容 |
| --- | --- |
| `DINGTALK_WEBHOOK` | 钉钉自定义机器人的 webhook 地址(含 access_token) |
| `DINGTALK_SECRET` | 机器人「加签」密钥(SEC 开头) |

## 手动测试

Actions → dsh-upstream-dingtalk-notify → Run workflow,勾选 `force-notify`:无更新时也发一条测试消息,并附当前最新版本的更新说明作为格式示例。

## 调整

- 频率:改 `watch.yml` 里的 cron(注意是 UTC,北京时间 = UTC + 8)
- 只盯特定分支/仓库:改 `watch.mjs` 顶部的 `REPO` / `BRANCH`
- 版本前缀过滤:改 `watch.mjs` 顶部的 `RELEASE_TAG_PREFIX`(当前 `dsh`,vendor 等其他频道不推)
- 说明截断长度:`RELEASE_BODY_MAX_BYTES`(UTF-8 字节)
