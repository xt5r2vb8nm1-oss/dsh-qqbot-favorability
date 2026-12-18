/**
 * 会话相关命令
 *
 * - /new（别名 /reset /clear）：开始新会话（换新 sessionId）
 * - /重置对话（别名 /重置）：清空历史记录但**不删除会话**——先等生成收敛再换新
 *   sessionId，避开「删会话导致 QQ bot 触发 bug」的路径
 * - /compact：原地压缩会话历史（保留 sessionId，摘要替换旧历史）
 *
 * 三者都对应底层 dsh agent 能力；/new 与 /compact 分类为 agent，
 * /重置对话 属 QQ 插件特有的安全路径，分类为 qqbot。
 */
import type { CommandDeps, CategorizedCommand } from './types.ts';
/** /new（别名 /reset /clear）— 开始新会话 */
export declare function newCommand({ manager }: CommandDeps): CategorizedCommand;
/** /重置对话（别名 /重置）— 清空历史记录，不删除会话 */
export declare function resetCommand({ manager, config }: CommandDeps): CategorizedCommand;
/** /compact — 原地压缩会话历史 */
export declare function compactCommand({ manager }: CommandDeps): CategorizedCommand;
//# sourceMappingURL=session.d.ts.map