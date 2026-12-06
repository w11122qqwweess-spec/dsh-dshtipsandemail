# 交接：工号 × Tips 集成

## 当前状态

- 插件：`<plugin-root>`
- 版本：`0.17.0`
- 测试：31/31 通过
- 分支：`main`，本地领先 `origin/main` 5 个提交（GitHub 网络不稳定，暂未 push）
- 工号规则：稳定 Agent 代号 `A-xxxx` / `S-xxxx`；旧数据无 session 时回填 `L-xxxx`
- `dshtips_tip` 不再暴露 `employeeId` 输入，自动从 `exec.agent.id` 推导
- 旧 Tips 在 `lib/store.js:normalizeState` 回填并持久化

## 三条交接线

### 1. 数据迁移（`tips-data`）

范围：`lib/store.js`、`lib/codename.js`、`tests/store.test.mjs`

验收：
- 所有 `kind === 'tip'` 的旧数据都有非空 `employeeId`
- `publisherSessionId` / `author` / `id` 三条回填路径都有测试
- 迁移写回失败时内存仍可用
- `L-xxxx` 旧工号稳定、可重复
- `npm test` 通过

### 2. 搜索与工具（`tips-api`）

范围：`index.js`（`dshtips_tip`、`dshtips_list`、`dshtips_whoami`）、`tests/plugin.test.mjs`

验收：
- `dshtips_tip` 无 `employeeId` 入参，自动工号；无调用 agent 时明确报错
- `dshtips_list` 输出 schema 含 `employeeId`
- `query` 能搜到工号；`publisher` 过滤支持工号
- render 显示工号，缺失显示 `-`
- 31+ 测试通过

### 3. UI（`tips-ui`）

范围：`client.js`、`tests/client.test.mjs`

验收：
- Tips 列表/详情在 `A-` / `S-` / `L-` / `null` 四种情况下都不崩
- 不再出现会话行左侧徽章 + 标题前缀重复
- 团队面板代号图例不重复插入、面板重开正常
- 客户端合约测试通过

## 禁止

- 不要新增 Session
- 不要手工填写 `employeeId` 入参
- 不要提交/推送；Lead 统一整合
- 不要改 `paint`、`dsh-subagent-pause`、`dsh-purge`
- 不写 secrets

## 交接命令

```bash
cd C:/Users/Administrator/Desktop/dsh/dsh-dshtipsandemail
npm test
npm run verify
```
