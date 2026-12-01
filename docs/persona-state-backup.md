# 人格状态备份与恢复

`scripts/backup-persona-state.mjs` 需要 Node.js 24 和 `tar`。它覆盖 `memory.sqlite` 与 `modules-data/kirino-chat/` 下的 `relations.json`、`bonds.json`、`profiles.json`、`life-arcs.json`、`kirino-diary.json`、`owner-memory.json`。熟络度、印象分和档位状态同存于 `bonds.json`。七个文件应在已初始化的实例上存在。生产全量运维备份另有独立流程，范围含配置、整套模块数据和人设文件。[部署与恢复](deployment-operations.md)

## 备份

```bash
node scripts/backup-persona-state.mjs backup --mode full --retain-days 35
node scripts/backup-persona-state.mjs backup --mode incremental --retain-days 35
```

| 参数 | 默认与行为 |
| --- | --- |
| `--data-dir` | `AURABOT_DATA_DIR`，否则为 `${DSH_HOME:-$HOME/.dsh}/plugins-data/aurabot`。 |
| `--backup-dir` | `${DSH_HOME:-$HOME/.dsh}/backups/kirino-persona-state`，须位于生产数据根之外。 |
| `--mode` | 默认 `incremental`。无历史归档时生成全量。增量以最近一份归档为父项，只保存内容有变化的文件，发生变化的 SQLite 以完整文件保存。 |
| `--retain-days` | 默认 `35`，`0` 暂停清理。保留窗口内的归档及其所有父项会一起保留。检测到清单错误或缺少父项时，留存清理给出警告。 |

读取阶段比较源文件复制前后及暂存副本的 SHA-256，SQLite 的 WAL 只在暂存副本上归并。每份归档发布前都从完整备份链恢复到临时目录，再核对文件摘要、JSON 可读性和 SQLite `integrity_check`。归档权限 `0600`，包含私人互动状态。把整个需要保留的备份链放在同一受控目录；归档锁文件 `.persona-state.lock` 中是运行 PID，只有确认对应进程已退出后才清理失效的锁。

### Cron 示例

由部署用户写入自己的 crontab。下面按服务器时区每日 03:00 运行，周一做全量，其余六天做增量。替换 Node、仓库和日志目录路径，先在命令行跑一次全量确认权限和目录。异地存储时复制完整保留链以及清单信息，保留私有访问权限。

```cron
0 3 * * 1 /path/to/node /path/to/kirino-qqbot-blueprint/scripts/backup-persona-state.mjs backup --mode full --retain-days 35 >> /path/to/private/persona-backup.log 2>&1
0 3 * * 0,2-6 /path/to/node /path/to/kirino-qqbot-blueprint/scripts/backup-persona-state.mjs backup --mode incremental --retain-days 35 >> /path/to/private/persona-backup.log 2>&1
```

暂停定时任务时移除 crontab 中这两行，保留已验证归档。恢复任务可先生成一份新的全量，作为下一组增量的起点。

## 恢复和演练

`--target` 指向尚未创建、父目录已存在的隔离目录。选中某天增量后所需的父归档放在同一目录。

```bash
node scripts/backup-persona-state.mjs restore \
  --archive /path/to/persona-state-YYYYMMDDTHHMMSSmmmZ-00000000.tar.gz \
  --target /path/to/new-persona-restore
```

用隔离目录的恢复结果和预期状态核对后，若需替换正式数据，先做新的运维备份并停写。按运维恢复流程处理旧 SQLite 的 `-wal`、`-shm`，仅替换本次恢复的七个文件，确认所有权后启动并复查健康。撤回恢复时使用替换前的运维备份。[部署与恢复](deployment-operations.md)

**恢复演练记录 · 2026-12-01。** `node --test test/persona-backup.test.mjs` 在临时目录构造了仍打开 WAL 的 SQLite 和六个 JSON 文件。全量归档含七个状态文件，修改 SQLite 及印象分后产生两个文件的增量，再运行一次产生零文件增量。从第三份归档沿链恢复出七个状态文件及两条 SQLite 记录，核对印象分和手账内容，源 WAL 的字节一致。缺少父项、摘要不符、归档损坏及目标已存在均被拒绝，留存测试确认过期但仍被依赖的父归档会保留。
