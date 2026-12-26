"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  createIdempotencyKey,
  getImageTaskCatalog,
  getWorkflowRunDetail,
  getWorkflowTemplates,
  submitWorkflowRun,
} from "../taskClient.js";

// These explicit 503 responses are issued before authentication and any task write.
// A generic 503 or a network failure must keep the original attempt for safe replay.
const SUBMISSION_GATE_CODES = new Set([
  "WORKFLOW_CHARGED_SUBMISSION_DISABLED",
  "CHARGED_DB_CATALOG_DISABLED",
  "WORKFLOW_SPECIAL_HOST_UNSUPPORTED",
  "LOCAL_MOCK_ROUTING_FORBIDDEN",
]);

const copy = {
  zh: {
    title: "内置工作流", refresh: "刷新目录", retry: "重试", loading: "正在读取模板…", refreshing: "正在刷新目录…",
    empty: "暂无已发布的内置模板。", templatesFailed: "工作流模板加载失败，请重试。",
    login: "登录已失效，请重新登录。", signIn: "重新登录", forbidden: "当前账号无权访问，请检查登录和验证状态。",
    preview: "固定模板", input: "文字提示词", promptPlaceholder: "描述你希望生成的图片内容…", model: "图片模型", output: "生成结果",
    settings: "默认设置", aspectRatio: "画面比例", qualityTier: "清晰度", outputCount: "数量", oneImage: "1 张",
    outputEmpty: "完成后，生成的图片会显示在这里。", refreshEmpty: "暂无已发布的模板，当前内容已保留。刷新目录后可再试。",
    modelsLoading: "正在读取可用模型…", modelsEmpty: "暂无可用的文生图模型。",
    modelsFailed: "模型目录加载失败，请重试。", hint: "运行后将在结果区显示任务进度。", modelNotListed: "本次请求的模型已不在当前目录。",
    run: "运行工作流", submitting: "正在提交…",
    queued: "任务排队中…", running: "工作流正在运行…", success: "工作流已完成。",
    failed: "工作流执行失败。", cancelled: "工作流已取消。", unavailable: "任务已完成，但结果图片当前不可用。",
    noResult: "任务没有生成可展示的图片。", submitFailed: "提交未能确认。请使用同一请求重试，避免重复创建任务。",
    submitDisabled: "当前环境未开放工作流提交，未创建任务。请在提交开放后重新打开页面。",
    retryBlocked: "当前环境未开放工作流提交，先前的请求仍未核实。请保留此页面，待提交开放后再用同一请求核对。",
    queryFailed: "暂时无法读取工作流状态。可以重新查询，不会重新提交任务。", retrySubmit: "用同一请求重试",
    retryQuery: "重新查询状态", promptRequired: "请先填写提示词。", resultAlt: "工作流生成结果",
    unknown: "上游提交状态待核实；系统不会自动重新提交。请使用同一请求重试以安全核对。",
  },
  en: {
    title: "Built-in workflows", refresh: "Refresh catalog", retry: "Retry", loading: "Loading templates…", refreshing: "Refreshing catalog…",
    empty: "No published templates yet.", templatesFailed: "Could not load workflow templates. Please try again.",
    login: "Your session has expired.", signIn: "Sign in again", forbidden: "Check your account access and verification status.",
    preview: "Fixed template", input: "Text prompt", promptPlaceholder: "Describe the image you want to create…", model: "Image model", output: "Result",
    settings: "Default settings", aspectRatio: "Aspect ratio", qualityTier: "Quality", outputCount: "Count", oneImage: "1 image",
    outputEmpty: "Your generated image will appear here when ready.", refreshEmpty: "No published templates are available. Your current work was kept; refresh to try again.",
    modelsLoading: "Loading available models…", modelsEmpty: "No text-to-image models available.",
    modelsFailed: "Could not load the model catalog. Please try again.", hint: "The result panel will show your progress after you run the workflow.", modelNotListed: "The model used for this request is no longer listed.",
    run: "Run workflow", submitting: "Submitting…",
    queued: "Task is queued…", running: "Workflow is running…", success: "Workflow completed.",
    failed: "Workflow execution failed.", cancelled: "Workflow was cancelled.", unavailable: "The task completed, but its image is currently unavailable.",
    noResult: "The task did not produce a displayable image.", submitFailed: "Submission could not be confirmed. Retry the same request to avoid creating a duplicate task.",
    submitDisabled: "Workflow submission is disabled in this environment. No task was created. Reopen this page once submissions are enabled.",
    retryBlocked: "Workflow submission is disabled here, and the earlier request is still unconfirmed. Keep this page open and check with the same request once submissions are enabled.",
    queryFailed: "Workflow status is temporarily unavailable. You can query again without resubmitting.", retrySubmit: "Retry same request",
    retryQuery: "Query status again", promptRequired: "Enter a prompt first.", resultAlt: "Workflow result",
    unknown: "The upstream submission status needs verification; no automatic resubmission was made. Retry the same request to check safely.",
  },
};

