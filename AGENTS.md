# 工程约定

更新日期：2026-12-09。

遵循 [StuHelper 根仓工程约定](https://github.com/StuHelper/stuhelper/blob/develop/AGENTS.md)。本仓库维护 StuHelper PC 桌面高密度学术生产力 Web 应用（Vue 3 + TypeScript + Vite），业务边界与状态规范见 [客户端状态与交互指南](https://github.com/StuHelper/stuhelper/blob/develop/.agents/skills/client-state-ux/SKILL.md)。

## 专属边界与约束

- 协议与客户端唯一出口为锁定版本的 `@stuhelper/sdk`（承载 `openapi-fetch`、`Valibot` 静态校验、`@yornaath/batshit` 微批合并与 `403 challenge_required` 挂起重放）；废止本仓独立复制维护 `contracts/` 目录的做法。
- 服务端状态统一使用 `@tanstack/vue-query`（QueryKey 顶层绑定 `(principalId, schoolId)`，退登原子清空；分层 `staleTime`、`keepPreviousData` 与列表跳详情预注水），`Pinia` 仅管纯本地 UI 状态。
- 列表筛选、搜索词、排序、资料目录与课程/教师主页 Tab（`课程评价 · 教师对比 · 课程资料` / `授课评价 · 导师评价 · 主讲课程`）统一通过 `@vueuse/router`（`useRouteQuery`）同步到 URL `?query`，严禁使用 `history.state` 隐藏筛选条件。
- 保留 Apple Liquid Glass 视觉体系与 5 维评分轻量 SVG，所有无头交互原语收口至 `reka-ui` 与 `vue-sonner`；废除 `disable-devtool` 浏览器嗅探补丁，防爬边界立足服务端 Guard 与轻量账号短码水印。
- 测试与离线预览使用 `MSW`，禁止在业务源码内维护 `src/demo/*` 内存假服务器；页面入口严格受服务端 `capabilities` 控制。
- 所有可见文案与可访问名称须覆盖八种语言并支持阿拉伯语 RTL，`.vue` 与 `.ts` 零裸中文。

## 本地验证

- 常规校验执行 `make check` 与 `pnpm run check:docs`；浏览器回归执行 `make build && pnpm run browser`，并在 [module.json](module.json) 的 `scenario_tests` 登记真实用例名。
