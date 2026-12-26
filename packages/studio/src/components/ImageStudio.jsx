"use client";

import { useState, useEffect, useRef, useCallback, useMemo, useId } from "react";
import usePromptMenu from "./prompt/usePromptMenu.js";
import toast, { Toaster } from "react-hot-toast";
import { uploadFile } from "../muapi.js";
import { createImageTask, cancelTask, getImageTaskCatalog, getImagePriceEstimate, formatImageCredits, waitForImageTask, deleteAsset, assetIdFromResultUrl, IMAGE_TASK_ASPECT_RATIOS, IMAGE_TASK_PRESET_ASPECT_RATIOS, IMAGE_TASK_QUALITY_TIERS, IMAGE_TASK_CUSTOM_ASPECT_RATIO } from "../taskClient.js";
import { normalizeQualityTiers, parseCustomSize, qualityTierLabel, IMAGE_SIZE_MIN_DIMENSION, IMAGE_SIZE_MAX_DIMENSION } from "../imageGeometry.js";
import { formatErrorMessage } from "../utils/formatError.js";
import { scopedPersistKey } from "../persistKey.js";
import useStudioHistory from "../useStudioHistory.js";
import { invalidateAssets } from '../assetInvalidations.js';
import { uploadAsset, describeUploadError } from "../assetClient.js";
import DrawModal from "./DrawModal.jsx";
import ConfirmDialog from "./ui/ConfirmDialog.jsx";
import ModelParameterControls from "./ModelParameterControls.jsx";
import MobileGenerationActions, {
  GenerationCopyButtons,
} from "./MobileGenerationActions.jsx";
import {
  t2iModels,
  getAspectRatiosForModel,
  getAspectRatiosForI2IModel,
  getMaxImagesForI2IModel,
  getEffectsForI2IModel,
  getDefaultEffectForI2IModel,
  getI2IModelById,
} from "../models.js";
import {
  getFamilyVariant,
  getImageReferenceVariant,
  imageModelCatalog,
  imageModelPickerEntries,
  imageModelPickerEntryByVariantId,
} from "../modelFamilies.js";
import {
  buildReferenceParams,
  getModelMediaCapabilities,
} from "../modelCapabilities.js";
import {
  buildSupplementalInputPayload,
  createModelParameterValues,
  getSupplementalModelInputs,
} from "../modelParameters.js";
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
  PromptQualityIcon,
  PromptTextarea,
  promptControlClassName,
  promptMediaButtonClassName,
} from "./prompt/PromptComposer.jsx";
import en from "../messages/en/imageStudio.json";
import zh from "../messages/zh/imageStudio.json";
import { resolveCopy } from "../i18nUtils";

// ─── helpers ────────────────────────────────────────────────────────────────