// Directory refreshes keep each mounted card alive so its prompt and run state survive.
export default function BuiltinWorkflowStudio({ locale = "zh" }) {
  return <TemplateList text={copy[locale] ?? copy.zh} />;
}

function TemplateList({ text }) {
  const [revision, setRevision] = useState(0);
  const [view, setView] = useState({ status: "loading", templates: [], models: [] });
  function refresh() {
    setView(current => ({ ...current, status: current.templates.length ? "refreshing" : "loading" }));
    setRevision(n => n + 1);
  }

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    async function load() {
      let templates = [];
      try {
        templates = await getWorkflowTemplates({ signal });
        if (signal.aborted) return;
        if (!templates.length) {
          // Keep existing drafts/runs visible, but do not authorize a new run from an empty catalog.
          setView(current => ({ status: current.templates.length ? "refreshEmpty" : "empty", templates: current.templates, models: current.models }));
          return;
        }
        setView(current => ({ status: "modelsLoading", templates, models: current.models }));
        const models = await getImageTaskCatalog({ signal });
        if (!signal.aborted) setView({ status: models.length ? "ready" : "modelsEmpty", templates, models });
      } catch (error) {
        if (signal.aborted) return;
        if (error.status === 401 || error.status === 403) {
          setView({ status: error.status === 401 ? "login" : "forbidden", templates: [], models: [] });
          return;
        }
        setView(current => ({
          status: templates.length ? "modelsFailed" : "templatesFailed",
          templates: current.templates.length ? current.templates : templates,
          models: current.models,
        }));
      }
    }
    load();
    return () => controller.abort();
  }, [revision]);

  const { status, templates, models } = view;
  const busy = status === "loading" || status === "modelsLoading" || status === "refreshing";
  const failed = status === "templatesFailed" || status === "modelsFailed" || status === "forbidden" || status === "refreshEmpty";
  return (
    <section className="h-full overflow-y-auto p-4 sm:p-8 text-ink-1" aria-label={text.title} aria-busy={busy}>
      <div className="mx-auto max-w-4xl">
        <header className="mb-6 flex items-center justify-between gap-3">
          <h1 className="text-xl font-semibold">{text.title}</h1>
          {status !== "login" && <button type="button" className="rounded-lg border border-line-strong px-4 py-2 text-sm hover:border-primary disabled:opacity-50" disabled={busy} onClick={refresh}>
            {failed ? text.retry : text.refresh}
          </button>}
        </header>
        {status === "refreshing" && <p role="status" className="mb-3 text-sm text-ink-2">{text.refreshing}</p>}
        {status === "refreshEmpty" && templates.length > 0 && <p role="alert" className="mb-3 rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm text-ink-2">{text.refreshEmpty}</p>}
        {!templates.length && <p role={failed || status === "login" ? "alert" : "status"} className="rounded-xl border border-line bg-surface-1 px-4 py-12 text-center text-sm text-ink-2">
          {text[status]} {status === "login" && <a className="text-primary underline" href="/login">{text.signIn}</a>}
        </p>}
        {templates.map(template => <TemplateCard key={`${template.templateId}@${template.templateVersion}`} template={template} text={text} models={models} status={status} />)}
      </div>
    </section>
  );
}

function terminalView(detail) {
  if (detail.task.status === "failed") return { status: "failed", detail };
  if (detail.task.status === "cancelled") return { status: "cancelled", detail };
  if (detail.result.status === "available") return { status: "success", detail };
  if (detail.result.status === "unavailable") return { status: "unavailable", detail };
  if (detail.result.status === "not_produced") return { status: "noResult", detail };
  return null;
}

