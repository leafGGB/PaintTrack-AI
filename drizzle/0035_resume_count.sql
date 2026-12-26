-- 把"人工恢复"从"自动重试预算"里拆出来单独计数。
--
-- 背景：attempts 的唯一加一点是 Worker 领取任务。恢复（failed → queued）本身不改 attempts，
-- 但恢复后必须重新排队、重新被领取，于是必然又加一。结果是：一次与上游无关的本地故障
-- （例如 Worker 卡死）加上一次恢复，就吃掉了整个重试预算，任务从此只能人工改库。
--
-- 语义：自动预算仍是 max_attempts，但判断时看 `attempts - resume_count`；
-- 每次人工恢复把执行额度上限抬高 1，上界由 resume_count <= max_attempts 兜住 ——
-- 人工介入最多把额度翻一倍，不可能变成无限重试。
ALTER TABLE "generation_tasks" DROP CONSTRAINT "generation_tasks_attempt_limit_check";--> statement-breakpoint
ALTER TABLE "generation_tasks" ADD COLUMN "resume_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "generation_tasks" ADD CONSTRAINT "generation_tasks_resume_count_check" CHECK ("generation_tasks"."resume_count" >= 0 AND "generation_tasks"."resume_count" <= "generation_tasks"."max_attempts");--> statement-breakpoint
ALTER TABLE "generation_tasks" ADD CONSTRAINT "generation_tasks_attempt_limit_check" CHECK ("generation_tasks"."attempts" <= "generation_tasks"."max_attempts" + "generation_tasks"."resume_count");
