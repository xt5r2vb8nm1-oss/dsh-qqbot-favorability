import { getScopePeer } from "../shared/index.js";
import { clearGroupHistory } from "../features/history-store.js";
/** /new（别名 /reset /clear）— 开始新会话 */
export function newCommand({ manager }) {
    return {
        name: ['new', 'reset', 'clear'],
        category: 'agent',
        scope: 'all',
        description: '开始新会话（清空上下文）',
        handler: (cmdCtx) => {
            const { scope, peerId } = getScopePeer(cmdCtx);
            void manager.remove(scope, peerId);
            return '已开启新会话 ✓';
        },
    };
}
/**
 * /重置对话（别名 /重置）— 清空历史记录，且**不删除会话**。
 *
 * 与 /new 的分工：/new 直接拆会话，turn 进行中调用会触发「删会话」那条 bug；
 * 本命令走 manager.reset()——先等生成收敛、清掉挂起问答/审批，再换新 sessionId，
 * 旧会话文件原样保留不删除。历史从下一条消息起即为空。
 */
export function resetCommand({ manager, config }) {
    return {
        name: ['重置对话', '重置'],
        category: 'qqbot',
        scope: 'all',
        description: '重置对话：清空历史记录（不删除会话）',
        usage: [
            '/重置对话',
            '',
            '清空当前会话的历史记录，从下一条消息开始全新上下文。',
            '与删会话不同：本命令不删除任何会话，先等待生成结束再重置，',
            '避开「删会话导致 QQ bot 异常」的问题。',
        ].join('\n'),
        handler: async (cmdCtx) => {
            const { scope, peerId } = getScopePeer(cmdCtx);
            const outcome = await manager.reset(scope, peerId);
            if (!outcome.ok) {
                // busy = 正在生成 / 并发重置中：会话未被改动，明确告知可重试
                if (outcome.reason === 'busy')
                    return '⚠️ 正在生成中，暂时无法重置。可先 /stop 中止，或稍后重试。';
                return `重置失败: ${outcome.message ?? '未知错误'}`;
            }
            // QQ 侧群历史缓冲一并清空，否则下次 @ 仍会带上旧消息
            if (scope === 'group') {
                clearGroupHistory(config.appId, cmdCtx.message.groupOpenid ?? cmdCtx.message.senderId);
            }
            // 好感度随对话一起归零；本来就是 0 时不展示，免得回执啰嗦
            const fav = outcome.favorability;
            const favPart = fav?.changed ? `，好感度 ${fav.before} → 0` : '';
            return outcome.hadSession
                ? `✅ 已重置对话，历史记录已清空${favPart} ✓`
                : `✅ 已重置对话${favPart} ✓（当前无进行中的会话，下一条消息开启全新上下文）`;
        },
    };
}
/** /compact — 原地压缩会话历史 */
export function compactCommand({ manager }) {
    return {
        name: 'compact',
        category: 'agent',
        scope: 'all',
        description: '压缩会话历史（摘要替换旧记录，保留上下文）',
        handler: async (cmdCtx) => {
            const { scope, peerId } = getScopePeer(cmdCtx);
            const msg = cmdCtx.message;
            const outcome = await manager.compact(scope, peerId, {
                senderId: msg.senderId,
                replyTarget: { scope, targetId: peerId, msgId: msg.messageId },
            });
            if (outcome.ok) {
                if (!outcome.shadowed)
                    return '没有可压缩的历史';
                return `✅ 已压缩 ${outcome.shadowed} 条历史记录（约 ${outcome.tokens ?? 0} tokens）`;
            }
            switch (outcome.reason) {
                case 'no-session':
                    return '当前无活跃会话';
                case 'busy':
                    return '正在生成中，无法压缩';
                case 'unavailable':
                    return '压缩能力不可用（当前会话的 agent preset 未加载 compaction 服务）';
                default:
                    return `压缩失败: ${outcome.message ?? '未知错误'}`;
            }
        },
    };
}
//# sourceMappingURL=session.js.map