function TemplateCard({ template, text, models, status }) {
  const runReasonId = useId();
  const [selection, setSelection] = useState("");
  const [prompt, setPrompt] = useState("");
  const [runState, setRunState] = useState({ status: "idle" });
  const attemptRef = useRef(null);
  const submitControllerRef = useRef(null);
  const selected = models.find(model => model.logicalModelId === selection) ?? models[0];
  const pending = runState.status === "submitting" || runState.status === "polling";
  const attemptLocked = attemptRef.current !== null;

  useEffect(() => () => submitControllerRef.current?.abort(), []);

  useEffect(() => {
    if (runState.status !== "polling" || !runState.runId) return undefined;
    const controller = new AbortController();
    let timer = null;
    async function poll() {
      try {
        const detail = await getWorkflowRunDetail({ runId: runState.runId, signal: controller.signal });
        if (controller.signal.aborted) return;
        const finished = terminalView(detail);
        if (finished) {
          setRunState(finished);
          return;
        }
        setRunState(current => ({ ...current, detail }));
        timer = setTimeout(poll, 1500);
      } catch (error) {
        if (controller.signal.aborted) return;
        setRunState({ status: "queryError", runId: runState.runId, code: error.code ?? null });
      }
    }
    poll();
    return () => {
      controller.abort();
      if (timer !== null) clearTimeout(timer);
    };
  }, [runState.status, runState.runId]);

  async function submit() {
    if (!selected || !prompt.trim() || pending || runState.status === "submissionDisabled") return;
    let attempt = attemptRef.current;
    const retrying = attempt !== null;
    if (!attempt) {
      attempt = {
        templateId: template.templateId,
        templateVersion: template.templateVersion,
        prompt: prompt.trim(),
        logicalModelId: selected.logicalModelId,
        idempotencyKey: createIdempotencyKey(),
      };
      attemptRef.current = attempt;
    }
    const controller = new AbortController();
    submitControllerRef.current = controller;
    setRunState({ status: "submitting" });
    try {
      const accepted = await submitWorkflowRun({ ...attempt, signal: controller.signal });
      if (controller.signal.aborted) return;
      controller.abort();
      attemptRef.current = null;
      submitControllerRef.current = null;
      setPrompt(attempt.prompt);
      setSelection(attempt.logicalModelId);
      setRunState({ status: "polling", runId: accepted.workflow.runId, taskId: accepted.task.id, detail: null });
    } catch (error) {
      if (controller.signal.aborted) return;
      controller.abort();
      submitControllerRef.current = null;
      if (error.status === 503 && SUBMISSION_GATE_CODES.has(error.code)) {
        // A refusal of this retry says nothing about whether an earlier attempt committed.
        if (retrying) {
          setRunState({ status: "submissionError", gateBlocked: true });
        } else {
          attemptRef.current = null;
          setRunState({ status: "submissionDisabled" });
        }
        return;
      }
      setRunState({ status: "submissionError", code: error.code ?? null });
    }
  }

  function retryQuery() {
    if (runState.runId) setRunState({ status: "polling", runId: runState.runId, detail: null });
  }

  const statusText = runState.status === "submitting" ? text.submitting
    : runState.status === "polling" ? (runState.detail?.task.status === "running" ? text.running : text.queued)
      : runState.status === "success" ? text.success
        : runState.status === "failed" ? (runState.detail?.task.errorCode === "PROVIDER_SUBMISSION_UNKNOWN" ? text.unknown : text.failed)
          : runState.status === "cancelled" ? text.cancelled
            : runState.status === "unavailable" ? text.unavailable
              : runState.status === "noResult" ? text.noResult
                : runState.status === "submissionDisabled" ? text.submitDisabled
                  : runState.status === "submissionError" ? (runState.gateBlocked ? text.retryBlocked : runState.code === "PROVIDER_SUBMISSION_UNKNOWN" ? text.unknown : text.submitFailed)
                    : runState.status === "queryError" ? text.queryFailed : null;

  const catalogConfirmed = status === "ready" || status === "modelsEmpty";
  const canRun = Boolean(catalogConfirmed && selected && prompt.trim() && !pending && !["success", "failed", "cancelled", "unavailable", "noResult", "queryError", "submissionDisabled"].includes(runState.status));
  const runDisabledReason = !catalogConfirmed
    ? status === "refreshing" ? text.refreshing
      : status === "refreshEmpty" ? text.refreshEmpty
        : status === "modelsFailed" ? text.modelsFailed
          : status === "templatesFailed" ? text.templatesFailed : text.modelsLoading
    : !selected ? text.modelsEmpty
      : !prompt.trim() ? text.promptRequired
        : pending ? (statusText ?? text.submitting)
          : !canRun ? (statusText ?? text.modelNotListed) : null;
  const runDisabled = !canRun && runState.status !== "submissionError";
  return (
    <article className="mb-4 rounded-2xl border border-line bg-surface-1 p-4 sm:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="break-words text-lg font-semibold">{template.displayName}</h2>
        <span className="text-xs text-ink-3">v{template.templateVersion}</span>
        <span className="rounded-md bg-surface-3 px-2 py-1 text-xs text-ink-2">{text.preview}</span>
      </div>
      <ol className="my-6 grid items-start gap-3 text-sm lg:grid-cols-[1.05fr_0.8fr_1.25fr]">
        <li className="min-w-0">
          <label className="block">
            <span className="mb-2 block text-xs text-ink-3">01 · {text.input}</span>
            <textarea
              className="min-h-40 w-full resize-y rounded-xl border border-line-strong bg-surface-1 p-3 text-ink-1 placeholder:text-ink-3 focus:border-primary disabled:opacity-60"
              value={prompt}
              maxLength={4096}
              placeholder={text.promptPlaceholder}
              disabled={pending || attemptLocked}
              onChange={event => setPrompt(event.target.value)}
            />
          </label>
        </li>
        <li className="min-w-0 rounded-xl border border-line bg-surface-2 p-4">
          <label className="block">
            <span className="mr-2 text-xs text-ink-3">02</span>{text.model}
            {selected && <select className="mt-3 block w-full min-w-0 rounded-lg border border-line-strong bg-surface-1 p-2 text-ink-1 focus:border-primary disabled:opacity-60" value={selected.logicalModelId} disabled={pending || attemptLocked || status === "refreshing"} onChange={event => setSelection(event.target.value)}>
              {models.map(model => <option key={model.logicalModelId} value={model.logicalModelId}>{model.displayName}</option>)}
            </select>}
          </label>
          {!selected && <p role={status === "modelsFailed" ? "alert" : "status"} className="mt-2 text-sm text-ink-2">{text[status]}</p>}
          <div className="mt-5 border-t border-line pt-4">
            <h3 className="text-xs font-medium text-ink-2">{text.settings}</h3>
            <dl className="mt-3 grid gap-2 text-xs">
              <div className="flex justify-between gap-3"><dt className="text-ink-3">{text.aspectRatio}</dt><dd className="font-medium text-ink-1">1:1</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-ink-3">{text.qualityTier}</dt><dd className="font-medium text-ink-1">1k</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-ink-3">{text.outputCount}</dt><dd className="font-medium text-ink-1">{text.oneImage}</dd></div>
            </dl>
          </div>
        </li>
        <li className="min-w-0 rounded-xl border border-line bg-surface-2 p-4">
          <div className="flex items-center gap-2"><span className="text-xs text-ink-3">03</span><h3 className="font-medium text-ink-1">{text.output}</h3></div>
          <div className="mt-3 flex aspect-square min-h-48 items-center justify-center overflow-hidden rounded-lg border border-line bg-surface-1 p-3 text-center text-sm text-ink-2" aria-live="polite">
            {runState.status === "success"
              ? <img className="h-full w-full object-contain" src={runState.detail.result.contentUrl} alt={text.resultAlt} />
              : <p>{statusText ?? text.outputEmpty}</p>}
          </div>
        </li>
      </ol>
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <p id={runReasonId} role="status" aria-live="polite" className="text-xs text-ink-3">{statusText ?? (canRun ? text.hint : runDisabledReason)}</p>
        <div className="flex flex-wrap items-center gap-2">
          {runState.status === "queryError" && <button type="button" className="rounded-lg border border-line-strong px-4 py-2 text-sm hover:border-primary" onClick={retryQuery}>{text.retryQuery}</button>}
          <button
            type="button"
            disabled={runDisabled}
            aria-describedby={runDisabled ? runReasonId : undefined}
            className="rounded-lg bg-primary px-4 py-2 text-sm text-on-primary disabled:cursor-not-allowed disabled:bg-surface-3 disabled:text-ink-3"
            onClick={submit}
          >
            {runState.status === "submitting" ? text.submitting : runState.status === "submissionError" ? text.retrySubmit : text.run}
          </button>
        </div>
      </footer>
      {runState.status === "submissionError" && <p role="alert" className="mt-3 text-sm text-danger">{statusText}</p>}
      {runState.status === "queryError" && <p role="alert" className="mt-3 text-sm text-danger">{statusText}</p>}
      {["failed", "cancelled", "unavailable", "noResult"].includes(runState.status) && <p role="status" className="mt-3 text-sm text-ink-2">{statusText}</p>}
    </article>
  );
}
