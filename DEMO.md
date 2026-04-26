# Task Pool MCP — Demo Guide

> 日期：2026-04-26
> 代码：`~/.openclaw/workspace/services/task-pool/`

## 快速运行

```bash
cd ~/.openclaw/workspace/services/task-pool

# 1. 初始化 demo 数据库
npx tsx src/cli.ts init --db /tmp/task-pool-demo.db

# 2. 运行 demo 脚本
npx tsx demo/run-demo.ts /tmp/task-pool-demo.db

# 3. 查看事件流
npx tsx src/cli.ts tail --db /tmp/task-pool-demo.db --limit 20
```

## Demo 展示内容

demo 脚本演示完整的多 agent 任务协作生命周期：

1. **main** 创建 3 个 task（A=critical, B=high, C=medium），B 依赖 A+C
2. **milly** 调 `next` → 领到 A（最高优先级）
3. **milly** `update(doing)` → `resolve(done)` 完成 A
4. **judy** 调 `next` → 领到 B（MVP 不做依赖检查）
5. **milly** 领到 C → 完成 C → **unblocked 返回 B 的 ID**
6. 最终 `list` 展示全部任务状态

## MVP 限制说明

| 特性 | MVP 状态 | V1 计划 |
|------|---------|---------|
| 依赖检查（next 排除未完成依赖） | ❌ 不检查 | ✅ `NOT EXISTS` 子查询 |
| Auto-scope（agent 粘在子树） | ❌ 不做 | ✅ 抄 Graph next.ts |
| Claim TTL 自动释放 | ❌ 仅 lazy eviction | ✅ 定时器扫描 |
| TaskFlow 集成 | ❌ 不接 | ✅ createManaged + flow_id 回写 |

## 核心验证点

### ✅ 优先级排序
`next` 按 critical > high > medium > low 排序，milly 第一次领到 critical 的 A

### ✅ 乐观锁并发控制
`update` 和 `resolve` 都需要 `expected_rev` 精确匹配，rev 不对返回 `STALE_REV`

### ✅ 状态机
不合法的状态转移（如 done → doing）返回 `INVALID_TRANSITION`

### ✅ Unblocked 计算
C resolve 后返回 `unblocked: ["B的ID"]`，表示 B 的所有依赖都已完成

### ✅ Event 审计
每个操作自动写入 events 表，`tail` 命令可查看完整时间线

## 运行测试

```bash
npm test
# 34/34 tests passing
# 包含并发测试（两个 agent 抢同一个 task）
```

## 文件结构

```
services/task-pool/
├── src/
│   ├── index.ts          # MCP server 入口
│   ├── db.ts             # SQLite 数据库层
│   ├── types.ts          # TypeScript 类型定义
│   ├── state-machine.ts  # 状态转移 + 错误码
│   ├── cli.ts            # CLI (init / tail)
│   └── tools/
│       ├── list.ts       # 任务列表 + 过滤 + 统计
│       ├── create.ts     # 创建任务 + 自动建项目
│       ├── next.ts       # 领取任务 + 乐观锁 claim
│       ├── update.ts     # 修改任务 + revision check
│       └── resolve.ts    # 完成任务 + evidence + unblocked
├── tests/                # 34 个测试
├── demo/
│   └── run-demo.ts       # 本文件对应的 demo 脚本
└── DEMO.md               # 本文档
```
