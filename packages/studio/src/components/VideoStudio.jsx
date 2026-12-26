"use client";

import { useState, useEffect, useRef, useCallback, useMemo, useId } from "react";
import toast, { Toaster } from "react-hot-toast";
import { uploadFile } from "../muapi.js";
import { createVideoTask, getVideoTaskCatalog, waitForVideoTask, deleteAsset, assetIdFromResultUrl } from "../taskClient.js";
import useStudioHistory from "../useStudioHistory.js";
import { invalidateAssets } from '../assetInvalidations.js';
import { formatErrorMessage } from "../utils/formatError.js";
import { scopedPersistKey } from "../persistKey.js";
import DrawModal from "./DrawModal.jsx";
import ModelParameterControls from "./ModelParameterControls.jsx";
import { VideoOptionControl, VideoSettingsControl } from "./VideoModelControls.jsx";
import MobileGenerationActions, {
  GenerationCopyButtons,
} from "./MobileGenerationActions.jsx";
import {
  t2vModels,
  getAspectRatiosForVideoModel,
  getDurationsForModel,
  getResolutionsForVideoModel,
  getAspectRatiosForI2VModel,
  getDurationsForI2VModel,
  getResolutionsForI2VModel,
  getEffectsForI2VModel,
  getDefaultEffectForI2VModel,
} from "../models.js";
import {
  getFamilyVariant,
  videoModelCatalog,
  videoModelMenuEntries as videoModelPickerEntries,
  videoModelMenuEntryByVariantId as videoModelPickerEntryByVariantId,
} from "../modelFamilies.js";
import { getSeedanceEndpointResolution, getSeedanceToolConfiguration } from "../seedanceModels.js";
import { getVeoToolConfiguration } from "../veoModels.js";
import { getGroupedVideoConfiguration, getGroupedVideoCopyKey, getGroupedVideoVariantOptions } from "../groupedVideoModels.js";
import {
  getVideoCommonOptions,
  getVideoCommonValues,
  buildVideoCommonPayload,
} from "../videoModelParameters.js";
import {
  getGroupedVideoResolutionOptions,
  planGroupedVideoSelection,
  getGroupedVideoSelectionAdjustments,
} from "../groupedVideoParameters.js";
import { migrateSeedanceResolutionSelection } from "../seedanceParameters.js";
import { getVideoAspectRatioLabel, getVideoDurationLabel, getVideoModeDescription } from "../videoModelCopy.js";
import {
  buildReferenceParams,
  getModelMediaCapabilities,
  recordGenerationSource,
  shouldDisableVideoPrompt,
} from "../modelCapabilities.js";
import {
  buildSupplementalInputPayload,
  createModelParameterValues,
  getSupplementalModelInputs,
  mergeModelParameterValues,
} from "../modelParameters.js";
import { getCompatibleContinuationSources, getContinuationConfig, isContinuationSourceModel } from "../videoToolCapabilities.js";
import {
  appendVideoWorkflowMedia,
  buildVideoWorkflowMediaParams,
  getVideoWorkflowControlLabel,
  getVideoWorkflowControlState,
  getVideoWorkflowDraftKey,
  getVideoWorkflowFamily,
  getVideoWorkflowMediaConfig,
  getVideoWorkflowMediaSlots,
  migrateVideoWorkflowMediaDrafts,
  getVideoWorkflowSlotRemaining,
  inferVideoWorkflowId,
  legacyVideoMediaToWorkflowDraft,
  projectVideoWorkflowMedia,
  removeVideoWorkflowMedia,
  resolvePersistedVideoWorkflowSelection,
  resolveVideoBaseVariant,
  resolveVideoWorkflowVariant,
  validateVideoWorkflowMedia,
} from "../videoWorkflows.js";
import {
  PROMPT_CONTROL_LABEL_CLASS,
  PROMPT_MEDIA_PREVIEW_CLASS,
  PromptAspectRatioIcon,
  PromptAction,
  PromptChevronIcon,
  PromptComposer,
  PromptControls,
  PromptFooter,
  PromptMenuItem,
  PromptMenuList,
  PromptPopover,
  PromptPopoverHeader,
  PromptDurationIcon,
  PromptQualityIcon,
  PromptTextarea,
  promptControlClassName,
  promptMediaButtonClassName,
} from "./prompt/PromptComposer.jsx";
import usePromptMenu from "./prompt/usePromptMenu.js";
import en from "../messages/en/videoStudio.json";
import zh from "../messages/zh/videoStudio.json";
import { resolveCopy } from "../i18nUtils";
import ConfirmDialog from "./ui/ConfirmDialog.jsx";
import { getConfirmCopy } from "../confirmCopy.js";

async function downloadFile(url, filename) {
  try {
    const response = await fetch(url);
    const blob = await response.blob();
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(blobUrl);
  } catch {
    window.open(url, "_blank");
  }
}

function mergeReferenceUrls(current, incoming, limit) {
  return [...new Set([...current, ...incoming])].slice(0, limit);
}

const EMPTY_WORKFLOW_MEDIA_DRAFT = Object.freeze({});

function workflowContextKey(familyId, workflowId) {
  return `${familyId}:${workflowId || "base"}`;
}

function isSameSelection(left, right) {
  return (
    left?.selectedFamilyId === right?.selectedFamilyId &&
    left?.selectedModel === right?.selectedModel &&
    left?.selectedWorkflowId === right?.selectedWorkflowId
  );
}

function ReferenceMediaLabel({ label, required = false }) {
  if (!label) return null;
  return (
    <span
      className={`flex min-h-6 max-w-[88px] items-start justify-center text-balance text-center text-[10px] font-semibold leading-3 ${
        required ? "text-ink-3" : "text-ink-3"
      }`}
    >
      {label}
      {required && (
        <span className="ml-0.5 text-primary" aria-hidden="true">
          *
        </span>
      )}
    </span>
  );
}

function ReferencePreview({
  type,
  url,
  index,
  onRemove,
  label = null,
  description = null,
  copy = en,
}) {
  const mediaLabel = label || (type === "image" ? copy.media.image : type === "video" ? copy.media.video : copy.media.audio);
  const actionLabel = description || mediaLabel;
  return (
    <div className="flex min-w-[60px] flex-col items-center gap-1.5">
      <div className={PROMPT_MEDIA_PREVIEW_CLASS}>
        {type === "image" ? (
          <img src={url} alt="" className="w-full h-full object-cover" />
        ) : type === "video" ? (
          <video src={url} className="w-full h-full object-cover" muted />
        ) : (
          <div className="w-full h-full flex items-center justify-center bg-white/5 text-primary">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <path d="M9 18V5l10-2v13" />
              <circle cx="6" cy="18" r="3" />
              <circle cx="16" cy="16" r="3" />
            </svg>
          </div>
        )}
        <button
          type="button"
          aria-label={`${copy.media.removePrefix} ${actionLabel}`}
          title={`${copy.media.removePrefix} ${actionLabel}`}
          onClick={() => onRemove(index)}
          className="absolute top-0.5 right-0.5 w-4 h-4 bg-black/60 hover:bg-black rounded-full flex items-center justify-center text-ink-2 hover:text-ink-1 text-[8px] border border-line"
        >
          ×
        </button>
      </div>
      <ReferenceMediaLabel label={mediaLabel} />
    </div>
  );
}

function ReferenceUploadButton({
  inputRef,
  accept,
  multiple,
  onChange,
  onClick,
  title,
  uploading,
  progress,
  type,
  label = null,
  required = false,
  disabled = false,
  copy = en,
}) {
  const localInputRef = useRef(null);
  const resolvedInputRef = inputRef || localInputRef;
  const announcedProgress = Math.min(
    100,
    Math.max(0, Math.floor(progress / 10) * 10),
  );
  const [isUploadDragging, setIsUploadDragging] = useState(false);
  const uploadDragCounterRef = useRef(0);

  const acceptPrefixes = (accept || "")
    .split(",")
    .map((token) => token.trim())
    .filter(Boolean);
  const fileMatchesAccept = (file) => {
    if (acceptPrefixes.length === 0) return true;
    return acceptPrefixes.some((token) => {
      if (token.endsWith("/*")) {
        return file.type?.startsWith(token.slice(0, -1));
      }
      if (token.startsWith(".")) {
        return file.name?.toLowerCase().endsWith(token.toLowerCase());
      }
      return file.type === token;
    });
  };

  const handleUploadDragEnter = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (disabled || uploading) return;
    uploadDragCounterRef.current += 1;
    if (e.dataTransfer?.items && e.dataTransfer.items.length > 0) {
      setIsUploadDragging(true);
    }
  };

  const handleUploadDragLeave = (e) => {
    e.preventDefault();
    e.stopPropagation();
    uploadDragCounterRef.current -= 1;
    if (uploadDragCounterRef.current <= 0) {
      uploadDragCounterRef.current = 0;
      setIsUploadDragging(false);
    }
  };

  const handleUploadDragOver = (e) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const handleUploadDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    uploadDragCounterRef.current = 0;
    setIsUploadDragging(false);
    if (disabled || uploading) return;
    const droppedFiles = Array.from(e.dataTransfer?.files || []).filter(
      fileMatchesAccept,
    );
    if (droppedFiles.length === 0) return;
    const filesToUse = multiple ? droppedFiles : [droppedFiles[0]];
    onChange?.({ target: { files: filesToUse, value: "" } });
  };

  return (
    <div
      className={
        label
          ? "relative flex min-w-[60px] flex-col items-center gap-1.5"
          : "relative"
      }
    >
      <input
        ref={resolvedInputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        className="hidden"
        onChange={onChange}
      />
      <button
        type="button"
        title={title}
        aria-label={title}
        aria-busy={uploading || undefined}
        disabled={disabled}
        onClick={onClick || (() => resolvedInputRef.current?.click())}
        onDragEnter={handleUploadDragEnter}
        onDragLeave={handleUploadDragLeave}
        onDragOver={handleUploadDragOver}
        onDrop={handleUploadDrop}
        className={`${promptMediaButtonClassName()} disabled:cursor-not-allowed disabled:opacity-50${
          isUploadDragging ? " ring-2 ring-primary border-primary bg-primary/10" : ""
        }`}
      >
        {uploading ? (
          <div className="flex flex-col items-center justify-center w-full h-full absolute inset-0 bg-black/80 z-20">
            <svg className="w-8 h-8 -rotate-90">
              <circle cx="16" cy="16" r="14" stroke="currentColor" strokeWidth="2" fill="transparent" className="text-ink-3" />
              <circle
                cx="16"
                cy="16"
                r="14"
                stroke="currentColor"
                strokeWidth="2"
                fill="transparent"
                strokeDasharray={88}
                strokeDashoffset={88 - (88 * progress) / 100}
                className="text-primary transition-all duration-300"
              />
            </svg>
            <span className="absolute text-[9px] font-black text-primary leading-none">{progress}%</span>
          </div>
        ) : type === "video" ? (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" className="text-ink-3 group-hover:text-primary transition-colors">
            <polygon points="23 7 16 12 23 17 23 7" />
            <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
          </svg>
        ) : type === "audio" ? (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="text-ink-3 group-hover:text-primary transition-colors">
            <path d="M9 18V5l10-2v13" />
            <circle cx="6" cy="18" r="3" />
            <circle cx="16" cy="16" r="3" />
          </svg>
        ) : (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="text-ink-3 group-hover:text-primary transition-colors">
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
        )}
      </button>
      <span
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {uploading ? copy.upload.uploadingProgress.replace('{title}', title).replace('{progress}', announcedProgress) : ""}
      </span>
      <ReferenceMediaLabel label={label} required={required} />
    </div>
  );
}

// ── SVG icons (kept inline to avoid extra deps) ───────────────────────────────

const CheckSvg = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="var(--cyan)"
    strokeWidth="4"
  >
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const VideoIconSvg = ({ className }) => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    className={className}
  >
    <polygon points="23 7 16 12 23 17 23 7" />
    <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
  </svg>
);

const VideoReadySvg = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    className="text-primary"
  >
    <polygon points="23 7 16 12 23 17 23 7" />
    <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
    <polyline points="7 10 10 13 15 8" stroke="var(--cyan)" strokeWidth="2.5" />
  </svg>
);

// ── Dropdown components ───────────────────────────────────────────────────────

const PROVIDER_LOGOS = {
  openai: "https://cdn.muapi.ai/models/openai.png",
  google: "https://cdn.muapi.ai/models/gemini.png",
  kling: "https://cdn.muapi.ai/models/kling.png",
  alibaba: "https://cdn.muapi.ai/models/alibaba.png",
  bytedance: "https://cdn.muapi.ai/models/bytedance.png",
  blackforest: "https://cdn.muapi.ai/models/bfl.png",
  minimax: "https://cdn.muapi.ai/models/minimax.png",
  suno: "https://cdn.muapi.ai/models/suno.png",
  anthropic: "https://cdn.muapi.ai/models/claude.png",
  meshy: "https://cdn.muapi.ai/models/meshy-3.png",
  tripo3d: "https://cdn.muapi.ai/models/tripo3d.png",
  grok: "https://cdn.muapi.ai/models/xai.png",
  muapi: "https://cdn.muapi.ai/models/muapi.png",
  midjourney: "https://cdn.muapi.ai/models/midjourney.png",
  vidu: "https://cdn.muapi.ai/models/vidu.png",
  runway: "https://cdn.muapi.ai/models/runway.png",
  luma: "https://cdn.muapi.ai/models/luma.png",
  ideogram: "https://cdn.muapi.ai/models/ideogram.png",
  leonardoai: "https://cdn.muapi.ai/models/leonardoai.png",
  hunyuan: "https://cdn.muapi.ai/models/hunyuan.png",
  hidream: "https://cdn.muapi.ai/models/hidream.png",
  lightricks: "https://cdn.muapi.ai/models/lightricks.png",
  pixverse: "https://cdn.muapi.ai/models/pixverse.png",
  reve: "https://cdn.muapi.ai/models/reve.png",
  stability: "https://cdn.muapi.ai/models/stability.png"
};

const invertLogos = ['openai', 'blackforest', 'runway', 'ideogram', 'lightricks', 'grok'];

function seedanceToolLabel(tool, copy, includeAction = false) {
  return [
    includeAction ? copy.seedance.toolNames[tool.group] : null,
    copy.seedance.toolVariants[tool.variant],
    tool.resolution,
  ].filter(Boolean).join(" · ");
}