async function downloadImage(url, filename) {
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

// ─── UploadButton (inline picker) ───────────────────────────────────────────

function UploadButton({ apiKey, maxImages, onSelect, onClear, initialUrls = [], label = null, persistedHistory = null, onHistoryChange = null, copy }) {
  const t = copy.uploadButton;
  const [panelOpen, setPanelOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [selectedEntries, setSelectedEntries] = useState([]); // [{url, thumbnail}]
  const [uploadHistory, setUploadHistory] = useState(persistedHistory || []); // [{id, name, url, thumbnail}]
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  // Notify parent whenever uploadHistory changes (for localStorage persistence)
  const onHistoryChangeRef = useRef(onHistoryChange);
  onHistoryChangeRef.current = onHistoryChange;
  useEffect(() => {
    onHistoryChangeRef.current?.(uploadHistory);
  }, [uploadHistory]);

  // Sync if parent provides a new persistedHistory (e.g. on first mount from localStorage)
  useEffect(() => {
    if (persistedHistory && persistedHistory.length > 0) {
      setUploadHistory((prev) => {
        // Merge: add any entries from persistedHistory that aren't already present
        const existingUrls = new Set(prev.map(h => h.url));
        const missing = persistedHistory.filter(h => h.url && !existingUrls.has(h.url));
        return missing.length > 0 ? [...prev, ...missing] : prev;
      });
    }
  }, [persistedHistory]);
  
  const [lastUploadProgress, setLastUploadProgress] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const dragCounterRef = useRef(0);
  const fileInputRef = useRef(null);
  const panelRef = useRef(null);
  const triggerRef = useRef(null);

  // Close on outside click
  useEffect(() => {
    if (!panelOpen) return;
    const handler = (e) => {
      if (
        panelRef.current &&
        !panelRef.current.contains(e.target) &&
        triggerRef.current &&
        !triggerRef.current.contains(e.target)
      ) {
        setPanelOpen(false);
      }
    };
    window.addEventListener("click", handler);
    return () => window.removeEventListener("click", handler);
  }, [panelOpen]);

  // Sync initialUrls from parent (e.g. restored from localStorage)
  useEffect(() => {
    const nextUrls = initialUrls || [];
    const currentUrls = selectedEntries.map((entry) => entry.url);
    const isSame =
      nextUrls.length === currentUrls.length &&
      nextUrls.every((url, index) => url === currentUrls[index]);
    if (isSame) return;

    setSelectedEntries(nextUrls.map((url) => ({ url })));
    if (nextUrls.length === 0) return;

    // Also ensure restored selections are available in the history panel.
    setUploadHistory((history) => {
      const existingUrls = new Set(history.map((entry) => entry.url));
      const missing = nextUrls
        .filter((url) => !existingUrls.has(url))
        .map((url) => ({
          id: `restored-${url}`,
          name: "Restored Image",
          url,
          progress: 100,
        }));
      return missing.length > 0 ? [...missing, ...history] : history;
    });
  }, [initialUrls]); // eslint-disable-line react-hooks/exhaustive-deps

  // When maxImages changes, trim excess selections
  useEffect(() => {
    if (selectedEntries.length > maxImages) {
      const trimmed = selectedEntries.slice(0, maxImages);
      setSelectedEntries(trimmed);
      if (trimmed.length === 0) onClear?.();
    }
    if (fileInputRef.current) {
      fileInputRef.current.multiple = maxImages > 1;
    }
  }, [maxImages]); // eslint-disable-line react-hooks/exhaustive-deps

  const fireOnSelect = useCallback(
    (entries) => {
      if (!entries.length) return;
      const urls = entries.map((e) => e.url);
      onSelectRef.current?.({ url: urls[0], urls, thumbnail: entries[0].url });
    },
    [],
  );

  const handleFileChange = async (e) => {
    const files = Array.from(e.target.files);
    e.target.value = "";
    await processFiles(files);
  };

  const processFiles = async (files) => {
    if (!files.length) return;

    const MAX_IMAGE_SIZE = 10 * 1024 * 1024; // 10MB
    const tooLarge = files.filter((f) => f.size > MAX_IMAGE_SIZE);
    if (tooLarge.length > 0) {
      alert(
        t.tooLargeAlert.replace("{names}", tooLarge.map((f) => f.name).join(", ")),
      );
      return;
    }

    setUploading(true);
    try {
      const toUpload =
        maxImages === 1
          ? files.slice(0, 1)
          : files.slice(0, maxImages - selectedEntries.length || 1);

      await Promise.all(
        toUpload.map(async (file) => {
          const id = Date.now().toString() + Math.random();

          // Add a placeholder to history immediately without local preview
          const placeholder = { id, name: file.name, url: null, progress: 0 };
          setUploadHistory((prev) => [placeholder, ...prev]);

          try {
            const uploadedUrl = await uploadFile(apiKey, file, (pct) => {
              setLastUploadProgress(pct);
              setUploadHistory((prev) =>
                prev.map((h) => (h.id === id ? { ...h, progress: pct } : h)),
              );
            });

            // Update history with real URL and Mark as 100%
            setUploadHistory((prev) =>
              prev.map((h) => {
                if (h.id === id) {
                  return { ...h, url: uploadedUrl, progress: 100 };
                }
                return h;
              }),
            );

            // Auto-select if there's room
            if (selectedEntries.length < maxImages) {
              const newEntry = { url: uploadedUrl };
              setSelectedEntries((prev) => [...prev, newEntry]);

              if (maxImages === 1) {
                fireOnSelect([newEntry]);
                setPanelOpen(false);
              }
            }
          } catch (err) {
            console.error("[UploadButton] Upload failed for", file.name, err);
            setUploadHistory((prev) => prev.filter((h) => h.id !== id));
            throw err;
          }
        }),
      );
    } catch (err) {
      alert(t.uploadFailedAlert.replace("{message}", err.message));
    } finally {
      setUploading(false);
      setLastUploadProgress(0);
    }
  };

  const handleTriggerDragEnter = (e) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current += 1;
    if (e.dataTransfer?.items && e.dataTransfer.items.length > 0) {
      setIsDragging(true);
    }
  };

  const handleTriggerDragLeave = (e) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current -= 1;
    if (dragCounterRef.current <= 0) {
      dragCounterRef.current = 0;
      setIsDragging(false);
    }
  };

  const handleTriggerDragOver = (e) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const handleTriggerDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = 0;
    setIsDragging(false);
    const files = Array.from(e.dataTransfer?.files || []).filter((f) =>
      f.type.startsWith("image/"),
    );
    if (files.length > 0) {
      processFiles(files);
    }
  };

  const handleCellClick = (entry) => {
    const selIdx = selectedEntries.findIndex((e) => e.url === entry.url);
    const isSelected = selIdx !== -1;
    const atMax =
      maxImages > 1 && !isSelected && selectedEntries.length >= maxImages;
    if (atMax) return;

    if (maxImages === 1) {
      const newSelected = [{ url: entry.url, localUrl: entry.localUrl }];
      setSelectedEntries(newSelected);
      fireOnSelect(newSelected);
      setPanelOpen(false);
    } else {
      let next;
      if (isSelected) {
        next = selectedEntries.filter((_, i) => i !== selIdx);
        if (next.length === 0) onClear?.();
      } else {
        next = [
          ...selectedEntries,
          { url: entry.url, localUrl: entry.localUrl },
        ];
      }
      setSelectedEntries(next);
    }
  };

  const handleRemoveFromHistory = (e, entry) => {
    e.stopPropagation();
    if (entry.localUrl) URL.revokeObjectURL(entry.localUrl);
    setUploadHistory((prev) => prev.filter((h) => h.id !== entry.id));

    const next = selectedEntries.filter((s) => s.url !== entry.url);
    if (next.length !== selectedEntries.length) {
      setSelectedEntries(next);
      if (next.length === 0) onClear?.();
    }
  };

  const handleDone = (e) => {
    e.stopPropagation();
    fireOnSelect(selectedEntries);
    setPanelOpen(false);
  };

  const reset = () => {
    setSelectedEntries([]);
    setPanelOpen(false);
  };

  // expose reset via ref pattern — parent calls reset() directly
  // (handled by parent through uploadedImageUrls state reset)

  const isMulti = maxImages > 1;
  const count = selectedEntries.length;
  const hasSelection = count > 0;

  // Trigger icon content
  const triggerContent = uploading ? (
    <div className="flex flex-col items-center justify-center w-full h-full absolute inset-0 bg-black/80 z-20">
      <svg className="w-8 h-8 -rotate-90">
        <circle
          cx="16"
          cy="16"
          r="14"
          stroke="currentColor"
          strokeWidth="2"
          fill="transparent"
          className="text-ink-3"
        />
        <circle
          cx="16"
          cy="16"
          r="14"
          stroke="currentColor"
          strokeWidth="2"
          fill="transparent"
          strokeDasharray={88}
          strokeDashoffset={88 - (88 * lastUploadProgress) / 100}
          className="text-primary transition-all duration-300"
        />
      </svg>
      <span className="absolute text-[9px] font-black text-primary leading-none">
        {lastUploadProgress}%
      </span>
    </div>
  ) : label === copy.promptBar.swapFaceLabel ? (
    hasSelection ? (
      <img src={selectedEntries[0].url} alt="" className="w-full h-full object-cover" />
    ) : (
      <span className="text-[10px] font-bold text-ink-3">{t.faceLabel}</span>
    )
  ) : (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      className="text-ink-3 group-hover:text-primary transition-colors"
    >
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );

  const defaultLabel = isMulti ? t.addUpToImages.replace("{max}", maxImages) : t.referenceImageLabel;
  const triggerTitle = hasSelection
    ? count > 1
      ? t.multiSelectedTitle.replace("{count}", count).replace("{max}", maxImages)
      : isMulti
        ? t.singleSelectedTitle.replace("{max}", maxImages)
        : label || t.referenceImageLabel
    : label || defaultLabel;

  return (
    <div className="relative">
      {/* Hidden file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple={isMulti}
        className="hidden"
        onChange={handleFileChange}
      />

      {/* Trigger button */}
      <button
        ref={triggerRef}
        type="button"
        title={triggerTitle}
        onClick={(e) => {
          e.stopPropagation();
          setPanelOpen((o) => !o);
        }}
        onDragEnter={handleTriggerDragEnter}
        onDragLeave={handleTriggerDragLeave}
        onDragOver={handleTriggerDragOver}
        onDrop={handleTriggerDrop}
        className={`${promptMediaButtonClassName({
          active: hasSelection,
        })}${isDragging ? " ring-2 ring-primary border-primary bg-primary/10" : ""}`}
      >
        {triggerContent}
      </button>

      {/* Panel */}
      {panelOpen && (
        <PromptPopover
          ref={panelRef}
          onClick={(e) => e.stopPropagation()}
          className="w-96 max-w-[calc(100vw-2rem)]"
        >
          {/* Header */}
          <div className="flex items-center justify-between px-1 pb-3 mb-2 border-b border-line">
            <div className="flex flex-col gap-0.5">
              <span className="text-xs font-bold text-secondary">
                {t.headerTitle}
              </span>
              {isMulti && (
                <span className="text-[9px] text-muted">
                  {t.selectUpTo.replace("{max}", maxImages)}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {isMulti && hasSelection && (
                <button
                  type="button"
                  onClick={handleDone}
                  className="flex items-center gap-1 px-3 py-1.5 bg-primary text-cyan-ink rounded-xl text-xs font-black transition-all hover:scale-105"
                >
                  {t.doneButton.replace("{count}", count)}
                </button>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setPanelOpen(false);
                  fileInputRef.current?.click();
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-primary/10 hover:bg-primary/20 text-primary rounded-full text-xs font-bold transition-all border border-primary/20"
              >
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                >
                  <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
                  <polyline points="17 8 12 3 7 8" />
                  <line x1="12" y1="3" x2="12" y2="15" />
                </svg>
                {isMulti ? t.uploadFilesButton : t.uploadNewButton}
              </button>
            </div>
          </div>

          {/* Grid or empty state */}
          {uploadHistory.length === 0 ? (
            <div className="py-6 flex flex-col items-center gap-2 opacity-40">
              <svg
                width="28"
                height="28"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                className="text-secondary"
              >
                <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
              <span className="text-xs text-secondary">{t.emptyState}</span>
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-2 max-h-56 overflow-y-auto custom-scrollbar pr-0.5">
              {uploadHistory.map((entry) => {
                const selIdx = selectedEntries.findIndex(
                  (e) => e.url === entry.url,
                );
                const isSelected = selIdx !== -1;
                const atMax =
                  isMulti && !isSelected && selectedEntries.length >= maxImages;

                return (
                  <div
                    key={entry.id}
                    title={entry.name}
                    onClick={() => entry.url && handleCellClick(entry)}
                    className={`relative rounded-xl overflow-hidden border-2 cursor-pointer group/cell aspect-square transition-all ${
                      isSelected
                        ? "border-primary"
                        : "border-line hover:border-line-strong"
                    } ${atMax ? "opacity-40 cursor-not-allowed" : ""} ${!entry.url ? "cursor-wait" : ""}`}
                  >
                    {entry.url ? (
                      <img
                        src={entry.url}
                        alt={entry.name}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full bg-white/5 flex flex-col items-center justify-center">
                        <div className="w-8 h-8 rounded-full border-2 border-primary/30 border-t-primary animate-spin mb-1" />
                        <span className="text-[10px] font-black text-primary">
                          {entry.progress}%
                        </span>
                      </div>
                    )}

                    {/* Hover overlay with delete */}
                    {entry.url && (
                      <div className="absolute inset-0 bg-black/60 opacity-0 group-hover/cell:opacity-100 transition-opacity flex items-end justify-end p-1">
                        <button
                          type="button"
                          title={t.removeFromHistory}
                          onClick={(e) => handleRemoveFromHistory(e, entry)}
                          className="w-5 h-5 bg-danger/80 hover:bg-danger rounded-md flex items-center justify-center transition-colors"
                        >
                          <svg
                            width="8"
                            height="8"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="white"
                            strokeWidth="3"
                          >
                            <line x1="18" y1="6" x2="6" y2="18" />
                            <line x1="6" y1="6" x2="18" y2="18" />
                          </svg>
                        </button>
                      </div>
                    )}

                    {/* Selection badge */}
                    {isSelected && (
                      <div className="absolute top-1 left-1 min-w-[20px] h-5 bg-primary rounded-full flex items-center justify-center px-1">
                        {isMulti ? (
                          <span className="text-[10px] font-black text-cyan-ink">
                            {selIdx + 1}
                          </span>
                        ) : (
                          <svg
                            width="9"
                            height="9"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="black"
                            strokeWidth="4"
                          >
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Bottom bar for multi-select */}
          {isMulti && hasSelection && (
            <div className="mt-3 pt-3 border-t border-line flex items-center justify-between">
              <span className="text-xs text-secondary">
                {t.selectedCount.replace("{count}", count).replace("{max}", maxImages)}
              </span>
              <button
                type="button"
                onClick={handleDone}
                className="px-4 py-1.5 bg-primary text-cyan-ink rounded-xl text-xs font-black transition-all hover:scale-105"
              >
                {t.useSelected}
              </button>
            </div>
          )}
        </PromptPopover>
      )}
    </div>
  );
}

// ─── ModelDropdown ────────────────────────────────────────────────────────────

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

function ModelDropdown({ selectedModel, onSelect, onClose, copy }) {
  const t = copy.modelDropdown;
  const [search, setSearch] = useState("");
  const selectedEntry = imageModelPickerEntryByVariantId.get(selectedModel);
  const modelCategories = [
    {
      id: "all",
      label: t.categoryAll,
      entries: imageModelPickerEntries,
    },
    {
      id: "t2i",
      label: t.categoryT2I,
      entries: imageModelPickerEntries.filter((entry) => entry.variantsByMode.t2i),
    },
    {
      id: "i2i",
      label: t.categoryI2I,
      entries: imageModelPickerEntries.filter((entry) => entry.variantsByMode.i2i),
    },
  ];
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [selectedProvider, setSelectedProvider] = useState("all");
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

  // Dynamically compute list of providers from the input models list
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

  const filtered = modelEntries.filter((entry) => {
    const { family } = entry;
    // 1. Filter by provider tab
    if (selectedProvider !== "all") {
      const pId = family.provider || 'muapi';
      if (pId !== selectedProvider) return false;
    }
    // 2. Filter by search query
    const query = search.toLowerCase();
    return entry.searchText.includes(query);
  });

  return (
    <div className="flex gap-4 h-full max-h-[60vh] min-h-[350px] overflow-x-hidden">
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
          title={t.allProviders}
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

      {/* Right Pane: Search input + Models list */}
      <div className="flex-1 flex flex-col gap-2 min-w-0">
        <div className="border-b border-line shrink-0 pb-2 space-y-2">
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
              placeholder={t.searchPlaceholder}
              value={search}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => {
                const value = e.target.value;
                setSearch(value);
                if (value.trim()) setSelectedProvider("all");
              }}
              className="bg-transparent border-none text-xs text-ink-1 focus:ring-0 w-full p-0 focus:outline-none"
            />
          </div>
        </div>
        
        <div className="text-xs font-semibold text-secondary py-1 shrink-0 flex items-center justify-between">
          <span>{activeCategory.label} {t.modelsSuffix}</span>
          {selectedProvider !== "all" && (
            <span className="text-[10px] bg-white/5 px-2 py-0.5 rounded text-ink-3">
              {availableProviders.find(p => p.id === selectedProvider)?.name || selectedProvider}
            </span>
          )}
        </div>
        
        <div className="flex flex-col gap-1.5 overflow-y-auto custom-scrollbar pr-1 pb-2 flex-1">
          {filtered.length === 0 ? (
            <div className="text-xs text-ink-3 text-center py-6">
              {t.noModelsFound}
            </div>
          ) : (
            filtered.map((entry) => {
              const { family } = entry;
              const isSelected = selectedEntry === entry;
              return (
              <div
                key={entry.id}
                ref={isSelected ? activeItemRef : null}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelect(entry, activeCategory.id);
                  onClose();
                }}
                className={`flex items-center justify-between p-3 hover:bg-white/5 rounded-lg cursor-pointer transition-all border border-transparent hover:border-line ${
                  isSelected ? "bg-white/5 border-line" : ""
                }`}
              >
                <div className="flex items-center gap-3">
                  {PROVIDER_LOGOS[family.provider] ? (
                    <div className="w-8 h-8 rounded-full border border-line overflow-hidden shrink-0 flex items-center justify-center bg-white/[0.02]">
                      <img
                        src={PROVIDER_LOGOS[family.provider]}
                        alt={family.provider_name}
                        className={`w-full h-full object-contain p-1 ${invertLogos.includes(family.provider) ? "invert" : ""}`}
                      />
                    </div>
                  ) : (
                    <div
                      className={`w-8 h-8 ${
                        family.id.includes("kontext")
                          ? "bg-surface-3 text-ink-2 border-line-strong"
                          : family.id.includes("effects")
                            ? "bg-surface-3 text-ink-2 border-line-strong"
                            : "bg-primary/10 text-primary border-primary/10"
                      } border rounded-full flex items-center justify-center font-bold text-xs shadow-inner uppercase`}
                    >
                      {entry.name.charAt(0)}
                    </div>
                  )}
                  <div className="flex flex-col gap-0.5 min-w-0">
                    <span className="text-xs font-bold text-ink-1 tracking-tight truncate">
                      {entry.name}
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
                {isSelected && (
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="var(--cyan)"
                    strokeWidth="4"
                  >
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                )}
              </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

// ─── SimpleDropdown ───────────────────────────────────────────────────────────

function SimpleDropdown({ title, options, selected, onSelect, onClose }) {
  return (
    <>
      <PromptPopoverHeader>{title}</PromptPopoverHeader>
      <PromptMenuList>
        {options.map((opt) => (
          <PromptMenuItem
            key={opt}
            selected={selected === opt}
            onClick={(e) => {
              e.stopPropagation();
              onSelect(opt);
              onClose();
            }}
          >
            {opt}
          </PromptMenuItem>
        ))}
      </PromptMenuList>
    </>
  );
}

// ─── Image parameter dropdowns (task service contract) ────────────────────────
//
// 比例与清晰度是两个独立维度：`size` 由「比例 × 档位」算出，`custom` 则直接给宽高。
// 这两个弹层只负责收集选择，尺寸的换算与校验统一交给 taskClient / imageGeometry，
// 避免 UI 自己算出与服务端不一致的值。

function useImagePromptMenu(id, dropdownOpen, setDropdownOpen) {
  const open = dropdownOpen === id;
  const menu = usePromptMenu({
    open,
    onOpen: () => setDropdownOpen(id),
    onClose: () => setDropdownOpen((current) => current === id ? null : current),
  });
  return {
    close: () => menu.closeMenu(true),
    trigger: {
      ref: menu.triggerRef,
      "aria-expanded": open,
      onClick: (event) => {
        event.stopPropagation();
        setDropdownOpen(open ? null : id);
      },
      onKeyDown: (event) => {
        if (open && event.key === "Escape") menu.onMenuKeyDown(event);
        else menu.onTriggerKeyDown(event);
      },
    },
    popover: {
      ref: menu.menuRef,
      onBlur: (event) => {
        const next = event.relatedTarget;
        if (next && next !== menu.triggerRef.current && !event.currentTarget.contains(next)) menu.closeMenu();
      },
      onKeyDown: (event) => {
        if (event.key === "Escape") {
          menu.onMenuKeyDown(event);
          return;
        }
        if (!event.target.matches('[role="menuitemradio"]')) return;
        if (event.key === "Tab") {
          if (event.shiftKey) {
            event.preventDefault();
            menu.closeMenu(true);
          }
          return;
        }
        menu.onMenuKeyDown(event);
      },
    },
  };
}

function ImageAspectRatioDropdown({
  title, options, selected, onSelect, onClose,
  customLabel, widthLabel, heightLabel, customHint, applyLabel,
  customWidth, customHeight, onCustomWidth, onCustomHeight, customValid,
}) {
  const isCustom = selected === IMAGE_TASK_CUSTOM_ASPECT_RATIO;
  return (
    <>
      <PromptPopoverHeader>{title}</PromptPopoverHeader>
      <PromptMenuList>
        {options.map((opt) => (
          <PromptMenuItem
            key={opt}
            tabIndex={-1}
            selected={selected === opt}
            onClick={(e) => {
              e.stopPropagation();
              onSelect(opt);
              if (opt !== IMAGE_TASK_CUSTOM_ASPECT_RATIO) onClose();
            }}
          >
            {opt}
          </PromptMenuItem>
        ))}
        <PromptMenuItem
          selected={isCustom}
          tabIndex={-1}
          onClick={(e) => {
            e.stopPropagation();
            onSelect(IMAGE_TASK_CUSTOM_ASPECT_RATIO);
          }}
        >
          {customLabel}
        </PromptMenuItem>
      </PromptMenuList>
      {isCustom && (
        <div
          className="mt-2 flex flex-col gap-2 rounded-xl border border-line bg-white/[0.03] p-2.5"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-end gap-2">
            <label className="flex min-w-0 flex-1 flex-col gap-1 text-[10px] font-semibold text-ink-3">
              {widthLabel}
              <input
                type="number"
                inputMode="numeric"
                min={IMAGE_SIZE_MIN_DIMENSION}
                max={IMAGE_SIZE_MAX_DIMENSION}
                value={customWidth}
                onChange={(e) => onCustomWidth(e.target.value)}
                className="w-full rounded-lg border border-line bg-black/40 px-2 py-1 text-xs font-semibold text-ink-1 outline-none focus:border-primary/60"
              />
            </label>
            <span className="pb-1.5 text-xs text-ink-3">×</span>
            <label className="flex min-w-0 flex-1 flex-col gap-1 text-[10px] font-semibold text-ink-3">
              {heightLabel}
              <input
                type="number"
                inputMode="numeric"
                min={IMAGE_SIZE_MIN_DIMENSION}
                max={IMAGE_SIZE_MAX_DIMENSION}
                value={customHeight}
                onChange={(e) => onCustomHeight(e.target.value)}
                className="w-full rounded-lg border border-line bg-black/40 px-2 py-1 text-xs font-semibold text-ink-1 outline-none focus:border-primary/60"
              />
            </label>
          </div>
          <p className="text-[10px] leading-relaxed text-ink-3">{customHint}</p>
          <button
            type="button"
            disabled={!customValid}
            onClick={onClose}
            className="h-8 rounded-lg bg-primary/15 text-xs font-bold text-primary transition-colors hover:bg-primary/25 disabled:cursor-not-allowed disabled:bg-white/5 disabled:text-ink-3"
          >
            {applyLabel}
          </button>
        </div>
      )}
    </>
  );
}

function ImageQualityDropdown({ title, declaredTiers, selected, onSelect, onClose, unavailableHint }) {
  return (
    <>
      <PromptPopoverHeader>{title}</PromptPopoverHeader>
      <PromptMenuList>
        {IMAGE_TASK_QUALITY_TIERS.map((tier) => {
          const available = declaredTiers.includes(tier);
          return (
            <PromptMenuItem
              key={tier}
              tabIndex={-1}
              selected={selected === tier}
              disabled={!available}
              description={available ? undefined : unavailableHint.replace("{tier}", qualityTierLabel(tier))}
              className={available ? "" : "opacity-40 cursor-not-allowed hover:bg-transparent hover:text-ink-2"}
              onClick={(e) => {
                e.stopPropagation();
                if (!available) return;
                onSelect(tier);
                onClose();
              }}
            >
              {qualityTierLabel(tier)}
            </PromptMenuItem>
          );
        })}
      </PromptMenuList>
    </>
  );
}

function modelPriceLabel(pricing, copy) {
  if (!pricing) return "";
  if (pricing.kind === "per_image") {
    return copy.perImage.replace("{amount}", formatImageCredits(pricing.unitCreditTenths));
  }
  return pricing.kind === "by_resolution" ? copy.byResolution : copy.unavailable;
}

function CatalogModelSelect({ models, selectedModelId, onSelect, disabled, copy }) {
  return (
    <PromptMenuList>
      {models.length === 0 && (
        <p className="px-3 py-2 text-xs text-ink-3">{copy.modelDropdown.noModelsFound}</p>
      )}
      {models.map((model) => (
        <PromptMenuItem
          key={model.logicalModelId}
          tabIndex={-1}
          selected={model.logicalModelId === selectedModelId}
          disabled={disabled}
          description={modelPriceLabel(model.pricing, copy.pricing)}
          wrapDescription
          onClick={() => onSelect(model.logicalModelId)}
        >
          {model.displayName}
        </PromptMenuItem>
      ))}
    </PromptMenuList>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function ImageStudio({
  apiKey,
  accountId = null,
  taskModelId = null,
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
  const copy = resolveCopy(en, zh, locale);
  const LEGACY_PERSIST_KEY = "hg_image_studio_persistent";
  const persistIdentity = accountId || apiKey || null;
  const PERSIST_KEY = scopedPersistKey(LEGACY_PERSIST_KEY, persistIdentity);

  // ── Model state ─────────────────────────────────────────────────────────
  const initialFamily = imageModelCatalog.familyByVariantId.get(t2iModels[0].id);
  const [imageMode, setImageMode] = useState(false); // 任务服务当前仅支持文生图
  const [catalogModels, setCatalogModels] = useState([]);
  const [selectedModelId, setSelectedModelId] = useState(null);
  const [selectedFamilyId, setSelectedFamilyId] = useState(initialFamily.id);
  const [selectedAr, setSelectedAr] = useState(
    t2iModels[0].inputs?.aspect_ratio?.default || "1:1",
  );
  // 清晰度档位（1k/2k/4k）。默认值在目录加载后按模型声明校正：
  // 这里先给契约最低档，避免首帧出现空标签；声明里没有 1k 的情况由派生值兜底。
  const [selectedQuality, setSelectedQuality] = useState(IMAGE_TASK_QUALITY_TIERS[0]);
  // 自定义宽高（仅在 selectedAr === 'custom' 时参与提交）。
  const [customWidth, setCustomWidth] = useState(1024);
  const [customHeight, setCustomHeight] = useState(1024);
  const [selectedEffect, setSelectedEffect] = useState("");
  const [modelParameterValues, setModelParameterValues] = useState(() =>
    createModelParameterValues(t2iModels[0]),
  );

  // ── Prompt / upload state ───────────────────────────────────────────────
  const [prompt, setPrompt] = useState("");
  const [uploadedImageUrls, setUploadedImageUrls] = useState([]);
  const [swapImageUrl, setSwapImageUrl] = useState(null);
  const [uploadHistory, setUploadHistory] = useState([]); // persisted reference images history
  // 参考图（#100）：上传到 PaintTrack 私有资产库，提交时只带 assetId。
  // 与上面的 uploadedImageUrls 不是一回事——那是遗留的外部 URL 通道，现在不可用。
  const [referenceImage, setReferenceImage] = useState(null); // { assetId, contentUrl, mimeType, sizeBytes, name }
  const [referenceUploading, setReferenceUploading] = useState(false);
  const [referenceError, setReferenceError] = useState(null);
  const referenceInputRef = useRef(null);
  const referenceUploadControllerRef = useRef(null);

  // ── UI state ────────────────────────────────────────────────────────────
  const [dropdownOpen, setDropdownOpen] = useState(null);
  const modelMenu = useImagePromptMenu("model", dropdownOpen, setDropdownOpen);
  const aspectMenu = useImagePromptMenu("ar", dropdownOpen, setDropdownOpen);
  const qualityMenu = useImagePromptMenu("quality", dropdownOpen, setDropdownOpen);
  const [generating, setGenerating] = useState(false);
  const [activeTaskId, setActiveTaskId] = useState(null);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [cancelConfirmed, setCancelConfirmed] = useState(false);
  const [cancelError, setCancelError] = useState(null);
  const [generateError, setGenerateError] = useState(null);
  const [taskModelLoading, setTaskModelLoading] = useState(true);
  const [taskModelError, setTaskModelError] = useState(null);
  const [catalogRetry, setCatalogRetry] = useState(0);
  const [fullscreenUrl, setFullscreenUrl] = useState(null);
  const [failedFullscreenUrl, setFailedFullscreenUrl] = useState(null);
  const [failedHistoryUrls, setFailedHistoryUrls] = useState(() => new Set());
  const studioHistory = useStudioHistory(accountId, "image");
  const useAccountHistory = Boolean(accountId);
  const activeHistoryItems = useAccountHistory ? studioHistory.items : historyItems;
  const isHistoryLoading = useAccountHistory && studioHistory.loading;

  const catalogScopeRef = useRef(null);
  const selectedModelRef = useRef(null);
  selectedModelRef.current = selectedModelId;
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const previous = catalogScopeRef.current;
    const sameScope = previous?.accountId === accountId && previous?.taskModelId === taskModelId && previous !== null;
    catalogScopeRef.current = { accountId, taskModelId };
    setTaskModelLoading(true);
    setTaskModelError(null);
    if (!sameScope) {
      setCatalogModels([]);
      setSelectedModelId(null);
    }
    getImageTaskCatalog({ signal: controller.signal })
      .then((models) => {
        if (!active) return;
        setCatalogModels(models);
        setImageMode(false);
        const requested = taskModelId == null ? null : models.find((model) => model.logicalModelId === taskModelId);
        if (taskModelId != null && !requested) {
          setSelectedModelId(null);
          setTaskModelError("TASK_MODEL_NOT_IN_CATALOG");
          return;
        }
        const retained = sameScope && models.find((model) => model.logicalModelId === selectedModelRef.current);
        const nextModel = retained || requested || models[0] || null;
        setSelectedModelId(nextModel?.logicalModelId ?? null);
        // 换模型后档位必须重新对齐：目录声明的档位是模型属性，选择停留在旧模型
        // 已有的 4K 上会让切换后的第一次提交直接撞路由拒绝。
        const tiers = normalizeQualityTiers(nextModel?.qualityTiers);
        setSelectedQuality((current) => (tiers.includes(current) ? current : tiers[0]));
        setTaskModelError(nextModel ? null : "NO_IMAGE_TASK_MODEL");
      })
      .catch((error) => {
        if (!active || error?.name === "AbortError") return;
        setCatalogModels([]);
        setSelectedModelId(null);
        const safeCode = ["CATALOG_QUERY_FAILED", "CATALOG_UNAVAILABLE", "UNAUTHENTICATED", "FORBIDDEN", "MFA_REQUIRED", "INVALID_IMAGE_CATALOG", "DUPLICATE_IMAGE_MODEL_ID"].includes(error?.code)
          ? error.code : "CATALOG_QUERY_FAILED";
        setTaskModelError(safeCode);
      })
      .finally(() => {
        if (active) setTaskModelLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [taskModelId, catalogRetry, accountId]);
  const [isDrawModalOpen, setIsDrawModalOpen] = useState(false);

  // ── Canvas / history state ──────────────────────────────────────────────
  const [currentImageUrl, setCurrentImageUrl] = useState(null);
  const [activeHistoryIdx, setActiveHistoryIdx] = useState(0);
  const [localHistory, setLocalHistory] = useState([]);

  // 删除确认走应用内的 ConfirmDialog，而不是浏览器原生 confirm：原生弹窗
  // 会带出「<host> 显示」标题、按钮文案跟随浏览器语言、并且无法展示「删除中」
  // 与失败原因（失败即丢弃上下文）。
  const [pendingDelete, setPendingDelete] = useState(null); // { entry, idx }
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState(null);

  // Explicit callers can provide their own history; standalone signed-in studios use the account API.
  const history = activeHistoryItems ?? localHistory;

  // When historyItems is server-backed (White Label / backfilled sessions),
  // localHistory isn't what's rendered — removal has to go through the
  // parent so it deletes server-side (UsageLog + S3) and updates the same
  // state `history` reads from. Falls back to the old local-only removal
  // when there's no server-backed list (e.g. standalone/embedded studio).
  //
  // PaintTrack 任务服务归档的图片另有归属：条目带 assetId（或 url 是
  // /api/assets/<id>/content）时，必须先调用 DELETE /api/assets/:id 让服务端
  // 软删除、内容地址立即失效，再从列表移除。服务端失败时保留条目，用户可以重试。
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

  const describeDeleteError = useCallback((err) => (
    err?.code === "ASSET_NOT_DELETABLE"
      ? copy.gallery.deleteNotReady
      : formatErrorMessage(err, copy.gallery.deleteFailed)
  ), [copy.gallery.deleteFailed, copy.gallery.deleteNotReady]);

  // 打开确认弹窗（不立即发请求）。
  const requestDelete = useCallback((entry, idx) => {
    setDeleteError(null);
    setPendingDelete({ entry, idx });
  }, []);

  // 取消：请求进行中不允许关闭，避免用户以为已中止而重复操作。
  const cancelDelete = useCallback(() => {
    if (deleteBusy) return;
    setPendingDelete(null);
    setDeleteError(null);
  }, [deleteBusy]);

  // 确认后才真正删除。失败保留弹窗并把原因显示在弹窗内，用户可重试或取消。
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

  // ── Refs ────────────────────────────────────────────────────────────────
  const textareaRef = useRef(null);
  const applyStarterPrompt = useCallback((starter) => {
    setPrompt(starter);
    textareaRef.current?.focus?.();
  }, []);
  const dropdownRef = useRef(null);
  const uploadPickerResetRef = useRef(null); // not used directly — managed via key
  const selectionRef = useRef(null);
  const generationControllerRef = useRef(null);
  const cancelInFlightRef = useRef(false);
  selectionRef.current = { imageMode, selectedFamilyId, selectedModelId };

  const generationActiveRef = useRef(false);
  useEffect(() => () => {
    generationActiveRef.current = false;
    generationControllerRef.current?.abort();
    generationControllerRef.current = null;
  }, []);

  // ── Close dropdown on outside click ─────────────────────────────────────
  useEffect(() => {
    if (!dropdownOpen) return;
    const handler = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setDropdownOpen(null);
      }
    };
    window.addEventListener("click", handler);
    return () => window.removeEventListener("click", handler);
  }, [dropdownOpen]);

  // ── Persistence: Load ────────────────────────────────────────────────────
  useEffect(() => {
    try {
      const stored = localStorage.getItem(PERSIST_KEY);
      if (stored) {
        const data = JSON.parse(stored);
        // 任务服务仅支持文生图，旧编辑模式和参考图不得恢复到当前草稿。
        setImageMode(false);
        setUploadedImageUrls([]);
        if (data.selectedAr) setSelectedAr(data.selectedAr);
        // 旧版存的是供应商分辨率（如 "1080p"），与契约档位不是一套值：
        // 只接受契约枚举内的值，其余丢弃并等目录校正，避免把非法档位发出去。
        if (IMAGE_TASK_QUALITY_TIERS.includes(data.selectedQuality)) setSelectedQuality(data.selectedQuality);
        if (Number.isSafeInteger(data.customWidth) && Number.isSafeInteger(data.customHeight)) {
          setCustomWidth(data.customWidth);
          setCustomHeight(data.customHeight);
        }
        if (data.selectedEffect) setSelectedEffect(data.selectedEffect);
        if (data.prompt) setPrompt(data.prompt);
        if (data.uploadHistory) setUploadHistory(data.uploadHistory);
        if (!accountId && data.localHistory) setLocalHistory(data.localHistory);
      }
    } catch (err) {
      console.warn("Failed to load ImageStudio persistence:", err);
    }
  }, [PERSIST_KEY, accountId]);

  // ── Adjust height on load ────────────────────────────────────────────────
  // ── Persistence: Save ────────────────────────────────────────────────────
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const state = {
          imageMode,
          selectedModelId,
          selectedFamilyId,
          selectedAr,
          selectedQuality,
          customWidth,
          customHeight,
          selectedEffect,
          prompt,
          uploadedImageUrls,
          uploadHistory,
          ...(!accountId ? { localHistory } : {}),
        };
        localStorage.setItem(PERSIST_KEY, JSON.stringify(state));
      } catch (err) {
        console.warn("Failed to save ImageStudio persistence:", err);
      }
    }, 500); // 500ms debounce
    return () => clearTimeout(timer);
  }, [
    imageMode,
    selectedModelId,
    selectedFamilyId,
    selectedAr,
    selectedQuality,
    customWidth,
    customHeight,
    selectedEffect,
    modelParameterValues,
    prompt,
    uploadedImageUrls,
    uploadHistory,
    localHistory,
    accountId,
    PERSIST_KEY,
  ]);

  // ── 参考图上传（#100）───────────────────────────────────────────────────
  // 只把字节交给 `/api/assets`，由服务端按魔数判定类型并归档；这里不做压缩/裁剪。
  const handleReferencePick = useCallback(async (file) => {
    if (!file) return;
    setReferenceError(null);
    // 连着选两张时，旧请求必须作废，否则「后选的那张」可能被「先选的那张」覆盖。
    referenceUploadControllerRef.current?.abort();
    const controller = new AbortController();
    referenceUploadControllerRef.current = controller;
    setReferenceUploading(true);
    try {
      const uploaded = await uploadAsset(file, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setReferenceImage({ ...uploaded, name: "reference" });
    } catch (error) {
      if (error?.name === "AbortError") return;
      setReferenceError(describeUploadError(error, locale));
    } finally {
      if (referenceUploadControllerRef.current === controller) referenceUploadControllerRef.current = null;
      setReferenceUploading(false);
    }
  }, [locale]);

  const clearReferenceImage = useCallback(() => {
    referenceUploadControllerRef.current?.abort();
    referenceUploadControllerRef.current = null;
    setReferenceUploading(false);
    setReferenceError(null);
    setReferenceImage(null);
    if (referenceInputRef.current) referenceInputRef.current.value = "";
  }, []);

  const processDroppedImages = async (files) => {
    // 拖入/粘贴的图片与「＋ 参考图」共用私有资产上传通道；模型不支持时由提示与提交前校验兜底。
    if (files[0]) void handleReferencePick(files[0]);
  };

  // ── Handle Dropped Files ────────────────────────────────────────────────
  useEffect(() => {
    if (droppedFiles && droppedFiles.length > 0) {
      const imageFiles = droppedFiles.filter(f => f.type.startsWith('image/'));
      if (imageFiles.length > 0) {
        processDroppedImages(imageFiles);
      }
      onFilesHandled?.();
    }
  }, [droppedFiles, onFilesHandled, processDroppedImages]);

  // ── Derived: current model lists & helpers ───────────────────────────────
  const currentAspectRatios = IMAGE_TASK_ASPECT_RATIOS.filter((ratio) => ratio !== IMAGE_TASK_CUSTOM_ASPECT_RATIO);
  const currentEffects = [];
  const showEffectBtn = false;
  const selectedFamily = imageModelCatalog.familyById.get(selectedFamilyId) || initialFamily;
  const selectedCatalogModel = catalogModels.find((model) => model.logicalModelId === selectedModelId) || null;
  const selectedPickerEntry = imageModelPickerEntryByVariantId.get(selectedModelId);
  const selectedModelDisplayName = selectedCatalogModel?.displayName || copy.popovers.model;
  // 参考图槽位常驻可见，但只有目录声明了 `image.edit` 的模型才允许带参考图提交——
  // 不支持的模型会在槽位旁给出提示并禁用提交，避免把必被路由拒绝的任务发出去。
  const supportsReferenceImage = Boolean(selectedCatalogModel?.supportsImageEdit);

  // 面板只呈现目录声明过的档位；缺声明时保守为 1K。
  // active* 是渲染与提交共用的唯一取值，避免「按钮显示 4K、body 里却是 1k」这类错位。
  const selectedQualityTiers = normalizeQualityTiers(selectedCatalogModel?.qualityTiers);
  const activeQualityTier = selectedQualityTiers.includes(selectedQuality)
    ? selectedQuality
    : selectedQualityTiers[0];
  const activeAspectRatio = IMAGE_TASK_ASPECT_RATIOS.includes(selectedAr) ? selectedAr : "1:1";
  const customSize = `${customWidth}x${customHeight}`;
  const customSizeValid = parseCustomSize(customSize) !== null;
  const isCustomSize = activeAspectRatio === IMAGE_TASK_CUSTOM_ASPECT_RATIO;
  // 档位是必填字段，按钮必须常驻：只有一档时点开也要能解释「为什么 2K/4K 不可选」。
  const showQualityBtn = true;

  const pricing = selectedCatalogModel?.pricing;
  const needsEstimate = pricing !== undefined;
  const priceSupported = pricing?.kind === "per_image" || pricing?.kind === "by_resolution";
  const pricingModelVersion = pricing?.modelVersion;
  const pricingVersion = pricing?.pricingVersion;
  const [priceRetry, setPriceRetry] = useState(0);
  const [priceResult, setPriceResult] = useState(null);
  const [acceptedPrice, setAcceptedPrice] = useState(null);
  const catalogPriceRefreshRef = useRef(null);
  const priceStatusId = useId();
  useEffect(() => {
    if (!needsEstimate) return;
    const refresh = () => {
      catalogPriceRefreshRef.current = null;
      setCatalogRetry((value) => value + 1);
    };
    window.addEventListener("focus", refresh);
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, 30_000);
    return () => {
      window.removeEventListener("focus", refresh);
      window.clearInterval(interval);
    };
  }, [needsEstimate, accountId]);
  const estimateSize = isCustomSize ? customSize : undefined;
  const canEstimate = priceSupported && !referenceImage && !referenceUploading
    && !taskModelLoading && !taskModelError && (!isCustomSize || customSizeValid);
  const estimateInput = useMemo(() => canEstimate ? { logicalModelId: selectedModelId,
    modelVersion: pricingModelVersion, aspectRatio: activeAspectRatio, qualityTier: activeQualityTier, size: estimateSize,
  } : null, [canEstimate, selectedModelId, pricingModelVersion, pricingVersion, activeAspectRatio,
    activeQualityTier, estimateSize, accountId, priceRetry]);
  useEffect(() => {
    if (!estimateInput) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      getImagePriceEstimate({ ...estimateInput, signal: controller.signal })
        .then((estimate) => {
          if (controller.signal.aborted) return;
          const changed = estimate.pricingVersion !== pricingVersion;
          if (changed) {
            const refreshKey = JSON.stringify([accountId, estimate.modelId, pricingVersion, estimate.pricingVersion]);
            if (catalogPriceRefreshRef.current !== refreshKey) {
              catalogPriceRefreshRef.current = refreshKey;
              setCatalogRetry((value) => value + 1);
              return;
            }
          } else {
            catalogPriceRefreshRef.current = null;
          }
          setPriceResult({ input: estimateInput, estimate, changed });
        })
        .catch((error) => {
          if (!controller.signal.aborted) {
            setPriceResult({ input: estimateInput, estimate: null,
              refreshCatalog: error?.status === 409 || error?.code === "INVALID_IMAGE_PRICE_ESTIMATE" });
          }
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [estimateInput, pricingVersion]);
  const currentPrice = estimateInput && priceResult?.input === estimateInput ? priceResult : null;
  const estimateReady = Boolean(currentPrice?.estimate && !currentPrice.changed);
  const canGenerateAtPrice = !needsEstimate || estimateReady;
  const priceText = referenceImage ? copy.pricing.editUnavailable
    : estimateReady ? copy.pricing.estimated.replace("{amount}", formatImageCredits(currentPrice.estimate.estimatedCreditTenths))
      : currentPrice?.changed ? copy.pricing.refreshRequired
        : estimateInput && !currentPrice ? copy.pricing.loading : copy.pricing.unavailable;
  const retryPrice = !referenceImage && !referenceUploading && (!priceSupported || Boolean(currentPrice && !estimateReady));

  const canGenerate = canGenerateAtPrice && !generating && !taskModelLoading && !taskModelError
    && !referenceUploading
    && (!referenceImage || supportsReferenceImage)
    && Boolean(selectedCatalogModel && prompt.trim())
    && (!isCustomSize || customSizeValid);
  const catalogStatus = taskModelLoading ? "loading"
    : taskModelError === "NO_IMAGE_TASK_MODEL" ? "empty"
      : taskModelError ? "error" : "loaded";
  const catalogStatusCode = taskModelLoading ? "IMAGE_MODEL_CATALOG_LOADING" : taskModelError;
  const currentMode = "t2i";
  const selectedVariant = null;
  const supplementalInputs = [];
  const referenceVariant = null;
  const referenceImageLimit = 0;

  const applySelectedVariant = useCallback((variant, mode, family) => {
    const model = variant.model;
    const nextImageMode = mode === "i2i";
    const ars = nextImageMode
      ? getAspectRatiosForI2IModel(model.id)
      : getAspectRatiosForModel(model.id);

    selectionRef.current = {
      imageMode: nextImageMode,
      selectedFamilyId: family.id,
      selectedModelId: model.id,
    };
    setImageMode(nextImageMode);
    setSelectedFamilyId(family.id);
    setSelectedModelId(model.id);
    setModelParameterValues((values) =>
      createModelParameterValues(model, values),
    );
    setSelectedAr(ars[0] || "1:1");
    // 这里刻意不动清晰度档：档位属于「任务服务目录里的模型」，与 muapi 变体的
    // 分辨率枚举不是同一套值。旧代码 `setSelectedQuality(resolutions[0])` 会把
    // "1080p" 写进档位，提交时被服务端当非法值拒绝。

    if (nextImageMode) {
      const effects = getEffectsForI2IModel(model.id);
      setSelectedEffect(
        effects.length > 0
          ? (getDefaultEffectForI2IModel(model.id) || effects[0])
          : "",
      );
    } else {
      setSelectedEffect("");
    }
  }, []);

  const applyUserSelectedVariant = useCallback((variant, mode, family) => {
    if (mode === "t2i") {
      setUploadedImageUrls([]);
    } else {
      const maxImages = getMaxImagesForI2IModel(variant.model.id);
      setUploadedImageUrls((urls) => urls.slice(0, maxImages));
    }
    setSwapImageUrl(null);
    applySelectedVariant(variant, mode, family);
  }, [applySelectedVariant]);

  // ── Textarea auto-resize ─────────────────────────────────────────────────
  // ── Upload picker callbacks ──────────────────────────────────────────────
  const handleUploadSelect = useCallback(
    ({ url, urls }) => {
      const newUrls = urls || [url];
      const selection = selectionRef.current;
      const family = imageModelCatalog.familyById.get(selection.selectedFamilyId);
      const target = getImageReferenceVariant(
        imageModelCatalog,
        family,
        selection.selectedModelId,
      );
      if (!target) {
        toast.error(copy.errors.noImageReferenceSupport.replace("{name}", family.name));
        return;
      }

      const limit = getModelMediaCapabilities(target.model).image.maxItems;
      setUploadedImageUrls(newUrls.slice(0, limit));
      const currentMode = selection.imageMode ? "i2i" : "t2i";
      if (target.model.id !== selection.selectedModelId || target.mode !== currentMode) {
        applySelectedVariant(target, target.mode, family);
      }
    },
    [applySelectedVariant],
  );

  const handleUploadClear = useCallback(() => {
    setUploadedImageUrls([]);
    setImageMode(false);
  }, []);

  // ── Model selection ──────────────────────────────────────────────────────
  const handleModelSelect = (logicalModelId) => {
    const next = catalogModels.find((model) => model.logicalModelId === logicalModelId);
    if (!next) return;
    setSelectedModelId(logicalModelId);
    modelMenu.close();
    const tiers = normalizeQualityTiers(next.qualityTiers);
    setSelectedQuality((current) => (tiers.includes(current) ? current : tiers[0]));
    setTaskModelError(null);
  };

  // ── History helpers ──────────────────────────────────────────────────────
  const addToHistory = useCallback(
    (entry) => {
      if (useAccountHistory) {
        void studioHistory.refresh();
        invalidateAssets(accountId);
      } else if (!historyItems) {
        setLocalHistory((prev) => [entry, ...prev.slice(0, 49)]);
      }
      setActiveHistoryIdx(0);
      setCurrentImageUrl(entry.url);
    },
    [useAccountHistory, studioHistory.refresh, historyItems],
  );

  // ── View state ─────────────────────────────────────

  const resetToPrompt = () => {
    generationActiveRef.current = false;
    generationControllerRef.current?.abort();
    generationControllerRef.current = null;
    setCurrentImageUrl(null);
    setPrompt("");
    setUploadedImageUrls([]);
    setImageMode(false);
    const firstT2I = t2iModels[0];
    const ars = getAspectRatiosForModel(firstT2I.id);
    const family = imageModelCatalog.familyByVariantId.get(firstT2I.id);
    const resetModel = catalogModels[0] || null;
    setSelectedModelId(resetModel?.logicalModelId ?? null);
    setSelectedFamilyId(family.id);
    setSelectedAr(ars[0] || "1:1");
    // 档位回到「目录为该模型声明的第一档」，不是 muapi 的分辨率枚举。
    setSelectedQuality(normalizeQualityTiers(resetModel?.qualityTiers)[0]);
    setSelectedEffect("");
    setModelParameterValues(createModelParameterValues(firstT2I));
  };

  // ── Generation ───────────────────────────────────────────────────────────
  const requestTaskCancellation = async () => {
    if (!activeTaskId || cancelInFlightRef.current || cancelRequested || cancelConfirmed) return;
    cancelInFlightRef.current = true;
    setCancelBusy(true);
    setCancelError(null);
    try {
      const result = await cancelTask(activeTaskId);
      if (result.cancelRequested) setCancelRequested(true);
      else setCancelConfirmed(true);
      // 保持 waitForImageTask 运行；只有服务端任务详情的终态才能结束本次操作。
    } catch (error) {
      console.error("[ImageStudio] Cancellation request failed:", error);
      setCancelError(copy.errors.cancelFailed);
    } finally {
      cancelInFlightRef.current = false;
      setCancelBusy(false);
    }
  };

  const handleGenerate = async () => {
    if (generating) return;
    // 遗留的外部 URL 通道（uploadedImageUrls / swapImageUrl）没有接线：它的语义是
    // 「先传到第三方 CDN 再给 URL」，与私有资产 id 是两条不同的链，不能混用。
    if (imageMode || uploadedImageUrls.length > 0 || swapImageUrl) {
      const message = locale === "zh"
        ? "旧的参考图通道未接入任务服务，请用参考图槽位重新上传。"
        : "The legacy reference-image channel is not wired. Please re-upload through the reference slot.";
      setGenerateError(message);
      onGenerationError?.(message);
      return;
    }
    if (referenceUploading) {
      const message = locale === "zh" ? "参考图还在上传，请稍候。" : "The reference image is still uploading.";
      setGenerateError(message);
      return;
    }
    if (referenceImage && !supportsReferenceImage) {
      const message = locale === "zh"
        ? `当前模型不支持参考图，请换一个模型或移除参考图。`
        : "The selected model does not support reference images. Pick another model or remove the reference image.";
      setGenerateError(message);
      onGenerationError?.(message);
      return;
    }
    if (!prompt.trim()) {
      alert(copy.errors.enterPromptFirst);
      return;
    }
    if (taskModelLoading) {
      setGenerateError("IMAGE_MODEL_CATALOG_LOADING");
      return;
    }
    if (!selectedModelId || !catalogModels.some((model) => model.logicalModelId === selectedModelId)) {
      const message = taskModelError || "IMAGE_TASK_MODEL_UNAVAILABLE";
      setGenerateError(message);
      onGenerationError?.(message);
      return;
    }
    if (isCustomSize && !customSizeValid) {
      const message = copy.errors.customSizeInvalid
        .replace("{min}", String(IMAGE_SIZE_MIN_DIMENSION))
        .replace("{max}", String(IMAGE_SIZE_MAX_DIMENSION));
      setGenerateError(message);
      onGenerationError?.(message);
      return;
    }

    if (!canGenerateAtPrice) return;
    onGenerationStart?.();
    setGenerating(true);
    setActiveTaskId(null);
    setCancelBusy(false);
    setCancelRequested(false);
    setCancelConfirmed(false);
    setCancelError(null);
    setGenerateError(null);
    const controller = new AbortController();
    generationControllerRef.current = controller;
    generationActiveRef.current = true;
    try {
      const aspectRatio = activeAspectRatio;
      const createdTask = await createImageTask({
        logicalModelId: selectedModelId,
        outputCount: 1,
        prompt: prompt.trim(),
        aspectRatio,
        qualityTier: activeQualityTier,
        ...(isCustomSize ? { size: customSize } : {}),
        // 有参考图就是图生图（`image.edit`），服务端按 taskType 分流到 `tasks/edits`。
        ...(referenceImage ? { imageAssetId: referenceImage.assetId } : {}),
        signal: controller.signal,
      });
      if (!generationActiveRef.current || controller.signal.aborted) return;
      setActiveTaskId(createdTask.id);
      const amount = formatImageCredits(createdTask.acceptedCreditTenths);
      setAcceptedPrice(amount === null ? null : { accountId, amount });
      if (needsEstimate) {
        catalogPriceRefreshRef.current = null;
        setCatalogRetry((value) => value + 1);
      }
      const completedTask = await waitForImageTask(createdTask.id, { signal: controller.signal });
      if (!generationActiveRef.current || controller.signal.aborted) return;
      const url = completedTask.result.resultUrl;
      addToHistory({
        id: completedTask.id,
        assetId: completedTask.result.assetId || assetIdFromResultUrl(url),
        url,
        prompt: prompt.trim(),
        model: selectedModelId,
        aspect_ratio: aspectRatio,
        timestamp: new Date().toISOString(),
      });
      onGenerationComplete?.({ url, model: selectedModelId, prompt: prompt.trim(), type: "image" });
    } catch (e) {
      if (!generationActiveRef.current || e?.name === "AbortError") return;
      console.error("[ImageStudio] Generation failed:", e);
      const errMsg = e?.task?.status === "cancelled" || e?.code === "TASK_CANCELLED"
        ? copy.errors.taskCancelled
        : e?.task?.status === "failed"
          ? copy.errors.taskFailed
        : e?.code === "CREDIT_INSUFFICIENT"
          ? copy.errors.creditInsufficient
          : e?.code === "IMAGE_RESULT_NOT_AVAILABLE"
            ? "The task completed, but its image has not been archived for preview yet."
            : e?.code === "TASK_NOT_DISPATCHED"
              ? copy.errors.taskNotDispatched
              : e?.code === "MODEL_PARAMETERS_UNSUPPORTED"
                ? copy.errors.parametersUnsupported.replace("{model}", selectedModelDisplayName)
                : formatErrorMessage(e, copy.errors.generationFailed);
      setGenerateError(errMsg);
      if (onGenerationError) onGenerationError(errMsg);
      else toast.error(errMsg);
    } finally {
      if (generationControllerRef.current === controller) generationControllerRef.current = null;
      generationActiveRef.current = false;
      cancelInFlightRef.current = false;
      controller.abort();
      setActiveTaskId(null);
      setCancelBusy(false);
      setCancelRequested(false);
      setCancelConfirmed(false);
      setCancelError(null);
      setGenerating(false);
      onGenerationEnd?.();
    }
  };

  const placeholderText =
    uploadedImageUrls.length > 1
      ? copy.promptBar.placeholderMultiImage.replace("{count}", uploadedImageUrls.length)
      : imageMode
        ? copy.promptBar.placeholderI2I
        : copy.promptBar.placeholderT2I;

  // ── Render ───────────────────────────────────────────────────────────────
  return (
    <div className="relative flex h-full w-full flex-col items-center overflow-x-hidden overflow-y-auto bg-app-bg p-4 md:p-6">
      
      {/* ── CENTRAL GALLERY AREA ── */}
      <div className="min-h-0 flex-1 w-full max-w-7xl mx-auto overflow-y-auto custom-scrollbar pb-3 px-2">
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
            {generateError}
            <button type="button" className="ml-2 underline" disabled={!canGenerate} onClick={handleGenerate}>{locale === "zh" ? "重试生成" : "Retry generation"}</button>
          </div>
        )}
        {history.length > 0 ? (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-6 w-full pt-4 animate-fade-in-up">
            {history.map((entry, idx) => {
              // 过期占位：条目还在（历史是生成记录），但对象已被回收，不能预览/下载/删除。
              // 本地历史与嵌入式历史不带该字段，按「可用」处理。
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
                    className="w-full aspect-square bg-black/40 flex flex-col items-center justify-center gap-2 px-3 text-center"
                  >
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-ink-3" aria-hidden="true">
                      <circle cx="12" cy="12" r="9" />
                      <path d="M12 7v5M12 16h.01" />
                    </svg>
                    <span className="text-[11px] leading-relaxed text-ink-3">{unavailableLabel}</span>
                  </div>
                ) : (
                  <img
                    src={entry.url}
                    alt={entry.prompt?.substring(0, 30) || copy.gallery.generatedImageAlt}
                    className="w-full aspect-square object-cover bg-black/40 hover:opacity-80 transition-opacity"
                    onError={() => setFailedHistoryUrls((urls) => new Set(urls).add(entry.url))}
                  />
                )}

                {/* unavailable placeholders do not expose actions that would retry a known-broken result URL */}
                {!resultUnavailable && (
                <div className="absolute top-2 right-2 hidden md:flex flex-col gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
                  <GenerationCopyButtons
                    prompt={entry.prompt}
                    imageUrl={entry.url}
                    onCopyError={onGenerationError}
                  />
                  <button
                    type="button"
                    title={copy.gallery.download}
                    onClick={(e) => {
                      e.stopPropagation();
                      downloadImage(entry.url, `muapi-${entry.id || idx}.jpg`);
                    }}
                    className="p-2 bg-black/60 rounded-full text-ink-1 hover:bg-primary hover:text-cyan-ink transition-all border border-line"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                      <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3" />
                    </svg>
                  </button>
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
                  imageUrl={entry.url}
                  onCopyError={onGenerationError}
                  actions={[
                    {
                      kind: "download",
                      label: copy.gallery.download,
                      onSelect: () =>
                        downloadImage(entry.url, `muapi-${entry.id || idx}.jpg`),
                    },
                    {
                      kind: "delete",
                      label: copy.gallery.delete,
                      danger: true,
                      onSelect: () => requestDelete(entry, idx),
                    },
                  ]}
                />
                </div>
                )}

                {/* Prompt & Details */}
                <div className="p-3 bg-black/80 border-t border-line flex-1 flex flex-col justify-between gap-2">
                  <p className="text-ink-2 text-xs line-clamp-3 leading-relaxed" title={entry.prompt}>
                    {entry.prompt || copy.gallery.noPrompt}
                  </p>
                  <div className="flex items-center justify-between mt-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-bold text-primary px-2 py-0.5 bg-primary/10 rounded border border-primary/20 capitalize">
                        {entry.model?.replace("-", " ") || copy.gallery.modelFallback}
                      </span>
                      <span className="text-[10px] text-ink-3">{entry.aspect_ratio}</span>
                    </div>
                  </div>
                </div>
              </div>
              );
            })}
          </div>
        ) : !isHistoryLoading && !(useAccountHistory && studioHistory.error) ? (
          <div
            className="flex min-h-[clamp(360px,calc(100dvh_-_330px),640px)] flex-col items-center justify-center gap-0 px-3 pt-12 pb-[72px] text-center"
            role="region"
            aria-label={locale === "zh" ? "空状态" : "Empty state"}
            data-image-studio-empty-state
          >
            <span className="max-w-full font-serif text-base italic leading-[1.2] tracking-[0.01em] text-ink-2 sm:text-[19px]">
              {copy.emptyState.kicker || copy.emptyState.heading}
            </span>
            <h1 className="mt-2.5 max-w-full text-[28px] font-bold leading-[1.2] tracking-[-0.02em] text-ink-1 sm:text-[40px]">
              {copy.emptyState.title || selectedModelDisplayName}
            </h1>
            <p className="mt-3.5 max-w-[440px] text-[12.5px] leading-[1.8] text-ink-3 sm:text-[13px]">
              {copy.emptyState.subtitle}
            </p>
            {Array.isArray(copy.emptyState.starters) && (
              <div className="mt-[30px] flex max-w-[560px] flex-wrap justify-center gap-2.5">
                {copy.emptyState.starters.map((starter) => (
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
      <PromptComposer className="shrink-0" positionClassName="relative z-30 w-full px-2 pb-[env(safe-area-inset-bottom)] md:mx-auto md:w-[95%] md:max-w-4xl md:px-0">
          {catalogStatus !== "loaded" && (
          <div
            role={catalogStatus === "error" || catalogStatus === "empty" ? "alert" : "status"}
            aria-live="polite"
            className="flex flex-wrap items-center gap-2 text-xs text-amber-200"
            data-image-catalog-status={catalogStatus}
          >
            <span>
              {catalogStatus === "loading"
                ? (locale === "zh" ? "正在加载图片模型目录…" : "Loading image model catalog…")
                : catalogStatus === "empty"
                  ? (locale === "zh" ? "图片模型目录为空，暂无文生图模型。" : "The image model catalog is empty; no text-to-image models are available.")
                  : catalogStatus === "error"
                    ? (locale === "zh" ? "图片模型目录加载失败或所选模型不可用，暂不能生成。" : "The image catalog failed to load or the selected model is unavailable; generation is unavailable.")
                    : (locale === "zh" ? `已加载 ${catalogModels.length} 个文生图模型。` : `${catalogModels.length} text-to-image models loaded.`)}
            </span>
            {catalogStatusCode && <code>{catalogStatusCode}</code>}
            <button
              type="button"
              className="underline disabled:opacity-50"
              disabled={taskModelLoading || generating}
              onClick={() => setCatalogRetry((count) => count + 1)}
            >
              {locale === "zh" ? "重试加载图片模型" : "Retry image models"}
            </button>
            {catalogStatus === "empty" && (
              <span className="basis-full">
                {locale === "zh"
                  ? "若用于本地 Mock 测试且尚未开启 Mock，请在启动器显式设置 PAINTTRACK_LOCAL_MOCK_ROUTING=1 并完整重启启动器；生成还需开启 Worker。空目录不代表已确认 Mock 未开启，不会自动回退到 Mock。"
                  : "For local Mock testing, if Mock is not enabled, explicitly set PAINTTRACK_LOCAL_MOCK_ROUTING=1 in the launcher and fully restart it; generation also requires a Worker. An empty catalog does not confirm that Mock is disabled, and never triggers an automatic Mock fallback."}
              </span>
            )}
          </div>
          )}
          {/* Top row: upload picker + textarea */}
          <div className="flex flex-col gap-3">
            {/* Inline list of uploaded files */}
            <div className="flex flex-wrap items-center gap-2.5 empty:hidden">
              {uploadedImageUrls && uploadedImageUrls.length > 0 && uploadedImageUrls.map((url, idx) => (
                <div key={url} className={PROMPT_MEDIA_PREVIEW_CLASS}>
                  <img src={url} alt="" className="w-full h-full object-cover" />
                  <button
                    type="button"
                    onClick={() => {
                      const next = uploadedImageUrls.filter((_, i) => i !== idx);
                      setUploadedImageUrls(next);
                      if (next.length === 0) handleUploadClear();
                    }}
                    className="absolute top-0.5 right-0.5 w-4 h-4 bg-black/60 hover:bg-black rounded-full flex items-center justify-center text-ink-2 hover:text-ink-1 text-[8px] border border-line"
                  >
                    ×
                  </button>
                </div>
              ))}
              
              {/* Main Upload Trigger */}
              {/* 参考图上传入口常驻：目录未声明 `image.edit` 时也保留入口，
                  上传后由下方提示与提交前校验说明「当前模型不支持参考图」，不再让入口凭空消失。 */}
              <input
                ref={referenceInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                aria-label={locale === "zh" ? "选择参考图" : "Choose reference image"}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void handleReferencePick(file);
                }}
              />
              {referenceImage ? (
                <div className={PROMPT_MEDIA_PREVIEW_CLASS}>
                  <img
                    src={referenceImage.contentUrl}
                    alt={locale === "zh" ? "参考图" : "Reference image"}
                    className="w-full h-full object-cover"
                  />
                  <button
                    type="button"
                    aria-label={locale === "zh" ? "移除参考图" : "Remove reference image"}
                    onClick={clearReferenceImage}
                    className="absolute top-0.5 right-0.5 w-4 h-4 bg-black/60 hover:bg-black rounded-full flex items-center justify-center text-ink-2 hover:text-ink-1 text-[8px] border border-line"
                  >
                    ×
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={referenceUploading || generating}
                  onClick={() => referenceInputRef.current?.click()}
                  className={promptMediaButtonClassName()}
                >
                  {referenceUploading
                    ? (locale === "zh" ? "上传中…" : "Uploading…")
                    : (locale === "zh" ? "＋ 参考图" : "+ Reference")}
                </button>
              )}
              {referenceImage && !supportsReferenceImage && (
                <span role="status" className="text-xs text-amber-200">
                  {copy.errors.noImageReferenceSupport.replace("{name}", selectedModelDisplayName)}
                </span>
              )}
              {referenceError && (
                <span role="alert" className="text-xs text-danger">{referenceError}</span>
              )}
            </div>

            {/* Input prompt text area */}
            <PromptTextarea
              ref={textareaRef}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={placeholderText}
              compact
              maxHeightMobile={96}
              maxHeightDesktop={144}
            />
          </div>

          {/* Bottom row: controls + generate */}
          <PromptFooter>
            {/* Left controls */}
            <PromptControls ref={dropdownRef} className="min-w-0 flex-1">
              {/* Model button */}
              <div className="relative min-w-0 max-w-full">
                <button
                  type="button"
                  {...modelMenu.trigger}
                  className={promptControlClassName({
                    active: dropdownOpen === "model",
                    className: "min-w-0 max-w-full",
                  })}
                >
                  <span className={`${PROMPT_CONTROL_LABEL_CLASS} min-w-0 truncate`}>
                    {selectedModelDisplayName}
                  </span>
                  <PromptChevronIcon />
                </button>

                  {dropdownOpen === "model" && (
                  <PromptPopover
                    fitViewport
                    {...modelMenu.popover}
                    onClick={(e) => e.stopPropagation()}
                    className="w-64"
                  >
                    <PromptPopoverHeader>{copy.popovers.model}</PromptPopoverHeader>
                    <CatalogModelSelect
                      models={catalogModels}
                      selectedModelId={selectedModelId}
                      onSelect={handleModelSelect}
                      disabled={taskModelLoading}
                      copy={copy}
                    />
                  </PromptPopover>
                )}
              </div>


              {/* Aspect ratio button */}
              <div className="relative">
                <button
                  type="button"
                  {...aspectMenu.trigger}
                  className={promptControlClassName({
                    active: dropdownOpen === "ar",
                  })}
                >
                  <PromptAspectRatioIcon />
                  <span className={PROMPT_CONTROL_LABEL_CLASS}>
                    {isCustomSize ? copy.popovers.customSize : activeAspectRatio}
                  </span>
                </button>

                {dropdownOpen === "ar" && (
                  <PromptPopover
                    fitViewport
                    {...aspectMenu.popover}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <ImageAspectRatioDropdown
                      title={copy.popovers.aspectRatio}
                      options={currentAspectRatios}
                      selected={activeAspectRatio}
                      onSelect={(val) => setSelectedAr(val)}
                      onClose={aspectMenu.close}
                      customLabel={copy.popovers.customSize}
                      widthLabel={copy.popovers.customWidth}
                      heightLabel={copy.popovers.customHeight}
                      customHint={copy.popovers.customSizeHint
                        .replace("{min}", String(IMAGE_SIZE_MIN_DIMENSION))
                        .replace("{max}", String(IMAGE_SIZE_MAX_DIMENSION))}
                      applyLabel={copy.popovers.applySize}
                      customWidth={customWidth}
                      customHeight={customHeight}
                      onCustomWidth={(value) => setCustomWidth(Number.parseInt(value, 10) || 0)}
                      onCustomHeight={(value) => setCustomHeight(Number.parseInt(value, 10) || 0)}
                      customValid={customSizeValid}
                    />
                  </PromptPopover>
                )}
              </div>

              {/* Quality/resolution button (represented as Diamond icon) */}
              {showQualityBtn && (
                <div className="relative">
                  <button
                    type="button"
                    {...qualityMenu.trigger}
                    className={promptControlClassName({
                      active: dropdownOpen === "quality",
                    })}
                  >
                    <PromptQualityIcon />
                    <span className={PROMPT_CONTROL_LABEL_CLASS}>
                      {qualityTierLabel(activeQualityTier)}
                    </span>
                  </button>

                  {dropdownOpen === "quality" && (
                    <PromptPopover
                      {...qualityMenu.popover}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <ImageQualityDropdown
                        title={copy.popovers.resolution}
                        declaredTiers={selectedQualityTiers}
                        selected={activeQualityTier}
                        onSelect={(val) => setSelectedQuality(val)}
                        onClose={qualityMenu.close}
                        unavailableHint={copy.popovers.qualityTierUnavailable}
                      />
                    </PromptPopover>
                  )}
                </div>
              )}

              {/* Effect type button */}
              {showEffectBtn && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setDropdownOpen((o) => (o === "effect" ? null : "effect"));
                    }}
                    className={promptControlClassName({
                      active: dropdownOpen === "effect",
                    })}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="opacity-40 text-ink-1">
                      <path d="M5 3l14 9-14 9V3z" />
                    </svg>
                    <span className={`${PROMPT_CONTROL_LABEL_CLASS} max-w-[140px] truncate`}>
                      {selectedEffect || copy.promptBar.effectFallback}
                    </span>
                  </button>

                  {dropdownOpen === "effect" && (
                    <PromptPopover
                      onClick={(e) => e.stopPropagation()}
                      className="min-w-[200px]"
                    >
                      <SimpleDropdown
                        title={copy.popovers.effectType}
                        options={currentEffects}
                        selected={selectedEffect}
                        onSelect={(val) => setSelectedEffect(val)}
                        onClose={() => setDropdownOpen(null)}
                      />
                    </PromptPopover>
                  )}
                </div>
              )}

              {/* Draw button */}
              <button
                type="button"
                className={promptControlClassName()}
                onClick={() => setIsDrawModalOpen(true)}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="opacity-40 text-ink-1 group-hover:text-primary transition-colors">
                  <path d="M12 20h9" />
                  <path d="M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z" />
                </svg>
                <span className={PROMPT_CONTROL_LABEL_CLASS}>
                  {copy.promptBar.drawButton}
                </span>
              </button>
            </PromptControls>

            <div className="flex min-w-0 flex-col gap-2 sm:shrink-0 sm:items-end">
              {acceptedPrice?.accountId === accountId && acceptedPrice && (
                <span role="status" className="text-xs text-ink-2">
                  {copy.pricing.accepted.replace("{amount}", acceptedPrice.amount)}
                </span>
              )}
              {needsEstimate && (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-2">
                  <span id={priceStatusId} role="status" aria-live="polite">{priceText}</span>
                  {retryPrice && (
                    <button type="button" className="text-primary underline focus-visible:outline focus-visible:outline-2"
                      onClick={() => {
                        if (!priceSupported || currentPrice?.changed || currentPrice?.refreshCatalog) {
                          setCatalogRetry((value) => value + 1);
                        }
                        setPriceRetry((value) => value + 1);
                      }}>
                      {copy.pricing.retry}
                    </button>
                  )}
                </div>
              )}
              {generating && activeTaskId && (
                <div className="flex max-w-full flex-wrap items-center justify-end gap-2 text-xs">
                  {cancelRequested && <span role="status" aria-live="polite" className="text-amber-200">{copy.promptBar.cancelRequested}</span>}
                  {cancelConfirmed && <span role="status" aria-live="polite" className="text-ink-2">{copy.promptBar.cancelConfirmed}</span>}
                  {cancelError && <span role="alert" className="text-danger">{cancelError}</span>}
                  {!cancelRequested && !cancelConfirmed && (
                    <button
                      type="button"
                      disabled={cancelBusy}
                      onClick={() => void requestTaskCancellation()}
                      className="min-h-9 rounded-lg border border-line-strong px-3 text-xs text-ink-2 hover:border-amber-300 hover:text-amber-200 disabled:opacity-50"
                    >
                      {cancelBusy ? copy.promptBar.cancelBusy : copy.promptBar.cancelButton}
                    </button>
                  )}
                </div>
              )}
              <PromptAction
              onClick={handleGenerate}
              disabled={!canGenerate}
              aria-describedby={needsEstimate ? priceStatusId : undefined}
            >
              {generating ? (
                <>
                  <span className="animate-spin inline-block text-cyan-ink">◌</span>
                  {copy.promptBar.generating}
                </>
              ) : (
                <>
                  <span>{copy.promptBar.generateButton}</span>
                </>
              )}
              </PromptAction>
            </div>
          </PromptFooter>
      </PromptComposer>

      {/* ── FULLSCREEN IMAGE MODAL ── */}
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
            <img
              src={fullscreenUrl}
              alt={copy.fullscreen.previewAlt}
              className="max-w-[95vw] max-h-[95vh] shadow-2xl object-contain animate-scale-up"
              onError={() => setFailedFullscreenUrl(fullscreenUrl)}
              onClick={(e) => e.stopPropagation()}
            />
          )}
        </div>
      )}

      {/* ── DRAW CANVAS MODAL ── */}
      <DrawModal
        isOpen={isDrawModalOpen}
        onClose={() => setIsDrawModalOpen(false)}
        apiKey={apiKey}
        batchSize={1}
        onAddHistoryItem={addToHistory}
      />
      {/* ── DELETE CONFIRM ── */}
      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title={copy.gallery.deleteTitle}
        description={copy.gallery.deleteDescription}
        confirmLabel={copy.gallery.deleteAction}
        cancelLabel={copy.gallery.deleteCancel}
        busyLabel={copy.gallery.deleteBusy}
        busy={deleteBusy}
        error={deleteError}
        onConfirm={confirmDelete}
        onCancel={cancelDelete}
      />

      <Toaster position="top-right" containerStyle={{ zIndex: 99999 }} toastOptions={{ duration: 5000, style: { background: 'var(--s2)', color: 'var(--ink-1)', border: '1px solid var(--line-strong)', fontSize: '13px', borderRadius: '12px', boxShadow: '0 10px 30px rgba(0,0,0,0.6)', maxWidth: '440px', wordBreak: 'break-word', whiteSpace: 'pre-wrap', padding: '12px 16px' } }} />
    </div>
  );
}
