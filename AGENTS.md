# 工程约定

更新日期：2026-12-09。

遵循 [StuHelper 根仓工程约定](https://github.com/StuHelper/stuhelper/blob/develop/AGENTS.md)。本仓库维护面向桌面与移动浏览器的学生端 Web 应用（Vue 3 + TypeScript + Vite），客户端状态与缓存约定见 [客户端状态与交互指南](https://github.com/StuHelper/stuhelper/blob/develop/.agents/skills/client-state-ux/SKILL.md)。

## 职责与技术约束

- 通过锁定版本的 `@stuhelper/sdk` 调用全部后端接口（内置 `openapi-fetch`、`Valibot` 校验、`@yornaath/batshit` 批量合并及 `403 challenge_required` 挂起重放），不在本仓单独保存 `contracts/` 副本。
- 服务端数据统一使用 `@tanstack/vue-query`（QueryKey 顶层包含 `(principalId, schoolId)`，退出登录或切校时立即清空；配合分层 `staleTime`、`keepPreviousData` 与列表到详情预填充），`Pinia` 只存纯本地界面状态。
- 筛选条件、搜索词、排序、资料目录与课程/教师页标签（`课程评价 · 教师对比 · 课程资料` / `授课评价 · 导师评价 · 主讲课程`）通过 `@vueuse/router`（`useRouteQuery`）同步到 URL `?query`，禁止存入 `history.state`。
- 保持液态玻璃视觉风格与五维评分 SVG，无头交互组件统一使用 `reka-ui` 和 `vue-sonner`；前端不引入 `disable-devtool`，防爬保护由服务端 Guard 与评价卡片轻量账号短码水印负责。
- 本地开发与自动化测试通过 `MSW` 拦截模拟接口，不在业务源码中保留 `src/demo/*` 模拟服务；页面入口显隐由服务端 `/api/v1/system/capabilities` 控制。
- 全部可见文案与无障碍名称覆盖八种语言并支持阿拉伯语 RTL，`.vue` 与 `.ts` 禁止直接写未走词典的中文文本。

## 本地验证

- 常规检查运行 `make check`（已包含 `pnpm run check:docs`）；浏览器回归运行 `make build && pnpm run browser`，并在 [module.json](module.json) 的 `scenario_tests` 登记真实测试名称。