function ModelDropdown({ selectedModel, onSelect, onClose, copy = en }) {
  const [search, setSearch] = useState("");
  const selectedEntry = videoModelPickerEntryByVariantId.get(selectedModel);
  const selectedModelProvider = selectedEntry?.family.provider || "all";
  const modelCategories = [
    {
      id: "all",
      label: copy.categories.all,
      entries: videoModelPickerEntries,
    },
    {
      id: "t2v",
      label: copy.categories.t2v,
      entries: videoModelPickerEntries.filter((entry) => entry.variantsByMode.t2v && !getVeoToolConfiguration(entry.defaultVariant.model.id)),
    },
    {
      id: "i2v",
      label: copy.categories.i2v,
      entries: videoModelPickerEntries.filter((entry) => entry.variantsByMode.i2v),
    },
    {
      id: "v2v",
      label: copy.categories.v2v,
      entries: videoModelPickerEntries.filter((entry) => entry.variantsByMode.v2v || getVeoToolConfiguration(entry.defaultVariant.model.id)),
    },
  ];
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [selectedProvider, setSelectedProvider] = useState(
    () => selectedModelProvider,
  );
  const activeCategory = modelCategories.find((category) => category.id === selectedCategory) || modelCategories[0];
  const modelEntries = activeCategory.entries;

  const activeItemRef = useRef(null);

  useEffect(() => {
    // Automatically scroll the active model into view when opening
    if (activeItemRef.current) {
      activeItemRef.current.scrollIntoView({ block: "nearest" });
    }
  }, []);

  const getProviderStyle = (provider) => {
    switch (provider) {
      case "grok":
        return { text: "xI", bg: "bg-surface-3 text-ink-2 border-line-strong" };
      case "openai":
        return { text: "O", bg: "bg-surface-3 text-ink-2 border-line-strong" };
      case "google":
        return { text: "G", bg: "bg-surface-3 text-ink-2 border-line-strong" };
      case "blackforest":
        return { text: "BF", bg: "bg-surface-3 text-ink-2 border-line-strong" };
      case "bytedance":
        return { text: "BD", bg: "bg-surface-3 text-ink-2 border-line-strong" };
      case "midjourney":
        return { text: "MJ", bg: "bg-surface-3 text-ink-2 border-line-strong" };
      case "kling":
        return { text: "KL", bg: "bg-surface-3 text-ink-2 border-line-strong" };
      case "vidu":
        return { text: "VD", bg: "bg-surface-3 text-ink-2 border-line-strong" };
      case "minimax":
        return { text: "MX", bg: "bg-surface-3 text-ink-2 border-line-strong" };
      case "ideogram":
        return { text: "ID", bg: "bg-surface-3 text-ink-2 border-line-strong" };
      case "luma":
        return { text: "LM", bg: "bg-surface-3 text-ink-2 border-line-strong" };
      case "alibaba":
        return { text: "AL", bg: "bg-surface-3 text-ink-2 border-line-strong" };
      case "leonardoai":
        return { text: "LE", bg: "bg-surface-3 text-ink-2 border-line-strong" };
      case "stability":
        return { text: "SD", bg: "bg-surface-3 text-ink-2 border-line-strong" };
      default:
        const name = provider ? provider.toUpperCase() : "AI";
        return { text: name.substring(0, 2), bg: "bg-primary/10 text-primary border-primary/25" };
    }
  };

  // Dynamically compute list of providers from the input models lists
  const availableProviders = [];
  const seenProviders = new Set();
  
  modelEntries.forEach(({ family }) => {
    const pId = family.provider || 'muapi';
    const pName = family.provider_name || 'Muapi';
    if (!seenProviders.has(pId)) {
      seenProviders.add(pId);
      availableProviders.push({ id: pId, name: pName });
    }
  });

  const lf = search.toLowerCase();

  const filtered = modelEntries.filter((entry) => {
    const { family } = entry;
    // 1. Filter by provider tab
    if (selectedProvider !== "all") {
      const pId = family.provider || 'muapi';
      if (pId !== selectedProvider) return false;
    }
    // 2. Filter by search query
    return entry.searchText.includes(lf);
  });
  const selectedTool = getSeedanceToolConfiguration(selectedModel);
  const selectedVeoTool = getVeoToolConfiguration(selectedModel);
  const mainEntries = [];
  const seedanceToolsByGroup = { continueGenerated: [], removeWatermark: [] };
  const veoTools = [];
  for (const entry of filtered) {
    const tool = getSeedanceToolConfiguration(entry.defaultVariant.model.id);
    const veoTool = getVeoToolConfiguration(entry.defaultVariant.model.id);
    if (tool) seedanceToolsByGroup[tool.group][tool.order] = entry;
    else if (veoTool) veoTools[veoTool.order] = entry;
    else mainEntries.push(entry);
  }

  const getIconColor = (family) => {
    if (family.id.includes("kling")) return "bg-surface-3 text-ink-2 border-line-strong";
    if (family.id.includes("veo")) return "bg-surface-3 text-ink-2 border-line-strong";
    if (family.id.includes("sora")) return "bg-surface-3 text-ink-2 border-line-strong";
    return "bg-primary/10 text-primary border-primary/10";
  };

  const renderItem = (entry, label = entry.name) => {
    const { family } = entry;
    const isSelected = selectedEntry === entry;
    return (
    <button
      type="button"
      key={entry.id}
      aria-pressed={isSelected}
      ref={isSelected ? activeItemRef : null}
      className={`flex w-full text-left items-center justify-between p-3.5 hover:bg-white/5 rounded-2xl cursor-pointer transition-all border border-transparent hover:border-line focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary ${isSelected ? "bg-white/5 border-line" : ""}`}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(entry, activeCategory.id);
        onClose();
      }}
    >
      <div className="flex items-center gap-3.5">
        {PROVIDER_LOGOS[family.provider] ? (
          <div className="w-8 h-8 rounded-xl border border-line overflow-hidden shrink-0 flex items-center justify-center bg-white/[0.02]">
            <img
              src={PROVIDER_LOGOS[family.provider]}
              alt={family.provider_name}
              className={`w-full h-full object-contain p-1 ${invertLogos.includes(family.provider) ? "invert" : ""}`}
            />
          </div>
        ) : (
          <div
            className={`w-9 h-9 ${getIconColor(family)} border rounded-xl flex items-center justify-center font-black text-xs shadow-inner uppercase`}
          >
            {entry.name.charAt(0)}
          </div>
        )}
        <div className="flex flex-col gap-0.5 min-w-0">
          <span className="text-xs font-bold text-ink-1 tracking-tight truncate">
            {label}
          </span>
          <div className="flex items-center gap-1.5">
            {selectedProvider === "all" && family.provider_name && (
              <span className="text-[9px] text-ink-3">
                {family.provider_name}
              </span>
            )}
          </div>
        </div>
      </div>
      {isSelected && <CheckSvg />}
    </button>
    );
  };

  return (
    <div className="flex gap-4 h-full max-h-[70vh] min-h-[350px]">
      {/* Left Sidebar: Provider tabs */}
      <div className="flex flex-col gap-2.5 items-center pr-2 border-r border-line shrink-0 select-none overflow-y-auto custom-scrollbar w-14 pt-0.5">
        <button
          type="button"
          onClick={() => setSelectedProvider("all")}
          className={`w-8 h-8 rounded-full flex items-center justify-center border transition-all flex-shrink-0 cursor-pointer ${
            selectedProvider === "all"
              ? "bg-white/10 text-yellow-400 border-yellow-500/30 shadow-md scale-105"
              : "bg-white/[0.02] text-ink-3 border-line hover:bg-white/5 hover:text-ink-1"
          }`}
          title={copy.providers.allProviders}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill={selectedProvider === "all" ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2">
            <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
          </svg>
        </button>
        
        {availableProviders.map(p => {
          const style = getProviderStyle(p.id);
          const isSelected = selectedProvider === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => setSelectedProvider(p.id)}
              aria-pressed={isSelected}
              className={`w-8 h-8 flex-shrink-0 rounded-full flex items-center justify-center overflow-hidden font-black text-[10px] border transition-all cursor-pointer ${
                isSelected
                  ? `${style.bg} scale-105 shadow-md shadow-black/10`
                  : "bg-white/[0.02] text-ink-3 border-line hover:bg-white/5 hover:text-ink-2"
              }`}
              title={p.name}
            >
              {PROVIDER_LOGOS[p.id] ? (
                <img
                  src={PROVIDER_LOGOS[p.id]}
                  alt={p.name}
                  className={`w-full h-full rounded-full object-contain ${invertLogos.includes(p.id) ? "invert" : ""}`}
                />
              ) : (
                style.text
              )}
            </button>
          );
        })}
      </div>

      {/* Right Pane: Search + Lists */}
      <div className="flex-1 flex flex-col gap-2 min-w-0">
        <div className="px-1 pb-2 border-b border-line shrink-0 space-y-2">
          <div className="flex gap-1.5 overflow-x-auto custom-scrollbar pb-0.5">
            {modelCategories.map((category) => (
              <button
                key={category.id}
                type="button"
                onClick={() => {
                  setSelectedCategory(category.id);
                  setSelectedProvider("all");
                }}
                className={`shrink-0 rounded-lg px-2.5 py-1.5 text-[10px] font-bold transition-colors border ${
                  selectedCategory === category.id
                    ? "bg-primary/15 text-primary border-primary/30"
                    : "bg-white/[0.02] text-ink-3 border-line hover:bg-white/5 hover:text-ink-1"
                }`}
              >
                {category.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-3 bg-white/5 rounded-xl px-4 py-2 border border-line focus-within:border-primary/50 transition-colors">
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              className="text-muted"
            >
              <circle cx="11" cy="11" r="8" />
              <path d="M21 21l-4.35-4.35" />
            </svg>
            <input
              type="text"
              placeholder={copy.search.placeholder}
              value={search}
              onChange={(e) => {
                const value = e.target.value;
                setSearch(value);
                if (value.trim()) setSelectedProvider("all");
              }}
              onClick={(e) => e.stopPropagation()}
              className="bg-transparent border-none text-xs text-ink-1 focus:ring-0 w-full p-0 outline-none"
            />
          </div>
        </div>
        
        <div className="text-xs font-bold text-secondary px-2 py-1 shrink-0 flex items-center justify-between">
          <span>{activeCategory.label} models</span>
          {selectedProvider !== "all" && (
            <span className="text-[10px] bg-white/5 px-2 py-0.5 rounded text-ink-3">
              {availableProviders.find(p => p.id === selectedProvider)?.name || selectedProvider}
            </span>
          )}
        </div>
        
        <div className="flex flex-col gap-1.5 overflow-y-auto custom-scrollbar pr-1 pb-2 flex-1">
          {filtered.length === 0 ? (
            <div className="text-xs text-ink-3 text-center py-6">
              No models found
            </div>
          ) : (
            <>
              {mainEntries.map((entry) => renderItem(entry))}
              {Object.values(seedanceToolsByGroup).some((entries) => entries.length > 0) && (
                <details open={Boolean(search.trim()) || Boolean(selectedTool)} className="mt-2 border-t border-line pt-2">
                  <summary className="cursor-pointer px-3 py-2 text-xs font-semibold text-ink-3">
                    {copy.seedance.tools}
                  </summary>
                  {["continueGenerated", "removeWatermark"].map((group) => {
                    const entries = seedanceToolsByGroup[group].filter(Boolean);
                    return entries.length > 0 && (
                      <div key={group} role="group" aria-label={copy.seedance[group]} className="pt-2">
                        <p className="px-3 pb-1 text-[11px] font-semibold text-ink-3">{copy.seedance[group]}</p>
                        {entries.map((entry) => renderItem(entry, seedanceToolLabel(getSeedanceToolConfiguration(entry.defaultVariant.model.id), copy)))}
                      </div>
                    );
                  })}
                </details>
              )}
              {veoTools.length > 0 && (
                <details open={Boolean(search.trim()) || Boolean(selectedVeoTool)} className="mt-2 border-t border-line pt-2">
                  <summary className="cursor-pointer px-3 py-2 text-xs font-semibold text-ink-3">{copy.veo.tools}</summary>
                  <p className="px-3 pb-2 text-[11px] text-ink-3">{copy.veo.toolsHelp}</p>
                  {veoTools.filter(Boolean).map((entry) => renderItem(
                    entry, copy.veo.toolNames[getVeoToolConfiguration(entry.defaultVariant.model.id).key],
                  ))}
                </details>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Control button ────────────────────────────────────────────────────────────

// ── Dropdown panel ─────────────────────────────────────────────────────────────
// Rendered inside a `relative` wrapper div; floats above the anchor button.

// ── Main component ────────────────────────────────────────────────────────────

export default function VideoStudio({
  apiKey,
  accountId = null,
  onGenerationStart,
  onGenerationEnd,
  onGenerationComplete,
  onGenerationError,
  historyItems,
  onDeleteHistoryItem,
  droppedFiles,
  onFilesHandled,
  locale = "en",
}) {
  const copy = useMemo(() => resolveCopy(en, zh, locale), [locale]);
  const confirmCopy = getConfirmCopy(locale);
  const LEGACY_PERSIST_KEY = "hg_video_studio_persistent";
  const persistIdentity = accountId || apiKey || null;
  const PERSIST_KEY = scopedPersistKey(LEGACY_PERSIST_KEY, persistIdentity);

  // ── generation state ──
  const [imageMode, setImageMode] = useState(false); // i2v
  const [v2vMode, setV2vMode] = useState(false);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState(null);

  // ── model / params ──
  const defaultModel = t2vModels[0];
  const defaultFamily = videoModelCatalog.familyByVariantId.get(defaultModel.id);
  const [selectedModel, setSelectedModel] = useState(defaultModel.id);
  const [selectedFamilyId, setSelectedFamilyId] = useState(defaultFamily.id);
  const [selectedAr, setSelectedAr] = useState(
    defaultModel.inputs?.aspect_ratio?.default || "16:9",
  );
  const [selectedDuration, setSelectedDuration] = useState(
    defaultModel.inputs?.duration?.default || 5,
  );
  const [selectedResolution, setSelectedResolution] = useState(
    defaultModel.inputs?.resolution?.default || "",
  );
  const [selectedQuality, setSelectedQuality] = useState(
    defaultModel.inputs?.quality?.default || "",
  );
  const [selectedEffect, setSelectedEffect] = useState("");
  const [selectedFps, setSelectedFps] = useState(24);
  const [modelParameterValues, setModelParameterValues] = useState(() =>
    createModelParameterValues(defaultModel),
  );

  // ── upload progress ──
  const [imageProgress, setImageProgress] = useState(0);
  const [videoProgress, setVideoProgress] = useState(0);

  // ── control visibility ──
  const [showAr, setShowAr] = useState(true);
  const [showDuration, setShowDuration] = useState(true);
  const [showResolution, setShowResolution] = useState(false);
  const [showQuality, setShowQuality] = useState(false);
  const [showEffect, setShowEffect] = useState(false);

  // ── uploads ──
  const [uploadedImageUrls, setUploadedImageUrls] = useState([]);
  const [imageUploading, setImageUploading] = useState(false);
  const [uploadedEndImageUrl, setUploadedEndImageUrl] = useState(null);
  const [endImageUploading, setEndImageUploading] = useState(false);
  const [endImageProgress, setEndImageProgress] = useState(0);
  const [uploadedVideoUrls, setUploadedVideoUrls] = useState([]);
  const [videoUploading, setVideoUploading] = useState(false);
  const [uploadedAudioUrls, setUploadedAudioUrls] = useState([]);
  const [audioUploading, setAudioUploading] = useState(false);
  const [audioProgress, setAudioProgress] = useState(0);
  const [workflowMediaDrafts, setWorkflowMediaDrafts] = useState({});
  const [workflowUploadSlotId, setWorkflowUploadSlotId] = useState(null);
  const mediaUploading = imageUploading || endImageUploading || videoUploading ||
    audioUploading || Boolean(workflowUploadSlotId);
  const uploadedImageUrl = uploadedImageUrls[0] || null;
  const uploadedVideoUrl = uploadedVideoUrls[0] || null;

  // ── generation / canvas ──
  const [videoTaskCatalog, setVideoTaskCatalog] = useState([]);
  const [videoTaskModelId, setVideoTaskModelId] = useState(null);
  const videoCatalogInitializedRef = useRef(false);
  const [videoTaskCatalogLoading, setVideoTaskCatalogLoading] = useState(true);
  const [videoTaskCatalogError, setVideoTaskCatalogError] = useState(null);
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState(null);
  const [timedOutTaskId, setTimedOutTaskId] = useState(null);
  const [fullscreenUrl, setFullscreenUrl] = useState(null);
  const [failedFullscreenUrl, setFailedFullscreenUrl] = useState(null);
  const [failedHistoryUrls, setFailedHistoryUrls] = useState(() => new Set());
  const [canvasUrl, setCanvasUrl] = useState(null);
  const [canvasModel, setCanvasModel] = useState(null);
  const [showCanvas, setShowCanvas] = useState(false);
  const [isDrawModalOpen, setIsDrawModalOpen] = useState(false);
  const [generationSources, setGenerationSources] = useState({});
  const [selectedVeoSourceId, setSelectedVeoSourceId] = useState("");

  // ── history ──
  const [localHistory, setLocalHistory] = useState([]);
  const [activeHistoryIdx, setActiveHistoryIdx] = useState(0);

  // ── dropdown ──
  const [openDropdown, setOpenDropdown] = useState(null);

  // ── prompt ──
  const [prompt, setPrompt] = useState("");

  // ── refs ──
  const containerRef = useRef(null);
  const textareaRef = useRef(null);
  const dropdownRef = useRef(null);
  const imageFileInputRef = useRef(null);
  const endImageFileInputRef = useRef(null);
  const videoFileInputRef = useRef(null);
  const audioFileInputRef = useRef(null);
  const resultVideoRef = useRef(null);
  const workflowControlId = useId();
  const workflowMenuId = `${workflowControlId}-menu`;
  const hasRestored = useRef(false);
  const videoTaskControllerRef = useRef(null);
  const selectionRef = useRef(null);
  selectionRef.current = {
    selectedFamilyId,
    selectedModel,
    selectedWorkflowId,
    imageMode,
    v2vMode,
  };
  const workflowVariantPreferencesRef = useRef(new Map());
  const workflowUploadSlotRef = useRef(null);
  const workflowDraftSessionRef = useRef(0);
  const mediaRef = useRef(null);
  mediaRef.current = {
    imageUrls: uploadedImageUrls,
    endImageUrl: uploadedEndImageUrl,
    videoUrls: uploadedVideoUrls,
    audioUrls: uploadedAudioUrls,
  };
  const workflowMediaDraftsRef = useRef(workflowMediaDrafts);
  workflowMediaDraftsRef.current = workflowMediaDrafts;
  const commonParameterValuesRef = useRef(null);
  commonParameterValuesRef.current = {
    ...modelParameterValues,
    aspectRatio: selectedAr,
    duration: selectedDuration,
    resolution: selectedResolution,
    quality: selectedQuality,
  };

  // ── derived data ──
  const studioHistory = useStudioHistory(accountId, "video");
  const useAccountHistory = Boolean(accountId);
  const history = useAccountHistory ? studioHistory.items : historyItems ?? localHistory;
  const isHistoryLoading = useAccountHistory && studioHistory.loading;
  const selectedTaskModel = videoTaskCatalog.find((model) => model.logicalModelId === videoTaskModelId) || null;
  const isLocalMockVideoModel = selectedTaskModel?.logicalModelId.startsWith("local-mock-") === true;
  const selectedVideoAdapter = selectedTaskModel
    ? videoModelCatalog.variantById.get(selectedTaskModel.logicalModelId)
    : null;
  const isVideoAdapterCompatible = isLocalMockVideoModel || Boolean(
    selectedVideoAdapter
      && selectedVideoAdapter.mode === "t2v"
      && selectedTaskModel.parameterSchemaVersion === 1
      && selectedTaskModel.capabilityTemplate === null,
  );
  const taskDurationSeconds = isLocalMockVideoModel ? 1 : selectedDuration;
  const taskFps = isLocalMockVideoModel ? 1 : selectedFps;
  const taskDurationMs = Math.round(Number(taskDurationSeconds) * 1000);
  const validTaskParameters = Number.isSafeInteger(taskDurationMs) && taskDurationMs > 0
    && taskDurationMs / 1000 === Number(taskDurationSeconds)
    && Number.isSafeInteger(Number(taskFps)) && Number(taskFps) > 0;
  const taskParametersDisabled = generating || videoTaskCatalogLoading || Boolean(videoTaskCatalogError) || !selectedTaskModel;
  const taskParameterHelpId = `${workflowControlId}-task-parameter-help`;
  const unsupportedVideoFormatReason = locale === "zh"
    ? "当前视频任务 API 未接入宽高比和分辨率参数，暂不可调整，也不会提交这些参数。"
    : "Aspect ratio and resolution are not connected to the video task API; these settings are disabled and are not submitted.";

  useEffect(() => {
    const controller = new AbortController();
    setVideoTaskCatalogLoading(true);
    setVideoTaskCatalogError(null);
    getVideoTaskCatalog({ signal: controller.signal })
      .then((models) => {
        if (controller.signal.aborted) return;
        setVideoTaskCatalog(models);
        setVideoTaskModelId((current) => {
          if (current && models.some((model) => model.logicalModelId === current)) return current;
          if (!videoCatalogInitializedRef.current) {
            if (models.length === 0) return null;
            videoCatalogInitializedRef.current = true;
            return models[0].logicalModelId;
          }
          return null;
        });
      })
      .catch((error) => {
        if (!controller.signal.aborted && error.name !== "AbortError") {
          setVideoTaskCatalog([]);
          setVideoTaskCatalogError(error.code || "VIDEO_CATALOG_UNAVAILABLE");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setVideoTaskCatalogLoading(false);
      });
    return () => controller.abort();
  }, [apiKey, accountId]);

  // See ImageStudio's handleDeleteEntry: when historyItems is server-backed
  // (White Label / backfilled sessions), localHistory isn't what's rendered,
  // so removal has to go through the parent to delete server-side and
  // update the same state `history` reads from.
  const handleDeleteEntry = useCallback(async (entry, idx) => {
    const assetId = entry?.assetId || assetIdFromResultUrl(entry?.url);
    if (assetId) await deleteAsset(assetId);
    if (useAccountHistory) {
      await studioHistory.refresh();
      invalidateAssets(accountId);
    } else if (historyItems && onDeleteHistoryItem) {
      await onDeleteHistoryItem(entry);
    } else {
      setLocalHistory((prev) => prev.filter((_, i) => i !== idx));
    }
  }, [useAccountHistory, studioHistory.refresh, historyItems, onDeleteHistoryItem]);

  // Deletion confirmation goes through the in-app ConfirmDialog instead of
  // window.confirm(): the native dialog carries browser chrome, localizes its
  // buttons to the browser locale, and cannot show an in-flight or failed
  // state — a server-backed delete needs both.
  const [pendingDelete, setPendingDelete] = useState(null); // { entry, idx }
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState(null);

  const describeDeleteError = useCallback(
    (err) => formatErrorMessage(err, copy.errors.deleteItemFailed),
    [copy.errors.deleteItemFailed],
  );

  const requestDelete = useCallback((entry, idx) => {
    setDeleteError(null);
    setPendingDelete({ entry, idx });
  }, []);

  const cancelDelete = useCallback(() => {
    if (deleteBusy) return;
    setPendingDelete(null);
    setDeleteError(null);
  }, [deleteBusy]);

  const confirmDelete = useCallback(async () => {
    if (!pendingDelete || deleteBusy) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await handleDeleteEntry(pendingDelete.entry, pendingDelete.idx);
      setPendingDelete(null);
    } catch (err) {
      setDeleteError(describeDeleteError(err));
    } finally {
      setDeleteBusy(false);
    }
  }, [pendingDelete, deleteBusy, handleDeleteEntry, describeDeleteError]);

  const getCurrentAspectRatios = useCallback(
    (id) =>
      imageMode
        ? getAspectRatiosForI2VModel(id)
        : getAspectRatiosForVideoModel(id),
    [imageMode],
  );

  const getCurrentDurations = useCallback(
    (id) =>
      imageMode ? getDurationsForI2VModel(id) : getDurationsForModel(id),
    [imageMode],
  );

  const getCurrentResolutions = useCallback(
    (id) =>
      imageMode
        ? getResolutionsForI2VModel(id)
        : getResolutionsForVideoModel(id),
    [imageMode],
  );

  const getCurrentModel = useCallback(
    () => videoModelCatalog.variantById.get(selectedModel)?.model,
    [selectedModel],
  );

  const isMotionControlSelection = useCallback(
    (modelId, isV2v) => {
      if (!isV2v) return false;
      const m = videoModelCatalog.variantById.get(modelId)?.model;
      return !!m?.imageField;
    },
    [],
  );

  // ── update controls when the selected model changes ─────────────────────
  const applyControlsForModel = useCallback(
    (modelId, isImageMode, isV2vMode) => {
      if (getGroupedVideoConfiguration(modelId)) {
        const model = videoModelCatalog.variantById.get(modelId)?.model;
        const options = getVideoCommonOptions(model, commonParameterValuesRef.current);
        const values = getVideoCommonValues(model, commonParameterValuesRef.current);
        setShowAr(options.aspectRatios.length > 0);
        setShowDuration(options.durations.length > 0);
        setShowResolution(options.resolutions.length > 0);
        setShowQuality(options.qualities.length > 0);
        setShowEffect(false);
        if (values.aspectRatio !== undefined) setSelectedAr(values.aspectRatio);
        if (values.duration !== undefined) setSelectedDuration(values.duration);
        const resolution = values.resolution ?? getSeedanceEndpointResolution(modelId);
        if (resolution !== undefined) setSelectedResolution(resolution);
        if (values.quality !== undefined) setSelectedQuality(values.quality);
        return;
      }
      if (isV2vMode || getVeoToolConfiguration(modelId)) {
        setShowAr(false);
        setShowDuration(false);
        setShowResolution(false);
        setShowQuality(false);
        setShowEffect(false);
        return;
      }

      const model = videoModelCatalog.variantById.get(modelId)?.model;

      const ars = isImageMode
        ? getAspectRatiosForI2VModel(modelId)
        : getAspectRatiosForVideoModel(modelId);
      if (ars.length > 0) {
        setSelectedAr(ars[0]);
        setShowAr(true);
      } else {
        setShowAr(false);
      }

      const durations = isImageMode
        ? getDurationsForI2VModel(modelId)
        : getDurationsForModel(modelId);
      if (durations.length > 0) {
        setSelectedDuration(model?.inputs?.duration?.default ?? durations[0]);
        setShowDuration(true);
      } else {
        setShowDuration(false);
      }

      const resolutions = isImageMode
        ? getResolutionsForI2VModel(modelId)
        : getResolutionsForVideoModel(modelId);
      if (resolutions.length > 0) {
        setSelectedResolution(resolutions[0]);
        setShowResolution(true);
      } else {
        setShowResolution(false);
      }

      const qualities = model?.inputs?.quality?.enum || [];
      if (qualities.length > 0) {
        setSelectedQuality(model?.inputs?.quality?.default || qualities[0]);
        setShowQuality(true);
      } else {
        setSelectedQuality("");
        setShowQuality(false);
      }

      const effects = isImageMode ? getEffectsForI2VModel(modelId) : [];
      if (effects.length > 0) {
        setSelectedEffect(getDefaultEffectForI2VModel(modelId) || effects[0]);
        setShowEffect(true);
      } else {
        setSelectedEffect("");
        setShowEffect(false);
      }
    },
    [],
  );

  const selectedFamily =
    videoModelCatalog.familyById.get(selectedFamilyId) || defaultFamily;
  const currentFamilyMode = v2vMode ? "v2v" : imageMode ? "i2v" : "t2v";
  const workflowFamily = getVideoWorkflowFamily(selectedFamilyId);
  const selectedWorkflow = selectedWorkflowId
    ? workflowFamily?.workflowById.get(selectedWorkflowId) || null
    : null;
  const groupedConfiguration = null;
  const groupCopyKey = getGroupedVideoCopyKey(selectedFamilyId);
  const providerCopy = copy[groupCopyKey] || copy.seedance;
  const groupCopy = useMemo(() => ({
    ...copy.modelControls,
    ...providerCopy,
    fields: { ...copy.modelControls.fields, ...providerCopy.fields },
    adjustments: { ...copy.modelControls.adjustments, ...providerCopy.adjustments },
  }), [copy, providerCopy]);
  // 未接入公共任务 API 的旧工作流不参与当前任务界面。
  const workflowControlState = { kind: "hidden" };
  const workflowMediaDraftKey = selectedWorkflowId
    ? getVideoWorkflowDraftKey(selectedFamilyId, selectedWorkflowId)
    : null;
  const selectedVariant = null;
  const activeWorkflowMediaDraft = useMemo(
    () => workflowMediaDraftKey
      ? projectVideoWorkflowMedia(
          selectedVariant?.model,
          selectedWorkflowId,
          workflowMediaDrafts[workflowMediaDraftKey] || EMPTY_WORKFLOW_MEDIA_DRAFT,
        )
      : null,
    [
      selectedVariant,
      selectedWorkflowId,
      workflowMediaDraftKey,
      workflowMediaDrafts,
    ],
  );
  const selectedPickerEntry = videoModelPickerEntryByVariantId.get(selectedModel);
  const selectedTool = null;
  const selectedVeoTool = null;
  const veoContinuation = selectedVeoTool ? getContinuationConfig(selectedModel) : null;
  const veoSources = useMemo(() => selectedVeoTool
    ? getCompatibleContinuationSources(selectedModel, history) : [],
  [selectedModel, selectedVeoTool, history]);
  const selectedVeoSource = veoSources.find((entry) => entry.requestId === selectedVeoSourceId) || veoSources[0];
  const selectedPickerLabel = selectedTaskModel?.displayName || copy.dropdowns.model;
  const getSelectionPlan = useCallback((options = {}) => planGroupedVideoSelection({
    familyId: selectedFamilyId,
    workflowId: selectedWorkflowId,
    currentWorkflowId: selectedWorkflowId,
    media: activeWorkflowMediaDraft,
    currentModelId: selectedModel,
    nativeResolution: selectedResolution,
    commonValues: {
      ...modelParameterValues,
      aspectRatio: selectedAr, duration: selectedDuration,
      quality: selectedQuality,
    },
    ...options,
  }), [selectedFamilyId, selectedWorkflowId, selectedModel, selectedResolution, selectedAr, selectedDuration, selectedQuality, modelParameterValues, activeWorkflowMediaDraft]);
  const describeSelectionAdjustments = useCallback((adjustments) => {
    const valueLabel = (key, value) => {
      if (key === "duration") return getVideoDurationLabel(value, groupCopy);
      if (key === "aspectRatio") return getVideoAspectRatioLabel(value, groupCopy);
      if (key === "profile") return groupCopy.profiles[value]?.label || value;
      if (key === "speed") return groupCopy.speeds[value] || value;
      if (key === "resolution" && value === "default") return groupCopy.defaultResolution;
      return String(value).toLowerCase() === "4k" ? "4K" : value;
    };
    return adjustments.map(({ key, to }) =>
      groupCopy.adjustments[key].replace("{value}", valueLabel(key, to))).join(" · ");
  }, [groupCopy]);
  const groupedVariantOptions = useMemo(() => groupedConfiguration
    ? getGroupedVideoVariantOptions(selectedFamilyId, selectedWorkflowId, selectedModel)
      .filter((field) => field.key !== "resolution")
      .map((field) => ({
        ...field,
        options: field.options.map((option) => {
          const plan = getSelectionPlan({ changes: { [field.key]: option.value } });
          return {
            ...option,
            description: groupCopy.speedDescriptions?.[option.value],
            disabled: !plan,
            adjustmentDescription: plan ? describeSelectionAdjustments(plan.adjustments) : "",
          };
        }),
      }))
    : [], [groupedConfiguration, selectedFamilyId, selectedWorkflowId, selectedModel, getSelectionPlan, describeSelectionAdjustments, groupCopy]);
  const groupedProfile = groupedVariantOptions.find((field) => field.key === "profile");
  const groupedSpeed = groupedVariantOptions.find((field) => field.key === "speed");
  const groupedResolution = useMemo(() => {
    if (!groupedConfiguration) return null;
    const field = getGroupedVideoResolutionOptions(selectedFamilyId, selectedWorkflowId, selectedModel, selectedResolution, {
      aspectRatio: selectedAr, duration: selectedDuration, quality: selectedQuality,
    });
    return {
      ...field,
      key: "resolution",
      ...(groupCopyKey === "seedance" && !field.value && selectedWorkflowId !== "extend_uploaded_video"
        ? { label: groupCopy.defaultResolution } : {}),
      options: field.options.map((option) => {
        const adjustments = option.disabled ? [] : getGroupedVideoSelectionAdjustments({
          currentModelId: selectedModel, nativeResolution: selectedResolution,
          currentWorkflowId: selectedWorkflowId, media: activeWorkflowMediaDraft,
          commonValues: { ...modelParameterValues, aspectRatio: selectedAr, duration: selectedDuration, quality: selectedQuality },
          selection: option, changes: { resolution: option.value },
        });
        return { ...option, adjustmentDescription: describeSelectionAdjustments(adjustments) };
      }),
    };
  }, [groupedConfiguration, selectedFamilyId, selectedWorkflowId, selectedModel, selectedResolution, selectedAr, selectedDuration, selectedQuality, modelParameterValues, describeSelectionAdjustments, groupCopy, groupCopyKey, activeWorkflowMediaDraft]);
  const commonOptions = useMemo(
    () => getVideoCommonOptions(selectedVariant?.model, {
      ...modelParameterValues, aspectRatio: selectedAr, duration: selectedDuration,
      resolution: selectedResolution, quality: selectedQuality,
    }), [selectedVariant, modelParameterValues, selectedAr, selectedDuration, selectedResolution, selectedQuality],
  );
  const aspectRatioHelp = groupCopy[selectedVariant?.model.inputs?.aspect_ratio?.descriptionKey];
  const groupedModes = useMemo(() => groupedConfiguration && workflowFamily
    ? [...(workflowFamily.hasBase ? [{ id: null }] : []), ...workflowFamily.workflows].map((workflow) => {
        const plan = getSelectionPlan({ workflowId: workflow.id });
        return {
          id: workflow.id,
          label: groupCopy.modes[workflow.id || "text"],
          description: getVideoModeDescription(
            videoModelCatalog.variantById.get(plan?.selection.modelId)?.model,
            workflow.id, groupCopy,
          ),
          adjustmentDescription: plan ? describeSelectionAdjustments(plan.adjustments) : "",
          disabled: !plan,
        };
      })
    : [], [groupedConfiguration, workflowFamily, getSelectionPlan, describeSelectionAdjustments, groupCopy]);
  const promptDisabled = Boolean(selectedVeoTool && !selectedVariant?.model.inputs?.prompt) || shouldDisableVideoPrompt(
    selectedVariant?.model,
    currentFamilyMode,
  );
  const workflowMediaSlots = useMemo(
    () => selectedWorkflowId
      ? getVideoWorkflowMediaSlots(selectedVariant?.model, selectedWorkflowId)
      : [],
    [selectedVariant, selectedWorkflowId],
  );
  const currentModelCapabilities = getModelMediaCapabilities(selectedVariant?.model);
  const supplementalInputs = useMemo(
    () => {
      const inputs = getSupplementalModelInputs(selectedVariant?.model);
      return groupedConfiguration
        ? inputs.filter(({ key }) => key !== "omni_reference_task_type").map(({ key, schema }) => ({
            key, schema: {
              ...schema, ...groupCopy.fields[key],
              ...(schema.descriptionKey ? { description: groupCopy[schema.descriptionKey] } : {}),
              ...(key === "generate_audio" && selectedWorkflowId === "edit_video" ? groupCopy.editAudio : {}),
            },
          }))
        : inputs;
    }, [selectedVariant, groupedConfiguration, selectedWorkflowId, groupCopy],
  );
  const handleModelParameterChange = useCallback((key, value) => {
    setModelParameterValues((values) => ({ ...values, [key]: value }));
    if (selectedVariant?.model.commonParameterRules) {
      commonParameterValuesRef.current = { ...commonParameterValuesRef.current, [key]: value };
      applyControlsForModel(selectedModel, imageMode, v2vMode);
    }
  }, [selectedVariant, selectedModel, imageMode, v2vMode, applyControlsForModel]);

  const applySelectedVariant = useCallback(
    (variant, mode, family, workflowId = null) => {
      const model = variant.model;
      const nextV2VMode = mode === "v2v";
      const nextImageMode = mode === "i2v";

      const previous = selectionRef.current;
      if (previous?.selectedFamilyId && previous?.selectedModel) {
        workflowVariantPreferencesRef.current.set(
          workflowContextKey(previous.selectedFamilyId, previous.selectedWorkflowId),
          previous.selectedModel,
        );
      }
      workflowVariantPreferencesRef.current.set(
        workflowContextKey(family.id, workflowId),
        model.id,
      );

      selectionRef.current = {
        selectedFamilyId: family.id,
        selectedModel: model.id,
        selectedWorkflowId: workflowId,
        imageMode: nextImageMode,
        v2vMode: nextV2VMode,
      };
      setSelectedFamilyId(family.id);
      setSelectedModel(model.id);
      setSelectedWorkflowId(workflowId);
      setModelParameterValues((values) =>
        mergeModelParameterValues(model, values),
      );
      setV2vMode(nextV2VMode);
      setImageMode(nextImageMode);
      applyControlsForModel(model.id, nextImageMode, nextV2VMode);
    },
    [applyControlsForModel],
  );

  const reconcileReferencesForModel = useCallback((model) => {
    const capabilities = getModelMediaCapabilities(model);
    setUploadedImageUrls((urls) => urls.slice(0, capabilities.image.maxItems));
    setUploadedVideoUrls((urls) => urls.slice(0, capabilities.video.maxItems));
    setUploadedAudioUrls((urls) => urls.slice(0, capabilities.audio.maxItems));
    if (!capabilities.image.separateLastItem) setUploadedEndImageUrl(null);
  }, []);

  const applyUserSelectedVariant = useCallback(
    (variant, mode, family, workflowId = null) => {
      if (workflowId) {
        const draftKey = getVideoWorkflowDraftKey(family.id, workflowId);
        const previous = selectionRef.current;
        const sourceWorkflowId = previous?.selectedFamilyId === family.id
          ? previous.selectedWorkflowId : null;
        const sourceDraftKey = sourceWorkflowId
          ? getVideoWorkflowDraftKey(family.id, sourceWorkflowId) : null;
        const sourceModel = sourceDraftKey
          ? videoModelCatalog.variantById.get(previous.selectedModel)?.model : null;
        const legacyMedia = mediaRef.current;
        setWorkflowMediaDrafts((drafts) => {
          if (drafts[draftKey]) return drafts;
          // Seed a new mode from matching active slots; keep existing drafts intact.
          const media = sourceDraftKey
            ? projectVideoWorkflowMedia(sourceModel, sourceWorkflowId, drafts[sourceDraftKey])
            : legacyMedia;
          return {
            ...drafts,
            [draftKey]: projectVideoWorkflowMedia(
              variant.model,
              workflowId,
              media,
            ),
          };
        });
      } else {
        reconcileReferencesForModel(variant.model);
      }
      if (shouldDisableVideoPrompt(variant.model, mode)) {
        setPrompt("");
      }
      applySelectedVariant(variant, mode, family, workflowId);
    },
    [applySelectedVariant, reconcileReferencesForModel],
  );

  // ── Persistence: Load ────────────────────────────────────────────────────
  useEffect(() => {
    try {
      const stored = localStorage.getItem(PERSIST_KEY);
      if (stored) {
        const data = JSON.parse(stored);
        // 公共任务服务只支持文生视频，不能恢复旧供应商工作流及其媒体门禁。
        if (data.selectedDuration) setSelectedDuration(data.selectedDuration);
        if (data.prompt) setPrompt(data.prompt);
        if (!accountId && data.localHistory) setLocalHistory(data.localHistory);
      }
    } catch (err) {
      console.warn("Failed to load VideoStudio persistence:", err);
    } finally {
      hasRestored.current = true;
    }
  }, [applyControlsForModel, defaultModel.id, PERSIST_KEY, accountId]);

  // ── Persistence: Save ────────────────────────────────────────────────────
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const state = {
          imageMode,
          v2vMode,
          selectedWorkflowId,
          selectedModel,
          selectedFamilyId,
          selectedAr,
          selectedDuration,
          selectedResolution,
          selectedQuality,
          selectedEffect,
          selectedVeoSourceId,
          modelParameterValues,
          uploadedImageUrls,
          uploadedEndImageUrl,
          uploadedVideoUrls,
          uploadedAudioUrls,
          workflowMediaDrafts,
          prompt,
          ...(!accountId ? { localHistory } : {}),
        };
        localStorage.setItem(PERSIST_KEY, JSON.stringify(state));
      } catch (err) {
        console.warn("Failed to save VideoStudio persistence:", err);
      }
    }, 500); // 500ms debounce
    return () => clearTimeout(timer);
  }, [
    imageMode,
    v2vMode,
    selectedWorkflowId,
    selectedModel,
    selectedFamilyId,
    selectedAr,
    selectedDuration,
    selectedResolution,
    selectedQuality,
    selectedEffect,
    selectedVeoSourceId,
    modelParameterValues,
    uploadedImageUrls,
    uploadedEndImageUrl,
    uploadedVideoUrls,
    uploadedAudioUrls,
    workflowMediaDrafts,
    prompt,
    localHistory,
    accountId,
    PERSIST_KEY,
  ]);

  // ── Derived UI values ────────────────────────────────────────────────────

  const resolveMediaTarget = useCallback((mediaType) => {
    const selection = selectionRef.current;
    const family = videoModelCatalog.familyById.get(selection.selectedFamilyId);
    const currentVariant = videoModelCatalog.variantById.get(selection.selectedModel);
    const currentCapabilities = getModelMediaCapabilities(currentVariant?.model);
    if (currentCapabilities[mediaType].maxItems > 0) {
      return {
        family,
        mode: selection.v2vMode ? "v2v" : selection.imageMode ? "i2v" : "t2v",
        variant: currentVariant,
      };
    }

    // Families with explicit workflows never switch endpoints because a file
    // was uploaded. The user chooses the workflow first.
    if (getVideoWorkflowFamily(family?.id)) return null;

    const targetMode = mediaType === "image" ? "i2v" : mediaType === "video" ? "v2v" : null;
    if (!targetMode || !family?.supports[targetMode]) return null;
    const variant = getFamilyVariant(
      videoModelCatalog,
      family,
      targetMode,
      selection.selectedModel,
    );
    return variant ? { family, mode: targetMode, variant } : null;
  }, []);

  const applyReferenceUrls = useCallback(
    (mediaType, urls, target = null, selectionAtStart = null) => {
      const validUrls = urls.filter(Boolean);
      if (validUrls.length === 0) return;
      if (selectionAtStart && !isSameSelection(selectionAtStart, selectionRef.current)) {
        toast.error(copy.errors.modelChangedDuringUpload);
        return;
      }
      const resolvedTarget = target || resolveMediaTarget(mediaType);
      if (!resolvedTarget) {
        const family = videoModelCatalog.familyById.get(selectionRef.current.selectedFamilyId);
        toast.error(copy.errors.modelDoesNotSupportReference.replace('{family}', family.name).replace('{mediaType}', mediaType));
        return;
      }

      const isCurrentVariant =
        resolvedTarget.variant.model.id === selectionRef.current.selectedModel;
      if (!isCurrentVariant) {
        reconcileReferencesForModel(resolvedTarget.variant.model);
        applySelectedVariant(
          resolvedTarget.variant,
          resolvedTarget.mode,
          resolvedTarget.family,
        );
      }

      const activeWorkflowId = selectionRef.current.selectedWorkflowId;
      const workflowConfig = activeWorkflowId
        ? getVideoWorkflowMediaConfig(resolvedTarget.variant.model, activeWorkflowId)
        : null;
      const limit = workflowConfig
        ? mediaType === "image"
          ? workflowConfig.imageLimit
          : mediaType === "video"
            ? workflowConfig.videoLimit
            : workflowConfig.audioLimit
        : getModelMediaCapabilities(resolvedTarget.variant.model)[mediaType].maxItems;
      const setter = mediaType === "image"
        ? setUploadedImageUrls
        : mediaType === "video"
          ? setUploadedVideoUrls
          : setUploadedAudioUrls;
      setter((current) => mergeReferenceUrls(current, validUrls, limit));
    },
    [applySelectedVariant, reconcileReferencesForModel, resolveMediaTarget],
  );

  const handleDrawReference = useCallback(
    (entry) => {
      if (!selectedWorkflowId) {
        applyReferenceUrls("image", [entry?.url]);
        return;
      }
      const slot = workflowMediaSlots.find((item) => {
        return (
          item.mediaType === "image" &&
          item.acceptDrop !== false &&
          getVideoWorkflowSlotRemaining(item, activeWorkflowMediaDraft) > 0
        );
      });
      if (!slot || !workflowMediaDraftKey || !entry?.url) {
        toast.error(copy.errors.sourceDoesNotAcceptImages);
        return;
      }
      setWorkflowMediaDrafts((drafts) => {
        const draft = drafts[workflowMediaDraftKey] || {};
        const activeDraft = projectVideoWorkflowMedia(
          selectedVariant?.model,
          selectedWorkflowId,
          draft,
        );
        return appendVideoWorkflowMedia(
          drafts,
          workflowMediaDraftKey,
          slot,
          [entry.url],
          activeDraft,
        );
      });
    },
    [
      activeWorkflowMediaDraft,
      applyReferenceUrls,
      selectedWorkflowId,
      selectedVariant,
      workflowMediaDraftKey,
      workflowMediaSlots,
    ],
  );

  const uploadFiles = useCallback(
    async (files, { label, maxBytes, setUploading, setProgress }) => {
      const selectedFiles = Array.from(files);
      const tooLarge = selectedFiles.find((file) => file.size > maxBytes);
      if (tooLarge) {
        alert(copy.errors.labelExceedsLimit.replace('{label}', label).replace('{limit}', Math.round(maxBytes / 1024 / 1024)));
        return [];
      }
      setUploading(true);
      setProgress(0);
      try {
        const progress = new Array(selectedFiles.length).fill(0);
        const results = await Promise.allSettled(
          selectedFiles.map((file, index) =>
            uploadFile(apiKey, file, (value) => {
              progress[index] = value;
              setProgress(
                Math.round(progress.reduce((sum, item) => sum + item, 0) / progress.length),
              );
            }),
          ),
        );
        const failures = results.flatMap((result, index) =>
          result.status === "rejected"
            ? [`${selectedFiles[index].name}: ${result.reason?.message || result.reason}`]
            : [],
        );
        if (failures.length > 0) {
          alert(copy.errors.labelUploadFailed
            .replace('{label}', label)
            .replace('{message}', failures.join('\n')));
        }
        return results.flatMap((result) =>
          result.status === "fulfilled" ? [result.value] : [],
        );
      } catch (err) {
        console.error(`[VideoStudio] ${label} upload failed:`, err);
        alert(copy.errors.labelUploadFailed.replace('{label}', label).replace('{message}', err.message));
        return [];
      } finally {
        setUploading(false);
        setProgress(0);
      }
    },
    [apiKey, copy.errors.labelExceedsLimit, copy.errors.labelUploadFailed],
  );

  const uploadWorkflowSlotFiles = useCallback(
    async (draftKey, slot, files, context = null) => {
      if (!draftKey || !slot || workflowUploadSlotRef.current) return;
      const selectionAtStart = context?.selection || { ...selectionRef.current };
      const targetModel = videoModelCatalog.variantById.get(
        selectionAtStart.selectedModel,
      )?.model;
      const workflowIdAtStart = selectionAtStart.selectedWorkflowId;
      const draftSession = context?.session ?? workflowDraftSessionRef.current;
      const currentDraft = workflowMediaDraftsRef.current[draftKey] || {};
      const activeDraft = projectVideoWorkflowMedia(
        targetModel,
        workflowIdAtStart,
        currentDraft,
      );
      const remaining = getVideoWorkflowSlotRemaining(slot, activeDraft);
      if (remaining === 0) return;

      const selectedFiles = Array.from(files).slice(0, remaining);
      if (selectedFiles.length === 0) return;
      const options = slot.mediaType === "image"
        ? { label: slot.label, maxBytes: 10 * 1024 * 1024, setUploading: setImageUploading, setProgress: setImageProgress }
        : slot.mediaType === "video"
          ? { label: slot.label, maxBytes: 50 * 1024 * 1024, setUploading: setVideoUploading, setProgress: setVideoProgress }
          : { label: slot.label, maxBytes: 50 * 1024 * 1024, setUploading: setAudioUploading, setProgress: setAudioProgress };

      const uploadKey = `${draftKey}:${slot.id}`;
      workflowUploadSlotRef.current = uploadKey;
      setWorkflowUploadSlotId(uploadKey);
      try {
        const urls = await uploadFiles(selectedFiles, options);
        if (
          urls.length > 0 &&
          draftSession === workflowDraftSessionRef.current
        ) {
          const appendUploads = (drafts) => appendVideoWorkflowMedia(
            drafts, draftKey, slot, urls,
            projectVideoWorkflowMedia(targetModel, workflowIdAtStart, drafts[draftKey] || {}),
          );
          // Keep upload capacity current without overwriting queued draft edits.
          workflowMediaDraftsRef.current = appendUploads(workflowMediaDraftsRef.current);
          setWorkflowMediaDrafts(appendUploads);
        }
      } finally {
        workflowUploadSlotRef.current = null;
        setWorkflowUploadSlotId(null);
      }
    },
    [uploadFiles],
  );

  const uploadDroppedWorkflowFiles = useCallback(
    async (files) => {
      if (!workflowMediaDraftKey) return;
      const dropSession = workflowDraftSessionRef.current;
      const dropSelection = { ...selectionRef.current };
      const dropModel = videoModelCatalog.variantById.get(
        dropSelection.selectedModel,
      )?.model;
      const remainingFiles = Array.from(files);
      for (const slot of workflowMediaSlots) {
        if (dropSession !== workflowDraftSessionRef.current) break;
        if (slot.acceptDrop === false) continue;
        const matching = remainingFiles.filter((file) =>
          file.type.startsWith(`${slot.mediaType}/`),
        );
        if (matching.length === 0) continue;
        const currentDraft = workflowMediaDraftsRef.current[workflowMediaDraftKey] || {};
        const activeDraft = projectVideoWorkflowMedia(
          dropModel,
          dropSelection.selectedWorkflowId,
          currentDraft,
        );
        const capacity = getVideoWorkflowSlotRemaining(slot, activeDraft);
        if (capacity === 0) continue;
        const batch = matching.slice(0, capacity);
        await uploadWorkflowSlotFiles(workflowMediaDraftKey, slot, batch, {
          selection: dropSelection,
          session: dropSession,
        });
        if (dropSession !== workflowDraftSessionRef.current) break;
        for (const file of batch) {
          const index = remainingFiles.indexOf(file);
          if (index >= 0) remainingFiles.splice(index, 1);
        }
      }
    },
    [uploadWorkflowSlotFiles, workflowMediaDraftKey, workflowMediaSlots],
  );

  const removeWorkflowMedia = useCallback((slotId, index) => {
    if (!workflowMediaDraftKey) return;
    setWorkflowMediaDrafts((drafts) =>
      removeVideoWorkflowMedia(
        drafts,
        workflowMediaDraftKey,
        slotId,
        index,
      ),
    );
  }, [workflowMediaDraftKey]);

  const uploadReferences = useCallback(
    async (mediaType, files) => {
      const selectionAtStart = { ...selectionRef.current };
      const target = resolveMediaTarget(mediaType);
      if (!target) {
        const family = videoModelCatalog.familyById.get(selectionRef.current.selectedFamilyId);
        toast.error(`${family.name} does not support ${mediaType} references.`);
        return;
      }
      const capability = getModelMediaCapabilities(target.variant.model)[mediaType];
      const workflowConfig = selectionAtStart.selectedWorkflowId
        ? getVideoWorkflowMediaConfig(
            target.variant.model,
            selectionAtStart.selectedWorkflowId,
          )
        : null;
      const currentUrls = mediaType === "image"
        ? mediaRef.current.imageUrls
        : mediaType === "video"
          ? mediaRef.current.videoUrls
          : mediaRef.current.audioUrls;
      const configuredLimit = workflowConfig
        ? mediaType === "image"
          ? workflowConfig.imageLimit
          : mediaType === "video"
            ? workflowConfig.videoLimit
            : workflowConfig.audioLimit
        : capability.maxItems;
      const mainLimit =
        mediaType === "image" &&
        (capability.separateLastItem || workflowConfig?.separateEndImage)
          ? Math.min(configuredLimit, 1)
          : configuredLimit;
      const remaining = Math.max(mainLimit - currentUrls.length, 0);
      if (remaining === 0) return;

      const options = mediaType === "image"
        ? { label: copy.media.image, maxBytes: 10 * 1024 * 1024, setUploading: setImageUploading, setProgress: setImageProgress }
        : mediaType === "video"
          ? { label: copy.media.video, maxBytes: 50 * 1024 * 1024, setUploading: setVideoUploading, setProgress: setVideoProgress }
          : { label: copy.media.audio, maxBytes: 50 * 1024 * 1024, setUploading: setAudioUploading, setProgress: setAudioProgress };
      const urls = await uploadFiles(Array.from(files).slice(0, remaining), options);
      applyReferenceUrls(mediaType, urls, target, selectionAtStart);
    },
    [applyReferenceUrls, resolveMediaTarget, uploadFiles],
  );

  // ── Handle Dropped Files ────────────────────────────────────────────────
  useEffect(() => {
    if (droppedFiles && droppedFiles.length > 0) {
      if (selectedWorkflowId) {
        if (workflowUploadSlotRef.current) {
          toast.error(copy.errors.waitForCurrentUpload);
          onFilesHandled?.();
          return;
        }
        void uploadDroppedWorkflowFiles(droppedFiles);
        onFilesHandled?.();
        return;
      }
      const imageFiles = droppedFiles.filter(f => f.type.startsWith('image/'));
      const videoFiles = droppedFiles.filter(f => f.type.startsWith('video/'));
      const audioFiles = droppedFiles.filter(f => f.type.startsWith('audio/'));
      
      if (videoFiles.length > 0) {
        uploadReferences("video", videoFiles);
      } else if (imageFiles.length > 0) {
        uploadReferences("image", imageFiles);
      } else if (audioFiles.length > 0) {
        uploadReferences("audio", audioFiles);
      }
      onFilesHandled?.();
    }
  }, [
    droppedFiles,
    onFilesHandled,
    selectedWorkflowId,
    uploadDroppedWorkflowFiles,
    uploadReferences,
  ]);

  // Initialise controls for default model on mount
  useEffect(() => {
    if (hasRestored.current) return;
    applyControlsForModel(defaultModel.id, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => {
    videoTaskControllerRef.current?.abort();
  }, []);

  // ── close dropdown on outside click ─────────────────────────────────────
  useEffect(() => {
    if (!openDropdown) return;
    const handler = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setOpenDropdown(null);
      }
    };
    window.addEventListener("click", handler);
    return () => window.removeEventListener("click", handler);
  }, [openDropdown]);

  const handlePromptInput = (e) => {
    setPrompt(e.target.value);
  };

  const applyStarterPrompt = useCallback((starter) => {
    setPrompt(starter);
    textareaRef.current?.focus?.();
  }, []);

  // ── image upload ─────────────────────────────────────────────────────────
  const handleImageFileChange = async (e) => {
    const files = Array.from(e.target.files);
    if (files.length === 0) return;
    try {
      await uploadReferences("image", files);
    } finally {
      if (imageFileInputRef.current) imageFileInputRef.current.value = "";
    }
  };

  const removeImageAtIndex = (idx) => {
    const nextUrls = uploadedImageUrls.filter((_, i) => i !== idx);
    setUploadedImageUrls(nextUrls);
    if (nextUrls.length === 0) {
      if (workflowFamily) return;
      if (isMotionControlSelection(selectedModel, v2vMode)) return;
      if (currentFamilyMode === "t2v" && currentModelCapabilities.image.maxItems > 0) return;
      const family = videoModelCatalog.familyById.get(selectedFamilyId);
      const target = getFamilyVariant(videoModelCatalog, family, "t2v", selectedModel);
      if (target) applyUserSelectedVariant(target, "t2v", family);
    }
  };

  // ── end-frame upload (FLF i2v models) ──────────────────────────────────────
  const handleEndImageFileChange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      alert(copy.errors.imageExceeds10MB);
      return;
    }
    setEndImageUploading(true);
    setEndImageProgress(0);
    const selectionAtStart = { ...selectionRef.current };
    try {
      const url = await uploadFile(apiKey, file, (pct) => {
        setEndImageProgress(pct);
      });
      const latestModel = videoModelCatalog.variantById.get(
        selectionRef.current.selectedModel,
      )?.model;
      if (
        isSameSelection(selectionAtStart, selectionRef.current) &&
        (selectionRef.current.selectedWorkflowId === "keyframes" ||
          getModelMediaCapabilities(latestModel).image.separateLastItem)
      ) {
        setUploadedEndImageUrl(url);
      }
    } catch (err) {
      alert(`End frame upload failed: ${err.message}`);
    } finally {
      setEndImageUploading(false);
      setEndImageProgress(0);
      if (endImageFileInputRef.current) endImageFileInputRef.current.value = "";
    }
  };

  const clearEndImage = () => setUploadedEndImageUrl(null);

  // ── video upload ─────────────────────────────────────────────────────────
  const handleVideoFileChange = async (e) => {
    const files = Array.from(e.target.files);
    if (files.length === 0) return;
    try {
      await uploadReferences("video", files);
    } finally {
      if (videoFileInputRef.current) videoFileInputRef.current.value = "";
    }
  };

  const removeVideoAtIndex = (index) => {
    const nextUrls = uploadedVideoUrls.filter((_, itemIndex) => itemIndex !== index);
    setUploadedVideoUrls(nextUrls);
    if (workflowFamily) return;
    if (nextUrls.length > 0 || currentFamilyMode !== "v2v") return;
    const family = videoModelCatalog.familyById.get(selectedFamilyId);
    const target = getFamilyVariant(videoModelCatalog, family, "t2v", selectedModel);
    if (target) applyUserSelectedVariant(target, "t2v", family);
  };

  const handleAudioFileChange = async (e) => {
    const files = Array.from(e.target.files);
    if (files.length === 0) return;
    try {
      await uploadReferences("audio", files);
    } finally {
      if (audioFileInputRef.current) audioFileInputRef.current.value = "";
    }
  };

  const removeAudioAtIndex = (index) => {
    setUploadedAudioUrls((urls) => urls.filter((_, itemIndex) => itemIndex !== index));
  };

  const handleGroupedSelection = useCallback((plan, family, workflowId) => {
    if (!plan) {
      toast.error(groupCopy.incompatible);
      return;
    }
    const { selection, adjustments } = plan;
    const target = videoModelCatalog.variantById.get(selection.modelId);
    if (selection.resolution !== undefined) {
      commonParameterValuesRef.current = { ...commonParameterValuesRef.current, resolution: selection.resolution };
    }
    applyUserSelectedVariant(target, target.mode, family, workflowId);
    if (selection.resolution !== undefined) setSelectedResolution(selection.resolution);
    if (adjustments.length) {
      toast(describeSelectionAdjustments(adjustments));
    }
  }, [applyUserSelectedVariant, describeSelectionAdjustments, groupCopy]);

  // ── model selection from dropdown ─────────────────────────────────────────
  const handleModelSelect = useCallback(
    (pickerEntry, category = "all") => {
      const { family, variantsByMode, defaultVariant } = pickerEntry;
      if (pickerEntry.groupedVideo) {
        // Reopening the model picker must not reset a configured version.
        if (family.id === selectedFamilyId &&
            (category === "all" || (category === currentFamilyMode &&
              (category !== "t2v" || !selectedWorkflowId))) &&
            pickerEntry.variantIds.has(selectedModel)) return;
        const candidate = category !== "all"
          ? variantsByMode[category]
          : variantsByMode[currentFamilyMode] || defaultVariant;
        if (!candidate) return;
        const targetFamily = getVideoWorkflowFamily(family.id);
        const workflowId = category === "all" && selectedWorkflowId &&
          targetFamily?.workflowById.has(selectedWorkflowId)
          ? selectedWorkflowId
          : inferVideoWorkflowId(family.id, candidate.model.id);
        const remembered = workflowVariantPreferencesRef.current.get(
          workflowContextKey(family.id, workflowId),
        );
        const plan = getSelectionPlan({
          familyId: family.id,
          workflowId,
          currentModelId: family.id === selectedFamilyId ? selectedModel : remembered,
          nativeResolution: family.id === selectedFamilyId ? selectedResolution : undefined,
        });
        handleGroupedSelection(plan, family, workflowId);
        return;
      }
      const target = category !== "all"
        ? category === "v2v" && getVeoToolConfiguration(defaultVariant.model.id)
          ? defaultVariant : variantsByMode[category]
        : variantsByMode[currentFamilyMode] || defaultVariant;
      if (!target) return;

      const targetWorkflowFamily = getVideoWorkflowFamily(family.id);
      if (targetWorkflowFamily) {
        const workflowId = targetWorkflowFamily.base.variantIds.has(target.model.id) ||
          targetWorkflowFamily.unmanagedVariantIds.has(target.model.id)
          ? null
          : inferVideoWorkflowId(family.id, target.model.id, {
              preferredWorkflowId: family.id === selectedFamilyId
                ? selectedWorkflowId
                : null,
            });
        applyUserSelectedVariant(target, target.mode, family, workflowId);
        return;
      }

      applyUserSelectedVariant(target, target.mode, family);
    },
    [
      applyUserSelectedVariant,
      handleGroupedSelection,
      getSelectionPlan,
      currentFamilyMode,
      selectedFamilyId,
      selectedWorkflowId,
      selectedModel,
      selectedResolution,
    ],
  );

  const handleWorkflowSelect = useCallback((workflowId) => {
    if (getGroupedVideoConfiguration(selectedModel)) {
      handleGroupedSelection(getSelectionPlan({ workflowId }), selectedFamily, workflowId);
      return;
    }
    const preferred = workflowVariantPreferencesRef.current.get(
      workflowContextKey(selectedFamilyId, workflowId),
    );
    const target = resolveVideoWorkflowVariant(
      selectedFamilyId,
      workflowId,
      selectedModel,
      preferred,
    );
    if (target) {
      applyUserSelectedVariant(target, target.mode, selectedFamily, workflowId);
    }
  }, [applyUserSelectedVariant, selectedFamily, selectedFamilyId, selectedModel, getSelectionPlan, handleGroupedSelection]);

  const clearWorkflow = useCallback(() => {
    if (getGroupedVideoConfiguration(selectedModel)) {
      handleGroupedSelection(getSelectionPlan({ workflowId: null }), selectedFamily, null);
      return;
    }
    const preferred = workflowVariantPreferencesRef.current.get(
      workflowContextKey(selectedFamilyId, null),
    );
    const target = resolveVideoBaseVariant(
      selectedFamilyId,
      selectedModel,
      preferred,
    );
    if (target) applyUserSelectedVariant(target, target.mode, selectedFamily, null);
  }, [applyUserSelectedVariant, selectedFamily, selectedFamilyId, selectedModel, getSelectionPlan, handleGroupedSelection]);

  const handleGroupedOptionChange = useCallback((key, value) => {
    handleGroupedSelection(getSelectionPlan({ changes: { [key]: value } }), selectedFamily, selectedWorkflowId);
  }, [selectedFamily, selectedWorkflowId, getSelectionPlan, handleGroupedSelection]);

  const handleGroupedResolutionChange = useCallback((option) => {
    if (option.disabled) return;
    const adjustments = getGroupedVideoSelectionAdjustments({
      currentModelId: selectedModel,
      currentWorkflowId: selectedWorkflowId,
      media: activeWorkflowMediaDraft,
      nativeResolution: selectedResolution,
      commonValues: commonParameterValuesRef.current,
      selection: option,
      changes: { resolution: option.value },
    });
    handleGroupedSelection({ selection: option, adjustments }, selectedFamily, selectedWorkflowId);
    setOpenDropdown(null);
  }, [handleGroupedSelection, selectedFamily, selectedWorkflowId, selectedModel, selectedResolution, activeWorkflowMediaDraft]);

  // ── add to local history ──────────────────────────────────────────────────
  const addToLocalHistory = useCallback((entry) => {
    if (useAccountHistory) {
      void studioHistory.refresh();
      invalidateAssets(accountId);
    } else if (!historyItems) {
      setLocalHistory((prev) => [entry, ...prev].slice(0, 30));
    }
    setActiveHistoryIdx(0);
  }, [useAccountHistory, studioHistory.refresh, historyItems]);

  // ── show result in canvas ─────────────────────────────────────────────────
  const showVideoInCanvas = useCallback((url, model) => {
    setCanvasUrl(url);
    setCanvasModel(model);
    setShowCanvas(true);
  }, []);

  // ── generate ──────────────────────────────────────────────────────────────
  const handleGenerate = useCallback(async () => {
    if (generating) return;
    if (mediaUploading || workflowUploadSlotRef.current) {
      toast.error(copy.errors.waitForCurrentUpload);
      return;
    }
    if (videoTaskCatalogLoading || videoTaskCatalogError || !selectedTaskModel || !isVideoAdapterCompatible) {
      setGenerateError(videoTaskCatalogError || (videoTaskCatalogLoading
        ? "VIDEO_CATALOG_LOADING"
        : !selectedTaskModel ? "VIDEO_MODEL_NOT_IN_CATALOG" : "VIDEO_MODEL_ADAPTER_UNSUPPORTED"));
      return;
    }
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) {
      setGenerateError(copy.errors.enterPromptToGenerate);
      return;
    }

    if (!validTaskParameters) {
      setGenerateError(locale === "zh" ? "请输入有效的视频时长和整数帧率。" : "Enter a valid duration and a positive integer frame rate.");
      return;
    }

    onGenerationStart?.();
    setGenerating(true);
    setGenerateError(null);
    setTimedOutTaskId(null);

    try {
        videoTaskControllerRef.current?.abort();
        const taskController = new AbortController();
        videoTaskControllerRef.current = taskController;
        const task = await createVideoTask({
          logicalModelId: selectedTaskModel.logicalModelId,
          prompt: trimmedPrompt,
          durationMs: taskDurationMs,
          fps: Number(taskFps),
          signal: taskController.signal,
        });
        const completedTask = await waitForVideoTask(task.id, { signal: taskController.signal });
        if (taskController.signal.aborted) return;
        const resultUrl = completedTask.result.resultUrl;
        const entry = {
          id: completedTask.id,
          assetId: completedTask.result.assetId || assetIdFromResultUrl(resultUrl),
          url: resultUrl,
          prompt: trimmedPrompt,
          model: selectedTaskModel.logicalModelId,
          duration: taskDurationMs / 1000,
          fps: Number(taskFps),
          timestamp: new Date().toISOString(),
        };
        addToLocalHistory(entry);
        showVideoInCanvas(resultUrl, selectedTaskModel.logicalModelId);
        onGenerationComplete?.({
          url: resultUrl,
          model: selectedTaskModel.logicalModelId,
          prompt: trimmedPrompt,
          type: "video",
          task: completedTask,
        });
    } catch (e) {
      if (e?.name === "AbortError" || videoTaskControllerRef.current?.signal.aborted) return;
      console.error("[VideoStudio]", e);
      const timedOut = e?.code === "TASK_POLL_TIMEOUT";
      setTimedOutTaskId(timedOut ? e.taskId || null : null);
      const errMsg = e?.code === "TASK_NOT_DISPATCHED"
        ? copy.errors.taskNotDispatched
        : timedOut
          ? (locale === "zh"
            ? "等待视频结果超时，但任务可能仍在上游处理中。请先打开资产页查看，不要重复提交。"
            : "Waiting for the video timed out, but the task may still be processing upstream. Check Assets before submitting again.")
          : formatErrorMessage(e, copy.errors.videoGenerationFailed);
      setGenerateError(errMsg);
      if (onGenerationError) onGenerationError(errMsg);
      else toast.error(errMsg);
    } finally {
      setGenerating(false);
      onGenerationEnd?.();
    }
  }, [
    copy,
    generating,
    selectedTaskModel,
    videoTaskCatalogLoading,
    videoTaskCatalogError,
    taskDurationMs,
    taskFps,
    validTaskParameters,
    locale,
    prompt,
    mediaUploading,
    addToLocalHistory,
    showVideoInCanvas,
    onGenerationComplete,
    onGenerationEnd,
    onGenerationError,
    onGenerationStart,
  ]);

  // ── reset to prompt bar ───────────────────────────────────────────────────
  const resetToPromptBar = useCallback(() => {
    setShowCanvas(false);
  }, []);

  const handleNewPrompt = useCallback(() => {
    resetToPromptBar();
    setPrompt("");
    setUploadedImageUrls([]);
    setUploadedEndImageUrl(null);
    setUploadedVideoUrls([]);
    setUploadedAudioUrls([]);
    workflowDraftSessionRef.current += 1;
    setWorkflowMediaDrafts({});
    const first = t2vModels[0];
    const family = videoModelCatalog.familyByVariantId.get(first.id);
    const variant = videoModelCatalog.variantById.get(first.id);
    applyUserSelectedVariant(variant, "t2v", family);
    setTimeout(() => textareaRef.current?.focus(), 50);
  }, [applyUserSelectedVariant, resetToPromptBar]);

  const handleExtend = useCallback((requestId, sourceModelId) => {
    if (!requestId) return;
    resetToPromptBar();
    setPrompt("");
    setUploadedImageUrls([]);
    setUploadedEndImageUrl(null);
    setUploadedVideoUrls([]);
    setUploadedAudioUrls([]);
    const family = videoModelCatalog.familyById.get("seedance-2");
    const target = videoModelCatalog.variantById.get("seedance-2-extend");
    setGenerationSources((sources) =>
      recordGenerationSource(sources, family.id, requestId, sourceModelId),
    );
    applyUserSelectedVariant(target, "t2v", family);
    setTimeout(() => textareaRef.current?.focus(), 50);
  }, [applyUserSelectedVariant, resetToPromptBar]);

  // ── derived UI values ────────────────────────────────────────────────────
  const currentModelObj = selectedVariant?.model;
  const isExtendMode = currentModelObj?.requiresRequestId;
  const continuationSource = generationSources[selectedFamily.id];
  const hasContinuationSource = continuationSource?.requestId &&
    (!selectedTool || isContinuationSourceModel(currentModelObj, continuationSource.modelId));
  const isMotionControlModel = isMotionControlSelection(selectedModel, v2vMode);
  const workflowMediaConfig = selectedWorkflowId
    ? getVideoWorkflowMediaConfig(currentModelObj, selectedWorkflowId)
    : null;
  const canUploadImageReference = workflowMediaConfig
    ? workflowMediaConfig.imageLimit > 0
    : workflowFamily
      ? currentModelCapabilities.image.maxItems > 0
    : currentModelCapabilities.image.maxItems > 0;
  const imageTargetVariant = selectedVariant;
  const imageUploadCapability = getModelMediaCapabilities(imageTargetVariant?.model).image;
  const imageUploadLimit = workflowMediaConfig
    ? workflowMediaConfig.imageLimit
    : imageUploadCapability.separateLastItem
      ? 1
      : imageUploadCapability.maxItems;
  const videoTargetVariant = selectedVariant;
  const videoUploadLimit = workflowMediaConfig
    ? workflowMediaConfig.videoLimit
    : getModelMediaCapabilities(videoTargetVariant?.model).video.maxItems;
  const audioUploadLimit = workflowMediaConfig
    ? workflowMediaConfig.audioLimit
    : currentModelCapabilities.audio.maxItems;
  const showEndImageUpload = workflowMediaConfig
    ? workflowMediaConfig.separateEndImage
    : imageUploadCapability.separateLastItem;

  const promptPlaceholder = selectedWorkflowId === "edit_video"
    ? copy.placeholders.editVideo
    : selectedWorkflowId === "extend_uploaded_video"
      ? copy.placeholders.continueVideo
      : selectedWorkflowId === "motion_transfer"
        ? currentModelObj?.promptRequired
          ? copy.placeholders.motion
          : copy.placeholders.motionOptional
        : v2vMode
          ? currentModelObj?.imageField
            ? currentModelObj?.promptRequired
              ? copy.placeholders.motion
              : copy.placeholders.motionOptional
            : copy.placeholders.videoReadyRemoveWatermark
          : imageMode
            ? currentModelObj?.promptRequired
              ? copy.placeholders.motionOrEffect
              : copy.placeholders.motionOrEffectOptional
            : isExtendMode
              ? veoContinuation?.promptRequired
                ? copy.placeholders.continueVideo
                : copy.placeholders.optionalContinueVideo
              : copy.placeholders.describeVideo;

  const {
    triggerRef: workflowTriggerRef,
    menuRef: workflowMenuRef,
    focusTargetRef: workflowMenuFocusTargetRef,
    onTriggerKeyDown: handleWorkflowTriggerKeyDown,
    onMenuKeyDown: handleWorkflowMenuKeyDown,
    closeMenu: closeWorkflowMenu,
  } = usePromptMenu({
    open: openDropdown === "workflow",
    onOpen: () => setOpenDropdown("workflow"),
    onClose: () => setOpenDropdown(null),
    selectionKey: selectedWorkflowId,
  });

  const toggleDropdown = (type) => (e) => {
    e.stopPropagation();
    setOpenDropdown((prev) => (prev === type ? null : type));
  };

  // ── render ────────────────────────────────────────────────────────────────
  return (
    <div
      ref={containerRef}
      className="w-full h-full flex flex-col items-center justify-center bg-app-bg relative overflow-hidden"
    >
      {/* ── CENTRAL GALLERY AREA ── */}
      <div className="min-h-0 flex-1 w-full max-w-7xl mx-auto overflow-y-auto custom-scrollbar pb-4 md:pb-40 lg:pb-32 px-2">
        <div className="mx-auto w-full max-w-[1124px] px-2 pt-4 md:px-4">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3 border-b border-line pb-3.5">
            <div>
              <h1 className="text-[19px] font-semibold leading-tight tracking-[-0.02em] text-ink-1">
                {locale === "zh" ? "视频工作室" : "Video Studio"}
              </h1>
              <p className="mt-1.5 font-mono text-[10px] tracking-[0.04em] text-ink-3">
                {isHistoryLoading
                  ? (locale === "zh" ? "正在读取作品…" : "Loading works…")
                  : (locale === "zh" ? `${history.length} 件作品` : `${history.length} ${history.length === 1 ? "work" : "works"}`)}
              </p>
            </div>
          </div>
        </div>
        {useAccountHistory && studioHistory.error && (
          <div role="alert" className="mt-4 text-center text-sm text-danger">
            {locale === "zh" ? "账号历史加载失败，不会显示本地历史。" : "Account history could not be loaded. Local history is not used."}
            <button type="button" className="ml-2 underline" disabled={isHistoryLoading} onClick={() => void studioHistory.retry()}>
              {locale === "zh" ? "重试" : "Retry"}
            </button>
          </div>
        )}
        {isHistoryLoading && <div role="status" className="py-4 text-center text-sm text-ink-3">{locale === "zh" ? "正在加载历史…" : "Loading history…"}</div>}
        {generateError && (
          <div role="alert" className="mt-4 text-center text-sm text-danger">
            <p>{generateError}</p>
            {timedOutTaskId && (
              <p className="mt-2 text-xs text-amber-200/90">
                {locale === "zh" ? `任务 ID：${timedOutTaskId}` : `Task ID: ${timedOutTaskId}`}
                <a
                  href={`${locale === "zh" ? "/zh" : ""}/studio/assets`}
                  className="ml-2 underline text-primary hover:text-primary"
                >
                  {locale === "zh" ? "打开资产页回查" : "Open Assets to check"}
                </a>
              </p>
            )}
            <button type="button" className="ml-2 mt-2 underline" disabled={generating || mediaUploading || videoTaskCatalogLoading || !selectedTaskModel} onClick={handleGenerate}>{locale === "zh" ? "重新提交生成" : "Submit a new generation"}</button>
          </div>
        )}
        {history.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6 w-full pt-4 animate-fade-in-up">
            {history.map((entry, idx) => {
              const isSeedance2 = isContinuationSourceModel("seedance-2-extend", entry.model);
              // 服务端明确标记过期与浏览器加载失败分开呈现，避免把全部失败都归因为到期。
              const unavailable = entry.assetAvailable === false;
              const mediaUnavailable = Boolean(entry.url) && failedHistoryUrls.has(entry.url);
              const resultUnavailable = unavailable || mediaUnavailable;
              const unavailableLabel = unavailable
                ? copy.gallery.expiredResult
                : copy.gallery.resultUnavailable;
              return (
                <div
                  key={entry.id || idx}
                  className={`relative group rounded-lg overflow-hidden border border-line bg-surface-1 shadow-xl transition-all duration-300 flex flex-col ${resultUnavailable ? "" : "hover:border-primary/50 cursor-pointer"}`}
                  onClick={() => {
                    if (resultUnavailable) return;
                    setFailedFullscreenUrl(null);
                    setFullscreenUrl(entry.url);
                  }}
                >
                  {resultUnavailable ? (
                    <div
                      role="img"
                      aria-label={unavailableLabel}
                      className="w-full aspect-video bg-black/40 flex flex-col items-center justify-center gap-2 px-3 text-center"
                    >
                      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-ink-3" aria-hidden="true">
                        <circle cx="12" cy="12" r="9" />
                        <path d="M12 7v5M12 16h.01" />
                      </svg>
                      <span className="text-[11px] leading-relaxed text-ink-3">{unavailableLabel}</span>
                    </div>
                  ) : (
                  <video
                    src={entry.url}
                    className="w-full aspect-video object-cover bg-black/40 hover:opacity-80 transition-opacity"
                    controls={false}
                    loop
                    muted
                    playsInline
                    onError={() => setFailedHistoryUrls((urls) => new Set(urls).add(entry.url))}
                    onMouseOver={(e) => e.target.play()}
                    onMouseOut={(e) => {
                      e.target.pause();
                      e.target.currentTime = 0;
                    }}
                  />
                  )}
                  
                  {/* unavailable placeholders do not expose actions that would retry a known-broken result URL */}
                  {!resultUnavailable && (
                  <div className="absolute top-2 right-2 hidden md:flex flex-col gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
                    <GenerationCopyButtons
                      prompt={entry.prompt}
                      onCopyError={onGenerationError}
                    />
                    <button
                      type="button"
                      title={copy.gallery.download}
                      onClick={(e) => {
                        e.stopPropagation();
                        downloadFile(entry.url, `video-${entry.id || idx}.mp4`);
                      }}
                      className="p-2 bg-black/60 rounded-full text-ink-1 hover:bg-primary hover:text-cyan-ink transition-all border border-line"
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                        <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3" />
                      </svg>
                    </button>
                    {isSeedance2 && (
                      <button
                        type="button"
                        title={copy.gallery.extendSeedance}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleExtend(entry.id, entry.model);
                        }}
                        className="p-2 bg-black/60 rounded-full text-ink-1 hover:bg-primary hover:text-cyan-ink transition-all border border-line"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M5 12h14M12 5l7 7-7 7" />
                        </svg>
                      </button>
                    )}
                    <button
                      type="button"
                      title={copy.gallery.delete}
                      onClick={(e) => {
                        e.stopPropagation();
                        requestDelete(entry, idx);
                      }}
                      className="p-2 bg-black/60 rounded-full text-danger hover:bg-danger hover:text-ink-1 transition-all border border-line"
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                        <polyline points="3 6 5 6 21 6" />
                        <path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2" />
                        <line x1="10" y1="11" x2="10" y2="17" />
                        <line x1="14" y1="11" x2="14" y2="17" />
                      </svg>
                    </button>
                  </div>
                  )}
                  {!resultUnavailable && (
                  <div>
                  <MobileGenerationActions
                    prompt={entry.prompt}
                    onCopyError={onGenerationError}
                    actions={[
                      {
                        kind: "download",
                        label: copy.gallery.download,
                        onSelect: () =>
                          downloadFile(entry.url, `video-${entry.id || idx}.mp4`),
                      },
                      isSeedance2 && {
                        kind: "extend",
                        label: copy.gallery.extend,
                        onSelect: () => handleExtend(entry.id, entry.model),
                      },
                      {
                        kind: "delete",
                        label: copy.gallery.delete,
                        danger: true,
                        onSelect: () => {
                          requestDelete(entry, idx);
                        },
                      },
                    ]}
                  />
                  </div>
                  )}

                  {/* Prompt & Details */}
                  <div className="p-3 bg-black/80 border-t border-line flex-1 flex flex-col justify-between gap-2">
                    <p className="text-ink-2 text-xs line-clamp-3 leading-relaxed" title={entry.prompt}>
                      {entry.prompt || copy.gallery.noPromptProvided}
                    </p>
                    <div className="flex items-center justify-between mt-1 flex-wrap gap-1">
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] font-bold text-primary px-2 py-0.5 bg-primary/10 rounded border border-primary/20 whitespace-nowrap capitalize">
                          {entry.model?.replace("-", " ") || copy.gallery.fallbackTitle}
                        </span>
                        <div className="flex gap-2">
                          {entry.resolution && (
                            <span className="text-[10px] text-ink-3">{entry.resolution}</span>
                          )}
                          {entry.duration && (
                            <span className="text-[10px] text-ink-3">{entry.duration}s</span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : !isHistoryLoading && !(useAccountHistory && studioHistory.error) ? (
          <div className="flex flex-col items-center justify-center gap-0 px-3 py-12 text-center animate-fade-in-up transition-all duration-700 min-h-[30vh] md:min-h-[50vh] md:py-[72px]" data-video-studio-empty-state>
            {!selectedTool && !selectedVeoTool && (
              <span className="max-w-full font-serif text-base italic leading-[1.2] tracking-[0.01em] text-ink-2 sm:text-[19px]">
                {copy.empty.kicker}
              </span>
            )}
            <h1 className="mt-2.5 max-w-full text-[28px] font-bold leading-[1.2] tracking-[-0.02em] text-ink-1 sm:text-[40px]">
              {!selectedTool && !selectedVeoTool
                ? copy.empty.title
                : selectedPickerLabel}
            </h1>
            <p className="mt-3.5 max-w-[440px] text-[12.5px] leading-[1.8] text-ink-3 sm:text-[13px]">
              {groupedConfiguration
                ? getVideoModeDescription(selectedVariant.model, selectedWorkflowId, groupCopy)
                : copy.empty.subtitle}
            </p>
            {!selectedTool && !selectedVeoTool && (
              <>
                <div className="mt-[30px] flex max-w-[560px] flex-wrap justify-center gap-2.5">
                  {Array.isArray(copy.empty.starters) && copy.empty.starters.map((starter) => (
                    <button
                      key={starter}
                      type="button"
                      onClick={() => applyStarterPrompt(starter)}
                      className="group inline-flex h-[38px] items-center gap-2 rounded-[10px] border border-white/[0.07] bg-[#14171a] px-3 text-xs text-ink-2 transition-colors hover:border-primary/40 hover:bg-[#191d21] hover:text-ink-1 sm:h-10 sm:px-[15px] sm:text-[12.5px]"
                    >
                      <span aria-hidden="true" className="text-[13px] leading-none text-ink-3 transition-colors group-hover:text-cyan-hi">✧</span>
                      {starter}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        ) : null}
        {useAccountHistory && studioHistory.nextCursor && !studioHistory.error && (
          <button type="button" className="mx-auto my-4 block text-sm text-primary underline" disabled={isHistoryLoading} onClick={() => void studioHistory.loadMore()}>
            {locale === "zh" ? "加载更多" : "Load more"}
          </button>
        )}
      </div>

      {/* ── BOTTOM PROMPT BAR ── */}
      <PromptComposer>
          <div className="flex flex-col gap-3">
            {/* Inline list of uploaded media files */}
            <div className="flex items-start gap-2.5 flex-wrap">
              {selectedWorkflowId ? (
                <>
                  {workflowMediaSlots.flatMap((slot) => {
                    const values = activeWorkflowMediaDraft?.[slot.id] || [];
                    return values.map((url, index) => (
                      <ReferencePreview
                        copy={copy}
                        key={`${slot.id}:${index}:${url}`}
                        type={slot.mediaType}
                        url={url}
                        index={index}
                        onRemove={(itemIndex) =>
                          removeWorkflowMedia(slot.id, itemIndex)
                        }
                        label={
                          values.length > 1
                            ? `${slot.label} · ${index + 1}`
                            : slot.label
                        }
                        description={
                          values.length > 1
                            ? `${slot.description} ${index + 1}`
                            : slot.description
                        }
                      />
                    ));
                  })}

                  {workflowMediaSlots.map((slot) => {
                    const values = activeWorkflowMediaDraft?.[slot.id] || [];
                    const remaining = getVideoWorkflowSlotRemaining(
                      slot,
                      activeWorkflowMediaDraft,
                    );
                    if (remaining <= 0) return null;
                    const uploadKey = `${workflowMediaDraftKey}:${slot.id}`;
                    const uploading = workflowUploadSlotId === uploadKey;
                    const progress = slot.mediaType === "image"
                      ? imageProgress
                      : slot.mediaType === "video"
                        ? videoProgress
                        : audioProgress;
                    return (
                      <ReferenceUploadButton
                  copy={copy}
                        key={slot.id}
                        accept={`${slot.mediaType}/*`}
                        multiple={remaining > 1}
                        onChange={async (event) => {
                          const files = Array.from(event.target.files || []);
                          event.target.value = "";
                          await uploadWorkflowSlotFiles(
                            workflowMediaDraftKey,
                            slot,
                            files,
                          );
                        }}
                        title={`${slot.description || slot.label}${slot.required ? " (required)" : " (optional)"}`}
                        uploading={uploading}
                        progress={progress}
                        type={slot.mediaType}
                        label={slot.label}
                        required={slot.required}
                        disabled={Boolean(workflowUploadSlotId)}
                      />
                    );
                  })}
                </>
              ) : (
                <>
              {uploadedImageUrls.map((url, index) => (
                <ReferencePreview
                        copy={copy}
                  key={url}
                  type="image"
                  url={url}
                  index={index}
                  onRemove={removeImageAtIndex}
                  label={
                    uploadedImageUrls.length > 1
                      ? `${copy.media.image} · ${index + 1}`
                      : copy.media.image
                  }
                />
              ))}

              {uploadedEndImageUrl && (
                <ReferencePreview
                        copy={copy}
                  type="image"
                  url={uploadedEndImageUrl}
                  index={0}
                  onRemove={clearEndImage}
                  label={copy.media.endFrame}
                />
              )}

              {uploadedVideoUrls.map((url, index) => (
                <ReferencePreview
                        copy={copy}
                  key={url}
                  type="video"
                  url={url}
                  index={index}
                  onRemove={removeVideoAtIndex}
                  label={
                    uploadedVideoUrls.length > 1
                      ? `${copy.media.video} · ${index + 1}`
                      : copy.media.video
                  }
                />
              ))}

              {uploadedAudioUrls.map((url, index) => (
                <ReferencePreview
                        copy={copy}
                  key={url}
                  type="audio"
                  url={url}
                  index={index}
                  onRemove={removeAudioAtIndex}
                  label={
                    uploadedAudioUrls.length > 1
                      ? `${copy.media.audio} · ${index + 1}`
                      : copy.media.audio
                  }
                />
              ))}

              {/* Upload trigger buttons */}
              {canUploadImageReference && uploadedImageUrls.length < imageUploadLimit && (
                <ReferenceUploadButton
                  copy={copy}
                  inputRef={imageFileInputRef}
                  accept="image/*"
                  multiple={imageUploadLimit - uploadedImageUrls.length > 1}
                  onChange={handleImageFileChange}
                  onClick={() => imageFileInputRef.current?.click()}
                  title={
                    selectedWorkflowId === "keyframes"
                      ? copy.upload.uploadStartFrame
                      : copy.upload.uploadUpToReferenceImages.replace('{count}', imageUploadLimit)
                  }
                  uploading={imageUploading}
                  progress={imageProgress}
                  type="image"
                />
              )}

              {showEndImageUpload && !uploadedEndImageUrl && (
                <ReferenceUploadButton
                  copy={copy}
                  inputRef={endImageFileInputRef}
                  accept="image/*"
                  multiple={false}
                  onChange={handleEndImageFileChange}
                  onClick={() => endImageFileInputRef.current?.click()}
                  title={copy.upload.uploadEndFrame}
                  uploading={endImageUploading}
                  progress={endImageProgress}
                  type="image"
                />
              )}

              {videoUploadLimit > 0 && uploadedVideoUrls.length < videoUploadLimit && (
                <ReferenceUploadButton
                  copy={copy}
                  inputRef={videoFileInputRef}
                  accept="video/*"
                  multiple={videoUploadLimit - uploadedVideoUrls.length > 1}
                  onChange={handleVideoFileChange}
                  onClick={() => videoFileInputRef.current?.click()}
                  title={`Upload up to ${videoUploadLimit} reference videos`}
                  uploading={videoUploading}
                  progress={videoProgress}
                  type="video"
                />
              )}

              {audioUploadLimit > 0 && uploadedAudioUrls.length < audioUploadLimit && (
                <ReferenceUploadButton
                  copy={copy}
                  inputRef={audioFileInputRef}
                  accept="audio/*"
                  multiple={audioUploadLimit - uploadedAudioUrls.length > 1}
                  onChange={handleAudioFileChange}
                  onClick={() => audioFileInputRef.current?.click()}
                  title={`Upload up to ${audioUploadLimit} reference audio files`}
                  uploading={audioUploading}
                  progress={audioProgress}
                  type="audio"
                />
              )}
                </>
              )}
            </div>

            {/* Prompt textarea */}
            <div className="flex-1 flex flex-col gap-1">
              {!(selectedVeoTool && promptDisabled) && (
              <PromptTextarea
                ref={textareaRef}
                value={prompt}
                onChange={handlePromptInput}
                placeholder={promptPlaceholder}
                disabled={promptDisabled}
              />
              )}
            </div>
          </div>

          {/* Extend banner */}
          {selectedVeoTool ? (
            <div className="mx-3 rounded-lg border border-primary/10 bg-primary/5 px-3 py-2">
              {selectedVeoSource ? (
                <label className="flex min-w-0 items-center gap-3 text-xs text-ink-2">
                  <span className="shrink-0">{copy.veo.sourceVideo}</span>
                  <select
                    className="min-w-0 flex-1 rounded-lg border border-line bg-surface-2 px-2 py-2 text-xs text-ink-1"
                    value={selectedVeoSource.requestId}
                    onChange={(event) => setSelectedVeoSourceId(event.target.value)}
                  >
                    {veoSources.map((entry, index) => (
                      <option key={entry.requestId} value={entry.requestId}>{index + 1}. {entry.prompt || "Veo 3.1"}</option>
                    ))}
                  </select>
                </label>
              ) : (
                <p className="text-xs text-ink-3">{copy.veo.sourceHelp[selectedVeoTool.key]}</p>
              )}
            </div>
          ) : isExtendMode && (
            <div className="flex items-center gap-2 px-3 py-1.5 mx-3 bg-primary/5 border border-primary/10 rounded-lg text-[10px] text-primary/80 font-medium tracking-tight">
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
              >
                <path d="M5 12h14M12 5l7 7-7 7" />
              </svg>
              <span>{hasContinuationSource
                ? copy.extend.continuingGeneration.replace('{family}', selectedFamily.name)
                : copy.errors.noContinuationSource.replace("{family}", selectedFamily.name)}</span>
            </div>
          )}

          {groupedConfiguration && selectedVariant.model.aspectRatioMode === "inherited" && (
            <p className="px-2 text-[10px] text-ink-3">{groupCopy.inheritedFormat}</p>
          )}
          {groupedConfiguration && selectedWorkflowId === "extend_uploaded_video" && groupedResolution.options.length === 0 && (
            <p className="px-2 text-[10px] text-ink-3">{groupCopy.inheritedVideoResolution}</p>
          )}
          {groupedResolution?.label && (
            <p className="px-2 text-[10px] text-ink-3">{groupCopy.resolutionUnknown}</p>
          )}

          {/* Bottom row: controls + generate */}
          <PromptFooter>
            <PromptControls ref={dropdownRef}>
              {/* Model btn */}
              <div className="relative">
                <button
                  type="button"
                  onClick={toggleDropdown("model")}
                  className={promptControlClassName({
                    active: openDropdown === "model",
                  })}
                >
                  <div className="w-4 h-4 rounded overflow-hidden shrink-0 flex items-center justify-center bg-white/5">
                    {(() => {
                      const selectedModelProvider = selectedFamily.provider || 'muapi';
                      return PROVIDER_LOGOS[selectedModelProvider] ? (
                        <img 
                          src={PROVIDER_LOGOS[selectedModelProvider]} 
                          alt="" 
                          className={`w-full h-full object-contain ${invertLogos.includes(selectedModelProvider) ? "invert" : ""}`} 
                        />
                      ) : (
                        <span className="text-[9px] font-bold text-cyan-ink uppercase">V</span>
                      );
                    })()}
                </div>
                <span className={PROMPT_CONTROL_LABEL_CLASS}>
                    {selectedPickerLabel}
                  </span>
                  <PromptChevronIcon />
                </button>
                {openDropdown === "model" && (
                  <PromptPopover
                    onClick={(e) => e.stopPropagation()}
                    className="w-[calc(100vw-2rem)] md:w-[480px] max-w-md md:max-w-none max-h-[70vh]"
                    fitViewport={Boolean(groupedConfiguration)}
                    solid={Boolean(groupedConfiguration)}
                  >
                    <PromptPopoverHeader>{copy.dropdowns.model}</PromptPopoverHeader>
                    <select
                      aria-label={copy.dropdowns.model}
                      value={videoTaskModelId || ""}
                      disabled={videoTaskCatalogLoading || videoTaskCatalog.length === 0}
                      onChange={(event) => {
                        const model = videoTaskCatalog.find((entry) => entry.logicalModelId === event.target.value);
                        if (!model) return;
                        const compatible = model.logicalModelId.startsWith("local-mock-")
                          || (videoModelCatalog.variantById.get(model.logicalModelId)?.mode === "t2v"
                            && model.parameterSchemaVersion === 1
                            && model.capabilityTemplate === null);
                        if (!compatible) return;
                        setVideoTaskModelId(model.logicalModelId);
                        setOpenDropdown(null);
                      }}
                      className="w-full bg-surface-2 px-2 py-2 text-xs text-ink-1"
                    >
                      {!videoTaskModelId && <option value="">{locale === "zh" ? "请选择模型" : "Select a model"}</option>}
                      {videoTaskCatalog.length === 0 && <option value="">{locale === "zh" ? "暂无文生视频模型" : "No video models"}</option>}
                      {videoTaskCatalog.map((model) => {
                        const compatible = model.logicalModelId.startsWith("local-mock-")
                          || (videoModelCatalog.variantById.get(model.logicalModelId)?.mode === "t2v"
                            && model.parameterSchemaVersion === 1
                            && model.capabilityTemplate === null);
                        return (
                          <option key={model.logicalModelId} value={model.logicalModelId} disabled={!compatible}>
                            {model.displayName} ({model.logicalModelId}){!compatible ? (locale === "zh" ? " · 未适配" : " · unsupported") : ""}
                          </option>
                        );
                      })}
                    </select>
                  </PromptPopover>
                )}
              </div>

              {[
                { key: "task-duration", label: locale === "zh" ? "时长" : "Duration", inputLabel: locale === "zh" ? "时长（秒）" : "Duration (seconds)", value: taskDurationSeconds, unit: "s", min: "0.001", step: "0.001", onChange: setSelectedDuration },
                { key: "task-fps", label: locale === "zh" ? "帧率" : "Frame rate", inputLabel: locale === "zh" ? "帧率（fps）" : "Frame rate (fps)", value: taskFps, unit: "fps", min: "1", step: "1", onChange: setSelectedFps },
              ].map((parameter) => (
                <div key={parameter.key} className="relative">
                  <button
                    type="button"
                    aria-label={parameter.label}
                    aria-haspopup="dialog"
                    aria-expanded={openDropdown === parameter.key}
                    aria-controls={openDropdown === parameter.key ? `${workflowControlId}-${parameter.key}` : undefined}
                    onClick={toggleDropdown(parameter.key)}
                    className={promptControlClassName({ active: openDropdown === parameter.key })}
                  >
                    {parameter.key === "task-duration" && <PromptDurationIcon />}
                    <span className={PROMPT_CONTROL_LABEL_CLASS}>
                      {isLocalMockVideoModel ? "Mock " : ""}{parameter.value}{parameter.unit}
                    </span>
                    <PromptChevronIcon />
                  </button>
                  {openDropdown === parameter.key && (
                    <PromptPopover
                      id={`${workflowControlId}-${parameter.key}`}
                      role="dialog"
                      aria-label={parameter.label}
                      className="w-[240px] max-w-[calc(100vw-32px)]"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <PromptPopoverHeader>{parameter.label}</PromptPopoverHeader>
                      <label className="flex flex-col gap-2 text-xs text-ink-2">
                        <span>{parameter.inputLabel}</span>
                        <input
                          type="number"
                          min={parameter.min}
                          step={parameter.step}
                          value={parameter.value}
                          aria-describedby={`${taskParameterHelpId}-${parameter.key}`}
                          disabled={taskParametersDisabled || isLocalMockVideoModel}
                          onChange={(event) => parameter.onChange(event.target.value)}
                          className="w-full rounded-lg border border-line bg-surface-2 px-2 py-2 text-ink-1 disabled:cursor-not-allowed disabled:opacity-60"
                        />
                      </label>
                      <p id={`${taskParameterHelpId}-${parameter.key}`} className="mt-3 text-[11px] text-ink-3">
                        {isLocalMockVideoModel
                          ? locale === "zh" ? "Mock 固定限制：1 秒、1 fps，不可调整；仅用于合成演示。" : "Mock is fixed at 1 second and 1 fps; not adjustable, synthetic demo only."
                          : locale === "zh" ? "时长和帧率按输入提交；具体模型是否支持由服务端校验。" : "Duration and frame rate are submitted as entered; the server validates model support."}
                      </p>
                    </PromptPopover>
                  )}
                </div>
              ))}

              <button
                type="button"
                disabled
                title={unsupportedVideoFormatReason}
                aria-label={copy.dropdowns.aspectRatio}
                className={`${promptControlClassName()} disabled:cursor-not-allowed disabled:opacity-40`}
              >
                <PromptAspectRatioIcon />
                <span className={PROMPT_CONTROL_LABEL_CLASS}>{copy.dropdowns.aspectRatio}</span>
              </button>
              <button
                type="button"
                disabled
                title={unsupportedVideoFormatReason}
                aria-label={copy.dropdowns.resolution}
                className={`${promptControlClassName()} disabled:cursor-not-allowed disabled:opacity-40`}
              >
                <PromptQualityIcon />
                <span className={PROMPT_CONTROL_LABEL_CLASS}>{copy.dropdowns.resolution}</span>
              </button>

              {workflowControlState.kind !== "hidden" && (
                <div className="relative flex items-center gap-1">
                  <button
                    type="button"
                    ref={workflowTriggerRef}
                    id={workflowControlId}
                    aria-haspopup={
                      workflowControlState.kind === "menu" ? "menu" : undefined
                    }
                    aria-controls={
                      workflowControlState.kind === "menu" ? workflowMenuId : undefined
                    }
                    aria-expanded={
                      workflowControlState.kind === "menu"
                        ? openDropdown === "workflow"
                        : undefined
                    }
                    aria-pressed={
                      workflowControlState.kind === "direct"
                        ? Boolean(selectedWorkflowId)
                        : undefined
                    }
                    onClick={(event) => {
                      if (workflowControlState.kind === "direct") {
                        event.stopPropagation();
                        if (selectedWorkflowId) {
                          clearWorkflow();
                        } else if (workflowControlState.workflow) {
                          handleWorkflowSelect(workflowControlState.workflow.id);
                        }
                        setOpenDropdown(null);
                        return;
                      }
                      event.stopPropagation();
                      if (openDropdown === "workflow") {
                        setOpenDropdown(null);
                        return;
                      }
                      workflowMenuFocusTargetRef.current = "selected";
                      setOpenDropdown("workflow");
                    }}
                    onKeyDown={
                      workflowControlState.kind === "menu"
                        ? handleWorkflowTriggerKeyDown
                        : undefined
                    }
                    className={promptControlClassName({
                      active: openDropdown === "workflow",
                    })}
                  >
                    <span className={PROMPT_CONTROL_LABEL_CLASS}>
                      {groupedConfiguration
                        ? groupCopy.modes[selectedWorkflowId || "text"]
                        : getVideoWorkflowControlLabel(selectedWorkflow)}
                    </span>
                    {workflowControlState.kind === "menu" && <PromptChevronIcon />}
                  </button>
                  {workflowControlState.kind === "menu" && openDropdown === "workflow" && (
                    <PromptPopover
                      className={groupedConfiguration ? "w-[300px] max-w-[calc(100vw-32px)]" : "min-w-[210px]"}
                      fitViewport={Boolean(groupedConfiguration)}
                      solid={Boolean(groupedConfiguration)}
                      style={{ maxHeight: groupedConfiguration ? "65vh" : "55vh" }}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <PromptPopoverHeader>{copy.dropdowns.source}</PromptPopoverHeader>
                      <div
                        ref={workflowMenuRef}
                        id={workflowMenuId}
                        role="menu"
                        aria-labelledby={workflowControlId}
                        onKeyDown={handleWorkflowMenuKeyDown}
                        className="flex flex-col gap-1"
                      >
                        {(groupedConfiguration ? groupedModes : workflowFamily.workflows).map((workflow) => (
                          <PromptMenuItem
                            key={workflow.id || "text"}
                            selected={selectedWorkflowId === workflow.id}
                            disabled={workflow.disabled}
                            wrapDescription={Boolean(groupedConfiguration)}
                            description={groupedConfiguration && (
                              <>
                                {workflow.description}
                                {workflow.adjustmentDescription && (
                                  <span className="mt-1 block text-amber-200/85">{workflow.adjustmentDescription}</span>
                                )}
                              </>
                            )}
                            className="disabled:opacity-40 disabled:cursor-not-allowed"
                            onClick={(event) => {
                              event.stopPropagation();
                              if (workflow.id === null) clearWorkflow();
                              else handleWorkflowSelect(workflow.id);
                              closeWorkflowMenu(true);
                            }}
                          >
                            {workflow.label}
                          </PromptMenuItem>
                        ))}
                        {!groupedConfiguration && selectedWorkflow && workflowFamily?.hasBase && (
                          <div className="mt-2 border-t border-line pt-2">
                            <button
                              type="button"
                              role="menuitemradio"
                              aria-checked={false}
                              onClick={(event) => {
                                event.stopPropagation();
                                clearWorkflow();
                                closeWorkflowMenu(true);
                              }}
                              className="flex min-h-9 w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[11px] font-semibold text-ink-3 transition-colors hover:bg-white/[0.04] hover:text-ink-2 focus:outline-none focus-visible:bg-white/[0.04] focus-visible:text-ink-2"
                            >
                              <svg
                                width="13"
                                height="13"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                              >
                                <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                                <path d="M3 3v5h5" />
                              </svg>
                              <span>{copy.dropdowns.baseGeneration}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </PromptPopover>
                  )}
                </div>
              )}

              <VideoOptionControl
                label={groupCopy.speed}
                field={groupedSpeed}
                open={openDropdown === "generation-speed"}
                onToggle={toggleDropdown("generation-speed")}
                onSelect={(option) => {
                  handleGroupedOptionChange("speed", option.value);
                  setOpenDropdown(null);
                }}
                copy={groupCopy}
              />

              {groupedConfiguration ? (
                <VideoSettingsControl
                  profile={groupedProfile}
                  onDefaultResolution={groupedConfiguration.profile === "legacy" && groupedConfiguration.resolution !== "default"
                    ? () => handleGroupedOptionChange("resolution", "default") : undefined}
                  qualities={commonOptions.qualities}
                  quality={selectedQuality}
                  onProfileChange={(value) => handleGroupedOptionChange("profile", value)}
                  onQualityChange={setSelectedQuality}
                  inputs={supplementalInputs}
                  values={modelParameterValues}
                  onChange={handleModelParameterChange}
                  open={openDropdown === "parameters"}
                  onToggle={toggleDropdown("parameters")}
                  copy={groupCopy}
                />
              ) : (
                <ModelParameterControls
                  inputs={supplementalInputs}
                  values={modelParameterValues}
                  onChange={handleModelParameterChange}
                  open={openDropdown === "parameters"}
                  onToggle={toggleDropdown("parameters")}
                />
              )}

              {/* Aspect ratio btn */}
              {selectedVariant && showAr && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={toggleDropdown("ar")}
                    className={promptControlClassName({
                      active: openDropdown === "ar",
                    })}
                  >
                    <PromptAspectRatioIcon />
                    <span className={PROMPT_CONTROL_LABEL_CLASS}>
                      {getVideoAspectRatioLabel(selectedAr, groupCopy)}
                    </span>
                  </button>
                  {openDropdown === "ar" && (
                    <PromptPopover
                      onClick={(e) => e.stopPropagation()}
                    >
                      <PromptPopoverHeader>
                        {copy.dropdowns.aspectRatio}
                      </PromptPopoverHeader>
                      {aspectRatioHelp && (
                        <p className="px-3 pb-2 text-[11px] text-ink-3">{aspectRatioHelp}</p>
                      )}
                      <PromptMenuList>
                        {(groupedConfiguration ? commonOptions.aspectRatios : getCurrentAspectRatios(selectedModel)).map((r) => (
                          <PromptMenuItem
                            key={r}
                            selected={selectedAr === r}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedAr(r);
                              setOpenDropdown(null);
                            }}
                          >
                            {getVideoAspectRatioLabel(r, groupCopy)}
                          </PromptMenuItem>
                        ))}
                      </PromptMenuList>
                    </PromptPopover>
                  )}
                </div>
              )}

              {/* Effect btn */}
              {showEffect && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={toggleDropdown("effect")}
                    className={promptControlClassName({
                      active: openDropdown === "effect",
                    })}
                  >
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      className="opacity-40 text-ink-1"
                    >
                      <path d="M5 3l14 9-14 9V3z" />
                    </svg>
                    <span className={`${PROMPT_CONTROL_LABEL_CLASS} max-w-[140px] truncate`}>
                      {selectedEffect || copy.dropdowns.effect}
                    </span>
                  </button>
                  {openDropdown === "effect" && (
                    <PromptPopover
                      onClick={(e) => e.stopPropagation()}
                      className="min-w-[200px]"
                    >
                      <PromptPopoverHeader>
                        {copy.dropdowns.effectType}
                      </PromptPopoverHeader>
                      <PromptMenuList>
                        {getEffectsForI2VModel(selectedModel).map((eff) => (
                          <PromptMenuItem
                            key={eff}
                            selected={selectedEffect === eff}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedEffect(eff);
                              setOpenDropdown(null);
                            }}
                          >
                            {eff}
                          </PromptMenuItem>
                        ))}
                      </PromptMenuList>
                    </PromptPopover>
                  )}
                </div>
              )}

              {/* Duration btn */}
              {groupedConfiguration && (
                <VideoOptionControl
                  label={selectedWorkflowId === "extend_uploaded_video" ? groupCopy.extensionDuration : copy.dropdowns.duration}
                  field={{
                    key: "duration",
                    value: selectedDuration,
                    options: commonOptions.durations.map((value) => ({ value, label: getVideoDurationLabel(value, groupCopy) })),
                  }}
                  icon={<PromptDurationIcon />}
                  open={openDropdown === "duration"}
                  onToggle={toggleDropdown("duration")}
                  onSelect={(option) => {
                    setSelectedDuration(option.value);
                    setOpenDropdown(null);
                  }}
                  copy={groupCopy}
                />
              )}

              {/* Resolution btn */}
              <VideoOptionControl
                label={copy.dropdowns.resolution}
                field={groupedResolution}
                icon={<PromptQualityIcon />}
                open={openDropdown === "resolution"}
                onToggle={toggleDropdown("resolution")}
                onSelect={handleGroupedResolutionChange}
                copy={groupCopy}
              />
              {selectedVariant && !groupedConfiguration && showResolution && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={toggleDropdown("resolution")}
                    className={promptControlClassName({
                      active: openDropdown === "resolution",
                    })}
                  >
                    <PromptQualityIcon />
                    <span className={PROMPT_CONTROL_LABEL_CLASS}>
                      {selectedResolution || "720p"}
                    </span>
                  </button>
                  {openDropdown === "resolution" && (
                    <PromptPopover
                      onClick={(e) => e.stopPropagation()}
                    >
                      <PromptPopoverHeader>
                        {copy.dropdowns.resolution}
                      </PromptPopoverHeader>
                      <PromptMenuList>
                        {getCurrentResolutions(selectedModel).map((r) => (
                          <PromptMenuItem
                            key={r}
                            selected={selectedResolution === r}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedResolution(r);
                              setOpenDropdown(null);
                            }}
                          >
                            {r}
                          </PromptMenuItem>
                        ))}
                      </PromptMenuList>
                    </PromptPopover>
                  )}
                </div>
              )}

              {canUploadImageReference && (
                <button
                  type="button"
                  className={promptControlClassName()}
                  onClick={() => setIsDrawModalOpen(true)}
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    className="opacity-40 text-ink-1 group-hover:text-primary transition-colors"
                  >
                    <path d="M12 20h9" />
                    <path d="M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z" />
                  </svg>
                  <span className={PROMPT_CONTROL_LABEL_CLASS}>{copy.controls.draw}</span>
                </button>
              )}
            </PromptControls>

            {/* Generate button */}
            <PromptAction
              onClick={handleGenerate}
              disabled={generating || mediaUploading || videoTaskCatalogLoading || Boolean(videoTaskCatalogError) || !selectedTaskModel || !validTaskParameters || !prompt.trim()}
            >
              {generating ? (
                <>
                  <span className="animate-spin inline-block text-cyan-ink">
                    ◌
                  </span>{" "}
                  {copy.controls.generating}
                </>
              ) : (
                <>
                  <span>{copy.controls.generate}</span>
                </>
              )}
            </PromptAction>
          </PromptFooter>
      </PromptComposer>

      {/* ── FULLSCREEN VIDEO MODAL ── */}
      {fullscreenUrl && (
        <div 
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/95 animate-fade-in"
          onClick={() => setFullscreenUrl(null)}
        >
          <button
            type="button"
            className="absolute top-6 right-6 p-3 bg-white/10 hover:bg-white/20 rounded-full text-ink-1 transition-colors border border-line"
            onClick={(e) => {
              e.stopPropagation();
              setFullscreenUrl(null);
            }}
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
          {failedFullscreenUrl === fullscreenUrl ? (
            <div
              role="status"
              aria-live="polite"
              className="max-w-[min(90vw,32rem)] px-6 py-8 text-center text-sm text-ink-2"
              onClick={(e) => e.stopPropagation()}
            >
              {copy.gallery.resultUnavailable}
            </div>
          ) : (
            <video
              src={fullscreenUrl}
              controls
              autoPlay
              loop
              className="max-w-[95vw] max-h-[95vh] rounded-2xl shadow-2xl object-contain animate-scale-up"
              onError={() => setFailedFullscreenUrl(fullscreenUrl)}
              onClick={(e) => e.stopPropagation()}
            />
          )}
        </div>
      )}

      <DrawModal
        isOpen={isDrawModalOpen}
        onClose={() => setIsDrawModalOpen(false)}
        apiKey={apiKey}
        batchSize={1}
        onAddHistoryItem={handleDrawReference}
      />
      {/* ── DELETE CONFIRM ── */}
      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title={confirmCopy.deleteTitle}
        description={confirmCopy.deleteDescription}
        confirmLabel={confirmCopy.deleteAction}
        cancelLabel={confirmCopy.deleteCancel}
        busyLabel={confirmCopy.deleteBusy}
        busy={deleteBusy}
        error={deleteError}
        onConfirm={confirmDelete}
        onCancel={cancelDelete}
      />
      <Toaster position="top-right" containerStyle={{ zIndex: 99999 }} toastOptions={{ duration: 5000, style: { background: 'var(--s2)', color: 'var(--ink-1)', border: '1px solid var(--line-strong)', fontSize: '13px', borderRadius: '12px', boxShadow: '0 10px 30px rgba(0,0,0,0.6)', maxWidth: '440px', wordBreak: 'break-word', whiteSpace: 'pre-wrap', padding: '12px 16px' } }} />
    </div>
  );
}
