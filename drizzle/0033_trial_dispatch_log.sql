-- #170 试跑派发日志：一行 = 一次真实上游 HTTP 派发（不是一次逻辑调用）。
-- 用途只有一个：事后能回答"这个许可下 submit/query/download 各真正发了几次请求"。
-- 不是远端调用结果账本，也不是幂等证据；不含凭据、URL、请求体或响应内容。
CREATE TABLE "trial_dispatch_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"permit_id" text NOT NULL,
	"operation" text NOT NULL,
	"sequence" integer NOT NULL,
	"dispatched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trial_dispatch_log_permit_check" CHECK (char_length("trial_dispatch_log"."permit_id") BETWEEN 1 AND 128),
	CONSTRAINT "trial_dispatch_log_operation_check" CHECK ("trial_dispatch_log"."operation" IN ('submit', 'query', 'download')),
	CONSTRAINT "trial_dispatch_log_sequence_check" CHECK ("trial_dispatch_log"."sequence" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "trial_dispatch_log_dispatch_unique" ON "trial_dispatch_log" USING btree ("permit_id","operation","sequence");