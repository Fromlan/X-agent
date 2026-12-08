# 仓库维护

[贡献流程](../CONTRIBUTING.md) · [开发与验证](agent.md)

## 维护节奏

| 周期 | 事项 | 权威来源 |
|---|---|---|
| 每周 | 整理 Issue 标签、重复任务与待审 PR；清理已完成分支 | GitHub Issues / PR、`.github/labels.yml` |
| 每周 | 检查 Dependabot；涉及 Pi / Electron / 网络与工具边界的更新须完成对应回归 | `.github/dependabot.yml`、`apps/desktop/package.json` |
| 每月 | 核对路线图状态、技术债与文档偏差 | [`roadmap.md`](roadmap.md)、源码与测试 |
| 每季度 | 评估主要依赖升级，单独开 Issue / 分支验证 | 上游发布说明与锁文件 |
| 发版前 | 整理用户可见变更、版本与验证结果 | [`CHANGELOG.md`](../CHANGELOG.md)、`apps/desktop/package.json` |
| 每年 | 核对贡献流程、行为准则、安全报告与支持版本 | [`CODE_OF_CONDUCT.md`](../CODE_OF_CONDUCT.md)、[`SECURITY.md`](../SECURITY.md) |

## 审阅

单维护者可自审，在 PR 记录结论和验证依据。多人协作需至少一个有效批准。所有必需检查通过后再合并。

## 分支清理

先执行 `git fetch origin --prune` 更新远端引用，再检查 `git branch -vv`、`git worktree list` 与开放 PR。远端分支不存在只代表引用已删除，不能据此判定本地工作已合并。

普通合并可用 `git branch --merged origin/master` 核对，并用 `git branch -d` 删除。Squash 合并通常不满足祖先关系；必须确认 PR 已合并、本地分支顶点等于 PR 合并时的 head，或确认本地顶点是该 PR 中已包含的旧提交，且没有合并后新增的独有改动，才使用 `git branch -D` 删除指定引用。

保留 `master`、当前分支、被工作区占用的分支、开放 PR 分支与存在未合并工作的分支。远端实体分支只在核对为已完成后删除；`fetch --prune` 只清理本地跟踪引用。

## Release Cadence

没有固定发版日；在用户可见改进、重要修复或阶段交付值得发布时发版。

1. 将 `CHANGELOG.md` 的 `Unreleased` 内容整理为非空 `## X.Y.Z` 章节；说明用户可见行为。
2. 从 `master` 创建发版分支，在根目录执行 `npm run release:prepare -- X.Y.Z`，核对包版本、锁文件与更新说明。
3. 提交并推送发版分支，创建面向 `master` 的 PR；完成必需检查与 review 后合并。
4. maintainer 在合并后的 `master` 提交上创建并推送 `vX.Y.Z` tag。Agent 不直接推送 `master`，不主动打 tag。
5. `release.yml` 核对 tag / HEAD / 包版本 / 更新说明，完成类型、lint、离线测试、覆盖率、构建、E2E 与真实 Godot 检查后打包；独立 publish job 上传 GitHub Release。

`release:prepare` 只修改版本与检查更新说明，不提交、推送或创建 tag。包版本领先最新 tag 时默认拒绝再次准备，需核对前一次发版状态；`--force` 仅是显式绕过选项。

本地 `npm run release:dist` 用于冒烟，产物不作为发布源；不提交 `apps/desktop/release/`、`out/`、覆盖率、E2E 产物或 `node_modules.broken-*`。用户下载的权威产物是 CI 的 GitHub Release。
