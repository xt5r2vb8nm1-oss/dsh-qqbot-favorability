import { commandAllowlistAuth } from "./auth.js";
import { getScopePeer } from "../shared/index.js";
import { appendDecisionLog, resetFavorability } from "../features/favorability.js";
/**
 * /重置好感度（别名 /好感度重置）— 分数与轮数归零。
 *
 * 与 `/重置对话` 完全独立：**不动会话、不动历史、不动 sessionId**，
 * 只改 `~/.dsh-qqbot/favorability.json` 里当前会话那一条。
 *
 * 鉴权走白名单（同 `/preset`、`/model`）：私聊重置的是对方本人的分，
 * 但**群聊的 sessionKey 是整个群共享的**，不设门槛的话群里任何人都能
 * 一键把整群好感度清零。
 */
export function resetFavorabilityCommand({ manager, config, logger }) {
    return {
        name: ['重置好感度', '好感度重置'],
        category: 'qqbot',
        scope: 'all',
        authorized: commandAllowlistAuth(config, logger),
        description: '重置好感度：分数与轮数归零（不影响会话历史）',
        handler: (cmdCtx) => {
            const { scope, peerId } = getScopePeer(cmdCtx);
            const sessionKey = manager.sessionKey(scope, peerId);
            const outcome = resetFavorability(sessionKey);
            if (!outcome.changed) {
                return '当前好感度已是 0，无需重置';
            }
            // 与调试模式的加减同一张流水，方便事后回看是谁动的分
            appendDecisionLog({
                key: sessionKey,
                before: outcome.before,
                delta: -outcome.before,
                after: 0,
                reason: '手动重置(/重置好感度)',
                model: '-',
            });
            return `✅ 好感度已重置：${outcome.before} → 0（累计轮数 ${outcome.rounds} → 0）`;
        },
    };
}
//# sourceMappingURL=favorability.js.map
