-- #170 派发日志补 task_id：让"每次派发"能落到具体任务上，从而与 provider_calls.task_id 对账。
-- 在此之前两侧没有任何共同键，所谓交叉对账只能按 permit 聚合，逐任务核对无从做起。
-- 刻意允许 NULL：task_id 只有调用方显式传入才写得进来；若设为 NOT NULL，
-- 任何漏传 taskId 的适配器都会让真实请求被拒 —— 对账字段不该成为派发的前置条件。
-- 对账工具因此必须把 NULL 行单独报出，不能默认合并进任务口径。
ALTER TABLE "trial_dispatch_log" ADD COLUMN "task_id" uuid;--> statement-breakpoint
CREATE INDEX "trial_dispatch_log_task_idx" ON "trial_dispatch_log" USING btree ("task_id");
