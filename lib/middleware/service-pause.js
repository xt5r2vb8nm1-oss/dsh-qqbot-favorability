import { shouldBlock } from "../features/service-pause.js";
import { getScopePeer } from "../shared/index.js";
/** 暂停时的回执文案（用户唯一能看到的提示） */
export const PAUSE_REPLY = '⏸️ 服务暂停，请稍后再试';
/**
 * 服务暂停拦截 —— 管理员在面板打开开关后，除放行名单外一律不接收消息。
 *
 * 插在 **accessPolicy 之后、historyBuffer 之前**：命中即短路，消息
 * 不进群历史缓冲、不进并发队列、不建会话、不占限流额度，也完全不会
 * 触发 `getOrCreate`（因此不会有任何会话文件被打开/加锁）。
 *
 * 与 `/new`、`/重置对话` 不同，这里**没有任何聊天指令可以绕过或解除**，
 * 只能由管理员在面板操作。
 */
export function servicePause({ manager, logger }) {
    return async (ctx, next) => {
        const { scope, peerId } = getScopePeer(ctx);
        const sessionKey = manager.sessionKey(scope, peerId);
        const senderId = ctx.message?.senderId;
        if (!shouldBlock({ sessionKey, senderId })) {
            await next();
            return;
        }
        logger?.info?.(`服务暂停拦截: key=${sessionKey} sender=${senderId ?? '(unknown)'}`);
        try {
            await ctx.bot.sendMarkdown(ctx.replyTarget, PAUSE_REPLY);
        }
        catch (err) {
            logger?.warn?.(`服务暂停回执发送失败: ${err instanceof Error ? err.message : String(err)}`);
        }
        ctx.stop('service-pause');
    };
}
//# sourceMappingURL=service-pause.js.map
