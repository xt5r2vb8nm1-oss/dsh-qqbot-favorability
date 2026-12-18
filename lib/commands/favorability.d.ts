/**
 * 好感度相关命令
 *
 * - /重置好感度（别名 /好感度重置）：分数与轮数归零，**不影响会话历史**
 *
 * 与 session.ts 的 `/重置对话` 互不相干：那个换 sessionId、清上下文；
 * 这个只改 `~/.dsh-qqbot/favorability.json` 里当前会话那一条。
 * 分类为 qqbot（插件特有），鉴权同 /preset、/model 走白名单。
 */
import type { CommandDeps, CategorizedCommand } from './types.ts';
/** /重置好感度（别名 /好感度重置）— 好感度分数与轮数归零 */
export declare function resetFavorabilityCommand({ manager, config, logger }: CommandDeps): CategorizedCommand;
//# sourceMappingURL=favorability.d.ts.map
